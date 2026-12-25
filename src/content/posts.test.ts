import { describe, expect, it } from "vitest";
import { blogPosts, postDate, readingMinutes } from "./posts";

describe("blog posts", () => {
  it("have what the pages and the sitemap need", () => {
    expect(new Set(blogPosts.map((p) => p.slug)).size).toBe(blogPosts.length);
    for (const post of blogPosts) {
      expect(post.slug).toMatch(/^[a-z0-9-]+$/);
      expect(post.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(postDate(post.updated)).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);
      expect(readingMinutes(post)).toBeGreaterThan(0);
    }
  });
  it("keep links complete", () => {
    for (const text of blogPosts.flatMap((p) => p.body).flatMap((b) => ("list" in b ? b.list : "p" in b ? [b.p] : []))) {
      expect(text.replace(/\[[^\]]+\]\(https:\/\/[^)\s]+\)/g, "")).not.toMatch(/\]\(|https?:/);
    }
  });
});
