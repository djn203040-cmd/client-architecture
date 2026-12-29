#!/usr/bin/env bash
#
# cf-secrets.sh: put The Client Architecture's secrets on its Cloudflare Worker
# (client-architecture, Daniel's account). See docs/CLOUDFLARE.md.
#
#   bash scripts/cf-secrets.sh                  # ask for every value
#   bash scripts/cf-secrets.sh --from FILE      # also take values from an env file (KEY=value lines)
#   bash scripts/cf-secrets.sh --from-vercel    # also try `vercel env pull` (production) first
#   bash scripts/cf-secrets.sh --only NAME ...  # just these names
#
# The app moved from Vercel to Cloudflare on 2026-12-15. Vercel keeps "sensitive"
# values write-only, so they cannot be copied over by Claude. This script:
#   1. optionally loads values from a file you give it, or from `vercel env pull`
#      (into a temp file that is deleted again; sensitive values come back empty),
#   2. asks for the rest one at a time, hidden while you paste (Enter skips one),
#   3. sends them all to Cloudflare in one go with `wrangler secret bulk`,
#      then deletes its temp file. Nothing is printed and nothing is written to the repo.
# Safe to run again: it only sends what you give it.
#
# KEEP THE OLD VALUE (making a new one breaks existing data or links):
#   TRANSCRIPT_ENCRYPTION_KEY  stored transcripts are encrypted with it; a new key makes them unreadable
#   UNSUBSCRIBE_SECRET         unsubscribe links in emails already sent stop working
#   JWT_REVIEW_SECRET          open "review this draft" links stop working
#   *_WEBHOOK_SECRET, SLACK_SIGNING_SECRET, ZOOM_WEBHOOK_SECRET_TOKEN, INSTAGRAM_WEBHOOK_VERIFY_TOKEN
#                              must match what is set at the provider (or rotate both sides)
# Free to make new: CRON_SECRET (only this Worker uses it; Enter offers to make one),
#   GMAIL_OAUTH_STATE_SECRET, SLACK_OAUTH_STATE_SECRET, CALENDAR_OAUTH_STATE_SECRET
#   (only an OAuth sign in that is half done at the moment of the switch fails).

set -euo pipefail
export CLOUDFLARE_ACCOUNT_ID=fb89abfe0533dbbf103feb726ad68f3b
WORKER=client-architecture
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WRANGLER=(pnpm --dir "$ROOT/apps/web" exec wrangler)

# name|where to find it. Order: what the app needs to run first, optional last.
SPEC='
SUPABASE_SERVICE_ROLE_KEY|Supabase > client-architecture-prod > Project Settings > API Keys > service_role (Reveal). REQUIRED.
ANTHROPIC_API_KEY|console.anthropic.com > API keys (a new key is fine). REQUIRED for drafts and the voice model.
INNGEST_EVENT_KEY|app.inngest.com > client-architecture app > Manage > Event keys. REQUIRED (crons and sequences send events).
INNGEST_SIGNING_KEY|app.inngest.com > Manage > Signing key. REQUIRED (Inngest calls /api/inngest with it).
CRON_SECRET|Any long random value. Enter = make a new one (only this Worker uses it).
UPSTASH_REDIS_REST_URL|console.upstash.com > the Redis database > REST API > UPSTASH_REDIS_REST_URL (rate limits).
UPSTASH_REDIS_REST_TOKEN|Same panel > UPSTASH_REDIS_REST_TOKEN.
TRANSCRIPT_ENCRYPTION_KEY|KEEP THE OLD VALUE (base64, 32 bytes). Without it stored transcripts cannot be read.
UNSUBSCRIBE_SECRET|KEEP THE OLD VALUE, or every unsubscribe link already sent breaks.
JWT_REVIEW_SECRET|KEEP THE OLD VALUE, or open draft review links break.
GOOGLE_CLIENT_ID|Google Cloud > APIs & Services > Credentials > the Gmail OAuth client.
GOOGLE_CLIENT_SECRET|Same client (add a new client secret there if you cannot see the old one).
GOOGLE_REDIRECT_URI|Normally https://theclientarchitecture.com/api/auth/gmail/callback (must be listed on the OAuth client).
GMAIL_OAUTH_STATE_SECRET|Any long random value (old one or new).
GMAIL_PUBSUB_TOPIC_NAME|Google Cloud > Pub/Sub > Topics: projects/<project>/topics/<topic>.
GMAIL_PUBSUB_PUSH_AUDIENCE|Pub/Sub > the push subscription > Authentication > Audience.
GMAIL_PUBSUB_PUSH_SERVICE_ACCOUNT|Pub/Sub > the push subscription > Authentication > Service account email.
RESEND_API_KEY|resend.com > API keys.
RESEND_FROM|The sender, for example: The Client Architecture <hello@your-verified-domain>.
RESEND_WEBHOOK_SECRET|resend.com > Webhooks > the webhook to /api/webhooks/resend > Signing secret (whsec_...).
TWILIO_ACCOUNT_SID|twilio.com/console > Account info.
TWILIO_AUTH_TOKEN|twilio.com/console > Account info > Auth token.
TWILIO_MESSAGING_SERVICE_SID|Twilio > Messaging > Services (MG...).
TWILIO_WHATSAPP_FROM|The WhatsApp sender, for example whatsapp:+45...
TWILIO_WHATSAPP_DRAFT_READY_CONTENT_SID|Twilio > Content Template Builder > draft ready template (HX...).
TWILIO_WHATSAPP_DRAFT_FOLLOWUP_CONTENT_SID|Twilio > Content Template Builder > draft follow up template (HX...).
SLACK_CLIENT_ID|api.slack.com/apps > the app > Basic Information.
SLACK_CLIENT_SECRET|Same panel.
SLACK_SIGNING_SECRET|Same panel > Signing Secret.
SLACK_OAUTH_STATE_SECRET|Any long random value (old one or new).
CALENDAR_OAUTH_STATE_SECRET|Any long random value (old one or new).
CALENDLY_CLIENT_ID|Calendly developer app (Enter to skip if not used).
CALENDLY_CLIENT_SECRET|Calendly developer app.
CALENDLY_WEBHOOK_SECRET|Calendly webhook signing key.
CAL_COM_WEBHOOK_SECRET|Cal.com webhook secret (Enter to skip if not used).
CALCOM_WEBHOOK_SECRET|Same Cal.com secret (the code reads both spellings).
ACUITY_CLIENT_ID|Acuity OAuth app (Enter to skip if not used).
ACUITY_CLIENT_SECRET|Acuity OAuth app.
ACUITY_API_KEY|Acuity > Integrations > API.
SQUARE_CLIENT_ID|developer.squareup.com > the app (Enter to skip if not used).
SQUARE_CLIENT_SECRET|Same app.
SQUARE_WEBHOOK_SECRET|Same app > Webhooks > Signature key.
MS_BOOKINGS_CLIENT_ID|Azure app registration for Microsoft Bookings (Enter to skip if not used).
MS_BOOKINGS_CLIENT_SECRET|Same app registration.
FIREFLIES_API_KEY|fireflies.ai > Integrations > API (Enter to skip if not used).
FIREFLIES_WEBHOOK_SECRET|fireflies.ai webhook secret.
ZOOM_WEBHOOK_SECRET_TOKEN|marketplace.zoom.us > the app > Feature > Event subscriptions > Secret token.
INSTAGRAM_WEBHOOK_VERIFY_TOKEN|Meta app webhook verify token (Enter to skip, Instagram is phase 2).
SENTRY_DSN|sentry.io project DSN (Enter to skip if Sentry is not used).
LANGFUSE_PUBLIC_KEY|cloud.langfuse.com > project > API keys (Enter to skip).
LANGFUSE_SECRET_KEY|Same panel.
'

NAMES="$(printf '%s\n' "$SPEC" | sed '/^$/d' | cut -d'|' -f1)"
hint() { printf '%s\n' "$SPEC" | grep "^$1|" | cut -d'|' -f2-; }

# Every value lives in a shell variable V_<NAME>; nothing is ever printed.
set_v() { printf -v "V_$1" '%s' "$2"; }
get_v() { local n="V_$1"; printf '%s' "${!n:-}"; }

load_file() {
  local file="$1" line k v n
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    line="${line#export }"
    k="${line%%=*}"; v="${line#*=}"
    v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
    for n in $NAMES; do [ "$k" = "$n" ] && [ -n "$v" ] && set_v "$n" "$v"; done
  done < "$file"
}

umask 077
tmpdir="$(mktemp -d)"; trap 'rm -rf "$tmpdir"' EXIT

ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from)
      [ -f "${2:-}" ] || { echo "!! ${2:-(no file)} not found." >&2; exit 1; }
      load_file "$2"; shift 2 ;;
    --from-vercel)
      echo "==> Trying vercel env pull (production). Sensitive values come back empty; that is expected."
      if (cd "$ROOT" && vercel env pull "$tmpdir/vercel.env" --environment=production --yes >/dev/null 2>&1); then
        load_file "$tmpdir/vercel.env"; rm -f "$tmpdir/vercel.env"
      else
        echo "   vercel env pull did not work (team paused or not linked). Carrying on."
      fi
      shift ;;
    --only) shift; ONLY="$*"; break ;;
    *) echo "Unknown option $1" >&2; exit 1 ;;
  esac
done
[ -n "$ONLY" ] && NAMES="$ONLY"

echo "Secrets for the Cloudflare Worker $WORKER."
echo "Paste each value and press Enter (nothing shows while you paste). Enter alone skips it."
for n in $NAMES; do
  if [ -n "$(get_v "$n")" ]; then echo "  ok    $n (from the file)"; continue; fi
  echo; echo "  $n: $(hint "$n")"
  read -r -s -p "  > " val; echo
  if [ -z "$val" ] && [ "$n" = "CRON_SECRET" ]; then
    val="$(openssl rand -hex 32)"; echo "  New CRON_SECRET made."
  fi
  [ -n "$val" ] && set_v "$n" "$val"
done

sent=""
for n in $NAMES; do v="$(get_v "$n")"; [ -n "$v" ] && { export "V_$n"; sent="$sent $n"; }; done
[ -n "$sent" ] || { echo "Nothing to send."; exit 0; }
SENT="$sent" python3 -c '
import json, os, sys
json.dump({n: os.environ["V_" + n] for n in os.environ["SENT"].split()}, open(sys.argv[1], "w"))
' "$tmpdir/s.json"
echo; echo "==> Sending:$sent"
"${WRANGLER[@]}" secret bulk "$tmpdir/s.json" --name "$WORKER" 2>&1 | grep -E "✨|ERROR|error|Success" || true

cat <<'EOF'

==> Done. Next (see docs/CLOUDFLARE.md):
  - Check: curl https://client-architecture.endrup-skovhave.workers.dev/api/health  (ok: true once Supabase, Upstash and Inngest are in)
  - Inngest: when the domain points at Cloudflare, sync the app again
      (app.inngest.com > Apps > client-architecture > Resync, URL https://theclientarchitecture.com/api/inngest)
  - Then tell Claude "secrets are in" so it can test the scheduled jobs and the webhooks.
EOF
