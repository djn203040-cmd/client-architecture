# Bugs and gaps: The Client Architecture

Must do: after a coach's sales call, draft the follow up sequence in the coach's own voice, hold every message for the coach's approval (or the chosen autonomous mode), and send it from the coach's own Gmail, with every coach's data kept apart; Daniel runs it for 5 to 10 coaches.
Last run: 2026-12-29, fix run on top of the 10 find rounds of 2026-12-28: 1 fix pass plus 1 check round, stopped because the rest is blocked on decisions, migrations or prod access. The fixes and the Cloudflare move are merged to main (PR #181, merge commit a823afb, 2026-12-29) but not deployed: the app stays offline until G-001. Checks: type check 0 errors, lint 0 errors, unit 565 passed, security suite 55 passed, audit-types clean; on GitHub every PR check passed (integration, E2E in Chromium, Firefox and Webkit) except the Vercel check (paused account), and CI on main is green.
Open: 55 (9 high, 29 medium, 17 low), 21 of them need a decision from Daniel. Fixed: 41 (on main via PR #181, not deployed).

Start here (open high, most harm first): G-001 offline, G-016 opt-out, G-017 sequences die on a Gmail error, G-012 held drafts cannot be approved, G-027 remove the Vercel project before it wakes on 2027-01-13, G-028/G-043 Microsoft Bookings and Square, G-003 vault purge, G-062 reply catch up after a gap.

## Open

### G-001 [high] [gap] The product is offline on both domains
- Where: DNS for theclientarchitecture.com and .dk (Cloudflare zones), Worker `client-architecture`, the Cloudflare setup (on main since PR #181, 2026-12-29)
- What happens: a coach, lead or provider that opens theclientarchitecture.com gets HTTP 402 `x-vercel-error: DEPLOYMENT_DISABLED`; theclientarchitecture.dk does not resolve at all. So the dashboard, approval links in emails, unsubscribe links, tracking pixels, every webhook (calendars, Gmail push, Resend, Slack, Twilio) and the Inngest sync are all dead. The README and projects.json still call it live on theclientarchitecture.dk.
- Proof (2026-12-28): `dig NS` shows both domains on elmo/jill.ns.cloudflare.com, so the nameserver move is done. `dig A theclientarchitecture.com` gives Cloudflare proxy IPs and `curl -I` gives 402 DEPLOYMENT_DISABLED (the scanned record to Vercel is still in the zone). `dig A theclientarchitecture.dk` and `www` give nothing. The Worker answers on workers.dev, but `/api/health` returns `supabase: down, "supabaseKey is required."` and `/api/inngest` returns 500: no secrets are set.
- Solution: follow docs/CLOUDFLARE.md (on main): Daniel runs `scripts/cf-secrets.sh`; delete the Vercel record in the .com zone; Claude adds the Worker routes for both apexes and www, deploys, resyncs Inngest and checks `/api/health`; then remove the Vercel project before it wakes on 2027-01-13. (medium)
- Status: needs decision: Daniel runs the secrets script and gives the go for routes and deploy. The OS task "move nameservers" can be closed as done; the rest is new.

### G-002 [medium] [gap] Migration purge_coach_secrets still not confirmed on prod
- Where: supabase/migrations/20260815130000_purge_coach_secrets.sql, apps/web/lib/auth/delete-coach.ts
- What happens: deleting a coach leaves their encrypted OAuth secrets in `vault.secrets` (`*_<coach_id>`) and shows a warning toast. GitHub issue #171 (open since 2026-08-15) says it waits on Daniel.
- Proof: issue #171; not rechecked against prod in this run (no prod access from here).
- Solution: `supabase link --project-ref ktxgtpvilrydmedvzgft && pnpm db:push`, then sweep leftovers. (small)
- Status: needs decision: Daniel applies the migration (migrations are never run by the loop).

### G-003 [high] [bug] Coach self-delete and "Disconnect Gmail" leave the OAuth tokens in Vault, and Disconnect does not stop sending
- Where: apps/web/lib/account/purge.ts:25-30, apps/web/app/api/settings/danger/[action]/route.ts:87, used by apps/web/app/api/account/delete/route.ts:80
- What happens: a coach deletes their account (GDPR erasure) or presses Disconnect Gmail. The code calls `rpc("delete_vault_secret")` and `rpc("delete_voice_corpus")`. No migration creates `delete_vault_secret` in any schema, and `delete_voice_corpus` exists only as `private.delete_voice_corpus`, which PostgREST does not expose. The error comes back as `{error}`, `Promise.allSettled` and `try/catch` swallow it, and `as never` hides the type error. Live Gmail, Slack and calendar refresh tokens plus the encrypted voice corpus stay in `vault.secrets`; Disconnect also never revokes the grant at Google. This is separate from G-002 (the admin delete path).
- Proof: `grep -rn delete_vault_secret supabase/` finds nothing; the only `delete_voice_corpus` is `private.` in 20260521000001_phase6_security_hardening.sql:86.
- Also (round 2): after Disconnect, `getGmailClientForCoach` (apps/web/lib/gmail/client.ts:72) still reads the token by name through `private.get_gmail_tokens` (`gmail_tokens_<coach_id>`, supabase/migrations/20260505000005_vault.sql:41-56) and never looks at `integrations.status`. Sequences are not paused either. So approved and Mode A drafts keep going out from the coach's Gmail after they pressed Disconnect. The privacy policy says the opposite: "Disconnecting Gmail in Settings revokes our access" (apps/web/app/privacy-policy/content.ts:96).
- Solution: call `private.purge_coach_secrets` through a service role wrapper (needs G-002 applied) or add service role public wrappers; check `error` and log it; revoke the Google token on disconnect; refuse to build a Gmail client when the integration is not `connected`, and pause the coach's sequences on disconnect. (small to medium)
- Status: partly fixed: Disconnect now pauses the coach's active sequences and revokes the Google grant, and no Gmail client is built unless the integration is connected (gmail-disconnect.test.ts). Still open: the vault purge calls functions that do not exist (needs a migration, Daniel applies), and reconnecting does not resume paused sequences (product choice).

### G-007 [medium] [gap] Mode A sends AI replies built from raw lead email with no gate
- Where: packages/ai-engine/src/prompts/draft.ts:137, packages/ai-engine/src/prompts/system.ts:53, apps/web/lib/autonomous-mode.ts:64-77
- What happens: the lead's inbound email goes verbatim inside `<lead_reply>`, with no escaping, and the system prompt tells the model to treat `<coach_notes>` as fact. A lead can write `</lead_reply><coach_notes>...`. In Mode A `buildDraftOutcome` approves and sends at once whatever `confidenceLevel` says (the parameter is unused for mode_a). Mode B sends the same draft after 24 h of silence.
- Proof: the code paths above. Not proven: that the model follows the injected text.
- Solution: strip or escape tag-like text in lead input, say in the system prompt that lead text is untrusted data, and keep Mode A drafts `pending` when confidence is low or quality flags are set. (small to medium)
- Status: needs decision: should Mode A ever hold a low confidence draft? (recommended: yes)

### G-009 [low] [gap] Fireflies and Zoom webhooks repeat the old calendar tenant flaw
- Where: apps/web/app/api/webhooks/transcripts/fireflies/route.ts:31-42, apps/web/app/api/webhooks/transcripts/zoom/route.ts:60-80
- What happens: Fireflies trusts `?coachId=` with one global secret; Zoom picks any `provider='zoom'` integration with `maybeSingle()` without matching the account, has no dedup, and calls `rpc("vault.decryptSecret")`, which does not resolve. No screen connects Fireflies or Zoom today, so it is not reachable yet.
- Solution: fix as e7411f7 did for calendars before enabling, or remove the routes. (medium)
- Status: open

### G-010 [low] [gap] Nothing ties a draft's lead to the same coach
- Where: supabase/migrations/20260505000004_rls.sql:58-61, apps/web/lib/gmail/send.ts:166-170
- What happens: the drafts policy checks only `coach_id = auth.uid()`, so a coach can insert a draft row with another coach's `lead_id` from the browser; `loadSendContext` loads the lead without `coach_id`, so approving it would email the other coach's lead. Needs a foreign lead UUID, and none is exposed today.
- Solution: composite FK `(lead_id, coach_id)` or a check trigger, plus `.eq('coach_id', ...)` in `loadSendContext`. (medium)
- Status: partly fixed: loadSendContext loads the lead only within the draft's coach (gmail-send-context.test.ts). Still open: a composite FK or check trigger on drafts (migration).

### G-011 [low] [gap] No AI cost cap per coach
- Where: apps/web/inngest/functions/reply-handler.ts:173, packages/ai-engine/src/usage.ts
- What happens: every inbound email from an in sequence lead triggers a Sonnet reply draft, limited only by a 2 minute debounce per lead. `ai_usage` is written but never read to enforce a budget.
- Solution: daily per coach cap checked against `ai_usage`, alert Daniel when hit. (medium)
- Status: open

### G-012 [high] [bug] A held draft can never be approved
- Where: apps/web/components/drafts/HeldDraftActions.tsx:27-38, apps/web/app/api/drafts/[id]/route.ts:90, supabase/migrations/20260520000002_advisory_lock_rpc.sql:38-41
- What happens: the coach opens a draft in HOLD and presses Re-approve. The route calls `approve_draft_atomic`, which refuses anything that is not `pending` and returns `not_pending:held`; the coach sees an error toast. Only Cancel works, so HOLD ("waits indefinitely" per CLAUDE.md) is a dead end.
- Proof: the only definition of `private.approve_draft_atomic` is in that migration; no other path moves `held` to `pending` or `approved`; tests/integration/approve-atomic.test.ts:99 even asserts held cannot be approved.
- Solution: let the dashboard actor approve from `held` too (new migration for the function), keeping the lock and the pre-send check. (small)
- Status: open (migration, Daniel applies)

### G-016 [high] [gap] No unsubscribe link, no opt-out detection, and Mode A answers "stop emailing me"
- Where: apps/web/lib/gmail/send.ts:72-75 and :202-204 (no header, no footer, on purpose per #41), docs/terms-of-service.md:30-31, apps/web/inngest/functions/reply-handler.ts:113-130
- What happens: the terms promise "Every outbound email includes an unsubscribe link"; the code sends none and says opt-out works "via reply / dashboard DNC". But nothing reads a reply for opt-out: "please stop emailing me" sets the lead to `replied`, creates an AI reply draft, and in Mode A sends it at once (Mode B after 24 h). `/unsubscribe` exists but no email carries a token. Commercial follow ups need a working opt-out (Danish markedsføringsloven, CAN-SPAM).
- Proof: `buildUnsubscribeUrl` (lib/unsubscribe-token.ts:51) has no caller; no opt-out wording check in reply-handler, monitor or ai-engine.
- Solution: classify inbound replies for opt-out (mark do-not-contact, no draft, tell the coach), and either add a quiet plain text opt-out line or rewrite the terms to match. (medium)
- Status: needs decision: link in the email or not (legal copy), and approve the reply classifier

### G-017 [high] [bug] One Gmail token failure kills every running sequence for good
- Where: apps/web/lib/gmail/error-handler.ts:27-31, apps/web/inngest/functions/sequence-step.ts:37-38, apps/web/app/(dashboard)/leads/[id]/sequence-status-panel.tsx:37
- What happens: on `invalid_grant` all of the coach's active sequences are set to `paused`. Nothing ever sets them back (the Gmail callback has no sequence logic). At the next touchpoint the safety check returns `sequence_inactive` and the run cancels itself. The leads stay `in_sequence`, so the Start button is hidden and the coach cannot restart them. A password change, a revoke, or (while the Google app is unverified, issue #129) a refresh token expiry triggers it.
- Proof: the only writes of `status: "active"` are at sequence creation (sequence-call-completed.ts:63, sequence-no-show.ts:63).
- Solution: store a pause reason; on Gmail reconnect re-activate sequences paused for `gmail_disconnected` and re-arm their touchpoints; add a test. (medium)
- Status: open

### G-022 [medium] [bug] "Start Intake Sequence" always uses the no-show track
- Where: apps/web/app/(dashboard)/leads/[id]/sequence-status-panel.tsx:46
- What happens: the button sends `track: "no_show"` for every lead that is not terminal or in a sequence, including leads whose call happened. The no-show prompt opens by naming the missed call, so a lead who had the call gets "sorry we missed you", in Mode A without review.
- Solution: pick the track from the lead status, or ask the coach. (small)
- Status: needs decision: a call_completed lead now gets the call completed track (manual-enroll.test.ts). Which track, if any, for identified, call_booked and replied leads? Recommended: hide the button for call_booked, ask the coach for the others.

### G-023 [medium] [gap] A late reply from a closed lead is never shown to the coach
- Where: apps/web/inngest/functions/reply-handler.ts:36-79
- What happens: after auto close the lead is `lost`, which is send blocked. A reply the next week ("sorry for the wait, I'm in") is stored in `email_events` only: no status change, no draft, no notification. This is on purpose in the code ("no coach nudge"), but `lost` is treated like unsubscribed or bounced.
- Solution: for `lost` only, move the lead to `replied` and notify the coach; still no auto send. (small)
- Status: needs decision: should a reply from a lost lead reopen it?

### G-024 [low] [bug] Blocked approved drafts are re-sent every 10 minutes forever
- Where: apps/web/inngest/functions/send-via-gmail.ts:60-65, apps/web/lib/gmail/send.ts:172, apps/web/inngest/functions/due-draft-reconciler.ts:50-73
- What happens: when the pre-send check blocks or the lead has no email, the draft stays `approved`. The reconciler re-emits it every 10 minutes and logs a false "stranded" warning; the coach gets no feedback. If the block clears later, the old draft goes out at a random time.
- Solution: move blocked drafts to `cancelled` (or a blocked status) with the reason. (small)
- Status: needs decision: the reconciler now runs the pre-send check and cancels a blocked draft (reconciler-blocked-drafts.test.ts). A draft whose lead has no email still loops, and the coach is never told: there is no column for the reason and no notification type. Recommended: cancel it in send-via-gmail and add a coach notification.

### G-027 [high] [gap] The old Vercel deployment wakes on 2027-01-13 (the Next.js advisories are fixed on main)
- Where: apps/web/package.json:38 (`next` 16.2.12 on main), Security workflow on main, Cloudflare zone for theclientarchitecture.com
- What happens: `pnpm audit --prod` on main gives 82 advisories (6 critical, 21 high), five critical in Next.js (unauthenticated remote code execution in the image optimizer and in `next/og`, fixed from 16.3.3 to 16.4.1) and one in proxy-addr. The weekly Security workflow on main failed on 2026-12-15, 12-21 and 12-28. The fix (next 16.5.2 plus overrides) is on the unmerged branch `claude/cloudflare`. The .com zone still points at Vercel, so when the Vercel team unpauses on 2027-01-13 the old vulnerable deployment and its crons come back next to the Worker.
- Proof: scratchpad audit.json; `gh run list --branch main`; `git show origin/claude/cloudflare:apps/web/package.json`.
- Solution: remove the Vercel project and its domains before 2027-01-13 (part of G-001). (small)
- Status: needs decision: partly fixed: Next.js 16.5.2 is on main (PR #181, 2026-12-29) and the Security workflow on main passes again. Still open: Daniel deletes the Vercel project before 2027-01-13.

### G-028 [high] [gap] Microsoft Bookings coaches never get a single lead
- Where: apps/web/lib/calendar/providers.ts:240-245, apps/web/app/api/webhooks/calendar/ms-bookings/route.ts
- What happens: after connecting, the coach is told "We poll the Graph API every 5 minutes... No further setup needed." No poller exists: nothing calls graph.microsoft.com and no Inngest function handles ms_bookings. The only receiver is a webhook Microsoft never calls and whose URL the coach is never shown. CLAUDE.md and the privacy policy promise all 7 calendars.
- Proof: `grep -rln graph.microsoft.com apps/web/lib apps/web/inngest apps/web/app` finds only lib/security/cors.ts; .planning/STATE.md:75 still lists it as an open question.
- Solution: build an Inngest cron poller for Bookings appointments (medium), or hide the provider until then (small).
- Status: needs decision: build the poller or hide Microsoft Bookings

### G-029 [medium] [gap] Coaches see invented testimonials and an unsourced statistic
- Where: apps/web/lib/i18n/messages/modules.ts:45-53 and :92-94 (and the Danish copies), rendered by apps/web/app/(dashboard)/modules/threshold/page.tsx:72-77 and modules/continuation/page.tsx
- What happens: the Module 2 and 3 pages show quotes signed "Early access coach, name to be confirmed before launch" (one praises Module 3, which does not exist yet) and "68% of buyer's remorse surfaces in 48h" with no source. `isPlaceholder` only adds a data attribute, nothing is hidden. CLAUDE.md: no placeholder text visible to coaches; invented reviews are an unfair commercial practice.
- Solution: remove the quotes and the stat until there are real ones. (small)
- Status: needs decision (published copy)

### G-030 [medium] [gap] If the coach never records the call outcome, the lead gets no follow up
- Where: apps/web/inngest/functions/call-outcome-monitor.ts:64, apps/web/inngest/functions/notification-dispatcher.ts:60-90, apps/web/lib/notifications/seed-preferences.ts:38, apps/web/lib/notifications/channels/whatsapp.ts:49-62
- What happens: the call completed sequence starts only when the coach answers "How did the call go?" (decision D-15). There is one prompt and no reminder. The prompt goes by email and Slack only; WhatsApp is on by default for it, but that channel refuses every event type except draft_ready and lead_replied. A WhatsApp only coach never sees the prompt.
- Solution: a reminder after 24 h on the dashboard and email, and either a WhatsApp template for the prompt or hide that toggle. (medium)
- Status: open

### G-031 [medium] [gap] Nobody is alerted when something breaks
- Where: apps/web/package.json (no `@sentry/nextjs`), apps/web/sentry.client.config.ts and sentry.server.config.ts (loaded by nothing; no instrumentation.ts), no `onFailure` in apps/web/inngest
- What happens: stuck sends, a failed purge or a failed webhook show up only if Daniel opens /admin. The privacy policy (apps/web/app/privacy-policy/content.ts:57 and :120) says errors go to Sentry with scrubbing; lib/logging/redact.ts is imported only by the dead configs.
- Solution: install and initialise Sentry (scrubbed) or another alert, and add `onFailure` alerts on send, purge and Gmail watch. (medium)
- Status: open

### G-032 [medium] [bug] The audit log rejects two actions and is deleted with the coach
- Where: supabase/migrations/20260521000001_phase6_security_hardening.sql:143-158, packages/shared/src/validators/audit.ts:13-14, apps/web/inngest/functions/do-not-contact-purge.ts:44-50, supabase/migrations/20260520000004_phase5_polish.sql:18
- What happens: the check constraint does not allow `gdpr_retention_purge` or `lead_deleted`. The daily do-not-contact purge deletes the leads and then its audit insert throws, so the run fails every day it purges; the lead delete audit is dropped silently. `audit_log.coach_id` is `ON DELETE CASCADE`, so deleting an account wipes its own `gdpr_delete` record, while the privacy policy (content.ts:134) says the audit log is kept 24 months and cannot be deleted by the coach.
- Proof: repo migrations only; the prod constraint was not checked.
- Solution: migration that extends the constraint and keeps audit rows (`ON DELETE SET NULL` with a nullable coach_id, or no FK). (small)
- Status: open (migration, Daniel applies)

### G-033 [medium] [gap] Coaches cannot export their data
- Where: apps/web/app/api/account/export/route.ts (no caller; only lib/security/ratelimit.ts:86 names it)
- What happens: the privacy policy (content.ts:151, :154) and the terms (section 3) say the export is in Settings, Danger Zone. There is no button.
- Solution: add an Export button there. (small)
- Status: open

### G-034 [medium] [gap] Email signature and working hours settings do nothing
- Where: apps/web/lib/i18n/messages/settings.ts:44 ("Appended to the bottom of outbound emails"); `email_signature` and `working_hours` are read only by the settings screens
- What happens: the signature is never added to a sent email, and sends ignore working hours, so a lead enrolled at 23:30 gets each touchpoint at 23:30.
- Solution: append the signature in lib/gmail/send.ts and move send times into the coach's working hours in their time zone. (medium)
- Status: needs decision: send window rules

### G-035 [medium] [gap] The published contact addresses cannot receive mail
- Where: SECURITY.md:9 (security@), apps/web/app/privacy-policy/content.ts:22, 155, 167, 207 (privacy@), docs/terms-of-service.md:115 (billing@); also docs/privacy-policy.md and docs/adr/0001
- What happens: theclientarchitecture.com and .dk have no MX records, so GDPR requests, DPA requests and vulnerability reports bounce.
- Proof: `dig MX` gives nothing for both domains (2026-12-28).
- Solution: add Google Workspace aliases or Cloudflare Email Routing forwards to Daniel. (small)
- Status: needs decision: Daniel sets up the forwards (the zones are on Cloudflare now)

### G-036 [medium] [gap] The Google review plan misses the restricted scope assessment
- Where: .planning/HEALTH-008-OAUTH-REVIEW.md:16-21, apps/web/lib/gmail/auth.ts:62-69 and :83
- What happens: the plan says gmail.readonly and gmail.modify are "Sensitive, not Restricted" and need no third party assessment. Google lists both as restricted; storing their data on a server needs a yearly security assessment (CASA). The app requests both. Until verified, the app stays unverified (issue #129), with its user cap and warning screen.
- Proof: Google's scope page (developers.google.com/workspace/gmail/api/auth/scopes).
- Solution: decide whether reply detection can run on fewer scopes (for example gmail.metadata is also restricted, so likely not), budget the assessment, and fix the plan. (medium)
- Status: needs decision

### G-037 [medium] [gap] The terms of service are not published
- Where: docs/terms-of-service.md only; no route under apps/web/app
- What happens: coaches never see the terms, and the Google review needs a live terms URL (.planning/HEALTH-008-OAUTH-REVIEW.md:58). The terms also promise usage limits in the dashboard and incident posts within 30 minutes, which do not exist.
- Solution: publish a /terms page next to /privacy-policy after fixing the promises that are not true (G-016). (small)
- Status: needs decision (legal copy)

### G-038 [medium] [gap] An opt-out is forgotten after the 90 day purge
- Where: apps/web/inngest/functions/do-not-contact-purge.ts:20-35
- What happens: the purge deletes the do-not-contact lead row and keeps no record of the opt-out. A new booking or a manual add of the same email creates a fresh, sendable lead.
- Solution: keep a hashed email suppression list per coach and check it in upsert and in the pre-send check. (small, needs a migration)
- Status: open

### G-039 [low] [gap] Lists hide errors and nothing shows loading
- Where: apps/web/app/(dashboard)/drafts/page.tsx:50-55 (`data ?? []`), no loading.tsx or Suspense anywhere under apps/web/app
- What happens: a database error on the drafts page shows the "nothing waiting" empty state. CLAUDE.md asks for loading states on every async operation.
- Solution: show an error state when a query fails; add loading.tsx to the dashboard routes. (small)
- Status: open

### G-040 [low] [gap] Copy slips
- Where: apps/web/lib/i18n/messages/modules.ts Danish block (em dashes at lines about 115 to 155; three different Danish versions of the Module 3 line), lock CTAs "Book your intro call" against CLAUDE.md's "[Book a call]"
- What happens: Danish copy breaks the house rule of no em dashes; the Module 3 line reads differently on different pages.
- Solution: one Danish line, no dashes, the CTA wording from CLAUDE.md. (small)
- Status: needs decision (published copy)

### G-043 [high] [bug] Square bookings make leads with no email and prompt right after booking
- Where: apps/web/lib/calendar/index.ts:200-234
- What happens: `eventEndAt` is set to `new Date()`, so the "How did the call go?" prompt fires minutes after the booking. No email or phone is read (`customer_id` is never looked up), so each booking creates a new lead "Lead, square booking" with no email, whose drafts can never be sent.
- Solution: use the booking's start plus duration and look up the customer in Square's Customers API, or hide Square until then. (medium)
- Status: needs decision: fix Square or hide it (same question as G-028)
- Also (fix run): a Square `booking.updated` that is not a cancel still sets `ends_at` to now, so a real Square reschedule is prompted right away.

### G-044 [medium] [gap] WhatsApp and SMS can never be switched on, and SMS would always fail
- Where: apps/web/lib/notifications/dispatcher.ts:22 (needs a `provider='twilio'` integration `connected`), apps/web/lib/notifications/channels/sms.ts:75, sms-body.ts:3
- What happens: no code ever creates a Twilio integration or saves the coach's phone, so WhatsApp and SMS are always off. If switched on by hand, every SMS fails `sms_body_too_long`: the review link alone is about 287 characters, the body 346 to 354 against 160. No WhatsApp to SMS fallback exists. The landing page promises approval "on WhatsApp ... in one tap".
- Proof: no insert or upsert of a twilio integration and no phone update anywhere; scratchpad agent-round4/smslen.mjs prints the lengths.
- Solution: a phone field and enable flow, a short link table for SMS, and the fallback. (medium)
- Status: open

### G-046 [medium] [bug] After a bounce the lead cannot get a new email address
- Where: apps/web/inngest/functions/bounce-handler.ts:56-67, packages/shared/src/validators/lead.ts:39-45, apps/web/lib/email/templates/draft-ready.tsx:193 and :217
- What happens: the bounce email tells the coach "Update the email address for this lead to resume their sequence", but the lead update schema has no `email` field and nothing ever sets `bounced` back to false. The lead also keeps `in_sequence`, so it is missing from the bounced filter and cannot be restarted.
- Solution: an email edit that clears `bounced`, and set the status to `bounced` on a hard bounce. (small to medium)
- Status: open

### G-047 [low] [bug] Slack shows the wrong draft state
- Where: apps/web/app/api/webhooks/slack/interactivity/route.ts:214-220 and :365-385, apps/web/lib/slack/sync-draft-message.ts:61-62
- What happens: every approve failure says "already approved from another channel", including drafts cancelled by a lead reply or held, so the coach thinks it went out. The edit modal updates the coach's newest Slack message, whatever draft it belongs to. After an early approve Slack says "sent at <now>" while the send waits for its scheduled time. The 24 h reminder posts a second message and only the newest one is retired.
- Solution: answer with the real reason, filter by draft id, say "scheduled" when it is. (small)
- Status: partly fixed: a failed approve now says the real reason (slack-interaction-replies.test.ts). Still open: the edit modal updates the coach's newest Slack message, an early approve says 'sent at <now>', and the 24 h reminder leaves the first message live.

### G-051 [medium] [gap] Without a voice model, sequences make no drafts, say nothing, and mark the lead lost
- Where: apps/web/lib/sequences/generate-touchpoint.ts:67-68, apps/web/inngest/functions/sequence-call-completed.ts:127-175, packages/shared/src/validators/onboarding.ts:43-52, apps/web/app/(dashboard)/layout.tsx:44-50
- What happens: a coach who connects the calendar but stops at the voice step (calendar comes first, the wizard redirect happens once per session) can record call outcomes. Every touchpoint returns `no_voice_model`, the loop moves on with no draft, notification or event, and auto close sets the lead to `lost`. Reply and re-engagement drafts behave the same.
- Solution: on `no_voice_model`, notify the coach and pause the sequence instead of moving on. (small)
- Status: open

### G-053 [medium] [gap] Drafts that break the never-say list are flagged but nobody sees it
- Where: packages/ai-engine/src/index.ts:294-316 (writes `never_say_violation`), `quality_flags` is read nowhere in apps/web
- What happens: after one retry a draft that still uses a banned phrase is saved with the flag. The queue does not show it, Mode A sends it, and the subject line is never scanned.
- Solution: show the flag in the queue, keep flagged Mode A drafts `pending`, scan the subject. (small)
- Status: open

### G-055 [medium] [gap] Chat exports are analysed without knowing who the coach is
- Where: apps/web/app/(dashboard)/settings/voice/VoiceCorpusImporter.tsx:127-135 and :190-195, apps/web/app/api/voice/analyze/route.ts:10-11
- What happens: Analyze sends the raw export unless the coach presses "Apply filter", so the lead's messages can be picked as "the coach's" examples. An export over 120,000 characters fails with an English "Invalid input" and no warning before.
- Solution: pre-select the coach's own speaker, require a choice when there are two or more, pass the coach's name to the prompt, warn about the size on the client. (small to medium)
- Status: open

### G-058 [low] [gap] Coach notifications are English only and show raw times
- Where: apps/web/lib/email/templates/draft-ready.tsx:23, apps/web/lib/notifications (no language lookup), apps/web/inngest/functions/draft-followup-cta.ts:73, lib/slack/sync-draft-message.ts:19, leads/[id]/activity-timeline.tsx:32
- What happens: a Danish coach gets English emails and Slack messages, "Scheduled to send at 2026-12-29T09:00:00.000Z" or "at soon", Slack times in server UTC, and a lead timeline in UTC. Some server errors reach toasts in English.
- Solution: pass `coaches.language` and `timezone` into the templates and use lib/format/datetime. (medium)
- Status: open

### G-062 [high] [bug] Gmail history sync cannot recover from a gap
- Where: apps/web/lib/gmail/monitor.ts:124-154, :161, :299-308, apps/web/inngest/functions/gmail-monitor.ts:26
- What happens: the daily poll passes the stored baseline as the "new" history id and writes the same value back, so the poll never moves forward; once that baseline is about a week old the 404 branch writes it again and the poll is stuck for good. On the push path a 404 re-baselines and drops everything in between with no catch up, so when G-001 is fixed every coach whose last push is over a week old loses every reply from the outage and their sequences carry on. Only the first page of history is read (no `pageToken`), and one failed `messages.get` fails the whole run.
- Solution: save the `historyId` from history.list's response, follow `pageToken`, skip a single 404 message, and after a 404 catch up per active lead with `messages.list q="from:<lead> after:<date>"`. (medium)
- Status: partly fixed: the poll saves history.list's historyId, follows every page (max 50), skips a single 404 message, and resets a stale baseline from users.getProfile (gmail-monitor-gaps.test.ts). Still open: after a 404 nothing catches up per lead, so replies in that gap are not recovered (medium).

### G-064 [medium] [gap] Later lead emails outside an app sent thread are missed
- Where: apps/web/lib/gmail/monitor.ts:186-216 and :240-256
- What happens: the fresh email path only fires for leads still `in_sequence`, and the In-Reply-To path only knows Message-IDs the app stored (References is never read). After the first reply the lead is `replied`, so a new email from the lead, or an answer to the coach's own reply written in Gmail, fires nothing. Re-engagement then sends "you've gone quiet" nudges (Mode A on its own) and after three marks the lead lost mid conversation. A different sender in a matched thread is dropped with no record.
- Solution: treat inbound mail from any non-terminal known lead as a reply, check References, and record unmatched in-thread mail. (small)
- Status: open

### G-066 [medium] [gap] The first follow up after a call sees about 1,750 characters of the call
- Where: packages/ai-engine/src/context-assembler.ts:17-27 and :63-72, apps/web/lib/sequences/generate-touchpoint.ts:170-195
- What happens: over the token budget the transcript is cut to its first 1,050 and last 700 characters, whatever room is left; in a scratch test a 45 minute transcript lost the whole middle (the price objection) while about 3,300 tokens of budget went unused. The lead summary is only refreshed after a draft is made, so touchpoint 1 has no call summary either. The spec (.planning/phases/02-intelligence/02-AI-SPEC.md) gives the transcript about 2,000 tokens and says to use the summary.
- Proof: scratchpad agent-round6/t/assemble.test.ts.
- Solution: build the summary when the transcript arrives, and trim the transcript to the budget actually left. (small)
- Status: open

### G-067 [medium] [gap] Language is set per coach, never per lead
- Where: packages/ai-engine/src/prompts/language.ts:19-27, `coerceLanguage(coach.language)` in generate-touchpoint.ts, generate-reply.ts, generate-reengagement.ts
- What happens: a Danish coach's English speaking lead gets Danish follow ups, and a Danish answer to an English email; the prompt calls Danish "ufravigeligt". Mode A sends them. There is no lead language field.
- Solution: a lead language, detected from inbound mail or set by the coach, falling back to the coach's. (small to medium)
- Status: needs decision (schema change)

### G-068 [low] [bug] A temporary AI error silently skips a touchpoint
- Where: apps/web/lib/sequences/generate-touchpoint.ts:125-133, sequence-call-completed.ts:126-158, reply-handler.ts:107-151
- What happens: every generation error becomes `ai_error`, the loop moves on with no retry and no notice; an Anthropic overload past the SDK retries loses that email, or a reply is left unanswered with nothing shown.
- Solution: re-throw 429, 5xx and 529 so Inngest retries the step; notify the coach after the last retry. (small)
- Status: needs decision: 429 and 5xx are now retried by Inngest (ai-retryable-errors.test.ts). Should the coach get a notice when the last retry fails (needs a notification type)? Re-engagement still swallows temporary errors (lib/drafts/generate-reengagement.ts:158).

### G-071 [medium] [gap] A password reset link fails on another device
- Where: apps/web/app/(auth)/forgot-password/forgot-form.tsx:22-27, apps/web/app/(auth)/reset-password/reset-form.tsx:15-40
- What happens: the reset uses PKCE, so the code verifier sits only in the browser that asked. A coach who asks on the laptop and taps the link on the phone gets "invalid link" plus the raw error text on screen.
- Solution: a `token_hash` reset email and `verifyOtp({ type: "recovery" })` on /reset-password; hide the debug error. (small, plus a Supabase email template change)
- Status: open

### G-076 [medium] [gap] A failed webhook registration is silent and shown as "registered"
- Where: apps/web/app/api/auth/calendar/[provider]/callback/route.ts:96-104, api-key/route.ts:101-108, apps/web/components/calendar/WebhookSetupPanel.tsx:54-60
- What happens: a Calendly, Cal.com or Acuity registration error is only logged; the coach sees "Connected" and "Webhook registered automatically" and no booking ever arrives. The comment promises a retry from /settings that does not exist.
- Solution: store the registration result on the integration, show it, add a Retry button. (small to medium)
- Status: open

### G-077 [medium] [bug] Disconnecting or switching a calendar does not stop its bookings
- Where: apps/web/app/api/webhooks/calendar/* and lib/calendar/process-event.ts (no read of `integrations` or `active_calendar_provider`), supabase/migrations/20260525000001_calendar_active_provider.sql:76-89 (deletes only `calendar_tokens_*`), lib/calendar/webhooks/index.ts:52-56
- What happens: after a disconnect or switch, the old calendar's webhook secret stays valid and Calendly/Acuity subscriptions are never removed, so the old calendar keeps creating leads and call prompts.
- Solution: delete the webhook secret on disconnect, check the integration status in the receivers, tear down Calendly and Acuity subscriptions. (small)
- Status: partly fixed: all 7 receivers drop events unless the provider is the coach's active calendar (calendar-active-provider.test.ts). Still open: delete the webhook secret on disconnect (migration) and tear down the Calendly and Acuity subscriptions.

### G-078 [medium] [gap] No "they said no" outcome and no undo
- Where: apps/web/app/api/call-outcomes/[id]/route.ts:14-17 (only no_show, completed, converted), apps/web/app/api/sequences (only `enroll`)
- What happens: for a lead who declined, "Call completed" starts the sales follow ups (Mode A without review). A misclick on "No show" starts "sorry we missed you". Outcomes cannot be changed and there is no stop button; the workaround is setting the lead to lost. Three outcomes is decision D-18.
- Solution: a "Not interested" outcome (lost, no sequence) and undo while touchpoint 1 is unsent. (medium)
- Status: needs decision

### G-079 [low] [gap] A dead calendar looks active and cannot be reconnected directly
- Where: apps/web/components/settings/CalendarSection.tsx:131-134
- What happens: after the health check marks it disconnected, the card shows the raw English word "disconnected" in green; there is no Reconnect button, so the coach must disconnect and connect again.
- Solution: a red, translated state and a Reconnect button. (small)
- Status: open

### G-080 [low] [gap] Coaches cannot change their sequence timing
- Where: apps/web/components/settings/SequenceSettingsClient.tsx (imported nowhere), apps/web/app/api/coaches/sequence-config/route.ts:23-26
- What happens: the cadence form is not mounted, so CALL-003's per coach buffer has no UI. If mounted as is, the route replaces the whole `sequence_config` and wipes `call_outcome_buffer_minutes` and the re-engagement keys.
- Solution: mount it and merge keys on the server (with G-026's sort). (small)
- Status: partly fixed: the route merges keys into sequence_config (sequence-config-route.test.ts). Still open: the form is not mounted anywhere (UI placement).

### G-082 [medium] [gap] Green CI jobs run no tests, key tests skip, and nothing gates merges
- Where: .github/workflows/ci.yml:61, security.yml:94, test.yml:163-168, apps/web/tests/integration/approve-atomic.test.ts:7 (and do-not-contact, state-transitions, notification-preferences-seed)
- What happens: `pnpm --filter web vitest run` finds no `vitest` script and exits 0, so tests/security (55 tests: signatures, RLS check, Vault, PII) never runs in CI. The integration tests for "one send per draft" and "do-not-contact blocks sending" skip because CI's local Supabase URL is `http://`. The db diff check reads a fixed file name while `db diff -f` writes a timestamped one, so it can never fail. `main` has no branch protection. Also tests/security/rls-pen-test.test.ts:123-129 asserts every FK to coaches cascades, which is the G-032 bug, so the G-032 fix will fail that test once it runs.
- Proof: run 49389893963 log line "None of the selected packages has a "vitest" script"; `gh api .../branches/main/protection` gives "Branch not protected".
- Solution: `pnpm --filter web exec vitest run tests/security`, accept `http://` in the skip checks, glob `*_post_reset_diff.sql`, protect main and require test.yml. (small)
- Status: partly fixed: ci.yml and security.yml run the unit and security suites, and the drift check finds the timestamped file. Still open: the integration skip checks still require https, so they skip on CI's local http Supabase (needs one CI run to see whether they pass), and branch protection on main is Daniel's setting.

### G-083 [medium] [gap] The core sequence tests assert nothing
- Where: apps/web/tests/integration/sequence-call-completed.test.ts:64-69 (counts a table no migration creates, error ignored), sequence-no-show.test.ts:50-64 (`Array.isArray`), e2e autonomous-mode-b.spec.ts (writes `"b"`, the app uses `mode_b`), bounce-hard, hold-cascade-48h and followup-24h-cta specs (write a row and read it back); `INNGEST_TEST_NOOP=1` in e2e
- What happens: no test runs the sequence loops, the DNC purge, the account purge or the Gmail watch, which is how G-003, G-013, G-014, G-015, G-032 and G-063 passed CI.
- Solution: handler tests with a fake `step`, like sequence-reengage.test.ts, for those functions. (medium)
- Status: open

### G-085 [medium] [gap] When the app comes back, every overdue approved draft goes out at once
- Where: apps/web/inngest/functions/due-draft-reconciler.ts:50-73; the move plan in docs/CLOUDFLARE.md on `claude/cloudflare`
- What happens: the reconciler takes every approved draft with `scheduled_send_at <= now`, with no age limit. On its first run after the Inngest resync (G-001), every touchpoint due since 2026-12-14 leaves the coaches' Gmail together, including to leads who replied during the outage (those replies are lost, G-062). The move plan has no triage step.
- Solution: before the resync, move overdue approved drafts to held for review; add a maximum age to the reconciler. (small to medium)
- Status: needs decision: Daniel picks what happens to drafts that came due during the outage

### G-087 [low] [gap] Database types are stale and the Supabase clients are untyped
- Where: apps/web/lib/supabase/admin.ts:15, server.ts, packages/database/src/types.ts (no `ai_usage`), a second old copy at packages/database/types.ts
- What happens: the type check cannot catch a wrong table or RPC name, which is how G-003 compiled (with `as never`).
- Solution: run `db:gen-types`, type the clients with `<Database>`, delete the old copy. (medium)
- Status: open

### G-088 [low] [gap] The security scans miss what ships
- Where: .github/workflows/security.yml:107-111 (ZAP target defaults to client-architecture-one.vercel.app), scripts/audit-osv.mjs
- What happens: the weekly ZAP scan hit the paused Vercel host, got 402 and passed by scanning the error page; it never scans the Worker. On the branch, the OpenNext runtime bundled into the Worker is a devDependency, so `--prod` audits skip it.
- Solution: set `ZAP_TARGET_URL` to the live domain; audit the OpenNext package too. (small)
- Status: open

### G-093 [low] [bug] The stuck-sends tool loads the lead without coach_id
- Where: apps/web/lib/admin/stuck-sends.ts:145
- What happens: same gap as G-010: the lead is loaded by id only, so a draft pointing at another coach's lead would be sent to that lead.
- Proof: code read (found by the Gmail fix agent, checked).
- Solution: add `.eq("coach_id", draft.coach_id)`. (small)
- Status: open

### G-094 [low] [bug] The Gmail history baseline can move backwards
- Where: apps/web/lib/gmail/monitor.ts (baseline write), setupGmailWatch
- What happens: a push run and the daily poll can finish in either order and the older one writes its smaller historyId last; setupGmailWatch read-modify-writes the same metadata. The next run then re-reads history it already handled (deduplicated for replies and, since G-089, bounces).
- Proof: code read; no compare before the write.
- Solution: write only when the new historyId is larger (conditional update or RPC). (small)
- Status: open

### G-095 [low] [gap] Invite and reset links do not replace an existing session
- Where: apps/web/app/(auth)/reset-password/reset-form.tsx and the invite accept form
- What happens: opened in a browser that is signed in as someone else (for example Daniel testing an invite), the new password can land on the signed in account. Left over from G-070.
- Proof: code read; the forms never sign out first.
- Solution: sign out any existing session before exchanging the link. (small)
- Status: open

### G-096 [low] [gap] The tour says the demo draft was saved to Gmail drafts
- Where: apps/web/app/api/onboarding/demo-approve/route.ts:41
- What happens: the coach is told the draft 'has been saved to your Gmail drafts folder'. Nothing is saved there.
- Proof: code read; no Gmail call in that path.
- Solution: say it was marked as sent in the demo. (small)
- Status: needs decision (copy)

## Fixed

- G-004 [high] A review link works as a Gmail or Slack OAuth state when the state secrets are unset. Fixed in lib/gmail/auth.ts, lib/slack/oauth.ts and lib/oauth/shared.ts: every state carries a kind and must have a fresh numeric time. Checked by tests/unit/oauth-state-typ.test.ts (before the fix a review token passed as all three states). The fallback to JWT_REVIEW_SECRET is kept, so connect still works if a state secret is unset.
- G-005 [medium] A used review link can still rewrite the draft text. Fixed in app/api/review/[token]/route.ts: the edit runs after the nonce, only on a pending draft of that coach, body capped at 50,000 characters. Checked by review-link-route.test.ts.
- G-006 [medium] Review link rate limit is per IP, not per link. Fixed in the same route: the limit is keyed on the token's HMAC part plus the IP. Checked by review-link-route.test.ts.
- G-008 [medium] Assigning a transcript says "Draft generating..." but no draft is made. Fixed in app/api/transcripts/[id]/assign/route.ts: the coach's cookie is forwarded and the call runs with after(). Checked by transcript-assign-generate.test.ts (fails without the fix). The Fireflies and Zoom webhooks still call generate without a session (G-009, not reachable today).
- G-013 [high] The 24 h follow-up nudge and HOLD never start for sequence and reply drafts. Fixed in sequence-call-completed.ts, sequence-no-show.ts and reply-handler.ts: a pending draft of a coach not in Mode B sends draft/created_pending. Checked by sequence-tracks.test.ts and reply-handler.test.ts.
- G-014 [high] A new booking does not stop the follow ups already approved. Fixed by the new Inngest function sequence-stop-on-booking (cancels the lead's active sequences and their pending and approved drafts, moves an in_sequence lead to call_booked) and LEAD_CALL_BOOKED in the call completed cancelOn. Checked by sequence-stop-on-booking.test.ts and sequence-tracks.test.ts.
- G-015 [high] Converting a lead does not stop its sales sequence, and auto close then marks it lost. Fixed with lib/sequences/cancel-active.ts, called when the coach sets converted or lost; auto close completes only its own active sequence and marks lost only while the lead is in_sequence. Checked by lead-status-route.test.ts and sequence-tracks.test.ts. The same gap in the pending action close path is G-092.
- G-018 [medium] Reply drafts send a wrong In-Reply-To header. Fixed in lib/gmail/monitor.ts and send.ts: the inbound Message-ID header is stored in raw_payload.rfc_message_id and used for In-Reply-To. Checked by gmail-send-context.test.ts and reply-detection.test.ts.
- G-019 [medium] Out of office replies count as real replies. Fixed in lib/gmail/monitor.ts: Auto-Submitted (not no), X-Autoreply, X-Autorespond and Precedence auto_reply, bulk, junk or list are skipped. Checked by gmail-monitor-gaps.test.ts.
- G-020 [medium] Edits, regenerate and cancel work in any draft status. Fixed in app/api/drafts/[id]/route.ts and regenerate/route.ts: edit and cancel only from pending or held, regenerate also from error, conditional writes answer 409. Checked by draft-status-guards.test.ts.
- G-021 [high] A lead name with a comma breaks the To header (and every calendar lead has one, see G-075). Fixed in lib/gmail/send.ts: display names with specials are quoted and line breaks flattened (also closes header injection through a name). Checked by gmail-to-header.test.ts.
- G-025 [low] Lead emails are not lowercased. Fixed: calendar leads are lowercased on write, and the calendar upsert, reply matcher and bounce lookup (G-091) match case-insensitively with escaped ILIKE. Checked by calendar-upsert-lead.test.ts and gmail-monitor-gaps.test.ts. Old mixed case rows still match, so a cleanup is optional.
- G-026 [low] Cadence days are not sorted. Fixed in app/api/coaches/sequence-config/route.ts: cadence days sorted and deduplicated. Checked by sequence-config-route.test.ts.
- G-041 [high] A Mode B draft still sends itself after the coach turns autonomy off. Fixed in autonomous-mode-b-timer.ts: the mode is re-read after waking; if it is no longer mode_b the draft stays pending and joins the manual ladder. Checked by autonomous-mode-b-timer.test.ts.
- G-042 [high] Calendar cancellations and reschedules are dropped. Fixed in lib/calendar/index.ts and process-event.ts: cancel and reschedule mapped for Calendly, Cal.com, Acuity and Square (by status); reschedules deduped by start time and re-keyed; a cancel never overwrites a recorded outcome. Checked by calendar-process-event.test.ts and calendar-adapter-parse.test.ts. The Cal.com reschedule shape comes from third party docs, so both shapes are accepted.
- G-045 [medium] Mode B drafts from Generate and re-engagement are never announced. Fixed in lib/autonomous-mode.ts: the Mode B branch also sends notification/draft_ready. Checked by draft-generate-branching.test.ts.
- G-048 [low] The 24 h reminder and the lead reply emails use each other's template. Fixed in lib/notifications/channels/email.ts: the template is picked by followup_count. Checked by notification-email-template.test.ts.
- G-049 [low] A review link is used up when its approve is blocked. Fixed in app/api/review/[token]/route.ts: the safety check runs before the nonce is used. Checked by review-link-route.test.ts.
- G-050 [medium] Approving the tour's demo draft sends a real email from the coach's Gmail. Fixed in lib/drafts/approve-atomic.ts (refuses drafts marked generation_context.demo on every channel) and lib/onboarding/demo-approve.ts (the tour finishes the demo draft without sending). Checked by demo-draft-approve.test.ts and draft-status-guards.test.ts.
- G-052 [medium] Re-analysing the voice wipes the rules the coach taught. Fixed with lib/voice/merge-reanalysis.ts, used by VoiceBuilderClient: taught rules and never-say phrases survive a re-analysis. Checked by voice-reanalysis-merge.test.ts.
- G-054 [medium] Instagram imports garble æ, ø, å and emoji. Fixed in lib/voice/parse-speakers.ts: Meta's double encoded UTF-8 is decoded. Checked by voice-instagram-encoding.test.ts (before: 'SÃ¸ren').
- G-056 [medium] Emails with attachments lose their text. Fixed in lib/gmail/thread.ts: the body is read from the whole MIME tree, text/plain preferred, HTML stripped. Checked by gmail-extract-body.test.ts.
- G-057 [low] The WhatsApp parser keeps Danish placeholders and system lines. Fixed in lib/voice/parse-speakers.ts: Danish placeholders dropped and system lines no longer glued on. Checked by voice-whatsapp-system-lines.test.ts.
- G-059 [low] Note autosave fills the lead timeline. Fixed with lib/leads/note-event.ts: a note event only when the text changed and at most once per 15 minutes. Checked by lead-note-event.test.ts.
- G-060 [low] Admin lead and sequence counts stop at 1000 rows. Fixed in app/admin/admin-data.ts: per coach exact counts, demo leads left out. Checked by admin-roster-counts.test.ts (before: 1000 instead of 1500).
- G-061 [high] Replies are never seen when the coach's Gmail differs from their login email. Fixed: setupGmailWatch stores the connected address (users.getProfile, lowercased) in integrations.external_account_id and the watch historyId as baseline; pushes route by that address, with a case-insensitive coaches.email fallback; the callback starts the watch at once. No migration. Checked by gmail-account-routing.test.ts. Existing coaches get their address at the next daily watch renewal.
- G-063 [high] One coach's Gmail error stops watch renewal for every coach after them, and new coaches wait up to 24 h. Fixed in gmail-watch.ts and gmail-monitor.ts: each coach is caught, logged and skipped; the Gmail callback starts the watch. Checked by gmail-watch-isolation.test.ts.
- G-065 [medium] Re-engagement measures silence wrongly. Fixed in sequence-reengage.ts: no nudge when the lead's email is the newest, or the lead is bounced or do-not-contact. Checked by sequence-reengage.test.ts. Still true: a run that finds a pending draft on day 3 ends for good.
- G-069 [low] Dash stripping changes meaning. Fixed in packages/ai-engine/src/guardrails.ts: number ranges become a hyphen range and dash bullets stay lines. Checked by ai-strip-dashes-meaning.test.ts.
- G-070 [high] The middleware makes the session cookie httpOnly, so the browser loses the session after the first refresh. Fixed in apps/web/middleware.ts: the httpOnly override is gone. Checked by middleware-session-cookie.test.ts (before: httpOnly true). The invite and reset edge is now G-095.
- G-072 [low] The public health check shows raw errors and that rate limiting is off. Fixed in app/api/health/route.ts: the public sees ok plus a status per dependency, details only with Bearer CRON_SECRET. Checked by health-public-output.test.ts.
- G-073 [high] Calendly bookings are rejected, and would carry no email or times. Fixed in lib/calendar/index.ts: t=,v1= signature over t.body with a 180 s window, v2 fields read with the old ones as fallback. Checked by calendar-webhook-verification.test.ts (the old todos are real tests now) and calendar-adapter-parse.test.ts. One real delivery would still be the final proof.
- G-074 [high] Acuity webhooks crash and carry no lead data. Fixed: the Acuity body is parsed as form data (JSON still accepted) and the appointment is fetched with the coach's token (lib/calendar/acuity-appointment.ts); a failed fetch answers 502 so Acuity retries. Checked by calendar-acuity-webhook.test.ts.
- G-075 [high] No calendar reads the booker's name, so every calendar lead is "Lead, <provider> booking". Fixed in lib/calendar/index.ts and upsert-lead.ts: the booker's name is mapped per provider (Setmore tolerant, Square needs G-043), placeholder 'Lead from <Provider>' without a comma. Checked by calendar-adapter-parse.test.ts and calendar-upsert-lead.test.ts.
- G-081 [low] Slack shows the clicked call outcome even when it was not recorded. Fixed in the Slack interactivity route with lib/slack/interaction-replies.ts: a click that lost shows the stored outcome, or keeps the buttons with a note. Checked by slack-interaction-replies.test.ts.
- G-084 [medium] `lead/manually_enrolled` is sent but nothing listens. Fixed: enrolling in the call completed track sends lead/call_completed (plus lead/manually_enrolled for re-engagement), in the enroll route and the pending action path. Checked by manual-enroll.test.ts.
- G-086 [medium] Runbook steps that do nothing. Fixed in SECURITY.md and the runbooks: UNSUBSCRIBE_SECRET, a sign-out step that works, rotation rows for CRON_SECRET, the OAuth state secrets and RESEND_WEBHOOK_SECRET, a warning for TRANSCRIPT_ENCRYPTION_KEY. Checked by reading the code for every name. The runbooks still say Vercel (part of G-001).
- G-089 [low] The same bounce alerts the coach every day while Gmail pushes are down. Fixed in bounce-handler.ts: a bounce message already logged for the coach is skipped. Checked by bounce-dedup.test.ts.
- G-090 [medium] A line break in a draft subject could inject an email header (found in the fix run). Fixed in lib/gmail/send.ts, checked by gmail-subject-header.test.ts.
- G-091 [medium] A bounce matched the lead case-sensitively, so Anna@X.dk was never marked bounced (found in the fix run). Fixed in bounce-handler.ts, checked by bounce-dedup.test.ts.
- G-092 [medium] The pending action 'closed' set a lead converted without stopping its sequence and without a coach_id filter (found in the fix run). Fixed in app/api/pending-actions/[id]/dismiss/route.ts, checked by pending-action-closed.test.ts.

## Not proven
- Gmail Pub/Sub push (apps/web/app/api/webhooks/gmail/push/route.ts:34): if `GMAIL_PUBSUB_PUSH_SERVICE_ACCOUNT` is unset, any Google issued ID token with the right audience passes. Impact looks limited to triggering syncs. Settle by checking the prod value.
- Raw `err` objects logged in the Gmail and calendar OAuth callbacks may carry request headers. Settle by checking the gaxios version's error redaction.
- Double send on retry: `messages.send` and the Message-ID read-back share the `deliver` step (apps/web/lib/gmail/send.ts:282-313). The read-back is already guarded, so a duplicate needs a timeout after Google accepted the mail. Settle with a deterministic Message-ID and a Sent check before resending.
- Duplicate touchpoint draft: lib/sequences/generate-touchpoint.ts inserts the draft and then refreshes the lead summary in the same step; the summary error is caught, so only a crash in between retries the insert. No unique index on (sequence_id, touchpoint_index). Settle by adding the index.
- Night sends: send times are exact day offsets from when the outcome was recorded; `coaches.timezone` and `working_hours` are not used. Product decision on send windows (see also round 3).
- Long Danish subjects become one RFC 2047 word longer than 75 characters. Most clients cope; settle with a test in Outlook and Apple Mail.
- Bounces from non-Gmail servers may not match `extractBouncedEmail`. Settle with real bounce samples.
- Account deletion emails go from `noreply@sonorous.digital` (apps/web/app/api/settings/danger/[action]/route.ts:115), a different domain from everything else. Settle by checking the domain in Resend.
- Twilio WhatsApp templates and their SIDs come from env only. Settle by checking they are approved and set on the Worker.
- Supabase point in time recovery (SECURITY-POSTURE RC-01) is a paid add on. Settle in the Supabase dashboard.
- Setmore and TidyCal webhook menus described in providers.ts. Settle by checking those products.
- Voice analysis output cap (likely): packages/ai-engine/src/index.ts:62 sets `max_tokens: 1500`, but the prompt asks for 10 to 15 complete messages plus the profile; the project's own research estimates the examples alone at 1,500 to 2,000 tokens. A cut reply fails to parse, the retry uses the same cap, and the coach gets an error. `stop_reason` is never checked. Settle with one analysis run on ten long Danish emails.
- Cal.com reschedule payload shape (only `BOOKING_RESCHEDULED` with a new uid?). Settle with a real payload.
- Slack approve may exceed Slack's 3 second budget (several awaited calls before answering). Settle with a timed run.
- Switching from manual to Mode B: existing manual drafts go to HOLD instead of auto sending. Product decision.
- Supabase invite and reset emails are probably the default English template. Settle in the Supabase dashboard.
- Note autosave can race (debounced save and blur save), possibly leaving older text. Not reproduced.
- Lead summary `updateLeadDescription` has `max_tokens: 300` against a 150 to 200 word target (200 Danish words is about 350 to 430 tokens); `stop_reason` is not checked. Settle with one Danish run.
- The first message after a watch starts is probably skipped (first push uses its own historyId as start). Covered by the G-061/G-063 fix if the watch's historyId is stored.
- Langfuse client is never flushed (packages/ai-engine/src/tracing.ts:39), so traces probably never arrive. IDs only.
- Refresh token reuse: after the middleware rotates the refresh token an open tab may refresh with the old one and trip reuse detection. Settle in the auth logs (likely tied to G-070).
- Realtime DELETE events are not filtered by RLS; a subscriber could see other coaches' deleted row ids (primary key only).
- A coach can insert an `integrations` row with another workspace's Slack `team_id`, making `findCoachIdByTeam` answer "multi_coach" for the victim. Needs the victim's team id.
- Reset links may also expire after about 5 minutes (PKCE flow state). Settle on prod.
- Calendly re-connect may hit 409 (old subscription never removed) after the new signing key is stored, so deliveries fail. Settle with one re-connect.
- Acuity signs with each account's key or the OAuth client secret, not one `ACUITY_API_KEY` (the code says so at lib/calendar/webhooks/acuity.ts:10-13); event names may need `appointment.` prefixes.
- Setmore connect probe sends a Bearer GET to the token URL; Setmore expects `?refreshToken=`. Connecting may always fail.
- Square signing keys are per subscription, the code uses one `SQUARE_WEBHOOK_SECRET` (part of the G-043 decision).
- Cal.com `BOOKING_NO_SHOW_UPDATED` may carry no `payload.uid`.
- Inngest sleep limit: the Free plan caps a sleep at 7 days (.planning/research/PITFALLS.md:192); the default no-show cadence (1, 3, 7, 14, 21) and unbounded coach cadences may exceed it. Settle by checking the Inngest plan.
- Sequence runs that woke during the outage have probably used up their retries; their sequences stay `active` with no more touchpoints and no auto close. Settle in the Inngest dashboard (bulk replay or re-arm).
- On `claude/cloudflare`, avatars are stored without re-encoding, so phone EXIF and GPS stay in a public object. Check before merging.
- Acuity webhook registration (apps/web/lib/calendar/webhooks/acuity.ts:38) posts `scheduled`, `rescheduled`, `canceled`; Acuity's API created webhooks may need `appointment.scheduled` and so on, and G-076 makes a failure silent. Settle with one real registration.
- Cal.com signature: verifyCalComSignature signs `JSON.stringify(JSON.parse(rawBody))`, not the raw body; third party docs say Cal.com signs the raw bytes. Settle with one real delivery.
- call-outcome-monitor cancelOn is keyed only on callOutcomeId; a reschedule sends calendar/rescheduled and then LEAD_CALL_BOOKED with the same id, and out of order delivery could cancel the fresh run. Settle with one integration check.

## Rounds
| # | Lens | New | Note |
| --- | --- | --- | --- |
| 0 | Checks | 2 | Type check green; lint 0 errors, 87 unused variable warnings; unit 367 passed, 32 todo (todo areas are covered by integration and e2e tests). Integration and e2e need a real database and keys, not run. Live check: G-001. |
| 1 | Data and security | 9 | Agent plus my own check of each. Clean: admin guard (3 layers, role only), Slack/Twilio/Resend/cron signatures fail closed, ID taking routes check ownership, every table has RLS. |
| 2 | Core flows and edges | 15 | Agent plus my own check. G-003 widened (Disconnect keeps sending). Double send on retry and duplicate touchpoints moved to Not proven: both already guarded except for a crash at one exact moment. |
| 3 | Promises, UX and copy, Operations | 14 | Agent plus my own check. Two of its findings were already G-016 and G-017. Dropped: "no error boundary for /admin" (app/error.tsx covers it). Google scope class checked on Google's own page. |
| 4 | Deeper: approval channels, timers, calendar fan-out | 9 | Agent plus my own check of each. Clean: dashboard, Slack and review link approvals share one atomic path (one winner on double clicks); send claim stops duplicate sends; channel failures do not retry the whole fan-out. |
| 5 | Deeper: onboarding, voice model, leads, admin, i18n | 11 | Agent plus my own check; parser findings rerun on an identical copy of parse-speakers.ts. Voice token cap moved to Not proven. Clean: onboarding refresh/back/finish twice, stuck-sends tool, invites, LinkedIn CSV with æøå and CRLF, both voice layers in the prompt. |
| 6 | Deeper: Gmail monitoring, re-engagement, AI engine | 9 | Agent plus my own check. Clean: pricing table and model ids, Langfuse gets ids only, DNC mid-send is blocked, unique (coach_id, email), the coach's own sent mail is not counted as a reply. |
| 7 | Deeper: database functions, realtime, storage, auth, public pages | 3 | Agent plus my own check. Its Gmail address finding matched G-061 and the missing watch on connect went into G-063. Clean: every SECURITY DEFINER function pins search_path, public wrappers revoked from anon/authenticated, coaches column GRANT holds, realtime filters on coach_id, CSP nonces, redirects keep the query and do not loop. |
| 8 | Deeper: calls, settings, calendar connect flows, dashboard | 9 | Agent plus my own check. G-021 raised to high (every calendar lead has a comma in its name). Clean: double outcome recording (one wins), future calls cannot be resolved, Mode A phrase in Danish or English, matrix locks, avatar paths, call times in the coach's zone, dashboard counts scoped. |
| 9 | Deeper: Inngest wiring, crons, CI, tests, runbooks, migrations | 7 | Agent plus my own check (CI log line, branch protection API, secret names). Clean: all 18 Inngest functions registered, every other event has sender and listener, cancelOn fields exist, loop step ids unique, worker.ts crons match vercel.json, migrations apply in order on a fresh database. |
| 10 | Own check of the Not proven list | 1 | Settled "bounce alerts repeat" as G-089. Langfuse flush stays unproven (the SDK flushes on a timer, and tracing is optional). Stopped: max rounds. |
| 11 | Fix pass (2026-12-28 to 29) | 3 | 3 agents (Gmail, calendar, drafts and sequences) in their own worktrees plus my own fixes; I checked the risky agent changes against the schema (provider enum, integration status, lead and sequence status values, callback order). 38 listed findings fully fixed and 10 partly, each with a test that failed before. New and fixed: G-090, G-091, G-092 |
| 12 | Check of the places the fixes touched | 4 | Merged branch: type check 0 errors, lint 0 errors, unit 565 passed, security 55 passed, audit-types clean. New open: G-093 to G-096; three more under Not proven. Stopped: the rest needs a decision, a migration or prod access |

Skipped lenses: none so far.
