import { describe, expect, it } from "vitest";
import { cleanOptions, contrast, findName, formInput, formProblems, defaultFormStyle, readableOn, readFields, readStyle, type FormField } from "./formStyle";

const f = (id: string, type: FormField["type"], label: string, more: Partial<FormField> = {}): FormField => ({ id, type, label, required: false, ...more });

describe("contrast", () => {
  it("matches the WCAG reference values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrast("#fff", "#ffffff")).toBe(1);
    expect(contrast("red", "#ffffff")).toBeNull();
  });

  it("keeps typed text readable on forms saved with the old Dark Mode preset", () => {
    const dark = { ...defaultFormStyle, backgroundColor: "#0f172a", textColor: "#f8fafc" };
    expect(contrast(dark.inputBackground, dark.textColor)).toBe(1); // same color: invisible
    expect(contrast(dark.inputBackground, String(formInput(dark, false).color))!).toBeGreaterThan(4.5);
  });

  it("leaves a readable or unknown color alone", () => {
    expect(readableOn("#f8fafc", "#1e293b")).toBe("#1e293b");
    expect(readableOn("transparent", "#f8fafc")).toBe("#f8fafc");
  });
});

describe("stored forms", () => {
  it("fills in settings that did not exist when the form was saved", () => {
    expect(readStyle({ style: { primaryColor: "#000000" } })).toEqual({ ...defaultFormStyle, primaryColor: "#000000" });
    expect(readStyle(null)).toEqual(defaultFormStyle);
    expect(readFields({ a: 1 })).toEqual([]);
    expect(readFields([null, { id: "x" }, "y"])).toEqual([{ id: "x" }]);
  });

  it("drops empty and repeated options", () => {
    expect(cleanOptions([" Red ", "", "Red", "Blue"])).toEqual(["Red", "Blue"]);
    expect(cleanOptions(undefined)).toEqual([]);
  });
});

describe("formProblems", () => {
  it("finds what would lose responses", () => {
    expect(formProblems([f("a", "email", "Email", { required: true })], { isSubscriberForm: true })).toEqual([]);
    expect(formProblems([f("a", "text", "Name")], { isSubscriberForm: true })[0]).toMatch(/needs an Email field/);
    expect(formProblems([f("a", "email", "Email")], { isSubscriberForm: true })[0]).toMatch(/optional/);
    expect(formProblems([f("a", "select", "Size", { options: [" "] })], { isSubscriberForm: false })[0]).toMatch(/no options/);
  });
});

describe("findName", () => {
  it("takes the question that asks for the name", () => {
    const fields = [f("job", "text", "What do you do?"), f("co", "text", "Company name"), f("n", "text", "Your name")];
    expect(findName(fields, { job: "Plumber", co: "Acme", n: " Jane " })).toBe("Jane");
    expect(findName([f("l", "text", "Last name"), f("n", "text", "First and last name")], { l: "Doe", n: "Jane Doe" })).toBe("Jane Doe");
  });
  it("falls back to the only text question, and otherwise says nothing", () => {
    expect(findName([f("x", "text", "الاسم"), f("e", "email", "Email")], { x: "ليلى" })).toBe("ليلى");
    expect(findName([f("a", "text", "Job"), f("b", "text", "City")], { a: "Plumber", b: "Oslo" })).toBe("");
  });
});
