// Supabase Edge Function: send-email
//
// The Resend key lives here (`supabase secrets set RESEND_API_KEY=...`) and
// never reaches the browser. Every action is built so that the CALLER CANNOT
// CHOOSE WHO GETS MAIL OR WHO IT APPEARS TO COME FROM:
//
//  - "send-campaign"  (signed-in)  { campaignId }
//        Starts or continues a campaign. The audience is the caller's own
//        *active* subscribers, written down person by person in
//        campaign_recipients when the campaign starts. One call works for a
//        limited time and answers { status, delivered, remaining, ... };
//        while status is "sending", call again (or let the cron job do it).
//
//  - "test-campaign"  (signed-in)  { subject, content }
//        Sends a preview to the caller's own login address only.
//
//  - "form-notification"  (anonymous)  { submissionId }
//        After a form was submitted: emails the form owner, once, and, when
//        the form or the address requires it, asks the visitor to confirm
//        their subscription, once. All content is read from the stored rows,
//        never from the request, so the endpoint cannot be used to push
//        arbitrary text into an inbox.
//
//  - "process-queue"  (cron job)  header x-cron-secret
//        Sends scheduled campaigns that are due and finishes interrupted
//        ones. See "Scheduled campaigns" in the README.
//
// Secrets / env:
//   RESEND_API_KEY   required to actually send; without it the function runs
//                    in dry-run mode and says so ({ dryRun: true }).
//   EMAIL_FROM       optional, default "Boltfy <noreply@boltfy.com>" (must be
//                    on a domain verified in Resend).
//   APP_URL          public URL of the web app, used in links. Required for
//                    scheduled campaigns, confirmation emails and the link in
//                    notifications; signed-in actions can fall back to the
//                    caller's Origin header.
//   CRON_SECRET      required for "process-queue".
//   PUBLIC_FUNCTIONS_URL  optional, only when SUPABASE_URL is not the public
//                    address of the project (self-hosting, tests). Used for
//                    one-click unsubscribe links.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  applyMergeTags,
  applySubjectMergeTags,
  buildFrom,
  buildUnsubscribeUrl,
  contentToHtml,
  isValidEmail,
  renderCampaignHtml,
  renderConfirmationHtml,
  renderFormNotificationHtml,
  submissionRows,
  toSubjectLine,
} from "../_shared/email.ts";
import { corsHeaders, json, secretsMatch, sleep, UUID_RE } from "../_shared/http.ts";
import { batchSizeFor, matchBatchResults, type OutgoingEmail, postToResend } from "../_shared/resend.ts";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const PLATFORM_FROM = Deno.env.get("EMAIL_FROM") || "Boltfy <noreply@boltfy.com>";
const APP_URL = (Deno.env.get("APP_URL") || "").replace(/\/+$/, "");
const CRON_SECRET = Deno.env.get("CRON_SECRET");
const FUNCTIONS_URL = (Deno.env.get("PUBLIC_FUNCTIONS_URL") || `${SUPABASE_URL}/functions/v1`).replace(/\/+$/, "");

const BATCH_PAUSE_MS = 600; // stay under Resend's request rate limit
// One call must end well inside the edge runtime's limits (wall clock 150 s on
// the free plan, 2 s of CPU). Whatever is left is done by the next call.
const SLICE_MS = 90_000;
const SLICE_BYTES = 30_000_000;
const KEEP_TRYING_MS = 3 * 60 * 60 * 1000; // cron job: how long to ride out a provider outage
const MAX_SUBJECT = 200;
const MAX_CONTENT = 100_000;
const NOTIFY_WINDOW_MS = 10 * 60 * 1000; // a submission can only trigger a notification this soon after it was made
const NOTIFY_HOURLY_CAP = 20; // per form, so a flood of responses cannot flood the owner's inbox

type Admin = SupabaseClient;

// ---------------------------------------------------------------- helpers

/** Send one transactional email. */
async function sendOne(email: OutgoingEmail, idempotencyKey: string): Promise<{ success: boolean; dryRun?: boolean; error?: string }> {
  if (!RESEND_API_KEY) {
    console.log("[send-email] RESEND_API_KEY not set - dry run:", email.subject, "->", email.to.length, "recipient(s)");
    return { success: true, dryRun: true };
  }
  const res = await postToResend("/emails", email, { apiKey: RESEND_API_KEY, fetch, sleep, idempotencyKey });
  return res.outcome === "accepted" || res.outcome === "duplicate" ? { success: true } : { success: false, error: res.error };
}

async function rpc<T>(admin: Admin, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}

async function authenticate(req: Request, admin: Admin) {
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data, error } = await admin.auth.getUser(jwt);
  return error || !data?.user ? null : data.user;
}

/**
 * Base of the links in emails. Only for signed-in callers: the Origin header
 * is whatever the caller says it is, so an anonymous one must never decide
 * where a link in somebody else's inbox leads.
 */
function appUrlFor(req: Request): string {
  return APP_URL || (req.headers.get("origin") || "").replace(/\/+$/, "");
}

interface SenderSettings {
  sender_name?: string | null;
  reply_to_email?: string | null;
  postal_address?: string | null;
}

async function loadSettings(admin: Admin, userId: string): Promise<SenderSettings> {
  const { data } = await admin
    .from("user_settings")
    .select("sender_name, reply_to_email, postal_address")
    .eq("user_id", userId)
    .maybeSingle();
  return data ?? {};
}

/**
 * RFC 8058: the "Unsubscribe" button that Gmail and others show next to the
 * sender sends a POST to this address, without opening a page.
 */
function unsubscribeHeaders(base: string, token: string): Record<string, string> {
  if (!FUNCTIONS_URL.startsWith("https://")) return { "List-Unsubscribe": `<${buildUnsubscribeUrl(base, token)}>` };
  return {
    "List-Unsubscribe": `<${buildUnsubscribeUrl(FUNCTIONS_URL, token)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

// ---------------------------------------------------------------- campaigns

async function testCampaign(req: Request, admin: Admin, body: Record<string, unknown>) {
  const user = await authenticate(req, admin);
  if (!user || !user.email) return json({ error: "Unauthorized" }, 401);

  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const content = typeof body.content === "string" ? body.content : "";
  if (!subject || !content.trim()) return json({ error: "Subject and content are required." }, 400);
  if (subject.length > MAX_SUBJECT || content.length > MAX_CONTENT) return json({ error: "Subject or content is too long." }, 400);

  const base = appUrlFor(req);
  if (!base) return json({ error: "APP_URL is not configured." }, 500);

  const settings = await loadSettings(admin, user.id);
  const me = { name: settings.sender_name, email: user.email };
  const finalSubject = applySubjectMergeTags(subject, me);
  const html = renderCampaignHtml({
    bodyHtml: applyMergeTags(contentToHtml(content), me),
    unsubscribeUrl: `${base}/unsubscribe?token=preview`,
    logoUrl: `${base}/email-logo.png`,
    subject: finalSubject,
    senderName: settings.sender_name,
    postalAddress: settings.postal_address,
  });

  const result = await sendOne(
    {
      from: buildFrom(settings.sender_name, PLATFORM_FROM),
      to: [user.email],
      subject: `[Test] ${finalSubject}`,
      html,
      reply_to: settings.reply_to_email || user.email,
    },
    `test-${crypto.randomUUID()}`,
  );
  return json({ ...result, sentTo: user.email }, result.success ? 200 : 502);
}

interface Totals {
  status: "sending" | "sent" | "failed";
  error: string | null;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
}

interface ClaimedRecipient {
  recipient_id: string;
  batch_id: string;
  email: string;
  name: string | null;
  unsubscribe_token: string;
}

/**
 * Work on a campaign that is in the "sending" state until it is finished, time
 * is up, or something is wrong. Returns null when another worker has it.
 */
async function runCampaign(
  admin: Admin,
  campaignId: string,
  owner: { id: string; email?: string | null },
  base: string,
  deadline: number,
  background: boolean,
): Promise<Totals | null> {
  const gate = await rpc<"ok" | "busy" | "stopped">(admin, "begin_campaign_slice", { p_campaign_id: campaignId });
  if (gate === "busy") return null;

  const { data: campaign, error } = await admin
    .from("campaigns")
    .select("subject, content, last_error, sent_at")
    .eq("id", campaignId)
    .single();
  if (error) throw error;
  const settle = (stoppedBecause: string | null) =>
    rpc<Totals>(admin, "settle_campaign", { p_campaign_id: campaignId, p_error: stoppedBecause });
  if (gate === "stopped") return settle(campaign.last_error);

  try {
    const settings = await loadSettings(admin, owner.id);
    const from = buildFrom(settings.sender_name, PLATFORM_FROM);
    const replyTo = settings.reply_to_email || owner.email || undefined;
    const template = contentToHtml(String(campaign.content));
    const logoUrl = `${base}/email-logo.png`; // square crop of the mark; icon.png is 677x369 and was squashed to 48x48
    const limit = batchSizeFor(template.length);
    let bytes = 0;

    while (Date.now() < deadline && bytes < SLICE_BYTES) {
      const people = await rpc<ClaimedRecipient[]>(admin, "claim_campaign_batch", { p_campaign_id: campaignId, p_limit: limit });
      if (people.length === 0) break;

      const emails: OutgoingEmail[] = people.map((p) => {
        const subject = applySubjectMergeTags(String(campaign.subject), p);
        return {
          from,
          to: [p.email],
          subject,
          html: renderCampaignHtml({
            bodyHtml: applyMergeTags(template, p),
            unsubscribeUrl: buildUnsubscribeUrl(base, p.unsubscribe_token),
            logoUrl,
            subject,
            senderName: settings.sender_name,
            postalAddress: settings.postal_address,
          }),
          reply_to: replyTo,
          headers: unsubscribeHeaders(base, p.unsubscribe_token),
          tags: [{ name: "recipient", value: p.recipient_id }], // comes back in webhooks
        };
      });
      bytes += emails.reduce((n, e) => n + e.html.length, 0);

      const batchId = people[0].batch_id;
      const res = await postToResend("/emails/batch", emails, {
        apiKey: RESEND_API_KEY!,
        fetch,
        sleep,
        idempotencyKey: `campaign-${batchId}`,
        permissive: true, // one bad address must not block the other 99
        giveUpAt: deadline + 15_000,
      });
      await rpc(admin, "finish_campaign_batch", {
        p_batch_id: batchId,
        p_outcome: res.outcome,
        p_results: res.outcome === "accepted" ? matchBatchResults(people.map((p) => p.recipient_id), res.data) : [],
      });

      if (res.outcome === "refused" || res.outcome === "unknown") {
        const started = campaign.sent_at ? new Date(campaign.sent_at).getTime() : Date.now();
        const tryAgainLater = background && res.temporary === true && Date.now() - started < KEEP_TRYING_MS;
        return await settle(tryAgainLater ? null : (res.error ?? "The email provider did not accept the emails."));
      }
      await sleep(BATCH_PAUSE_MS);
    }
    return await settle(null);
  } catch (err) {
    console.error("[send-email] campaign", campaignId, err);
    // Nothing is lost: a batch whose outcome was not recorded is repeated
    // under the same idempotency key.
    return await settle(background ? null : "Something went wrong while sending. Continue to send the rest.");
  }
}

async function sendCampaign(req: Request, admin: Admin, body: Record<string, unknown>) {
  const user = await authenticate(req, admin);
  if (!user) return json({ error: "Unauthorized" }, 401);

  const campaignId = body.campaignId;
  if (typeof campaignId !== "string" || !UUID_RE.test(campaignId)) return json({ error: "Invalid campaignId." }, 400);

  const base = appUrlFor(req);
  if (!base) return json({ error: "APP_URL is not configured." }, 500);

  // Without a key nothing can be delivered: leave the campaign as it is and
  // say so, instead of recording a send that never happened.
  if (!RESEND_API_KEY) {
    const note = "Dry run: RESEND_API_KEY is not configured on the server, so nothing was delivered.";
    const { data, error } = await admin.from("campaigns").update({ last_error: note }).eq("id", campaignId).eq("user_id", user.id).select("status").maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: "Campaign not found." }, 404);
    return json({ success: false, dryRun: true, status: data.status, delivered: 0, failed: 0, remaining: 0, total: 0, error: note });
  }

  const queued = await rpc<{ ok?: boolean; error?: string; http?: number }>(admin, "queue_campaign", {
    p_campaign_id: campaignId,
    p_user_id: user.id,
  });
  if (!queued.ok) return json({ error: queued.error }, queued.http ?? 400);

  const totals = await runCampaign(admin, campaignId, user, base, Date.now() + SLICE_MS, false);
  if (!totals) return json({ success: true, status: "sending", busy: true, dryRun: false });
  return json({
    success: totals.sent > 0 || totals.status === "sending",
    status: totals.status,
    delivered: totals.sent,
    failed: totals.failed,
    skipped: totals.skipped,
    remaining: totals.remaining,
    total: totals.total,
    dryRun: false,
    timedOut: totals.status === "sending", // for browsers that still run the previous version
    error: totals.error,
  });
}

/** Called every minute by a cron job in the database. */
async function processQueue(req: Request, admin: Admin) {
  if (!CRON_SECRET) return json({ error: "CRON_SECRET is not configured." }, 503);
  if (!(await secretsMatch(req.headers.get("x-cron-secret"), CRON_SECRET))) return json({ error: "Unauthorized" }, 401);
  // Before due_campaigns(), which records the heartbeat: the app must not
  // offer scheduling on a server that cannot send.
  if (!RESEND_API_KEY) return json({ error: "RESEND_API_KEY is not configured." }, 503);
  if (!APP_URL) return json({ error: "APP_URL is not configured." }, 503);

  const due = await rpc<{ campaign_id: string; owner_id: string }[]>(admin, "due_campaigns", { p_limit: 20 });
  const deadline = Date.now() + SLICE_MS;
  const work = async () => {
    for (const { campaign_id, owner_id } of due) {
      if (Date.now() >= deadline) break;
      try {
        const queued = await rpc<{ ok?: boolean; error?: string; http?: number }>(admin, "queue_campaign", {
          p_campaign_id: campaign_id,
          p_user_id: owner_id,
          p_due_only: true,
        });
        if (queued.http === 410) continue; // cancelled in the meantime
        if (!queued.ok) {
          await rpc(admin, "settle_campaign", { p_campaign_id: campaign_id, p_error: queued.error });
          continue;
        }
        const { data } = await admin.auth.admin.getUserById(owner_id);
        await runCampaign(admin, campaign_id, { id: owner_id, email: data?.user?.email }, APP_URL, deadline, true);
      } catch (err) {
        console.error("[send-email] process-queue", campaign_id, err); // the others still get their turn
      }
    }
  };
  // Answer the database at once and keep working:
  // https://supabase.com/docs/guides/functions/background-tasks
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (runtime) runtime.waitUntil(work());
  else await work();
  return json({ success: true, due: due.length }, 202);
}

// ---------------------------------------------------------------- after a form submission

async function notifyOwner(admin: Admin, submissionId: string) {
  // Look the submission up first so the per-form cap can be checked...
  const { data: sub } = await admin
    .from("form_submissions")
    .select("id, form_id, metadata, notified_at, created_at")
    .eq("id", submissionId)
    .maybeSingle();

  if (!sub || sub.notified_at || !sub.form_id || Date.now() - new Date(sub.created_at).getTime() > NOTIFY_WINDOW_MS) {
    return { success: true, skipped: true };
  }

  const { data: form } = await admin.from("custom_forms").select("name, fields, settings").eq("id", sub.form_id).maybeSingle();
  const to = (form?.settings as { notification_email?: unknown } | null)?.notification_email;
  if (!form || !isValidEmail(to)) return { success: true, skipped: true };

  const { count } = await admin
    .from("form_submissions")
    .select("id", { count: "exact", head: true })
    .eq("form_id", sub.form_id)
    .gt("notified_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
  if ((count ?? 0) >= NOTIFY_HOURLY_CAP) return { success: true, skipped: true, reason: "rate_limited" };

  // ...then claim it atomically: at most one email per submission.
  const { data: claimed } = await admin
    .from("form_submissions")
    .update({ notified_at: new Date().toISOString() })
    .eq("id", submissionId)
    .is("notified_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) return { success: true, skipped: true };

  const html = renderFormNotificationHtml({
    formName: form.name,
    rows: submissionRows(form.fields, (sub.metadata ?? {}) as Record<string, unknown>),
    dashboardUrl: APP_URL ? `${APP_URL}/forms` : null,
  });

  const result = await sendOne(
    {
      from: buildFrom(null, PLATFORM_FROM),
      to: [to],
      subject: toSubjectLine(`New response: ${String(form.name).slice(0, 120)}`),
      html,
    },
    `notify-${submissionId}`,
  );
  if (!result.success) console.error("[send-email] form-notification failed:", result.error);
  return result;
}

/** Double opt-in, or somebody who had opted out and typed their address again. */
async function askToConfirm(admin: Admin, submissionId: string) {
  if (!APP_URL) return; // the link has to lead somewhere we control
  const [request] = await rpc<{ token: string; email: string; owner_id: string; form_name: string | null }[]>(admin, "claim_confirmation", {
    p_submission_id: submissionId,
  });
  if (!request) return;

  const settings = await loadSettings(admin, request.owner_id);
  const formName = request.form_name || "this list";
  const result = await sendOne(
    {
      from: buildFrom(settings.sender_name, PLATFORM_FROM),
      to: [request.email],
      subject: "Please confirm your subscription",
      html: renderConfirmationHtml({
        senderName: settings.sender_name,
        formName,
        confirmUrl: `${APP_URL}/confirm?token=${request.token}`,
        postalAddress: settings.postal_address,
      }),
      reply_to: settings.reply_to_email || undefined,
    },
    `confirm-${request.token}`,
  );
  if (!result.success) console.error("[send-email] confirmation failed:", result.error);
}

async function formNotification(admin: Admin, body: Record<string, unknown>) {
  const submissionId = body.submissionId;
  if (typeof submissionId !== "string" || !UUID_RE.test(submissionId)) return json({ error: "Invalid submissionId." }, 400);

  // The answer is about the owner's notification only: whether the visitor
  // was asked to confirm would tell a stranger that the address had opted out.
  const [notification] = await Promise.all([
    notifyOwner(admin, submissionId),
    askToConfirm(admin, submissionId).catch((err) => console.error("[send-email] confirmation", err)),
  ]);
  return json(notification, notification.success ? 200 : 502);
}


// ---------------------------------------------------------------- entry

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Server misconfigured" }, 500);
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }

  try {
    switch (body?.action) {
      case "send-campaign":
        return await sendCampaign(req, admin, body);
      case "test-campaign":
        return await testCampaign(req, admin, body);
      case "form-notification":
        return await formNotification(admin, body);
      case "process-queue":
        return await processQueue(req, admin);
      default:
        return json({ error: "Invalid action" }, 400);
    }
  } catch (err) {
    console.error("[send-email]", body?.action, err);
    return json({ error: "Something went wrong on the server. Please try again." }, 500);
  }
});
