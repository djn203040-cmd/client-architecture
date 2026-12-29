# The Client Architecture on Cloudflare

Since 2026-12-15 the web app (`apps/web`) runs on the Cloudflare Worker
`client-architecture` in Daniel's account (`fb89abfe0533dbbf103feb726ad68f3b`,
"Djn203040@gmail.com's Account", Workers Paid), built with OpenNext. Vercel
Hobby paused the whole team on 2026-12-14 (FAIR_USE_LIMITS_EXCEEDED, Fluid CPU)
until 2027-01-13, so theclientarchitecture.com and .dk answered HTTP 402.

Same recipe as Sonorous OS (`Project manegement/Phone-assistant-/docs/CLOUDFLARE.md`).

## State (2026-12-15)

- Branch `claude/cloudflare`, not merged.
- Worker deployed: https://client-architecture.endrup-skovhave.workers.dev
  (first version `b24754f0-a24b-4158-8b52-751178f599c8`).
- No secrets on the Worker yet. Public pages, login and the password reset page
  work; everything that needs Supabase admin, Inngest, Upstash, Gmail, Claude,
  Twilio, Slack or Resend waits for `scripts/cf-secrets.sh`.
- The domains still point at Vercel (402). The move is below ("Domain move").

## Deploy

From `apps/web`, Node 22.18 or newer (wrangler is pinned to 4.172.1 because
4.173 wants Node 22.19):

```
pnpm install                       # repo root
pnpm --filter web type-check && pnpm --filter web lint && pnpm --filter web test:unit
cd apps/web
CLOUDFLARE_ACCOUNT_ID=fb89abfe0533dbbf103feb726ad68f3b pnpm cf:deploy
```

Always set `CLOUDFLARE_ACCOUNT_ID`: the same login also sees a client's account.

Build time values: `NEXT_PUBLIC_*` are inlined at build, so the build needs
`apps/web/.env.production.local` (gitignored, never commit it) with:

```
NEXT_PUBLIC_SUPABASE_URL=https://ktxgtpvilrydmedvzgft.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<legacy anon key: Supabase > client-architecture-prod > API Keys>
NEXT_PUBLIC_APP_URL=https://theclientarchitecture.com
```

(Add `NEXT_PUBLIC_SENTRY_DSN=` there too if Sentry is used in the browser.)

Rollback: `npx wrangler deployments list --name client-architecture`, then
`npx wrangler rollback <version-id> --name client-architecture`.
Logs: Cloudflare dashboard > Workers > client-architecture > Logs (observability
is on), or `npx wrangler tail client-architecture`.

## Files

- `apps/web/wrangler.jsonc`: Worker name, account, crons, public vars, CPU limit.
- `apps/web/worker.ts`: wraps OpenNext's handler and adds `scheduled()`.
- `apps/web/open-next.config.ts`: OpenNext defaults (no ISR cache).
- `scripts/cf-secrets.sh`: asks for every secret and sends them with `wrangler secret bulk`.

## Scheduled jobs

| Cron (UTC) | Route | Was |
|---|---|---|
| `0 6 * * *` | `/api/cron/gmail-watch` | Vercel cron, same time |
| `0 7 * * *` | `/api/cron/gmail-poll` | Vercel cron, same time |

`worker.ts` calls the route in process with `Authorization: Bearer $CRON_SECRET`,
exactly what Vercel Cron sent. Both routes only send an Inngest event. Until
`CRON_SECRET` is set the job logs `[cron] CRON_SECRET is not set` and does nothing.

The other jobs are Inngest crons and run from Inngest Cloud through
`/api/inngest` (call outcome poll `*/15`, due sends `*/10`, calendar health
`30 6 * * *`, DNC purge `15 3 * * *`). They only run once Inngest is synced to
the Worker's address (below).

## Secrets

`bash scripts/cf-secrets.sh` (see the header of the script). Names, all read
from `process.env` in the code:

- Core: `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `INNGEST_EVENT_KEY`,
  `INNGEST_SIGNING_KEY`, `CRON_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- Keep the old value: `TRANSCRIPT_ENCRYPTION_KEY`, `UNSUBSCRIBE_SECRET`, `JWT_REVIEW_SECRET`
- Gmail: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
  `GMAIL_OAUTH_STATE_SECRET`, `GMAIL_PUBSUB_TOPIC_NAME`, `GMAIL_PUBSUB_PUSH_AUDIENCE`,
  `GMAIL_PUBSUB_PUSH_SERVICE_ACCOUNT`
- Email: `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_WEBHOOK_SECRET`
- Twilio: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID`,
  `TWILIO_WHATSAPP_FROM`, `TWILIO_WHATSAPP_DRAFT_READY_CONTENT_SID`,
  `TWILIO_WHATSAPP_DRAFT_FOLLOWUP_CONTENT_SID`
- Slack: `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`, `SLACK_OAUTH_STATE_SECRET`
- Calendars: `CALENDAR_OAUTH_STATE_SECRET`, `CALENDLY_CLIENT_ID`, `CALENDLY_CLIENT_SECRET`,
  `CALENDLY_WEBHOOK_SECRET`, `CAL_COM_WEBHOOK_SECRET`, `CALCOM_WEBHOOK_SECRET`,
  `ACUITY_CLIENT_ID`, `ACUITY_CLIENT_SECRET`, `ACUITY_API_KEY`, `SQUARE_CLIENT_ID`,
  `SQUARE_CLIENT_SECRET`, `SQUARE_WEBHOOK_SECRET`, `MS_BOOKINGS_CLIENT_ID`, `MS_BOOKINGS_CLIENT_SECRET`
- Transcripts: `FIREFLIES_API_KEY`, `FIREFLIES_WEBHOOK_SECRET`, `ZOOM_WEBHOOK_SECRET_TOKEN`
- Optional: `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, `SENTRY_DSN`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`

Plain vars in `wrangler.jsonc`: `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`.

## Domain move

The Worker can only take a custom domain whose zone is on the same Cloudflare
account. Today:

| Domain | Registrar | DNS | Points at |
|---|---|---|---|
| theclientarchitecture.com (the app) | GoDaddy | Vercel DNS (ns1/ns2.vercel-dns.com) | Vercel |
| theclientarchitecture.dk (Danish landing) | GoDaddy (1API) | GoDaddy (ns61/ns62.domaincontrol.com) | Vercel 76.76.21.21 |

Neither has DNSSEC (no DS record), so switching nameservers is safe. Neither
domain has MX, SPF or DKIM records: no email is received or sent on them today
(note: security@theclientarchitecture.com in SECURITY.md has no mailbox).

Every record that exists today (checked with dig and `vercel dns ls` on 2026-12-15):

theclientarchitecture.com (Vercel DNS):
- `TXT @ google-site-verification=vhqNJ_DvA3B3lO88LjFDIlHRMlhxFJJ6edIWnH7cJAY` (keep: Search Console)
- `ALIAS @` and `ALIAS *` to Vercel, `CAA @` x3 (Vercel defaults): do not recreate

theclientarchitecture.dk (GoDaddy DNS):
- `TXT _dmarc "v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;"` (keep: stops spoofing)
- `A @ 76.76.21.21`, `CNAME www @`: do not recreate (the Worker domain replaces them)
- `CNAME _domainconnect`: GoDaddy only, do not recreate

### Steps for Daniel (both domains, about 20 minutes plus waiting)

1. Cloudflare dashboard, account "Djn203040@gmail.com's Account" > Add a domain >
   `theclientarchitecture.com` > Free plan. In the scanned records, delete every A,
   AAAA, CNAME or wildcard that points at Vercel (64.29.17.x, 216.198.79.x,
   76.76.21.21, *.vercel-dns*.com). Make sure this one is there (add it if not):
   `TXT @ google-site-verification=vhqNJ_DvA3B3lO88LjFDIlHRMlhxFJJ6edIWnH7cJAY`.
   Cloudflare then shows two nameservers (name.ns.cloudflare.com).
2. GoDaddy > My Products > theclientarchitecture.com > DNS > Nameservers > Change >
   "I'll use my own nameservers" > paste the two Cloudflare nameservers > Save.
3. Same for `theclientarchitecture.dk`: Add a domain > Free plan > delete the
   scanned A `76.76.21.21`, the `www` CNAME and `_domainconnect`; keep or add
   `TXT _dmarc "v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;"`.
   GoDaddy > theclientarchitecture.dk > Nameservers > Change > the two Cloudflare nameservers.
4. Wait until Cloudflare shows both zones as Active (minutes to a few hours; .dk can take longer).
5. Tell Claude "zones are active". Claude then uncomments `routes` in
   `apps/web/wrangler.jsonc` (apex and www for both domains) and deploys. Cloudflare
   makes the DNS records and certificates itself. The app's own middleware already
   sends www to the apex, the .dk root to the Danish landing and every other .dk
   page to the .com.
6. In Vercel (when it can be opened again): remove both domains from the project
   and delete or disconnect the project, so its crons and the old deployment do
   not wake up on 2027-01-13 next to the Worker.

Alternative without moving DNS: not workable here. A Worker custom domain needs
the zone on Cloudflare; Cloudflare for SaaS custom hostnames cannot serve an apex
on a non Enterprise plan, and GoDaddy cannot CNAME an apex. A forward from the
apex to www would loop with the app's own www to apex redirect.

## Webhooks and providers

Every webhook keeps its path. Once `theclientarchitecture.com` points at the
Worker, anything registered on that host works again with no change at the
provider. What needs a hand:

| What | Path | Action |
|---|---|---|
| Inngest (all sequences and Inngest crons) | `/api/inngest` | Was synced by the Vercel integration. Resync the app at app.inngest.com to `https://theclientarchitecture.com/api/inngest` after the DNS move (or to the workers.dev URL before it, then again after). Remove the Vercel integration. |
| Gmail push (Pub/Sub) | `/api/webhooks/gmail/push` | Google Cloud > Pub/Sub > subscription: check the push endpoint is on theclientarchitecture.com. |
| Calendly, Cal.com, Acuity (registered by the app per coach) | `/api/webhooks/calendar/{calendly,cal-com,acuity}` | Built from `NEXT_PUBLIC_APP_URL` when the coach connected. If that was the vercel.app host, the coach reconnects. |
| Setmore, MS Bookings, TidyCal, Square (URL copied by the coach) | `/api/webhooks/calendar/{setmore,ms-bookings,tidycal,square}` | Only if a coach pasted a vercel.app URL. |
| Resend | `/api/webhooks/resend` | Resend > Webhooks: check the endpoint host. |
| Slack | `/api/webhooks/slack/interactivity`, `/api/auth/slack/callback` | Slack app > Interactivity and OAuth redirect URLs: check the host. |
| Twilio status | `/api/webhooks/twilio/status` | Set per message from `NEXT_PUBLIC_APP_URL`: nothing to do. |
| Fireflies, Zoom | `/api/webhooks/transcripts/{fireflies,zoom}` | Provider app config: check the host. |
| Instagram (phase 2) | `/api/webhooks/instagram` | Meta app config, if set up. |
| OAuth callbacks | `/api/auth/gmail/callback`, `/api/auth/calendar/<provider>/callback` | Same domain: nothing to do. |
| Supabase Auth | Site URL and redirect URLs | Same domain: nothing to do. |

`client-architecture-one.vercel.app` (the old Vercel host, `LEGACY_PROD_HOST`)
cannot move to Cloudflare. Anything still registered on it, and old tracking
pixels or unsubscribe links in emails sent with that host, stay dead unless the
provider is pointed at theclientarchitecture.com.

## Known differences from Vercel

- No native `sharp` on Workers: an avatar upload keeps the original JPEG/PNG/WebP
  (capped at 5 MB by the route) instead of a 512 px WebP (`lib/storage/avatars.ts`).
- Twilio's SDK (axios) and googleapis run under `nodejs_compat`; they are only
  proven once the secrets are in (send a test SMS/WhatsApp and connect Gmail).
- `@opentelemetry/api` is pinned to 1.9.1 in `pnpm.overrides` (1.10 breaks the
  OpenNext middleware bundle).
- `worker.ts`, `.open-next` and `.wrangler` are outside `tsconfig` and ESLint.

## Checked (2026-12-15)

- workers.dev: `/`, `/da`, `/login`, `/forgot-password`, `/privacy-policy` 200;
  `/dashboard` and `/admin` 307 to `/login`; CSP, HSTS and frame headers present.
- Headless Chromium at 1440 and 390: no console errors, login form hydrated;
  screenshots in `review/cloudflare/` (local, not committed).
- Expected until secrets: `/api/health` 503, `/api/inngest` 500, `/api/cron/*` 500.
- Type check, lint (0 errors), unit (367 passed), integration against a local
  Supabase (119 passed) and e2e chromium (72 passed, 1 flaky retry) pass.
- Security workflow run on this branch is green, including the OSV audit job.

## Open

- Daniel: run `bash scripts/cf-secrets.sh`, then the domain move above.
- Claude after that: custom domain routes and deploy, Inngest resync check, test
  the crons (`wrangler` trigger) and a webhook, confirm `/api/health` ok.
- Merge `claude/cloudflare` into `main` once Daniel has looked at it.
