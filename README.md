# The Client Architecture

AI follow up for coaching businesses. After a sales call, the system drafts the follow up sequence in the coach's own voice, learned from their email, messages and call transcripts. Nothing is sent before the coach approves it.

It is a software delivered service, not self serve SaaS: Sonorous Digital operates the system, and coaches work in a dashboard. Live at [theclientarchitecture.dk](https://theclientarchitecture.dk). Built by Daniel Nissen Vilsøe.

## How it works

```
Call transcript ─▶ Lead timeline ─▶ Voice model of the coach ─▶ Draft sequence ─▶ Coach approves ─▶ Sent from the coach's Gmail and tracked
```

1. A booking or a call comes in from the coach's calendar or transcription tool (webhooks, signed per coach).
2. The lead gets a timeline with stage, source and every touch.
3. The AI engine assembles context (voice model, offer, lead history), drafts the messages and runs guardrails on them.
4. Drafts wait in a review queue. The coach approves, edits or rejects.
5. Approved messages go out through the Gmail API as the coach, and opens and replies are tracked.

## Architecture

| Part | Choice | Why |
|---|---|---|
| Web app | Next.js 16 (App Router), TypeScript strict, Tailwind v4, shadcn/ui | One app for onboarding, review queue and realtime calls view |
| Database | Supabase: Postgres, Auth, Row Level Security, Vault, Realtime | Every table is scoped by `coach_id`; secrets live in Vault, not in tables |
| Jobs | Inngest durable functions, triggered by Cloudflare Worker crons | Retries and per coach steps without a separate worker |
| AI | Claude (Sonnet and Haiku), server side only, through `packages/ai-engine` | Context assembly, guardrails, token counting, cost tracking and tracing in one place |
| Sending | Gmail API, sending as the coach | Deliverability and trust |
| Integrations | Cal.com, Calendly and other calendars, Meta Graph API, Slack, Resend | Meet coaches in the tools they already use |

Double sends are blocked in the database: a unique active sequence constraint plus advisory locks.

## Repository layout

```
apps/web               Next.js app: dashboard, API routes, Inngest functions, tests
packages/ai-engine     context assembler, guardrails, prompts, token counter, pricing, usage, tracing
packages/database      generated Supabase types and queries
packages/shared        shared types and helpers
supabase/migrations    43 numbered migrations
docs/                  security posture, ADRs, runbooks, privacy policy, DPA template
```

## Run it locally

Requires Node 22 and pnpm 9.

```bash
pnpm install
cp .env.example apps/web/.env.local   # fill in Supabase, Anthropic, Google and Inngest keys
pnpm dev                              # Next.js on http://localhost:3000
```

Database changes go through `supabase/migrations` (`pnpm db:push`), and types are regenerated with `pnpm db:gen-types`.

## Tests

```bash
pnpm --filter web test:unit          # unit
pnpm --filter web test:integration   # integration against a real database
pnpm --filter web test:e2e           # Playwright end to end
pnpm type-check && pnpm lint
```

`apps/web/tests/security` holds the security suite: an RLS penetration test between tenants, webhook signatures, Vault tokens, PII redaction, rate limits and security headers.

## Security

- How to report a vulnerability: [SECURITY.md](SECURITY.md).
- Posture and decisions: [docs/SECURITY-POSTURE.md](docs/SECURITY-POSTURE.md) and [docs/adr/0001-security-architecture.md](docs/adr/0001-security-architecture.md).
- Runbooks for incidents (key leak, unauthorized access, stuck send, OAuth suspension, Supabase compromise): [docs/runbooks](docs/runbooks).

**Built, broke, fixed.** A full security audit in July 2026, before the system had users, found a gap between tenants. Signed calendar webhooks verified the signature with a global secret while trusting `?coachId=` from the URL, and a dedup key without `coach_id` could silently drop another coach's booking. The fix binds every webhook to the coach's own signing key from Vault and scopes the dedup key by coach: commit [`e7411f7`](https://github.com/djn203040-cmd/client-architecture/commit/e7411f775b9ec4e53b32063f903fee72cf3c49ae).

## How it is built

Most of the code was written with Claude Code agents working from a written plan, and every change is reviewed, tested and type checked before it ships. Commit authors show as "Bot" because of the machine's git setup; the work is Daniel's.
