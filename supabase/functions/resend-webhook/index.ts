// Supabase Edge Function: resend-webhook
//
// Resend reports here what happened to each email. Dead addresses and people
// who marked a campaign as spam are taken off the list for good, which is what
// keeps the sending domain out of spam folders.
//
// Set up: README, "Bounces, complaints and statistics".
//   RESEND_WEBHOOK_SECRET   "whsec_...", shown by Resend for the webhook
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { json } from "../_shared/http.ts";
import { parseEmailEvent, verifyWebhook } from "../_shared/webhook.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const SECRET = Deno.env.get("RESEND_WEBHOOK_SECRET");

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SECRET) return json({ error: "Server misconfigured" }, 500);

  const raw = await req.text(); // the signature covers the exact bytes
  if (!(await verifyWebhook(req.headers, raw, SECRET))) return json({ error: "Invalid signature" }, 401);

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "Bad request" }, 400);
  }
  const event = parseEmailEvent(payload);
  if (!event) return json({ ignored: true });

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await admin.rpc("record_email_event", {
    p_type: event.type,
    p_provider_id: event.providerId,
    p_recipient_id: event.recipientId,
    p_permanent: event.permanent,
    p_detail: event.detail,
    ...(event.at ? { p_at: event.at } : {}),
  });
  if (error) {
    console.error("[resend-webhook]", event.type, error.message);
    return json({ error: "Could not record the event" }, 500); // Resend delivers it again
  }
  return json({ recorded: data === true });
});
