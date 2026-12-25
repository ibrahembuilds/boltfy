/**
 * Client for the `send-email` Supabase Edge Function.
 *
 * The browser never sees the useSend key, never chooses recipients and never
 * supplies HTML for delivery to other people: campaigns are sent by id (the
 * server loads the campaign and the sender's own active subscribers), and
 * form notifications are sent by submission id (the server loads the stored
 * submission). See supabase/functions/send-email/index.ts.
 */
import { supabase } from "@/integrations/supabase/client";

export interface SendResult {
    success: boolean;
    /** True when the server has no email provider key: nothing was really delivered. */
    dryRun?: boolean;
    error?: string;
}

export interface TestSendResult extends SendResult {
    sentTo?: string;
    /** Accepted, but not handed to the mail network yet when the server stopped looking. */
    waiting?: boolean;
}

export interface CampaignSendResult extends SendResult {
    /** "sending": not finished, call again. */
    status?: "sending" | "sent" | "failed" | "draft" | "scheduled";
    /** Another call is working on this campaign right now. */
    busy?: boolean;
    /** Accepted by the email provider so far. */
    delivered?: number;
    failed?: number;
    /** Left the list after the campaign started. */
    skipped?: number;
    remaining?: number;
    total?: number;
}

/** `status` is undefined when there was no answer at all. */
export class SendError extends Error {
    constructor(message: string, readonly status?: number) {
        super(message);
        this.name = "SendError";
    }
}

/** supabase-js hides the response body of non-2xx replies; dig the server's message out. */
async function toSendError(error: unknown): Promise<SendError> {
    const fallback = error instanceof Error ? error.message : "Request failed";
    const context = (error as { context?: unknown } | null)?.context;
    if (context instanceof Response) {
        try {
            const body = await context.clone().json();
            if (body && typeof body.error === "string") return new SendError(body.error, context.status);
        } catch {
            /* not JSON */
        }
        return new SendError(fallback, context.status);
    }
    return new SendError(fallback);
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
    const { data, error } = await supabase.functions.invoke("send-email", { body });
    if (error) throw await toSendError(error);
    return data as T;
}

export const emailService = {
    /**
     * Start or continue a saved campaign. One call works for a limited time;
     * see sendUntilDone() in campaigns.ts.
     */
    sendCampaign(campaignId: string): Promise<CampaignSendResult> {
        return invoke<CampaignSendResult>({ action: "send-campaign", campaignId });
    },

    /** Send a preview to the signed-in user's own login address. */
    sendTestCampaign(subject: string, content: string): Promise<TestSendResult> {
        return invoke({ action: "test-campaign", subject, content });
    },

    /**
     * After a submission: notifies the form owner and, where needed, asks the
     * visitor to confirm their subscription (each at most once).
     */
    sendFormNotification(submissionId: string): Promise<SendResult & { skipped?: boolean }> {
        return invoke({ action: "form-notification", submissionId });
    },
};
