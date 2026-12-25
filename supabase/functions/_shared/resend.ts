// Talking to Resend: what an answer means, and when it is safe to ask again.
// No imports from Deno or npm (see email.ts): `fetch` and `sleep` are passed
// in, so every branch is covered by resend.test.ts.
//
// References:
//   https://resend.com/docs/dashboard/emails/idempotency-keys
//   https://resend.com/docs/dashboard/emails/batch-validation-modes
import { describeResendError, retryDelayMs } from "./email.ts";

export interface OutgoingEmail {
  from: string;
  to: string[];
  subject: string;
  html: string;
  reply_to?: string;
  headers?: Record<string, string>;
  tags?: { name: string; value: string }[];
}

/**
 * accepted   the provider has the emails
 * duplicate  the provider already accepted a request with this idempotency key
 * refused    definitely not sent
 * unknown    no usable answer: they may or may not have been sent
 */
export type SendOutcome = "accepted" | "duplicate" | "refused" | "unknown";

export interface SendResponse {
  outcome: SendOutcome;
  data: unknown;
  error?: string;
  /** Not sent because of something that passes: rate limit, outage. */
  temporary?: boolean;
}

/** What one HTTP answer means. `retry`: worth asking again in a moment. */
export function classifyResponse(status: number, body: unknown): { outcome: SendOutcome; retry: boolean } {
  if (status >= 200 && status < 300) return { outcome: "accepted", retry: false };
  const name = (body as { name?: unknown } | null)?.name;
  if (status === 409) {
    // Same key, different content: the first request with this key went
    // through. (Failed requests are not remembered by the provider.)
    if (name === "invalid_idempotent_request") return { outcome: "duplicate", retry: false };
    return { outcome: "unknown", retry: true }; // the first request is still being handled
  }
  if (status === 429) {
    const quota = name === "daily_quota_exceeded" || name === "monthly_quota_exceeded";
    return { outcome: "refused", retry: !quota };
  }
  if (status >= 500) return { outcome: "unknown", retry: true };
  return { outcome: "refused", retry: false };
}

export interface ResendOptions {
  apiKey: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  attempts?: number;
  /** Start no further attempt after this time (ms): the function would be killed halfway. */
  giveUpAt?: number;
}

/**
 * POST to Resend. Without an idempotency key a request is repeated only when
 * the previous one was definitely refused, because an unanswered one may have
 * been delivered.
 */
export async function postToResend(
  path: string,
  body: unknown,
  o: ResendOptions & { idempotencyKey?: string; permissive?: boolean },
): Promise<SendResponse> {
  const payload = JSON.stringify(body);
  const attempts = o.attempts ?? 4;
  let sawUnknown = false;

  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let data: unknown = null;
    let retryAfter: string | null = null;
    let error: string;
    try {
      const res = await o.fetch(`https://api.resend.com${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${o.apiKey}`,
          "Content-Type": "application/json",
          ...(o.idempotencyKey ? { "Idempotency-Key": o.idempotencyKey } : {}),
          ...(o.permissive ? { "x-batch-validation": "permissive" } : {}),
        },
        body: payload,
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      retryAfter = res.headers.get("retry-after");
      data = await res.json().catch(() => null);
      error = describeResendError(data, status);
    } catch (err) {
      status = 599; // no answer at all
      error = `Could not reach the email provider (${err instanceof Error ? err.message : String(err)})`;
    }

    const { outcome, retry } = classifyResponse(status, data);
    if (outcome === "accepted" || outcome === "duplicate") return { outcome, data };
    if (outcome === "unknown") sawUnknown = true;
    const mayRepeat = !!o.idempotencyKey || !sawUnknown;
    const delay = retryDelayMs(attempt, retryAfter);
    const inTime = !o.giveUpAt || Date.now() + delay <= o.giveUpAt;
    if (!retry || !mayRepeat || !inTime || attempt >= attempts - 1) {
      // Refused now, but an earlier try got no answer: still not certain.
      return { outcome: sawUnknown ? "unknown" : outcome, data, error, temporary: retry };
    }
    await o.sleep(delay);
  }
}

export interface RecipientResult {
  id: string;
  provider_id?: string;
  error?: string;
}

/**
 * Match a permissive batch answer to the people it was for: `errors` names the
 * refused ones by position, `data` lists the ids of the rest in order. If the
 * numbers do not add up the ids are left out (the webhook finds the person by
 * tag) instead of being given to the wrong people.
 */
export function matchBatchResults(recipientIds: readonly string[], response: unknown): RecipientResult[] {
  const body = (response ?? {}) as { data?: unknown; errors?: unknown };
  const errors = new Map<number, string>();
  if (Array.isArray(body.errors)) {
    for (const e of body.errors as { index?: unknown; message?: unknown }[]) {
      if (typeof e?.index === "number") errors.set(e.index, typeof e.message === "string" && e.message ? e.message : "Refused by the email provider");
    }
  }
  const ids = Array.isArray(body.data) ? (body.data as { id?: unknown }[]) : [];
  const complete = ids.length === recipientIds.length - errors.size;
  let next = 0;
  return recipientIds.map((id, i) => {
    const error = errors.get(i);
    if (error) return { id, error };
    const providerId = complete ? ids[next++]?.id : undefined;
    return typeof providerId === "string" ? { id, provider_id: providerId } : { id };
  });
}

/** Fewer people per request when the email is big: keeps requests around 8 MB. */
export function batchSizeFor(contentLength: number): number {
  return Math.max(1, Math.min(100, Math.floor(8_000_000 / (contentLength + 3_000))));
}
