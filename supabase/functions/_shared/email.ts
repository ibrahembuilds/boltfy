// Pure helpers shared by the email edge functions.
//
// No imports and no Deno/Node APIs on purpose: the same file is executed by
// Deno inside Supabase and unit-tested by Vitest (see email.test.ts), so the
// logic that decides what ends up in a stranger's inbox is covered by tests
// even though the edge runtime itself is not.

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for safe use in HTML text nodes and quoted attributes. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

// Same rule as is_deliverable_email() in the database and src/lib/emailAddress.ts.
const EMAIL_RE =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$/i;

export function isValidEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && value.indexOf("@") <= 64 && EMAIL_RE.test(value);
}

const HTML_TAG_RE = /<\/?(?:p|div|br|h[1-6]|a|img|table|tr|td|ul|ol|li|span|strong|em|b|i|u|center|blockquote|hr|body|html)\b[^<>]*>/i;

/** Does the author's content already contain markup (vs. plain text)? */
export function looksLikeHtml(content: string): boolean {
  return HTML_TAG_RE.test(content);
}

/**
 * Plain text -> HTML. The campaign editor is a plain textarea, so authors
 * type paragraphs with newlines; without this they all collapse into one
 * line in the inbox. Text is escaped first, then bare URLs are linked.
 */
export function textToHtml(text: string): string {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .filter((p) => p.trim() !== "");

  return paragraphs
    .map((p) => {
      const linked = escapeHtml(p).replace(/https?:\/\/[^\s<]+/g, (url) => {
        // keep sentence punctuation out of the link
        const trailing = url.match(/[.,;:!?)]+$/)?.[0] ?? "";
        const clean = trailing ? url.slice(0, -trailing.length) : url;
        return `<a href="${clean}" style="color:#4f46e5;">${clean}</a>${trailing}`;
      });
      return `<p style="margin:0 0 16px;">${linked.replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

/** Author content (HTML or plain text) -> HTML body. */
export function contentToHtml(content: string): string {
  return looksLikeHtml(content) ? content : textToHtml(content);
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", zwnj: "", shy: "",
};

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

const HIDDEN = new Set(["head", "style", "script", "title", "template"]);
const PARAGRAPHS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "table", "ul", "ol", "blockquote", "center", "section", "header", "footer", "article"]);

/**
 * HTML -> the plain-text version that belongs in every email. The provider
 * does not make one, and an email without it looks like spam to some filters
 * and is unreadable where HTML is switched off. Reads the input once from
 * front to back, so no content can make it slow.
 */
export function htmlToText(html: string): string {
  let out = "";
  let hidden = "";
  let link: { url: string; start: number } | null = null;
  const closeLink = () => {
    if (!link) return;
    const label = out.slice(link.start).trim();
    if (link.url && label !== link.url && `mailto:${label}` !== link.url) out += label ? ` (${link.url})` : link.url;
    link = null;
  };

  for (let pos = 0; pos < html.length; ) {
    const open = html.indexOf("<", pos);
    const isTag = open >= 0 && /[a-z/!?]/i.test(html[open + 1] ?? "");
    const comment = isTag && html.startsWith("<!--", open);
    const end = isTag ? html.indexOf(comment ? "-->" : ">", open) : -1;
    if (!hidden) {
      const until = open < 0 ? html.length : isTag ? open : open + 1;
      out += decodeEntities(html.slice(pos, until).replace(/\s+/g, " "));
    }
    if (open < 0 || (isTag && end < 0)) break;
    if (!isTag) {
      pos = open + 1;
      continue;
    }
    pos = end + (comment ? 3 : 1);
    if (comment) continue;

    const tag = html.slice(open + 1, end);
    const name = /^\/?([a-z][a-z0-9]*)/i.exec(tag)?.[1].toLowerCase() ?? "";
    const closing = tag[0] === "/";
    if (hidden) {
      if (closing && name === hidden) hidden = "";
      continue;
    }
    if (HIDDEN.has(name)) hidden = closing || tag.endsWith("/") ? "" : name;
    else if (name === "a") {
      closeLink();
      const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
      const url = decodeEntities(href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
      if (!closing) link = { url: /^(https?:|mailto:|tel:|\{\{)/i.test(url) ? url : "", start: out.length };
    } else if (name === "img") out += decodeEntities(/\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)?.slice(1).find(Boolean) ?? "");
    else if (name === "br" || (name === "tr" && closing)) out += "\n";
    else if (name === "hr") out += "\n\n---\n\n";
    else if (name === "li" && !closing) out += "\n- ";
    else if (name === "td" || name === "th") out += " ";
    else if (PARAGRAPHS.has(name)) out += "\n\n";
  }
  closeLink();
  return tidyLines(out);
}

/** No spaces at the ends of lines, and never more than one empty line. */
function tidyLines(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/[ \t\u00a0]+/g, " ").trim();
    if (line || lines[lines.length - 1]) lines.push(line);
  }
  return lines.join("\n").trim();
}

/** Author content (HTML or plain text) -> plain text. */
export function contentToText(content: string): string {
  return looksLikeHtml(content) ? htmlToText(content) : content.replace(/\r\n?/g, "\n").trim();
}

interface MergeRecipient {
  name?: string | null;
  email: string;
}

function fillMergeTags(template: string, recipient: MergeRecipient, encode: (value: string) => string): string {
  const name = (recipient.name ?? "").trim();
  const first = name.split(/\s+/)[0] ?? "";
  return template.replace(/\{\{\s*(name|first_name|email)\s*\}\}/gi, (_m, key: string) => {
    switch (key.toLowerCase()) {
      case "name":
        return encode(name || "there");
      case "first_name":
        return encode(first || "there");
      default:
        return encode(recipient.email);
    }
  });
}

/**
 * Replace {{name}}, {{first_name}} and {{email}} with the recipient's
 * values. Values come from public form submissions, so they are escaped.
 */
export function applyMergeTags(html: string, recipient: MergeRecipient): string {
  return fillMergeTags(html, recipient, escapeHtml);
}

/** Merge tags in plain text: nothing is escaped. */
export function applyTextMergeTags(text: string, recipient: MergeRecipient): string {
  return fillMergeTags(text, recipient, String);
}

/** Subject lines are plain text and always a single line. */
export function toSubjectLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, 300);
}

/** Merge tags in a subject line: not HTML, so nothing is escaped. */
export function applySubjectMergeTags(subject: string, recipient: MergeRecipient): string {
  return toSubjectLine(applyTextMergeTags(subject, recipient));
}

/**
 * Display name for the From header: no quotes, angle brackets or line breaks
 * (header injection), and no "@" -- mail clients show the display name more
 * prominently than the address, so a name like "security@boltfy.com" would
 * make a mail from any account look like it came from that mailbox.
 */
export function sanitizeDisplayName(name: string | null | undefined): string {
  return (name ?? "")
    .replace(/[\r\n"<>,;:\\@]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

/** "Boltfy <noreply@boltfy.com>" or "noreply@boltfy.com" -> "noreply@boltfy.com" */
export function extractAddress(from: string): string {
  const m = from.match(/<([^<>]+)>/);
  return (m ? m[1] : from).trim();
}

/**
 * Build the From header. The mailbox always stays on the platform's verified
 * domain; the sender only chooses the display name. (Accepting a full
 * client-supplied `from` would let any account send as anyone on that domain.)
 */
export function buildFrom(displayName: string | null | undefined, platformFrom: string): string {
  const address = extractAddress(platformFrom);
  // Only reuse the platform's display name when it actually has one
  // ("Boltfy <a@b.c>"); a bare address must not become its own display name.
  const platformName = platformFrom.includes("<") ? platformFrom.replace(/<[^>]*>/, "") : "";
  const name = sanitizeDisplayName(displayName) || sanitizeDisplayName(platformName) || "Boltfy";
  return `${name} <${address}>`;
}

export function buildUnsubscribeUrl(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/+$/, "")}/unsubscribe?token=${encodeURIComponent(token)}`;
}

export interface CampaignHtmlOptions {
  bodyHtml: string;
  unsubscribeUrl: string;
  logoUrl: string;
  subject: string;
  senderName?: string | null;
  postalAddress?: string | null;
}

export function renderCampaignHtml(o: CampaignHtmlOptions): string {
  const sender = escapeHtml(o.senderName?.trim() || "us");
  const address = o.postalAddress?.trim()
    ? `<p style="margin:8px 0 0;">${escapeHtml(o.postalAddress.trim()).replace(/\r?\n/g, "<br>")}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(o.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
<div style="max-width:600px;margin:0 auto;padding:32px 16px;">
  <div style="background:#ffffff;border-radius:16px;padding:32px;line-height:1.7;font-size:16px;">
    <div style="text-align:center;margin-bottom:24px;"><img src="${escapeHtml(o.logoUrl)}" alt="" width="48" height="48" style="border-radius:12px;"></div>
    ${o.bodyHtml}
  </div>
  <div style="text-align:center;color:#64748b;font-size:12px;line-height:1.6;padding:20px 8px 0;">
    <p style="margin:0;">You're receiving this because you subscribed to updates from ${sender}.</p>
    ${address}
    <p style="margin:8px 0 0;"><a href="${escapeHtml(o.unsubscribeUrl)}" style="color:#4f46e5;">Unsubscribe</a> &middot; Sent with Boltfy</p>
  </div>
</div>
</body>
</html>`;
}

/** The plain-text version of the same email. */
export function renderCampaignText(o: Pick<CampaignHtmlOptions, "unsubscribeUrl" | "senderName" | "postalAddress"> & { bodyText: string }): string {
  const footer = [
    `You're receiving this because you subscribed to updates from ${o.senderName?.trim() || "us"}.`,
    o.postalAddress?.trim(),
    `Unsubscribe: ${o.unsubscribeUrl}`,
    "Sent with Boltfy",
  ];
  return `${o.bodyText}\n\n---\n${footer.filter(Boolean).join("\n")}\n`;
}

export interface NotificationRow {
  label: string;
  value: string;
}

/** Owner notification for a new form response. Everything visitor-supplied is escaped. */
export function renderFormNotificationHtml(o: { formName: string; rows: NotificationRow[]; dashboardUrl: string | null }): string {
  const rows = o.rows
    .map(
      (r) =>
        `<p style="margin:8px 0;"><strong>${escapeHtml(r.label)}:</strong> ${escapeHtml(r.value).replace(/\r?\n/g, "<br>")}</p>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>New response</title></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<div style="max-width:600px;margin:0 auto;padding:32px 16px;">
  <div style="background:#ffffff;border-radius:16px;padding:32px;">
    <h1 style="color:#1e293b;font-size:22px;margin:0 0 8px;">New response: ${escapeHtml(o.formName)}</h1>
    <p style="color:#475569;margin:0 0 16px;">Someone just submitted your form.</p>
    <div style="background:#f1f5f9;border-radius:8px;padding:16px;">${rows}</div>
    ${o.dashboardUrl ? `<p style="margin:24px 0 0;"><a href="${escapeHtml(o.dashboardUrl)}" style="color:#4f46e5;">View all responses</a></p>` : ""}
  </div>
</div>
</body></html>`;
}

/** Turn a stored submission (keyed by field id) into labelled rows in form order. */
export function submissionRows(
  fields: unknown,
  metadata: Record<string, unknown>,
): NotificationRow[] {
  const list = Array.isArray(fields) ? (fields as Array<{ id?: unknown; label?: unknown }>) : [];
  const rows: NotificationRow[] = [];
  for (const f of list) {
    if (typeof f?.id !== "string") continue;
    const raw = metadata[f.id];
    if (raw === undefined || raw === null || raw === "" || raw === false) continue;
    rows.push({
      label: typeof f.label === "string" && f.label ? f.label : f.id,
      value: raw === true ? "Yes" : String(raw),
    });
  }
  return rows;
}

/** "You asked to join, please confirm": double opt-in, and coming back after unsubscribing. */
export function renderConfirmationHtml(o: { senderName?: string | null; formName: string; confirmUrl: string; postalAddress?: string | null }): string {
  const sender = escapeHtml(o.senderName?.trim() || o.formName);
  const address = o.postalAddress?.trim()
    ? `<p style="margin:8px 0 0;">${escapeHtml(o.postalAddress.trim()).replace(/\r?\n/g, "<br>")}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Confirm your subscription</title></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
<div style="max-width:600px;margin:0 auto;padding:32px 16px;">
  <div style="background:#ffffff;border-radius:16px;padding:32px;line-height:1.6;font-size:16px;">
    <h1 style="font-size:22px;margin:0 0 12px;">Confirm your subscription</h1>
    <p style="margin:0 0 24px;">Somebody, hopefully you, asked for this address to receive emails from ${sender}. Please confirm that you want them.</p>
    <p style="margin:0 0 24px;"><a href="${escapeHtml(o.confirmUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:8px;">Confirm my subscription</a></p>
    <p style="margin:0;color:#475569;font-size:14px;">If this wasn't you, ignore this email and nothing will happen. The link works for 7 days.</p>
  </div>
  <div style="text-align:center;color:#64748b;font-size:12px;line-height:1.6;padding:20px 8px 0;">${address}<p style="margin:8px 0 0;">Sent with Boltfy</p></div>
</div>
</body></html>`;
}

/** Best human-readable message from an error answer: { error: { code, message } }. */
export function describeProviderError(body: unknown, status: number): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string" && error) return error;
  const { message, code, issues } = (error ?? {}) as { message?: unknown; code?: unknown; issues?: { message?: unknown }[] };
  if (Array.isArray(issues) && typeof issues[0]?.message === "string") return issues[0].message; // the request itself was wrong
  if (typeof message === "string" && message) return message;
  if (typeof code === "string" && code) return code;
  return `Email provider returned HTTP ${status}`;
}

/** Delay before retrying a rate-limited (429) / 5xx request. */
export function retryDelayMs(attempt: number, retryAfterHeader?: string | null): number {
  const seconds = Number(retryAfterHeader);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 10) * 1000;
  return Math.min(500 * 2 ** attempt, 8000);
}
