# Changelog

## [Unreleased]

### Changed: email goes out through useSend instead of Resend
- [useSend](https://github.com/usesend/useSend), hosted or on a server of your own (`USESEND_API_KEY`, `USESEND_BASE_URL`). `RESEND_API_KEY` is no longer read: until `USESEND_API_KEY` is set nothing is sent, and the app says so. Set-up: README, "Email through useSend".
- Every email has a plain-text version. Resend made one by itself, useSend does not.
- useSend can accept an email and then not send it, without any report: when the account is over its limit, or the address is on its blocklist. Boltfy stays close to what has really left, looks up emails that nobody reported on, stops the campaign with the reason, and keeps the people who got nothing in the queue.
- The test email waits until it was really handed over, or says why it was not.

### Fixed: campaigns
- **"Send campaign" did not work at all on PostgREST before 14.4** (it answers a filtered update with "column campaigns.status does not exist", which the function took for "already being sent").
- **Retrying a campaign could skip people for good or mail everybody twice.** There was no record of who had received it. Now there is one row per person per campaign.
- One malformed address held back the 99 people in its batch, and the campaign was still marked as sent.
- `{{first_name}}` in the subject was sent literally.
- Links in notification emails followed the caller's `Origin` header, so a forged request could put any address into the owner's email.
- Addresses such as `o'brien@example.com` were refused silently.

### Added: campaigns and subscribers
- Scheduled campaigns, and a cron job that finishes what a closed browser left.
- Bounces and spam complaints take people off the list; delivered, opened and clicked per campaign.
- One-click unsubscribe (RFC 8058), required by Gmail and Yahoo for bulk senders.
- Double opt-in per form. Opt-outs survive deleting and importing the same person again, and somebody who unsubscribed can come back by confirming.
- Continue a stopped campaign, live progress, duplicate a campaign.

### Fixed: forms and responses
- A visitor's answers were thrown away when the owner's subscriber list was full.
- Required questions were only checked in the browser.
- Renaming or removing a question made old answers unreadable: the labels are now stored with each response.
- Responses: search and paging on the server, delete, CSV with one column per question, PDF that contains the answers. Deleting a form now asks whether its responses go too (they always stayed, although the dialog said they were deleted).
- The editor's preview and the public form are the same component.

### Fixed: public pages
- Invented testimonials, customer logos, ratings and user numbers are gone, and so are the made-up figures and authors in the blog.
- The contact form showed "sent" and threw the message away. It now stores messages in a Boltfy form (`VITE_CONTACT_FORM`), or is not shown.
- Opening or reloading any page other than the home page gave a 404 on Vercel. Embedded forms were blocked by a header in `.htaccess`.
- Every page named the home page as its canonical address, and `sitemap.xml` named another domain. All of it now follows `VITE_SITE_URL`.
- Google Analytics runs without cookies, as the privacy policy says.
- Dependencies: 32 known vulnerabilities before, 0 after.

### Added (templates and campaigns)
- **Templates are usable now.** Edit existing templates (`/templates/:id`), and start a campaign from a template (from the template editor, the template list, or "Start from template" in Compose). The campaign records `template_id`.
- Template editor rebuilt: the canvas looks like the email that is sent (no more fake "Your Email" header or "© 2024 Your Company" footer, which were never sent); block toolbar with drag handle, move up/down, duplicate, delete (reachable on touch screens and by keyboard); heading sizes, text and button colours; inline warnings when a block would be left out (button with no link, non-https image); unsaved-changes guard; Cmd/Ctrl+S.
- Exact email preview (sandboxed iframe running the same `renderCampaignHtml`/merge-tag code as the sender, with your sender name and postal address) with desktop/mobile widths, in Compose and in the template editor.
- Template list shows a real thumbnail of each email, search, and a "Use in campaign" action.
- Merge-tag insert buttons in Compose.
- `src/lib/emailBlocks.ts` (blocks -> email-safe HTML) with 16 unit tests, including a check that the sender recognises its output as HTML.

### Fixed
- Favicon, Apple touch icon and social/schema logo were the wide 677×369 `icon.png` (squeezed or tiny in browser tabs, and `og:image` claimed 512×512). Now square crops made from the high-resolution source `image/icon.png`: `favicon.ico` (16/32/48), `favicon-48.png`, `icon-192.png`, `apple-touch-icon.png` (opaque, as iOS turns transparency black) and `icon-512.png`. `twitter:card` is now `summary`, since a square logo in a 2:1 large-image card gets cropped.
- In-app logos (login, signup, forgot/reset password, landing header and footer, public form, blog) used the wide `icon.png` in square boxes, so the mark was tiny (`object-contain`) or squashed. They now use `icon-192.png`, or `apple-touch-icon.png` where the logo is shown as a white tile (login, signup, forgot/reset password; login and signup used to put the blue mark on a near-black tile, which was low-contrast). `public/icon.png` stays for already-sent emails and cached link previews.
- Removed `public/favicon.svg`: unused, and a star on a teal-purple gradient rather than the Boltfy mark.
- Every campaign's logo was distorted: `icon.png` is 677×369 but was forced to 48×48. Emails now use `email-logo.png`, a square crop of the mark.
- Changing your sender name/address in Settings now updates previews immediately.

### Fixed (data and security)
- **Two customers could not have the same person on their lists.** `subscribers.email` was globally unique, so a newsletter signup failed (and the visitor's submission was lost) whenever the address was already on *any* other customer's list, and the error revealed that fact. Uniqueness is now per owner and addresses are normalised.
- **Every form's notification email and owner id were readable by anyone** with the public key. Anonymous visitors now get a safe projection through `get_public_form()`; the table itself is owner-only.
- **Anyone could unsubscribe anyone** (and test whether an address was subscribed) with just an email and an owner id. Links now carry a per-subscriber secret token.
- **User accounts could not be deleted** (the audit trigger referenced the user being deleted). Fixed, and the account deletion button in Settings now works.
- **Open email relay.** Any signed-in account could send arbitrary HTML to arbitrary recipients, as any `@boltfy.com` sender. The audience, From mailbox and links are now decided on the server; only the sender *name* is configurable.
- Form notification emails injected visitor-submitted text as raw HTML; they are escaped, read from the stored submission, sent at most once per submission and capped per form.
- `submit_public_form` no longer trusts a client flag to add subscribers; it validates payload size/keys and rate-limits per form.
- CSV export was open to spreadsheet formula injection and mis-quoted all but the last column.

### Fixed (things that didn't work or weren't true)
- Settings "Save" saved nothing, "Delete account" did nothing, and several toggles (including "Enhanced Data Protection / encryption") were wired to nothing. Rebuilt around settings that exist; fake "Pro Plan" badge removed.
- Dashboard "Responses" was capped at 5 and "Conversion" was an invented formula. Now real server-side counts; Conversion replaced by Active Subscribers.
- Per-form response counts only counted the latest 100 responses.
- The Subscribers page showed form responses, not subscribers. It now manages the real list (responses are a second tab).
- Saved campaign drafts could never be reopened or sent; "Send" reported success even with no email provider configured.
- Public form labels were not linked to their inputs (accessibility), and the honeypot's `id` could clash with a field.
- Template actions were unreachable on touch devices and delete had no confirmation; a "Preview" button did nothing.
- Slugs for non-Latin form names became empty strings and collided; duplicate slugs showed a raw database error.
- `form_submissions` was never added to the realtime publication, so "New response" toasts could not fire.

### Added
- Campaign drafts (edit / retry), test send, merge tags, confirmation dialog, delivery/failure reporting, batch sending with idempotency keys, `List-Unsubscribe` header, postal-address footer.
- Subscriber management: search, filter, pagination, add, CSV import (with consent), export, unsubscribe / resubscribe, delete.
- `ErrorBoundary`, per-route code splitting, vendor chunks.
- Tests: 77 Vitest unit tests and ~60 database assertions (RLS, RPCs, account deletion), both run in CI.

### Changed
- Initial JavaScript for a visitor dropped from 1.48 MB to 110 kB (entry chunk); PDF export code loads only when used.
- `AuthContext` no longer re-renders the whole app on every scroll/keypress.
- Removed unused `three`, `@react-three/fiber`, `@react-three/drei` dependencies.
- Untracked committed `__pycache__` / Vite temp files.
