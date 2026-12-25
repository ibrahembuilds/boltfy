# ⚡ Boltfy

**Boltfy** is a form builder with a built-in mailing list: build a form, share or embed it, collect responses, turn sign-ups into subscribers, and email them campaigns. Built with Vite, React, TypeScript and Tailwind, on Supabase (Postgres + Auth + Edge Functions) with [useSend](https://github.com/usesend/useSend) for delivery.

---

## ✨ What works

| Area | What you get |
|---|---|
| **Forms** | Drag-and-drop builder, styling, shareable link (`/f/:slug`) and iframe embed (`?embed=true`). Honeypot + timing check client-side, and a server-side flood limit (60 responses/min/form). Required questions and lengths are checked on the server too. |
| **Responses** | Per-form counts and a live "new response" feed, search, CSV and PDF export. CSV is safe to open in Excel/Sheets (formula injection is neutralised). |
| **Subscribers** | Search, filter, paginate, add by hand, **import CSV** (with a consent confirmation), export, mark unsubscribed / resubscribe, delete. Newsletter forms add people automatically, with **double opt-in** if you want it. Somebody who opted out stays opted out, even when imported again. |
| **Templates** | Block editor (heading, text, image, button, divider, spacer) with drag, keyboard and arrow reordering; edit existing templates; exact preview; **start a campaign from a template**. Links/images are limited to `https`/`mailto`, text is escaped. |
| **Campaigns** | Write/Preview toggle (the preview runs the same rendering code as the sender), start from a template, merge-tag buttons (`{{first_name}}`, also in the subject), drafts, **test send to yourself**, scheduling, live progress. The server keeps one row per person per campaign, so an interrupted campaign continues where it stopped and nobody is mailed twice. |
| **Delivery reports** | Delivered, opened, clicked, bounced and complained per campaign. Dead addresses and people who report spam leave the list by themselves. |
| **Unsubscribe** | Per-subscriber secret link (a click on a button, so mail scanners can't unsubscribe people) and the one-click button of Gmail and Yahoo (RFC 8058). |
| **Settings** | Real, saved: profile name, sender name, reply-to address, postal address (printed in every campaign footer), and self-service **account deletion**. |
| **Multi-tenant security** | Row Level Security on every table; the public only ever sees a safe projection of a form; all of this is covered by database tests (see below). |

See [`IMPROVEMENTS.md`](IMPROVEMENTS.md) for what is missing.

> `ai-commerce-agent/` is an unrelated Python prototype that happens to live in this repository. It isn't used by Boltfy.

---

## 🏗️ Layout

```
boltfy/
├── src/
│   ├── components/        # ui/ (shadcn), forms/, subscribers/, layout/, dashboard/, templates/
│   ├── contexts/          # AuthContext
│   ├── integrations/      # Supabase client + DB types
│   ├── lib/               # csv.ts, slug.ts, email.ts (client for the edge function), security.ts
│   └── pages/             # one lazy-loaded chunk per route (see App.tsx)
├── supabase/
│   ├── migrations/        # ordered SQL: schema, RLS, RPCs (never edit a shipped one; add a new file)
│   ├── functions/
│   │   ├── send-email/    # campaigns, test sends, notifications, confirmations, the cron job (holds the useSend key)
│   │   ├── email-webhook/ # delivery reports from useSend
│   │   ├── unsubscribe/   # one-click unsubscribe, called by mail programs
│   │   ├── delete-account/
│   │   └── _shared/       # pure helpers, unit-tested with Vitest
│   └── tests/             # SQL tests, and functions/: the real functions on a real PostgREST, end to end
└── .github/workflows/ci.yml
```

---

## ⚙️ Configuration

### Frontend (`.env`)

```env
VITE_SUPABASE_URL="https://your-project-id.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="your-anon-or-publishable-key"
VITE_SUPABASE_PROJECT_ID="your-project-id"
```

Optional; they are read when the site is built:

| Variable | Default | |
|---|---|---|
| `VITE_SITE_URL` | `https://boltfy.io` | The address of the site: canonical links, `sitemap.xml`, `robots.txt` |
| `VITE_SUPPORT_EMAIL` | `support@` + that domain | Shown on the contact and privacy pages |
| `VITE_CONTACT_FORM` | none | Address (the last part of `/f/...`) of the Boltfy form that receives messages from the contact page. Without it that page shows the email address only. |

### Edge function secrets (server-side only, never `VITE_`)

```bash
supabase secrets set USESEND_API_KEY=us_xxx                   # from useSend, see below
supabase secrets set USESEND_WEBHOOK_SECRET=whsec_a,whsec_b   # see "Bounces, complaints and statistics"
supabase secrets set EMAIL_FROM="Boltfy <noreply@mail.your-domain.com>"  # on a domain verified in useSend
supabase secrets set APP_URL=https://your-domain.com          # used in every link
supabase secrets set CRON_SECRET=<a long random value>        # from `openssl rand -hex 32`; needed again under "Scheduled campaigns"

# Only with a useSend server of your own:
supabase secrets set USESEND_BASE_URL=https://mail.your-domain.com
supabase secrets set USESEND_REQUESTS_PER_SECOND=10           # default 2, the limit of the hosted version
```

Without `USESEND_API_KEY` nothing is delivered and the app says so.

---

## ✉️ Email through useSend

Boltfy calls useSend's API; it does not contain useSend. You need one of the two:

| | Hosted, [app.usesend.com](https://app.usesend.com) | Your own server |
|---|---|---|
| Needs | An account | Docker, Postgres, Redis, a public https address, and an AWS account with SES **out of the sandbox** ([guide](https://docs.usesend.com/self-hosting/overview)). It cannot run on Supabase or Vercel functions. |
| Limits | 2 requests per second (100 emails each). New teams need a paid plan before they can mail anybody outside the team, and start with 200 emails a day (day 3: 1,000, day 7: 5,000, day 14: 10,000). | Only those of your AWS account |
| If it breaks | Their job | Yours |

The limits were read from useSend's source on 25 December 2026; check their site before you plan with them. useSend is AGPL-3.0: running it unchanged asks nothing of you, but if you change it and let others use it you must offer them your version's source.

1. Add your sending domain and create the DNS records it shows (SPF, DKIM, DMARC). Use a subdomain such as `mail.your-domain.com`, so that newsletters cannot hurt the reputation of your normal mail.
2. Create an API key. Keys made in useSend's dashboard have full access, and that is what Boltfy needs: useSend accepts emails first and may drop them later (limit reached, address on its blocklist) without a webhook, so Boltfy looks them up. When a limit was the reason, it stops the campaign, finds out who did get it, tells the owner why, and keeps the others in the queue for "Continue". (With a key of the type `SENDING` everything else works, but such emails go unnoticed.)
3. Open and click tracking is a setting of the domain in useSend. While it is off those two numbers stay at zero.
4. Press **Send test** on the Campaigns page. It waits until useSend has really handed the email over, or shows the reason why not.

useSend blocks an address for your whole team after a hard bounce or complaint. All Boltfy accounts on your server share that team, and its reputation: one customer with a bad list can get sending paused for everybody.

**Sign-up and password emails** do not come from Boltfy but from Supabase Auth, whose built-in sender is only meant for trying things out. Send them through useSend as well: Supabase dashboard → Authentication → Emails → SMTP settings, with host `smtp.usesend.com`, port `465`, user `usesend`, and an API key as the password. (On your own server this needs useSend's optional `smtp-proxy` container.)

### Bounces, complaints and statistics

In useSend, under **Webhooks**, add this address **twice**:

```
https://<project-ref>.supabase.co/functions/v1/email-webhook
```

1. `email.bounced`, `email.complained`, `email.rejected`, `email.failed`, `email.suppressed`
2. `email.opened`, `email.clicked`

Each has its own secret (`whsec_...`): put both in `USESEND_WEBHOOK_SECRET`, separated by a comma. On a plan with a single webhook, use one for these seven events.

Do not tick "All events" or `email.delivered`. useSend calls a webhook once at a time and drops a report after 6 tries, and waiting for its turn counts as a try. In a test with 300 people and one webhook for all events, 504 of 600 reports never arrived, all 6 bounces among them. Set up as above, every bounce arrived within 30 seconds.

What was delivered, and any other report that got lost, is looked up by the cron job below: on the hosted version about 60 emails a minute when nothing else is being sent, so the "delivered" number of a big campaign fills up over hours. Opens and clicks that got lost stay lost: read those two numbers as "at least".

### Scheduled campaigns

A job in the database calls the `send-email` function every minute. It starts campaigns that are due, finishes those whose browser tab was closed, and looks up emails nobody has reported on. Run this once in the SQL editor (`pg_cron` and `pg_net` can be switched on under Database → Extensions):

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'boltfy_url');
select vault.create_secret('<the value of CRON_SECRET>', 'boltfy_cron_secret');

select cron.schedule('boltfy-queue', '* * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'boltfy_url') || '/functions/v1/send-email',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'boltfy_cron_secret')),
    body := '{"action":"process-queue"}'::jsonb)
$$);
```

The Schedule button works only while that job has been heard from in the last ten minutes. To see its answers: `select status_code, content from net._http_response order by created desc limit 5;` (202 is right).

---

## 🚀 Deploying (order matters)

1. **Secrets**, as above. The new functions send nothing without `USESEND_API_KEY`, so set it first.
2. **Database:** `supabase link --project-ref <ref>`, then `supabase migration list --remote` and `supabase db push --remote --dry-run` to see what would run, then `supabase db push --remote`
3. **Functions, all four:** `supabase functions deploy --use-api` (`--use-api` needs no Docker)
4. **Webhooks and the cron job**, as above
5. **Frontend:** `npm run build`, output `dist/`, with the `VITE_*` variables

`<ref>` is the first part of your `VITE_SUPABASE_URL`. These commands are for version 3 of the Supabase CLI. Without `--remote`, its `db` commands work on a database on your own computer.

Browsers that still run the previous version keep working. Then send yourself a test campaign.

Every path must return `index.html`, or shared form links give a 404. `vercel.json` (Vercel), `public/_redirects` (Netlify) and `public/.htaccess` (Apache, LiteSpeed) take care of it. Whatever you use, do not send `X-Frame-Options` for `/f/...`: it breaks embedded forms.

`20261101000000_platform_hardening.sql` keeps already-delivered unsubscribe links (`?owner=&email=`) working through a legacy function. Once those emails are old, drop it: `DROP FUNCTION public.unsubscribe_email(TEXT, UUID);`.

---

## 💻 Local development

```bash
npm install
cp .env.example .env     # fill in your Supabase values
npm run dev              # http://localhost:8080
```

---

## ✅ Tests and CI

```bash
npm run lint
npx tsc --noEmit -p tsconfig.app.json
npm test                 # Vitest
npm run build

# Database: applies every migration to a throw-away Postgres and tests RLS and RPCs.
# Needs a Postgres superuser connection (CI uses a service container):
PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres supabase/tests/run.sh

# The real edge functions on a real PostgREST, with a stand-in for useSend.
# Needs the same, plus `deno` and `postgrest` in the PATH:
PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres npm run test:functions
```

CI (`.github/workflows/ci.yml`) runs all of the above on every push and pull request.

What is **not** automatically tested: the browser side, and your live Supabase project, domain and useSend account. Send yourself a **test campaign** after deploying.

---

## 🤝 Contributing

1. Fork and branch: `git checkout -b feature/awesome-feature`
2. Run the checks above before opening a PR
3. Schema changes go in a **new** migration file with a test in `supabase/tests/`
