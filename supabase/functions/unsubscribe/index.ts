// Supabase Edge Function: unsubscribe
//
// The address in the List-Unsubscribe header of every campaign (RFC 8058).
// Mail providers POST to it when somebody presses the "Unsubscribe" button
// next to the sender; nobody sees the answer. Opened in a browser (GET) it
// only leads to the page with the button: link scanners open every link in an
// email, and that alone must not unsubscribe anybody.
//
//   APP_URL   public URL of the web app
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { UUID_RE } from "../_shared/http.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const APP_URL = (Deno.env.get("APP_URL") || "").replace(/\/+$/, "");

Deno.serve(async (req: Request) => {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!UUID_RE.test(token)) return new Response("Invalid unsubscribe link.", { status: 400 });

  if (req.method === "GET" || req.method === "HEAD") {
    if (!APP_URL) return new Response("APP_URL is not configured.", { status: 500 });
    return new Response(null, { status: 303, headers: { Location: `${APP_URL}/unsubscribe?token=${token}` } });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return new Response("Server misconfigured", { status: 500 });

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { error } = await admin.rpc("unsubscribe_by_token", { p_token: token });
  if (error) {
    // An error status makes the provider try again. Never swallow this one.
    console.error("[unsubscribe]", error.message);
    return new Response("Could not unsubscribe. Please try again.", { status: 500 });
  }
  return new Response("Unsubscribed.", { status: 200 });
});
