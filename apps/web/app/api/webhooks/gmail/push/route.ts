import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { inngest } from "@/inngest/client";
import { verifyGmailPubSubJwt } from "@/lib/security/verify-gmail-pubsub";
import { escapeLike, normalizeEmail } from "@/lib/gmail/address";

export const dynamic = "force-dynamic";

interface PubSubMessage {
  message: {
    data: string; // base64url-encoded JSON: { emailAddress: string, historyId: string }
    messageId: string;
    publishTime: string;
  };
  subscription: string;
}

/**
 * Expected JWT audience, set when creating the push subscription. Falls back
 * to the full endpoint URL when not configured explicitly.
 */
function expectedAudience(req: Request): string {
  const fromEnv = process.env["GMAIL_PUBSUB_PUSH_AUDIENCE"];
  if (fromEnv) return fromEnv;
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/**
 * Coaches whose connected Gmail account is this mailbox (G-061). The address
 * is recorded on the gmail integration at connect and watch renewal. Rows
 * connected before that have none yet; for those we fall back to the login
 * email, compared case-insensitively, but never for a coach whose recorded
 * account is a different address (a stale watch on an old account).
 */
async function coachIdsForMailbox(mailbox: string): Promise<string[]> {
  const { data: byAccount } = await adminClient
    .from("integrations")
    .select("coach_id")
    .eq("provider", "gmail")
    .eq("status", "connected")
    .eq("external_account_id", mailbox)
    .limit(10);
  if (byAccount && byAccount.length > 0) return byAccount.map((r) => r.coach_id);

  const { data: coaches } = await adminClient
    .from("coaches")
    .select("id, email")
    .ilike("email", escapeLike(mailbox))
    .limit(10);
  const candidates = (coaches ?? [])
    .filter((c) => typeof c.email === "string" && normalizeEmail(c.email) === mailbox)
    .map((c) => c.id);
  if (candidates.length === 0) return [];

  const { data: integrations } = await adminClient
    .from("integrations")
    .select("coach_id, external_account_id")
    .eq("provider", "gmail")
    .in("coach_id", candidates);
  return candidates.filter((id) => {
    const recorded = integrations?.find((i) => i.coach_id === id)?.external_account_id;
    return !recorded;
  });
}

export async function POST(request: Request) {
  // Verify the Google-signed JWT BEFORE reading the payload (T-06-02-01).
  const verification = await verifyGmailPubSubJwt(
    request.headers.get("authorization"),
    {
      expectedAudience: expectedAudience(request),
      ...(process.env["GMAIL_PUBSUB_PUSH_SERVICE_ACCOUNT"]
        ? { expectedEmail: process.env["GMAIL_PUBSUB_PUSH_SERVICE_ACCOUNT"] }
        : {}),
    },
  );
  if (!verification.ok) {
    // 401 for forged JWTs. We don't return 200 here, only Google-signed
    // pushes should reach us; a forged push is not a real Pub/Sub retry.
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    const body = (await request.json()) as PubSubMessage;

    // Validate structure, ACK malformed messages to prevent GCP retry storms (T-03-13)
    if (!body?.message?.data || !body.message.messageId) {
      return new Response("OK", { status: 200 });
    }

    let decoded: { emailAddress: string; historyId: string };
    try {
      decoded = JSON.parse(
        Buffer.from(body.message.data, "base64url").toString("utf8")
      ) as { emailAddress: string; historyId: string };
    } catch {
      return new Response("OK", { status: 200 });
    }

    const { emailAddress, historyId } = decoded;
    if (!emailAddress || !historyId) {
      return new Response("OK", { status: 200 });
    }

    // Route to the correct coach by the connected Gmail address (G-061)
    const coachIds = await coachIdsForMailbox(normalizeEmail(emailAddress));

    // Always ACK even if coach not found, prevents retry storms (T-03-11)
    if (coachIds.length === 0) {
      return new Response("OK", { status: 200 });
    }

    // Fire Inngest event for async processing (must respond within GCP 10s deadline)
    await inngest.send(
      coachIds.map((coachId) => ({
        name: "gmail/notification_received",
        data: {
          coachId,
          historyId,
          emailAddress,
          pubsubMessageId: body.message.messageId,
        },
      })),
    );

    return new Response("OK", { status: 200 });
  } catch {
    // Any error after verification: still return 200 to prevent GCP retry storm (T-03-13)
    return new Response("OK", { status: 200 });
  }
}
