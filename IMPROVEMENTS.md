# 🚀 Boltfy — Status and Roadmap

Last reviewed against the code, not against earlier versions of this file. Items are only ticked if they work end-to-end *and* are covered by a test or were exercised in a browser.

## ✅ Working today

- Auth (email/password, Google OAuth, password reset), protected routes, 30-min inactivity sign-out
- Form builder, public form page, iframe embed, per-form notification email
- Responses: live feed, per-form counts, search, CSV + PDF export (formula-injection safe)
- Subscribers: real list management, CSV import/export, unsubscribe/resubscribe, opt-outs that are remembered, newsletter forms with optional double opt-in
- Campaigns: drafts, test send, merge tags, scheduling, a per-person queue (continue where it stopped, nobody twice), delivered/opened/clicked/bounced/complained, one-click unsubscribe, postal-address footer
- Email through useSend, including the emails it accepts and then silently does not send
- Templates: block editor, editing at `/templates/:id`, exact preview, "start campaign from template" (`campaigns.template_id` is recorded)
- Settings: profile, sender name / reply-to / postal address, account deletion
- Row Level Security on every table, tested against a real Postgres in CI
- Dashboard with real, server-side numbers

## ⚠️ Known gaps (be aware before relying on them)

| Gap | Why it matters |
|---|---|
| **No sending limit per account.** One customer can use up the limit of the whole server, and hurt the sending domain that everybody shares. | Before opening sign-ups to strangers: a daily cap per account, or a domain of their own for each customer. |
| **The notification address of a form is not verified.** An owner can enter somebody else's. | Each form sends at most a few per hour, but it should be confirmed by a click. |
| **Opens and clicks can be too low.** useSend gives up on a webhook after 6 tries, which happens after large campaigns. Everything else is looked up again. | Read them as "at least". |
| **The audit log grows forever.** | Decide how long you need it, then delete older rows with a cron job. |
| **No true "conversion" metric.** Needs form-view counting. | Add a `record_form_view` RPC and a counter. |
| **Rate limits on login/signup are client-side only** (`security.ts`). | They deter nobody who scripts the API; Supabase's own auth rate limits apply. |
| `ai-commerce-agent/` is an unrelated project living in this repo. | Move it out when convenient. |

## 🎯 Next up (suggested order)

1. A daily sending cap per account
2. A verified notification address
3. A sending domain per customer (useSend has an API for domains)
4. Tags / segments
5. Edit a campaign with the block editor directly (today a template becomes HTML in the campaign; changing the design means editing the template and starting from it again). Needs a `campaigns.content_blocks` column.
6. Playwright E2E run against a local Supabase (`supabase start`) in CI

## 💡 Later

Webhooks/Zapier on submit, file-upload and multi-step form fields, form logic, i18n/RTL, A/B subject tests, CAPTCHA, GDPR data export.

## ❌ Correction to earlier notes

Earlier versions of this file said the main bundle was heavy because `TemplateEditor`/`FormEditor` "pull in `three`/`@react-three/*`". That was wrong: nothing in `src/` imported them. They have been removed from `package.json`. The real bundle fix was per-route code splitting (entry chunk 1.48 MB → 110 kB) and loading jsPDF only when exporting a PDF.
