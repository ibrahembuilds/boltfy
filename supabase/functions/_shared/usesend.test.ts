import { describe, expect, it } from "vitest";
import { batchSizeFor, classifyResponse, createSender, emailIdOf, matchBatchResults, type OutgoingEmail } from "./usesend";

type Reply = [status: number, body?: unknown, headers?: Record<string, string>] | Error;
const email: OutgoingEmail = { from: "a@x.test", to: "b@x.test", subject: "s", html: "h", text: "t" };
const error = (code: string, message = code) => ({ error: { code, message } });

/** Answers with the given replies in order and records what was asked. */
function provider(...replies: Reply[]) {
  const calls: (RequestInit & { url: string })[] = [];
  const waits: number[] = [];
  const make = (baseUrl?: string) =>
    createSender({
      apiKey: "us_x",
      baseUrl,
      fetch: async (url: string, init: RequestInit) => {
        calls.push({ ...init, url });
        const reply = replies[calls.length - 1];
        if (!reply) throw new Error("one request too many");
        if (reply instanceof Error) throw reply;
        const body = typeof reply[1] === "string" ? reply[1] : JSON.stringify(reply[1] ?? {});
        return new Response(body, { status: reply[0], headers: reply[2] });
      },
      sleep: async (ms: number) => void waits.push(ms),
    });
  return { calls, waits, make, sender: make() };
}

describe("classifyResponse", () => {
  it.each([
    [200, {}, "accepted", false],
    [409, error("NOT_UNIQUE", "Idempotency-Key already used with a different payload"), "duplicate", false],
    [409, error("NOT_UNIQUE", "Request with same Idempotency-Key is in progress. Retry later."), "unknown", true],
    [429, error("RATE_LIMITED"), "refused", true],
    [400, error("BAD_REQUEST"), "refused", false],
    [403, error("FORBIDDEN", "Invalid API token"), "refused", false],
    [500, error("INTERNAL_SERVER_ERROR"), "unknown", true],
    [503, null, "unknown", true],
  ])("%s %j -> %s, retry %s", (status, body, outcome, retry) => {
    expect(classifyResponse(status, body)).toEqual({ outcome, retry });
  });
});

describe("sending", () => {
  it("uses the hosted version, or a server of your own", async () => {
    const p = provider([200, { emailId: "1" }], [200, { data: [] }]);
    await p.sender.send(email, {});
    await p.make(" https://mail.example.test/ ").sendBatch([email], {});
    expect(p.calls.map((c) => c.url)).toEqual(["https://app.usesend.com/api/v1/emails", "https://mail.example.test/api/v1/emails/batch"]);
    expect((p.calls[0].headers as Record<string, string>).Authorization).toBe("Bearer us_x");
    expect(JSON.parse(p.calls[1].body as string)).toEqual([email]);
  });
  it("repeats an unanswered request with the same key and the same body", async () => {
    const p = provider(new Error("reset"), [502, "<html>Bad gateway</html>"], [200, { emailId: "1" }]);
    const res = await p.sender.send(email, { idempotencyKey: "k" });
    expect(res).toMatchObject({ outcome: "accepted", data: { emailId: "1" } });
    expect(new Set(p.calls.map((c) => (c.headers as Record<string, string>)["Idempotency-Key"]))).toEqual(new Set(["k"]));
    expect(new Set(p.calls.map((c) => c.body)).size).toBe(1);
  });
  it("without a key never repeats a request that may have been delivered", async () => {
    const p = provider(new Error("reset"));
    expect((await p.sender.send(email, {})).outcome).toBe("unknown");
    expect(p.calls).toHaveLength(1);
  });
  it("stays uncertain when an unanswered request is refused on the repeat", async () => {
    const p = provider([502], [400, error("BAD_REQUEST", "Domain is not verified")]);
    expect(await p.sender.send(email, { idempotencyKey: "k" })).toMatchObject({ outcome: "unknown", error: "Domain is not verified" });
  });
  it("waits as long as the provider asks", async () => {
    const p = provider([429, error("RATE_LIMITED"), { "retry-after": "2" }], [200, { emailId: "1" }]);
    await p.sender.send(email, {});
    expect(p.waits).toEqual([2000]);
  });
  it("gives up after four attempts, or when time is up", async () => {
    const down = provider([503], [503], [503], [503]);
    expect(await down.sender.send(email, { idempotencyKey: "k" })).toMatchObject({ outcome: "unknown", temporary: true });
    const late = provider([503]);
    await late.sender.send(email, { idempotencyKey: "k", giveUpAt: Date.now() });
    expect(late.calls).toHaveLength(1);
  });
  it("stops at once on a wrong key", async () => {
    const p = provider([403, error("FORBIDDEN", "Invalid API token")]);
    expect(await p.sender.send(email, { idempotencyKey: "k" })).toMatchObject({ outcome: "refused", temporary: false, error: "Invalid API token" });
  });
  it("does not take a web page for a success", async () => {
    const p = provider([200, "<!DOCTYPE html><title>Sign in</title>"]);
    expect(await p.sender.send(email, { idempotencyKey: "k" })).toMatchObject({ outcome: "unknown", error: expect.stringContaining("USESEND_BASE_URL") });
  });
});

describe("getReports", () => {
  it("tells what happened, oldest first", async () => {
    const p = provider([200, { id: "e1", emailEvents: [
      { status: "DELIVERED", createdAt: "2026-12-25T10:00:02.000Z", data: {} },
      { status: "SENT", createdAt: "2026-12-25T10:00:01.000Z" },
    ] }]);
    expect(await p.sender.getReports("e 1")).toMatchObject([{ type: "sent" }, { type: "delivered", at: "2026-12-25T10:00:02.000Z" }]);
    expect(p.calls[0]).toMatchObject({ method: "GET", url: "https://app.usesend.com/api/v1/emails/e%201", body: undefined });
  });
  it("tells waiting, unknown and not allowed apart", async () => {
    const p = provider([200, { id: "e1", emailEvents: [] }], [404, error("NOT_FOUND")], [403, error("FORBIDDEN")]);
    expect(await p.sender.getReports("e1")).toEqual([]);
    expect(await p.sender.getReports("e1")).toBeNull();
    expect(await p.sender.getReports("e1")).toBe("forbidden");
  });
});

describe("matchBatchResults", () => {
  it("gives each email its id", () => {
    expect(matchBatchResults(["a", "b"], { data: [{ emailId: "1" }, { emailId: "2" }] })).toEqual([{ id: "a", provider_id: "1" }, { id: "b", provider_id: "2" }]);
  });
  it("assigns no ids when the numbers do not add up", () => {
    expect(matchBatchResults(["a", "b"], { data: [{ emailId: "1" }] })).toEqual([{ id: "a" }, { id: "b" }]);
    expect(matchBatchResults(["a"], { data: [{}] })).toEqual([{ id: "a" }]);
    expect(matchBatchResults(["a"], null)).toEqual([{ id: "a" }]);
  });
  it("reads a single id", () => {
    expect([emailIdOf({ emailId: "1" }), emailIdOf({ emailId: "" }), emailIdOf(null)]).toEqual(["1", null, null]);
  });
});

describe("batchSizeFor", () => {
  it("uses full batches for normal emails and smaller ones for big ones", () => {
    expect(batchSizeFor(2_000)).toBe(100);
    expect(batchSizeFor(100_000)).toBe(77);
    expect(batchSizeFor(50_000_000)).toBe(1);
  });
});
