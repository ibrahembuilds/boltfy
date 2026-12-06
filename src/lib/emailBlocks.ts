/**
 * Email template blocks -> email-safe HTML.
 *
 * Templates are stored as a JSON array of blocks (email_templates.content).
 * A campaign stores plain text or HTML (campaigns.content), which the
 * send-email function wraps in the standard layout (logo, footer,
 * unsubscribe link). This module is the bridge: it turns blocks into a body
 * fragment with inline styles only (mail clients strip <style> and classes).
 *
 * Everything that came from the editor is treated as untrusted: text is
 * escaped, links and image sources are limited to http(s)/mailto, colours to
 * hex values, and alignment to a whitelist. Merge tags such as
 * {{first_name}} survive escaping and are filled in by the server per
 * recipient.
 */

export type EmailBlockType = "heading" | "text" | "image" | "button" | "divider" | "spacer";
export type BlockAlign = "left" | "center" | "right";
export type HeadingSize = "small" | "medium" | "large";

export interface EmailBlock {
  id: string;
  type: EmailBlockType;
  content: string;
  settings: {
    align?: BlockAlign;
    /** Headings only. */
    fontSize?: HeadingSize | string;
    color?: string;
    bgColor?: string;
    padding?: string;
    link?: string;
    alt?: string;
  };
}

export const BLOCK_TYPES: readonly EmailBlockType[] = ["heading", "text", "image", "button", "divider", "spacer"];

export const DEFAULT_BUTTON_BG = "#4f46e5";
export const DEFAULT_TEXT_COLOR = "#1e293b";

const HEADING_PX: Record<HeadingSize, number> = { small: 18, medium: 24, large: 30 };

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Only http(s) and mailto links; anything else (javascript:, data:, relative) is dropped. */
export function safeUrl(value: unknown, { allowMailto = true } = {}): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!url || url.length > 2000) return null;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(url)) return url;
  if (allowMailto && /^mailto:[^\s"'<>]+$/i.test(url)) return url;
  return null;
}

export function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim()) ? value.trim() : fallback;
}

function safeAlign(value: unknown, fallback: BlockAlign): BlockAlign {
  return value === "left" || value === "center" || value === "right" ? value : fallback;
}

function headingPx(value: unknown): number {
  return HEADING_PX[(value as HeadingSize) in HEADING_PX ? (value as HeadingSize) : "medium"];
}

/** Escape, keep the author's line breaks. */
function textWithBreaks(text: string): string {
  return escapeHtml(text.replace(/\r\n?/g, "\n").trim()).replace(/\n/g, "<br>");
}

/** Turn whatever is stored in email_templates.content into well-formed blocks. */
export function parseBlocks(raw: unknown): EmailBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: EmailBlock[] = [];
  raw.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const b = item as Partial<EmailBlock>;
    if (!BLOCK_TYPES.includes(b.type as EmailBlockType)) return;
    out.push({
      id: typeof b.id === "string" && b.id ? b.id : `block-${i}`,
      type: b.type as EmailBlockType,
      content: typeof b.content === "string" ? b.content : "",
      settings: b.settings && typeof b.settings === "object" ? { ...b.settings } : {},
    });
  });
  return out;
}

export function renderBlockHtml(block: EmailBlock): string {
  const s = block.settings ?? {};
  switch (block.type) {
    case "heading": {
      if (!block.content.trim()) return "";
      const px = headingPx(s.fontSize);
      const color = safeColor(s.color, DEFAULT_TEXT_COLOR);
      return `<h2 style="margin:0 0 16px;font-size:${px}px;line-height:1.3;font-weight:700;color:${color};text-align:${safeAlign(s.align, "left")};">${textWithBreaks(block.content)}</h2>`;
    }
    case "text": {
      if (!block.content.trim()) return "";
      const color = safeColor(s.color, DEFAULT_TEXT_COLOR);
      // Blank lines start a new paragraph, like the plain-text campaign editor.
      return block.content
        .replace(/\r\n?/g, "\n")
        .trim()
        .split(/\n{2,}/)
        .map(
          (p) =>
            `<p style="margin:0 0 16px;color:${color};text-align:${safeAlign(s.align, "left")};">${textWithBreaks(p)}</p>`,
        )
        .join("");
    }
    case "image": {
      const src = safeUrl(block.content, { allowMailto: false });
      if (!src) return "";
      const img = `<img src="${escapeHtml(src)}" alt="${escapeHtml(s.alt ?? "")}" style="display:inline-block;max-width:100%;height:auto;border:0;border-radius:8px;">`;
      const href = safeUrl(s.link);
      const inner = href ? `<a href="${escapeHtml(href)}">${img}</a>` : img;
      return `<div style="margin:0 0 16px;text-align:${safeAlign(s.align, "center")};">${inner}</div>`;
    }
    case "button": {
      const label = block.content.trim();
      const href = safeUrl(s.link);
      if (!label || !href) return "";
      const bg = safeColor(s.bgColor, DEFAULT_BUTTON_BG);
      const color = safeColor(s.color, "#ffffff");
      const align = safeAlign(s.align, "center");
      // A table keeps the padded, coloured button in Outlook, which ignores padding on <a>.
      return (
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px;"><tr><td align="${align}">` +
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-radius:8px;background:${bg};">` +
        `<a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;font-weight:600;color:${color};text-decoration:none;border-radius:8px;">${escapeHtml(label)}</a>` +
        `</td></tr></table></td></tr></table>`
      );
    }
    case "divider":
      return `<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0;">`;
    case "spacer":
      return `<div style="height:24px;line-height:24px;font-size:0;">&nbsp;</div>`;
    default:
      return "";
  }
}

/** The body fragment for a campaign. Empty string when no block has content. */
export function renderBlocksToHtml(blocks: readonly EmailBlock[]): string {
  const rendered = blocks.map((b) => ({ type: b.type, html: renderBlockHtml(b) })).filter((r) => r.html);
  // Dividers and spacers alone are not an email.
  const hasContent = rendered.some((r) => r.type !== "divider" && r.type !== "spacer");
  return hasContent ? rendered.map((r) => r.html).join("\n") : "";
}

/** Problems that would make a block disappear from the sent email. */
export function blockWarning(block: EmailBlock): string | null {
  switch (block.type) {
    case "heading":
    case "text":
      return block.content.trim() ? null : "Empty, so it won't be sent.";
    case "image":
      if (!block.content.trim()) return "Add an image URL.";
      return safeUrl(block.content, { allowMailto: false }) ? null : "Image URL must start with https://";
    case "button":
      if (!block.content.trim()) return "Add a button label.";
      if (!block.settings.link?.trim()) return "Add a link, or the button won't be sent.";
      return safeUrl(block.settings.link) ? null : "Link must start with https:// or mailto:";
    default:
      return null;
  }
}

/** Short plain-text summary for the template list (first heading/text). */
export function blocksPreviewText(blocks: readonly EmailBlock[], max = 140): string | null {
  const first = blocks.find((b) => (b.type === "text" || b.type === "heading") && b.content.trim());
  if (!first) return null;
  const text = first.content.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function newBlockId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `block-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
