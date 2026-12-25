import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { sendUntilDone } from "./campaigns";
import { SendError, type CampaignSendResult } from "./email";

const sending = (remaining: number): CampaignSendResult => ({ success: true, status: "sending", total: 100, remaining });
const sent: CampaignSendResult = { success: true, status: "sent", total: 100, remaining: 0, delivered: 100 };

/** Plays the given answers in order. */
function server(...answers: (CampaignSendResult | Error)[]) {
  const send = vi.fn(async () => {
    const next = answers.shift();
    if (!next) throw new Error("one call too many");
    if (next instanceof Error) throw next;
    return next;
  });
  return { send, sleep: vi.fn(async () => {}) };
}

describe("sendUntilDone", () => {
  it("keeps calling while there is work, and reports progress", async () => {
    const s = server(sending(60), sending(20), sent);
    const onProgress = vi.fn();
    expect(await sendUntilDone(s.send, { sleep: s.sleep, onProgress })).toBe(sent);
    expect(onProgress.mock.calls).toEqual([[{ done: 40, total: 100 }], [{ done: 80, total: 100 }]]);
    expect(s.sleep).not.toHaveBeenCalled();
  });
  it("tries again after a lost connection or a server error", async () => {
    const s = server(new SendError("Failed to fetch"), new SendError("x", 504), sent);
    expect(await sendUntilDone(s.send, s)).toBe(sent);
  });
  it("understands that the lost call had finished the job", async () => {
    const s = server(new SendError("Failed to fetch"), new SendError("This campaign has already been sent.", 409));
    expect(await sendUntilDone(s.send, s)).toEqual({ success: true, status: "sent" });
  });
  it("reports a refusal at once", async () => {
    const s = server(new SendError("You have no active subscribers.", 400));
    await expect(sendUntilDone(s.send, s)).rejects.toThrow("no active subscribers");
    const twice = server(new SendError("already sent", 409));
    await expect(sendUntilDone(twice.send, twice)).rejects.toThrow("already sent");
  });
  it("gives up when the server stays down", async () => {
    const s = server(...Array.from({ length: 9 }, () => new SendError("down", 503)));
    await expect(sendUntilDone(s.send, s)).rejects.toThrow("down");
    expect(s.send).toHaveBeenCalledTimes(4);
  });
  it("waits while another tab or the cron job is sending", async () => {
    const s = server({ success: true, status: "sending", busy: true }, sending(50), sent);
    expect(await sendUntilDone(s.send, s)).toBe(sent);
    expect(s.sleep).toHaveBeenCalledTimes(1);
  });
  it("does not ask forever when nothing moves", async () => {
    const send = vi.fn(async () => sending(10));
    expect(await sendUntilDone(send, { sleep: async () => {} })).toMatchObject({ status: "sending" });
    expect(send.mock.calls.length).toBeLessThan(50);
  });
  it("stops with the server's reason, and on a dry run", async () => {
    const stopped: CampaignSendResult = { success: true, status: "failed", error: "Quota", remaining: 5 };
    expect(await sendUntilDone(server(stopped).send)).toBe(stopped);
    const dry: CampaignSendResult = { success: false, dryRun: true, status: "draft" };
    expect(await sendUntilDone(server(dry).send)).toBe(dry);
  });
});
