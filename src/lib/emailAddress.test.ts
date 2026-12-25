import { describe, expect, it } from "vitest";
import { isValidEmail } from "../../supabase/functions/_shared/email";
import { isEmailAddress } from "./emailAddress";

// The same list as in supabase/tests/delivery.test.sql: the browser, the
// functions and the database must agree, or people are lost in between.
const GOOD = ["a@b.co", "o'brien@example.com", "first.last+tag@sub.example.co.uk", "x@example.xn--p1ai", "a_b-c@ex-ample.com"];
const BAD = [
  "a..b@example.com", ".a@example.com", "a.@example.com", "a@example", "a@-example.com", "a@example..com",
  "a@example.c", "a b@example.com", "a@b@example.com", "", `${"a".repeat(65)}@example.com`, "a@example.com\nx",
];

describe("isEmailAddress", () => {
  it.each(GOOD)("accepts %s", (a) => {
    expect([isEmailAddress(a), isValidEmail(a)]).toEqual([true, true]);
  });
  it.each(BAD)("rejects %j", (a) => {
    expect([isEmailAddress(a), isValidEmail(a)]).toEqual([false, false]);
  });
});
