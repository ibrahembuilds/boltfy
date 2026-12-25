// Resend webhooks: signature check and what an event means. No imports (see
// email.ts); uses only Web Crypto, which Deno and Node both have.
//
// Resend signs with Svix: HMAC-SHA256 over "<id>.<timestamp>.<raw body>", with
// the base64 part of the "whsec_..." secret as the key.

const TOLERANCE_SECONDS = 5 * 60;

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function verifyWebhook(
  headers: { get(name: string): string | null },
  rawBody: string,
  secret: string,
  now: number = Date.now(),
): Promise<boolean> {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false; // replayed

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      base64ToBytes(secret.trim().replace(/^whsec_/, "")),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signed = new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`);
    // A list while a secret is being rotated: "v1,<base64> v1,<base64>".
    for (const entry of signatures.split(" ")) {
      const [version, signature] = entry.split(",");
      if (version !== "v1" || !signature) continue;
      try {
        if (await crypto.subtle.verify("HMAC", key, base64ToBytes(signature), signed)) return true;
      } catch {
        /* not base64: try the next one */
      }
    }
  } catch {
    /* unusable secret */
  }
  return false;
}

export interface EmailEvent {
  type: "delivered" | "opened" | "clicked" | "bounced" | "complained" | "failed";
  providerId: string;
  recipientId: string | null;
  /** The address is dead: never mail it again. */
  permanent: boolean;
  detail: string | null;
  at: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The part of a webhook that matters here, or null for events we do not use. */
export function parseEmailEvent(payload: unknown): EmailEvent | null {
  const event = payload as { type?: unknown; created_at?: unknown; data?: Record<string, unknown> } | null;
  const data = event?.data;
  if (typeof event?.type !== "string" || !data || typeof data.email_id !== "string" || !data.email_id) return null;

  const tag = (data.tags as Record<string, unknown> | undefined)?.recipient;
  const at = typeof event.created_at === "string" && !Number.isNaN(Date.parse(event.created_at)) ? event.created_at : null;
  const base = {
    providerId: data.email_id,
    recipientId: typeof tag === "string" && UUID_RE.test(tag) ? tag : null,
    permanent: false,
    detail: null as string | null,
    at,
  };
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);

  switch (event.type) {
    case "email.delivered":
      return { ...base, type: "delivered" };
    case "email.opened":
      return { ...base, type: "opened" };
    case "email.clicked":
      return { ...base, type: "clicked" };
    case "email.complained":
      return { ...base, type: "complained" };
    case "email.bounced": {
      const bounce = (data.bounce ?? {}) as { type?: unknown; subType?: unknown; message?: unknown };
      return {
        ...base,
        type: "bounced",
        permanent: String(bounce.type ?? "").toLowerCase() === "permanent",
        detail: text(bounce.message) ?? text(bounce.subType),
      };
    }
    case "email.suppressed":
      // Resend did not even try: this address bounced or complained before.
      return { ...base, type: "bounced", permanent: true, detail: text((data.suppressed as { message?: unknown } | undefined)?.message) };
    case "email.failed":
      return { ...base, type: "failed", detail: text((data.failed as { reason?: unknown } | undefined)?.reason) };
    default:
      return null;
  }
}
