import { describe, expect, it } from "vitest";
import { parseEmailEvent, reportFromStatus, verifyWebhook } from "./webhook";

// Accepted by useSend's own SDK (Webhooks.verify in usesend-js), so the check
// is not only consistent with itself.
const SECRET = "whsec_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BODY = '{"type":"email.bounced","data":{"id":"é"}}';
const SENT_AT = 1766600000000;
const SIGNATURE = "v1=7b4d8ea2dc5ac695a3d3083e3745c84c311ae8a1e81864f040f6cefd4ad4cedd";
const signed = (over: Record<string, string> = {}) =>
  new Headers({ "X-UseSend-Timestamp": String(SENT_AT), "X-UseSend-Signature": SIGNATURE, ...over });
const now = SENT_AT + 1000;

describe("verifyWebhook", () => {
  it("accepts a genuine signature, also with the secrets of several webhooks", async () => {
    expect(await verifyWebhook(signed(), BODY, SECRET, now)).toBe(true);
    expect(await verifyWebhook(signed(), BODY, `whsec_other, ${SECRET} ,`, now)).toBe(true);
  });
  it.each([
    ["another body", signed(), BODY + " ", SECRET, now],
    ["another time", signed({ "X-UseSend-Timestamp": String(SENT_AT + 1) }), BODY, SECRET, now],
    ["another secret", signed(), BODY, "whsec_AAAA", now],
    ["no secret at all", signed(), BODY, " , ", now],
    ["a replay after 6 minutes", signed(), BODY, SECRET, now + 6 * 60_000],
    ["a time in the future", signed(), BODY, SECRET, now - 6 * 60_000],
    ["no timestamp", signed({ "X-UseSend-Timestamp": "abc" }), BODY, SECRET, now],
    ["another version", signed({ "X-UseSend-Signature": SIGNATURE.replace("v1", "v2") }), BODY, SECRET, now],
    ["half a signature", signed({ "X-UseSend-Signature": SIGNATURE.slice(0, 35) }), BODY, SECRET, now],
  ] as const)("refuses %s", async (_what, headers, body, secret, at) => {
    expect(await verifyWebhook(headers, body, secret, at)).toBe(false);
  });
  it("refuses a request without the headers", async () => {
    expect(await verifyWebhook(new Headers(), BODY, SECRET, now)).toBe(false);
  });
});

describe("parseEmailEvent", () => {
  const event = (type: string, data = {}) => ({ type, createdAt: "2026-12-25T10:00:00.000Z", data: { id: "e1", to: ["p@x.test"], occurredAt: "2026-12-25T09:00:00.000Z", ...data } });

  it("tells dead addresses from temporary trouble", () => {
    expect(parseEmailEvent(event("email.bounced", { bounce: { type: "Permanent", subType: "General", message: "No such user" } }))).toEqual({
      type: "bounced", providerId: "e1", email: "p@x.test", permanent: true, detail: "No such user", at: "2026-12-25T10:00:00.000Z",
    });
    expect(parseEmailEvent(event("email.bounced", { bounce: { type: "Transient", subType: "MailboxFull" } }))).toMatchObject({ permanent: false, detail: "MailboxFull" });
    expect(parseEmailEvent(event("email.bounced"))).toMatchObject({ type: "bounced", permanent: false });
    expect(parseEmailEvent(event("email.suppressed"))).toMatchObject({ type: "failed", permanent: true });
    expect(parseEmailEvent(event("email.rejected", { metadata: { reason: "Bad content" } }))).toMatchObject({ type: "failed", permanent: false, detail: "Bad content" });
  });
  it("ignores what it does not use, and garbage", () => {
    for (const x of [event("email.queued"), event("contact.created"), event("webhook.test"), null, "x", {}, { type: "email.bounced" }, { type: "email.bounced", data: {} }]) {
      expect(parseEmailEvent(x)).toBeNull();
    }
  });
});

describe("reportFromStatus", () => {
  it("reads the raw Amazon SES bounce that the API returns", () => {
    expect(reportFromStatus("BOUNCED", { bounceType: "Permanent", bounceSubType: "NoEmail", bouncedRecipients: [{ diagnosticCode: "550 unknown" }] }, null)).toMatchObject({ permanent: true, detail: "550 unknown" });
  });
  it("knows when the account, not the person, was the reason", () => {
    const failed = (error: string, reason?: string) => reportFromStatus("FAILED", { error, reason }, null);
    expect(failed("Email sending limit reached", "EMAIL_DAILY_LIMIT_REACHED")).toMatchObject({ blocked: true, permanent: false, detail: expect.stringContaining("limit for today") });
    expect(failed("Email sending limit reached", "EMAIL_SOMETHING_NEW")).toMatchObject({ blocked: true, detail: "Email sending limit reached" });
    for (const error of [
      "MessageRejected: Email address is not verified. The following identities failed the check in region US-EAST-1: a@x.test",
      "AccountSuspendedException: x",
      "TooManyRequestsException: Maximum sending rate exceeded.",
      "LimitExceededException: Daily message quota exceeded.",
    ]) expect(failed(error)).toMatchObject({ type: "failed", blocked: true, detail: error });
  });
  it("never repeats an email that may have gone out", () => {
    for (const error of ["TimeoutError: socket hang up", "Error: read ECONNRESET", "BadRequestException: Illegal address"]) {
      expect(reportFromStatus("FAILED", { error }, null)?.blocked).toBeUndefined();
    }
  });
});
