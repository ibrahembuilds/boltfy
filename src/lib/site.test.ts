import { describe, expect, it } from "vitest";
import html from "../../index.html?raw";
import { isPrivatePath, SITE_URL, SUPPORT_EMAIL } from "./site";

describe("site", () => {
  it("always knows its address", () => {
    expect(SITE_URL).toMatch(/^https:\/\/[^/]+$/);
    expect(SUPPORT_EMAIL).toMatch(/@/);
  });
  it("keeps forms and personal links out of analytics, in the page and in the app alike", () => {
    const inPage = new RegExp(/if \(!\/(.+?)\/\.test\(location\.pathname\)/.exec(html)![1]);
    for (const path of ["/f/news", "/confirm", "/unsubscribe", "/reset-password"]) expect([path, isPrivatePath(path), inPage.test(path)]).toEqual([path, true, true]);
    for (const path of ["/", "/forms", "/features", "/blog/x", "/confirmed"]) expect([path, isPrivatePath(path), inPage.test(path)]).toEqual([path, false, false]);
  });
});
