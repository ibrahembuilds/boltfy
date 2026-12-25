/** Facts about this installation, shown on the public pages. Set in the environment, defaults in vite.config.ts. */
export const SITE_URL: string = import.meta.env.VITE_SITE_URL ?? "";
export const SUPPORT_EMAIL: string = import.meta.env.VITE_SUPPORT_EMAIL ?? "";
/** Address (the last part of /f/…) of the Boltfy form that receives messages from the contact page. */
export const CONTACT_FORM: string = import.meta.env.VITE_CONTACT_FORM ?? "";

/** What one account can hold. Enforced in the database (see the triggers in supabase/migrations). */
export const MAX_FORMS = 100;
export const MAX_SUBSCRIBERS = 10_000;

/** Pages whose address holds a personal token, and customers' own forms: never reported to analytics (index.html has the same list). */
export function isPrivatePath(pathname: string): boolean {
  return /^\/(f|confirm|unsubscribe|reset-password)(\/|$)/.test(pathname);
}
