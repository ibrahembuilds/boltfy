// What useSend reports about an email: the webhook's signature, and the
// meaning of its events. No imports (see email.ts); uses only Web Crypto,
// which Deno and Node both have.
//
// Reference: https://docs.usesend.com/guides/webhooks

const TOLERANCE_MS = 5 * 60 * 1000;
const SIGNATURE_RE = /^v1=([0-9a-f]{64})$/i;

/**
 * useSend signs "<timestamp>.<raw body>" with HMAC-SHA256. `secrets` is one
 * secret, or several separated by commas: every webhook has its own.
 */
export async function verifyWebhook(
  headers: { get(name: string): string | null },
  rawBody: string,
  secrets: string,
  now: number = Date.now(),
): Promise<boolean> {
  const timestamp = headers.get("x-usesend-timestamp") ?? "";
  const hex = SIGNATURE_RE.exec(headers.get("x-usesend-signature") ?? "")?.[1];
  if (!hex || !/^\d{1,15}$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_MS) return false; // replayed

  const signature = Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const secret of secrets.split(",").map((part) => part.trim()).filter(Boolean)) {
    const key = await crypto.subtle.importKey("raw", encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (await crypto.subtle.verify("HMAC", key, signature, encode(`${timestamp}.${rawBody}`))) return true;
  }
  return false;
}

/** One thing that happened to an email, in our words (record_email_event in the database). */
export interface EmailReport {
  type: "sent" | "delivered" | "opened" | "clicked" | "bounced" | "complained" | "failed";
  /** The address is dead: never mail it again. */
  permanent: boolean;
  detail: string | null;
  at: string | null;
  /**
   * The email was certainly not sent, for a reason that has nothing to do with
   * the person it was for: the account may not send now. The next ones will
   * fail as well, and all of them can be sent later.
   */
  blocked?: boolean;
}

export interface EmailEvent extends EmailReport {
  providerId: string;
  /** The address the email went to. */
  email: string | null;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const isoDate = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);

// LimitReason in useSend: apps/web/src/lib/constants/plans.ts
const LIMITS: Record<string, string> = {
  EMAIL_DAILY_LIMIT_REACHED: "The email service has reached its sending limit for today.",
  EMAIL_FREE_PLAN_MONTHLY_LIMIT_REACHED: "The email service has reached its sending limit for this month.",
  EMAIL_PLAN_REQUIRED: "The email service needs a paid plan before it can send to anybody but its own team.",
  EMAIL_SENDING_PAUSED: "The email service has paused sending, because too many emails bounced or were reported as spam.",
  EMAIL_BLOCKED: "The email service has blocked this account.",
};
// What Amazon SES answers when the account, not the recipient, is the problem.
// Anything else could have been sent after all (a timeout, for example), so it
// must not be repeated.
const SES_ACCOUNT_RE =
  /^(AccountSuspended|SendingPaused|LimitExceeded|TooManyRequests|Throttling|MailFromDomainNotVerified)|address is not verified|sending rate exceeded|quota exceeded/i;

/** Why useSend dropped an email it had accepted. */
function failure(data: unknown): Pick<EmailReport, "type" | "permanent" | "detail" | "blocked"> {
  const d = (data ?? {}) as { error?: unknown; reason?: unknown };
  const reason = text(d.reason);
  const error = text(d.error);
  if (reason?.startsWith("EMAIL_")) return { type: "failed", permanent: false, detail: LIMITS[reason] ?? error, blocked: true };
  if (error && SES_ACCOUNT_RE.test(error)) return { type: "failed", permanent: false, detail: error, blocked: true };
  return { type: "failed", permanent: false, detail: error ?? reason };
}

interface Bounce {
  type?: unknown; // webhook
  subType?: unknown;
  message?: unknown;
  bounceType?: unknown; // API: the event as Amazon SES sent it
  bounceSubType?: unknown;
  bouncedRecipients?: { diagnosticCode?: unknown }[];
}

/**
 * `status` as in useSend's API ("BOUNCED"), `data` what came with it: the
 * reduced form of the webhook or the raw one of the API. null: nothing to
 * record, such as an email that is still waiting.
 */
export function reportFromStatus(status: string, data: unknown, at: unknown): EmailReport | null {
  const base = { permanent: false, detail: null as string | null, at: isoDate(at) };
  switch (status) {
    case "SENT":
    case "DELIVERY_DELAYED": // on its way: the receiving server asked to wait
      return { ...base, type: "sent" };
    case "DELIVERED":
      return { ...base, type: "delivered" };
    case "OPENED":
      return { ...base, type: "opened" };
    case "CLICKED":
      return { ...base, type: "clicked" };
    case "COMPLAINED":
      return { ...base, type: "complained" };
    case "BOUNCED": {
      const b = (data ?? {}) as Bounce;
      return {
        ...base,
        type: "bounced",
        permanent: String(b.type ?? b.bounceType ?? "").toLowerCase() === "permanent",
        detail: text(b.message) ?? text(b.bouncedRecipients?.[0]?.diagnosticCode) ?? text(b.subType) ?? text(b.bounceSubType),
      };
    }
    case "SUPPRESSED":
      return { ...base, type: "failed", permanent: true, detail: "Not sent: an earlier email to this address bounced or was reported as spam." };
    case "FAILED":
      return { ...base, ...failure(data) };
    case "REJECTED":
    case "RENDERING_FAILURE":
    case "CANCELLED": {
      const d = (data ?? {}) as { reason?: unknown; errorMessage?: unknown };
      return { ...base, type: "failed", detail: text(d.reason) ?? text(d.errorMessage) ?? `The email service reported: ${status.toLowerCase().replace("_", " ")}` };
    }
    default:
      return null;
  }
}

/** The part of a webhook that matters here, or null for events we do not use. */
export function parseEmailEvent(payload: unknown): EmailEvent | null {
  const event = payload as { type?: unknown; createdAt?: unknown; data?: Record<string, unknown> } | null;
  const data = event?.data;
  if (typeof event?.type !== "string" || !event.type.startsWith("email.") || !data || typeof data.id !== "string" || !data.id) return null;

  const status = event.type.slice("email.".length).toUpperCase();
  const details = { BOUNCED: data.bounce, FAILED: data.failed }[status] ?? data.metadata;
  // The time of the event itself; data.occurredAt is when the email was sent.
  const report = reportFromStatus(status, details, event.createdAt);
  if (!report) return null;
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  return { ...report, providerId: data.id, email: text(to) };
}
