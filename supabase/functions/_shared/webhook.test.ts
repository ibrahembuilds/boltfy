import { describe, expect, it } from "vitest";
import { parseEmailEvent, verifyWebhook } from "./webhook";

// Signed with the official `svix` and `standardwebhooks` packages (both give
// this value), so the check is not only consistent with itself.
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const BODY = '{"type":"email.bounced","data":{"email_id":"é"}}';
const SENT_AT = 1766600000;
const SIGNATURE = "v1,FSyZUIyq5S5SBo9mPx7OD+67Cyv/bljSopR00hSleh4=";
const signed = (over: Record<string, string> = {}) =>
  new Headers({ "svix-id": "msg_test", "svix-timestamp": String(SENT_AT), "svix-signature": SIGNATURE, ...over });
const now = SENT_AT * 1000;

describe("verifyWebhook", () => {
  it("accepts a genuine signature, also among several", async () => {
    expect(await verifyWebhook(signed(), BODY, SECRET, now)).toBe(true);
    expect(await verifyWebhook(signed({ "svix-signature": `v1,AAAA v2,x v1,!! ${SIGNATURE}` }), BODY, SECRET, now)).toBe(true);
  });
  it.each([
    ["another body", signed(), BODY + " ", SECRET, now],
    ["another id", signed({ "svix-id": "msg_other" }), BODY, SECRET, now],
    ["another secret", signed(), BODY, "whsec_AAAA", now],
    ["an unusable secret", signed(), BODY, "not base64 !", now],
    ["a replay after 6 minutes", signed(), BODY, SECRET, now + 6 * 60_000],
    ["a time in the future", signed(), BODY, SECRET, now - 6 * 60_000],
    ["no timestamp", signed({ "svix-timestamp": "abc" }), BODY, SECRET, now],
    ["another version only", signed({ "svix-signature": SIGNATURE.replace("v1", "v2") }), BODY, SECRET, now],
  ] as const)("refuses %s", async (_what, headers, body, secret, at) => {
    expect(await verifyWebhook(headers, body, secret, at)).toBe(false);
  });
  it("refuses a request without the headers", async () => {
    expect(await verifyWebhook(new Headers(), BODY, SECRET, now)).toBe(false);
  });
});

describe("parseEmailEvent", () => {
  const id = "0b1f8e9a-5a40-4c5e-9d5c-0f6a3a1f2b3c";
  const event = (type: string, data = {}) => ({ type, created_at: "2026-12-25T10:00:00.000Z", data: { email_id: "e1", tags: { recipient: id }, ...data } });

  it("tells dead addresses from temporary trouble", () => {
    expect(parseEmailEvent(event("email.bounced", { bounce: { type: "Permanent", message: "No such user" } }))).toEqual({
      type: "bounced", providerId: "e1", recipientId: id, permanent: true, detail: "No such user", at: "2026-12-25T10:00:00.000Z",
    });
    expect(parseEmailEvent(event("email.bounced", { bounce: { type: "Transient", subType: "MailboxFull" } }))).toMatchObject({ permanent: false, detail: "MailboxFull" });
    expect(parseEmailEvent(event("email.bounced"))).toMatchObject({ type: "bounced", permanent: false });
    expect(parseEmailEvent(event("email.suppressed"))).toMatchObject({ type: "bounced", permanent: true });
  });
  it("ignores what it does not use, and garbage", () => {
    for (const x of [event("email.sent"), event("contact.created"), null, "x", {}, { type: "email.bounced" }, { type: "email.bounced", data: {} }]) {
      expect(parseEmailEvent(x)).toBeNull();
    }
  });
  it("only trusts a tag that is a recipient id", () => {
    expect(parseEmailEvent(event("email.delivered", { tags: { recipient: "x' or 1=1" } }))).toMatchObject({ recipientId: null });
  });
});
