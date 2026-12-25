import { describe, expect, it } from "vitest";
import { batchSizeFor, classifyResponse, matchBatchResults, postToResend } from "./resend";

type Reply = [status: number, body?: unknown, headers?: Record<string, string>] | Error;

/** Answers with the given replies in order and records what was asked. */
function provider(...replies: Reply[]) {
  const calls: RequestInit[] = [];
  const waits: number[] = [];
  return {
    calls,
    waits,
    options: {
      apiKey: "re_x",
      fetch: async (_url: string, init: RequestInit) => {
        calls.push(init);
        const reply = replies[calls.length - 1];
        if (!reply) throw new Error("one request too many");
        if (reply instanceof Error) throw reply;
        return new Response(JSON.stringify(reply[1] ?? {}), { status: reply[0], headers: reply[2] });
      },
      sleep: async (ms: number) => void waits.push(ms),
    },
  };
}

describe("classifyResponse", () => {
  it.each([
    [200, {}, "accepted", false],
    [409, { name: "invalid_idempotent_request" }, "duplicate", false],
    [409, { name: "concurrent_idempotent_requests" }, "unknown", true],
    [429, { name: "rate_limit_exceeded" }, "refused", true],
    [429, { name: "daily_quota_exceeded" }, "refused", false],
    [429, { name: "monthly_quota_exceeded" }, "refused", false],
    [422, { name: "validation_error" }, "refused", false],
    [401, { name: "missing_api_key" }, "refused", false],
    [500, null, "unknown", true],
    [503, null, "unknown", true],
  ])("%s %j -> %s, retry %s", (status, body, outcome, retry) => {
    expect(classifyResponse(status, body)).toEqual({ outcome, retry });
  });
});

describe("postToResend", () => {
  it("repeats an unanswered request with the same key and the same body", async () => {
    const p = provider(new Error("reset"), [502], [200, { id: "1" }]);
    const res = await postToResend("/emails", { a: 1 }, { ...p.options, idempotencyKey: "k" });
    expect(res).toEqual({ outcome: "accepted", data: { id: "1" } });
    expect(new Set(p.calls.map((c) => (c.headers as Record<string, string>)["Idempotency-Key"]))).toEqual(new Set(["k"]));
    expect(new Set(p.calls.map((c) => c.body)).size).toBe(1);
  });
  it("without a key never repeats a request that may have been delivered", async () => {
    const p = provider(new Error("reset"));
    expect((await postToResend("/emails", {}, p.options)).outcome).toBe("unknown");
    expect(p.calls).toHaveLength(1);
  });
  it("stays uncertain when an unanswered request is refused on the repeat", async () => {
    const p = provider([502], [429, { name: "daily_quota_exceeded", message: "Quota" }]);
    expect(await postToResend("/emails", {}, { ...p.options, idempotencyKey: "k" })).toMatchObject({ outcome: "unknown", error: expect.stringContaining("Quota") });
  });
  it("waits as long as the provider asks", async () => {
    const p = provider([429, { name: "rate_limit_exceeded" }, { "retry-after": "2" }], [200]);
    await postToResend("/emails", {}, p.options);
    expect(p.waits).toEqual([2000]);
  });
  it("gives up after four attempts, or when time is up", async () => {
    const down = provider([503], [503], [503], [503]);
    expect(await postToResend("/emails", {}, { ...down.options, idempotencyKey: "k" })).toMatchObject({ outcome: "unknown", temporary: true });
    const late = provider([503]);
    await postToResend("/emails", {}, { ...late.options, idempotencyKey: "k", giveUpAt: Date.now() });
    expect(late.calls).toHaveLength(1);
  });
  it("stops at once on a used-up quota or a wrong key", async () => {
    const p = provider([401, { name: "validation_error", message: "API key is invalid" }]);
    expect(await postToResend("/emails", {}, { ...p.options, idempotencyKey: "k" })).toMatchObject({ outcome: "refused", temporary: false });
  });
});

describe("matchBatchResults", () => {
  it("gives each accepted email its id, around the refused ones", () => {
    expect(matchBatchResults(["a", "b", "c"], { data: [{ id: "1" }, { id: "3" }], errors: [{ index: 1, message: "Bad" }] })).toEqual([
      { id: "a", provider_id: "1" },
      { id: "b", error: "Bad" },
      { id: "c", provider_id: "3" },
    ]);
  });
  it("assigns no ids when the numbers do not add up", () => {
    expect(matchBatchResults(["a", "b"], { data: [{ id: "1" }] })).toEqual([{ id: "a" }, { id: "b" }]);
    expect(matchBatchResults(["a"], null)).toEqual([{ id: "a" }]);
  });
});

describe("batchSizeFor", () => {
  it("uses full batches for normal emails and smaller ones for big ones", () => {
    expect(batchSizeFor(2_000)).toBe(100);
    expect(batchSizeFor(100_000)).toBe(77);
    expect(batchSizeFor(50_000_000)).toBe(1);
  });
});
