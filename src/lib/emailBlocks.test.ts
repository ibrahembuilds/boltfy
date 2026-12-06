import { describe, expect, it } from "vitest";
import {
  blockWarning,
  blocksPreviewText,
  parseBlocks,
  renderBlockHtml,
  renderBlocksToHtml,
  safeColor,
  safeUrl,
  type EmailBlock,
} from "./emailBlocks";
// The server decides HTML vs. plain text with this; rendered templates must be detected as HTML.
import { applyMergeTags, contentToHtml, looksLikeHtml } from "../../supabase/functions/_shared/email";

const block = (type: EmailBlock["type"], content = "", settings: EmailBlock["settings"] = {}): EmailBlock => ({
  id: `${type}-1`,
  type,
  content,
  settings,
});

describe("safeUrl", () => {
  it("accepts http(s) and mailto", () => {
    expect(safeUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeUrl("  http://example.com  ")).toBe("http://example.com");
    expect(safeUrl("mailto:me@example.com")).toBe("mailto:me@example.com");
  });

  it("rejects script, data, relative and quote-breaking URLs", () => {
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,<script>")).toBeNull();
    expect(safeUrl("/relative")).toBeNull();
    expect(safeUrl('https://x.com/" onclick="a')).toBeNull();
    expect(safeUrl("mailto:a@b.c", { allowMailto: false })).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
  });
});

describe("safeColor", () => {
  it("only allows hex colours", () => {
    expect(safeColor("#fff", "#000")).toBe("#fff");
    expect(safeColor("#4F46E5", "#000")).toBe("#4F46E5");
    expect(safeColor("red;background:url(x)", "#000")).toBe("#000");
    expect(safeColor(undefined, "#000")).toBe("#000");
  });
});

describe("renderBlockHtml", () => {
  it("escapes text and keeps merge tags", () => {
    const html = renderBlockHtml(block("text", "Hi {{first_name}}, <b>bold</b> & co"));
    expect(html).toContain("Hi {{first_name}}, &lt;b&gt;bold&lt;/b&gt; &amp; co");
    expect(html).not.toContain("<b>");
  });

  it("splits text into paragraphs on blank lines and keeps single line breaks", () => {
    const html = renderBlockHtml(block("text", "one\ntwo\n\nthree"));
    expect(html.match(/<p /g)).toHaveLength(2);
    expect(html).toContain("one<br>two");
  });

  it("uses heading size and alignment, ignoring unknown values", () => {
    expect(renderBlockHtml(block("heading", "Hi", { fontSize: "large", align: "center" }))).toContain("font-size:30px");
    const odd = renderBlockHtml(block("heading", "Hi", { fontSize: "999px", align: "justify;color:red" as never }));
    expect(odd).toContain("font-size:24px");
    expect(odd).toContain("text-align:left");
  });

  it("drops buttons without a safe link and images without a safe src", () => {
    expect(renderBlockHtml(block("button", "Go", { link: "javascript:alert(1)" }))).toBe("");
    expect(renderBlockHtml(block("button", "Go"))).toBe("");
    expect(renderBlockHtml(block("image", "javascript:alert(1)"))).toBe("");
    expect(renderBlockHtml(block("image", "mailto:a@b.c"))).toBe("");
  });

  it("renders a linked button with the chosen colour", () => {
    const html = renderBlockHtml(block("button", "Shop <now>", { link: "https://shop.example", bgColor: "#ff0000" }));
    expect(html).toContain('href="https://shop.example"');
    expect(html).toContain("background:#ff0000");
    expect(html).toContain("Shop &lt;now&gt;");
  });

  it("escapes image alt text and wraps a linked image", () => {
    const html = renderBlockHtml(block("image", "https://cdn.example/a.png", { alt: '"><script>', link: "https://x.example" }));
    expect(html).toContain('alt="&quot;&gt;&lt;script&gt;"');
    expect(html).toContain('<a href="https://x.example">');
  });

  it("skips empty headings and text", () => {
    expect(renderBlockHtml(block("heading", "   "))).toBe("");
    expect(renderBlockHtml(block("text", ""))).toBe("");
  });
});

describe("renderBlocksToHtml", () => {
  it("is empty when only layout blocks have content", () => {
    expect(renderBlocksToHtml([block("divider"), block("spacer"), block("text", " ")])).toBe("");
  });

  it("is recognised as HTML by the sender and merge tags are filled in", () => {
    for (const b of [
      block("heading", "Welcome"),
      block("text", "Hello {{first_name}}"),
      block("image", "https://cdn.example/a.png"),
      block("button", "Go", { link: "https://x.example" }),
    ]) {
      const html = renderBlocksToHtml([b]);
      expect(looksLikeHtml(html)).toBe(true);
      expect(contentToHtml(html)).toBe(html);
    }
    const merged = applyMergeTags(renderBlocksToHtml([block("text", "Hello {{first_name}}")]), {
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
    expect(merged).toContain("Hello Ada");
  });
});

describe("parseBlocks", () => {
  it("keeps valid blocks and drops junk", () => {
    const parsed = parseBlocks([
      { id: "a", type: "text", content: "hi", settings: { align: "center" } },
      { type: "script", content: "x" },
      null,
      "nope",
      { type: "divider" },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ id: "a", type: "text", content: "hi", settings: { align: "center" } });
    expect(parsed[1]).toMatchObject({ type: "divider", content: "", settings: {} });
    expect(parsed[1].id).toBeTruthy();
  });

  it("returns [] for non-arrays", () => {
    expect(parseBlocks(null)).toEqual([]);
    expect(parseBlocks({})).toEqual([]);
  });
});

describe("blockWarning", () => {
  it("explains why a block would be left out", () => {
    expect(blockWarning(block("button", "Go"))).toMatch(/link/i);
    expect(blockWarning(block("button", "Go", { link: "ftp://x" }))).toMatch(/https/);
    expect(blockWarning(block("image", "http//broken"))).toMatch(/https/);
    expect(blockWarning(block("text", ""))).toMatch(/empty/i);
    expect(blockWarning(block("button", "Go", { link: "https://ok.example" }))).toBeNull();
    expect(blockWarning(block("divider"))).toBeNull();
  });
});

describe("blocksPreviewText", () => {
  it("uses the first heading or text and truncates", () => {
    expect(blocksPreviewText([block("image", "https://a.b/c.png"), block("heading", "  Big   news ")])).toBe("Big news");
    expect(blocksPreviewText([block("text", "x".repeat(200))], 10)).toBe("xxxxxxxxx…");
    expect(blocksPreviewText([block("divider")])).toBeNull();
  });
});
