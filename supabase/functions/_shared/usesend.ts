// Talking to useSend: what an answer means, and when it is safe to ask again.
// No imports from Deno or npm (see email.ts): `fetch` and `sleep` are passed
// in, so every branch is covered by usesend.test.ts.
//
// useSend is open source (https://github.com/usesend/useSend) and runs on
// Amazon SES. The same API is served by https://app.usesend.com and by a
// server of your own; USESEND_BASE_URL says which one.
//
// Accepting an email is not sending it. The API answers as soon as the email
// is in a queue. If the account then turns out to be over its sending limit,
// or the address is on useSend's suppression list, the email is dropped and
// NO webhook says so. getReports() is how to find out.
import { describeProviderError, retryDelayMs } from "./email.ts";
import { type EmailReport, reportFromStatus } from "./webhook.ts";

export const DEFAULT_BASE_URL = "https://app.usesend.com";

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

/**
 * accepted   the provider has the emails
 * duplicate  the provider already accepted a request with this idempotency key
 * refused    definitely not sent
 * unknown    no usable answer: they may or may not have been sent
 */
export type SendOutcome = "accepted" | "duplicate" | "refused" | "unknown";

export interface ApiResponse {
  outcome: SendOutcome;
  status: number;
  data: unknown;
  error?: string;
  /** Not done because of something that passes: rate limit, outage. */
  temporary?: boolean;
}

/** What one HTTP answer means. `retry`: worth asking again in a moment. */
export function classifyResponse(status: number, body: unknown): { outcome: SendOutcome; retry: boolean } {
  if (status >= 200 && status < 300) return { outcome: "accepted", retry: false };
  if (status === 409) {
    // useSend has one code (NOT_UNIQUE) for two cases; only the text differs.
    // Same key, different content: the first request with this key went
    // through. (Failed requests are not remembered.)
    if (/different payload/i.test(describeProviderError(body, status))) return { outcome: "duplicate", retry: false };
    return { outcome: "unknown", retry: true }; // the first request is still being handled
  }
  if (status === 429) return { outcome: "refused", retry: true };
  if (status >= 500) return { outcome: "unknown", retry: true };
  return { outcome: "refused", retry: false };
}

export interface SenderOptions {
  apiKey: string;
  baseUrl?: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  idempotencyKey?: string;
  attempts?: number;
  /** Start no further attempt after this time (ms): the function would be killed halfway. */
  giveUpAt?: number;
}

export interface Sender {
  /** Without an idempotency key a request is repeated only when the previous one was definitely refused. */
  send(email: OutgoingEmail, o: RequestOptions): Promise<ApiResponse>;
  sendBatch(emails: OutgoingEmail[], o: RequestOptions): Promise<ApiResponse>;
  /**
   * What has become of an email so far, oldest first; empty while it is
   * waiting to be sent. null: could not be found out. "forbidden": the key may
   * only send.
   */
  getReports(emailId: string, o?: RequestOptions): Promise<EmailReport[] | "forbidden" | null>;
}

export function createSender(c: SenderOptions): Sender {
  const base = `${(c.baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, "")}/api/v1`;

  async function request(method: "GET" | "POST", path: string, body: unknown, o: RequestOptions): Promise<ApiResponse> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const attempts = o.attempts ?? 4;
    const repeatable = method === "GET" || !!o.idempotencyKey;
    let sawUnknown = false;

    for (let attempt = 0; ; attempt++) {
      let status = 0;
      let data: unknown = null;
      let retryAfter: string | null = null;
      let error: string;
      try {
        const res = await c.fetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${c.apiKey}`,
            ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
            ...(o.idempotencyKey ? { "Idempotency-Key": o.idempotencyKey } : {}),
          },
          body: payload,
          signal: AbortSignal.timeout(30_000),
        });
        status = res.status;
        retryAfter = res.headers.get("retry-after");
        data = await res.json().catch(() => null);
        error = describeProviderError(data, status);
        // An answer that is not JSON does not come from the API: a wrong
        // address, or a proxy's error or login page.
        if (status >= 200 && status < 300 && data === null) {
          return { outcome: "unknown", status, data, error: "The answer did not come from useSend. Check USESEND_BASE_URL.", temporary: false };
        }
      } catch (err) {
        status = 599; // no answer at all
        error = `Could not reach the email provider (${err instanceof Error ? err.message : String(err)})`;
      }

      const { outcome, retry } = classifyResponse(status, data);
      if (outcome === "accepted" || outcome === "duplicate") return { outcome, status, data };
      if (outcome === "unknown") sawUnknown = true;
      const delay = retryDelayMs(attempt, retryAfter);
      const inTime = !o.giveUpAt || Date.now() + delay <= o.giveUpAt;
      if (!retry || (!repeatable && sawUnknown) || !inTime || attempt >= attempts - 1) {
        // Refused now, but an earlier try got no answer: still not certain.
        return { outcome: sawUnknown ? "unknown" : outcome, status, data, error, temporary: retry };
      }
      await c.sleep(delay);
    }
  }

  return {
    send: (email, o) => request("POST", "/emails", email, o),
    sendBatch: (emails, o) => request("POST", "/emails/batch", emails, o),
    async getReports(emailId, o = {}) {
      const res = await request("GET", `/emails/${encodeURIComponent(emailId)}`, undefined, { attempts: 3, ...o });
      if (res.status === 401 || res.status === 403) return "forbidden";
      const events = (res.data as { emailEvents?: unknown } | null)?.emailEvents;
      if (res.outcome !== "accepted" || !Array.isArray(events)) return null;
      return (events as { status?: unknown; data?: unknown; createdAt?: unknown }[])
        .map((e) => reportFromStatus(String(e?.status), e?.data, e?.createdAt))
        .filter((r) => r !== null)
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    },
  };
}

/** The id of a single accepted email. */
export function emailIdOf(data: unknown): string | null {
  const id = (data as { emailId?: unknown } | null)?.emailId;
  return typeof id === "string" && id ? id : null;
}

export interface RecipientResult {
  id: string;
  provider_id?: string;
}

/**
 * The ids of an accepted batch, in the order of the request. useSend leaves an
 * email out of its answer when it could not store it, without saying which
 * one. If the numbers do not add up no id is assigned at all, because every
 * later one would belong to the wrong person; reports about these emails are
 * then matched by address.
 */
export function matchBatchResults(recipientIds: readonly string[], response: unknown): RecipientResult[] {
  const data = (response as { data?: unknown } | null)?.data;
  const ids = Array.isArray(data) ? data.map(emailIdOf) : [];
  if (ids.length !== recipientIds.length || ids.includes(null)) return recipientIds.map((id) => ({ id }));
  return recipientIds.map((id, i) => ({ id, provider_id: ids[i]! }));
}

/** Fewer people per request when the email is big: keeps requests around 8 MB. */
export function batchSizeFor(contentLength: number): number {
  return Math.max(1, Math.min(100, Math.floor(8_000_000 / (contentLength + 3_000))));
}
