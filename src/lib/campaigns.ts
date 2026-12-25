import { SendError, type CampaignSendResult } from "@/lib/email";

export interface SendProgress {
  done: number;
  total: number;
}

interface Options {
  onProgress?: (progress: SendProgress) => void;
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_MS = 5_000;
const IDLE_MS = 10_000;
const MAX_ERRORS = 4;
const MAX_IDLE = 40; // about 7 minutes: longer than the server keeps a crashed call's work reserved

/**
 * Call the server until the campaign is finished or stopped. Each call works
 * for a limited time and nobody is ever mailed twice, so repeating a call
 * whose answer was lost is safe.
 */
export async function sendUntilDone(send: () => Promise<CampaignSendResult>, options: Options = {}): Promise<CampaignSendResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let errors = 0;
  let idle = 0;
  let calls = 0;
  let lastDone = -1;

  for (;;) {
    let result: CampaignSendResult;
    calls++;
    try {
      result = await send();
      errors = 0;
    } catch (error) {
      const status = error instanceof SendError ? error.status : undefined;
      // "Already sent", after a call whose answer got lost: that call finished it.
      if (status === 409 && calls > 1) return { success: true, status: "sent" };
      const refused = status !== undefined && status < 500;
      if (refused || ++errors >= MAX_ERRORS) throw error;
      await sleep(RETRY_MS);
      continue;
    }

    if (result.dryRun || result.status !== "sending") return result;

    const total = result.total ?? 0;
    const done = total - (result.remaining ?? total);
    if (!result.busy && total > 0) options.onProgress?.({ done, total });
    if (result.busy || done === lastDone) {
      if (++idle >= MAX_IDLE) return result;
      await sleep(IDLE_MS);
    } else {
      idle = 0;
    }
    lastDone = done;
  }
}
