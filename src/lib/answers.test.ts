import { describe, expect, it } from "vitest";
import { answersTable, findEmail, readAnswers } from "./answers";

describe("readAnswers", () => {
  const metadata = { field_1767_2: "jane@example.com", field_1767_1: "Jane", ok: false };

  it("uses the questions stored with the response, in form order", () => {
    const answers = readAnswers({
      metadata,
      fields: [
        { id: "field_1767_1", label: "Your name", type: "text" },
        { id: "field_1767_2", label: "Email", type: "email" },
        { id: "ok", label: "I agree", type: "checkbox" },
      ],
    });
    expect(answers.map((a) => [a.label, a.value])).toEqual([["Your name", "Jane"], ["Email", "jane@example.com"], ["I agree", "No"]]);
    expect(findEmail(answers)).toBe("jane@example.com");
  });

  it("prefers the stored wording over the form as it is now", () => {
    const now = [{ id: "ok", label: "New wording", type: "checkbox" as const, required: false }];
    expect(readAnswers({ metadata: { ok: true }, fields: [{ id: "ok", label: "Old wording" }] }, now)[0].label).toBe("Old wording");
    expect(readAnswers({ metadata: { ok: true } }, now)[0]).toMatchObject({ label: "New wording", value: "Yes" });
  });

  it("never shows a raw field id, and survives odd data", () => {
    expect(readAnswers({ metadata }).map((a) => a.label)).toEqual(["Question 1", "Question 2", "Ok"]);
    expect(readAnswers({ metadata: { firstName: null, "full-name": 7 } })).toMatchObject([
      { label: "First Name", value: "" },
      { label: "Full Name", value: "7" },
    ]);
    expect(readAnswers({ metadata: null })).toEqual([]);
    expect(readAnswers({ metadata: ["x"] })).toEqual([]);
    expect(findEmail([])).toBeUndefined();
  });
});

describe("answersTable", () => {
  it("gives every question its own column, shared between forms", () => {
    const a = (label: string, value: string) => ({ id: label + value, label, value });
    expect(answersTable([[a("Name", "Jane"), a("Email", "j@x.io")], [a("Email", "k@x.io"), a("Size", "L")], []])).toEqual({
      headers: ["Name", "Email", "Size"],
      rows: [["Jane", "j@x.io", ""], ["", "k@x.io", "L"], ["", "", ""]],
    });
  });
  it("keeps two questions with the same wording apart", () => {
    const a = (value: string) => ({ id: value, label: "Link", value });
    expect(answersTable([[a("one"), a("two")]])).toEqual({ headers: ["Link", "Link (2)"], rows: [["one", "two"]] });
  });
});
