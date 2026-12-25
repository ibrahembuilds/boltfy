/**
 * Is this an address an email provider accepts? The same rule as
 * is_deliverable_email() in the database and isValidEmail() in the edge
 * functions: apostrophes and punycode domains are fine, doubled or trailing
 * dots are not.
 */
const EMAIL_RE =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$/i;

export function isEmailAddress(value: string): boolean {
  return value.length <= 254 && value.indexOf("@") <= 64 && EMAIL_RE.test(value);
}
