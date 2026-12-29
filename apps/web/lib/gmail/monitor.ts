import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getGmailClientForCoach } from "./client";
import { extractHeader, extractBody } from "./thread";
import { isBounceMessage } from "./bounce-detector";
import { escapeLike, normalizeEmail } from "./address";
import type { gmail_v1 } from "googleapis";
import { LEAD_REPLIED, LEAD_BOUNCED } from "@client/shared/constants/events";
// NO Inngest import, this module has no side effects beyond DB writes

/**
 * Gmail's history.list returns 404 (`notFound`) when startHistoryId is older
 * than Gmail's history retention window (~1 week). Local + dependency-free so
 * this module stays Inngest-free and unit-testable (unlike error-handler.ts,
 * which imports the Inngest client). Once the stored baseline ages out, every
 * push replays the same doomed query, detecting it lets us re-baseline.
 */
function isHistoryNotFoundError(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const err = e as { code?: number | string; status?: string; response?: { status?: number } };
  return err.code === 404 || err.code === "404" || err.status === "NOT_FOUND" || err.response?.status === 404;
}

/** Upper bound on history pages per run; a page holds up to 100 records. */
const MAX_HISTORY_PAGES = 50;

export interface InngestEvent {
  name: string;
  data: object;
}

/** Pull the bare email out of a "Name <email>" From header, lowercased. */
function senderEmailOf(fromHeader: string): string {
  return (fromHeader.match(/<([^>]+)>/)?.[1] ?? fromHeader).trim().toLowerCase();
}

/**
 * True for machine sent mail such as out of office replies (G-019): RFC 3834
 * Auto-Submitted other than "no", X-Autoreply / X-Autorespond, or Precedence
 * auto_reply / bulk / junk / list. Such mail must not pause a sequence or get
 * an AI answer.
 */
function isAutoReplyMessage(headers: Array<{ name?: string | null; value?: string | null }>): boolean {
  const autoSubmitted = extractHeader(headers, "auto-submitted").trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (extractHeader(headers, "x-autoreply") || extractHeader(headers, "x-autorespond")) return true;
  const precedence = extractHeader(headers, "precedence").trim().toLowerCase();
  return ["auto_reply", "bulk", "junk", "list"].includes(precedence);
}

/**
 * The coach's lead for a sender address, case-insensitive (G-025). Lead emails
 * are stored as typed ("Anna@X.dk") while the sender is lowercased. ILIKE with
 * escaped wildcards is a case-insensitive equality; the exact compare in code
 * is the final word. When case variants of one address exist as separate
 * leads, the one in an active sequence wins.
 */
async function findLeadBySender(
  coachId: string,
  senderEmail: string,
): Promise<{ id: string; status: string } | null> {
  const { data } = await adminClient
    .from("leads")
    .select("id, status, email")
    .eq("coach_id", coachId)
    .ilike("email", escapeLike(senderEmail))
    .limit(20);
  const matches = (data ?? []).filter(
    (l) => typeof l.email === "string" && normalizeEmail(l.email) === senderEmail,
  );
  const lead = matches.find((l) => l.status === "in_sequence") ?? matches[0];
  return lead ? { id: lead.id, status: lead.status } : null;
}

/**
 * Persist an inbound reply as a `received` email_events row, exactly once. The
 * partial unique index (coach_id, gmail_message_id) WHERE event_type='received'
 * is the idempotency gate: a duplicate insert (23505) means Gmail history
 * replayed a message we already handled, so the caller must NOT re-fire
 * LEAD_REPLIED. The body/snippet are kept in raw_payload so generate-reply.ts
 * has a durable ground truth instead of re-scraping the thread live.
 *
 * Returns isNew=false only for a confirmed duplicate. A non-dedup write error is
 * logged and treated as new (fire anyway), a storage hiccup must never swallow
 * a real reply; generate-reply degrades to fetching the message by id.
 */
async function recordInbound(args: {
  coachId: string;
  leadId: string;
  messageId: string;
  /** RFC 822 Message-ID header (no angle brackets); threading key for our reply (G-018). */
  rfcMessageId: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  body: string;
}): Promise<{ isNew: boolean }> {
  const { error } = await adminClient.from("email_events").insert({
    coach_id: args.coachId,
    lead_id: args.leadId,
    event_type: "received",
    gmail_message_id: args.messageId,
    gmail_thread_id: args.threadId,
    raw_payload: {
      from: args.from,
      subject: args.subject,
      snippet: args.snippet,
      body: args.body,
      ...(args.rfcMessageId ? { rfc_message_id: args.rfcMessageId } : {}),
    },
  });
  if (error) {
    if (error.code === "23505") return { isNew: false }; // already processed
    console.error("[monitor] recordInbound write failed; firing anyway", {
      code: error.code,
      leadId: args.leadId,
    });
  }
  return { isNew: true };
}

/**
 * Sets up Gmail Pub/Sub watch for a coach. Called at Gmail connection + renewed every 6 days.
 * GMAIL-004, HEALTH-005
 *
 * G-061: also records the connected account's own address (lowercased) in
 * integrations.external_account_id, which is what Gmail pushes carry and how
 * the push route finds the coach, and stores the watch's historyId as the
 * history baseline when there is none yet or the coach connected a different
 * account. A renewal on the same account keeps the existing baseline, so no
 * history between runs is skipped. `connecting` marks a fresh OAuth connect:
 * an older row without a recorded address is then treated as a new account.
 */
export async function setupGmailWatch(
  coachId: string,
  opts: { connecting?: boolean } = {},
): Promise<void> {
  const gmail = await getGmailClientForCoach(coachId);
  const profile = await gmail.users.getProfile({ userId: "me" });
  const accountEmail = profile.data.emailAddress ? normalizeEmail(profile.data.emailAddress) : null;

  const response = await gmail.users.watch({
    userId: "me",
    requestBody: {
      topicName: process.env.GMAIL_PUBSUB_TOPIC_NAME!,
      labelIds: ["INBOX"],
      labelFilterBehavior: "INCLUDE",
    },
  });

  const { data: integration } = await adminClient
    .from("integrations")
    .select("metadata, external_account_id")
    .eq("coach_id", coachId)
    .eq("provider", "gmail")
    .maybeSingle();

  const meta = (integration?.metadata ?? null) as { last_history_id?: string } | null;
  const previousAccount = integration?.external_account_id ?? null;
  const accountChanged =
    accountEmail !== null &&
    previousAccount !== accountEmail &&
    (previousAccount !== null || opts.connecting === true);
  const watchHistoryId = response.data.historyId ?? null;
  const newBaseline =
    watchHistoryId && (!meta?.last_history_id || accountChanged) ? watchHistoryId : null;

  // expiration is milliseconds since epoch (string)
  const expiry = new Date(Number(response.data.expiration));
  await adminClient
    .from("integrations")
    .update({
      watch_expiry_at: expiry.toISOString(),
      ...(accountEmail ? { external_account_id: accountEmail } : {}),
      ...(newBaseline ? { metadata: { ...(meta ?? {}), last_history_id: newBaseline } } : {}),
    })
    .eq("coach_id", coachId)
    .eq("provider", "gmail");
}

/**
 * Processes Gmail history since last known historyId for a coach.
 * Returns eventsToFire, caller (Inngest function) fires them via step.sendEvent().
 * GMAIL-008, COMPLY-005, SEQ-004
 *
 * Pure: no Inngest import, no inngest.send() calls, unit-testable.
 */
export async function processHistoryUpdate(
  coachId: string,
  historyId: string
): Promise<{ eventsToFire: InngestEvent[] }> {
  const gmail = await getGmailClientForCoach(coachId);
  const eventsToFire: InngestEvent[] = [];

  // Load last processed historyId from integrations.metadata (Pitfall 8)
  const { data: integration } = await adminClient
    .from("integrations")
    .select("metadata")
    .eq("coach_id", coachId)
    .eq("provider", "gmail")
    .single();

  const meta = integration?.metadata as { last_history_id?: string } | null;
  const startHistoryId = meta?.last_history_id ?? historyId;

  // G-062: read every page, and remember the mailbox's current historyId that
  // Gmail returns, so the next run starts after what this run has seen (the
  // daily poll passes the stored baseline itself as `historyId`).
  const messages: gmail_v1.Schema$HistoryMessageAdded[] = [];
  let latestHistoryId: string | null = null;
  let pageToken: string | undefined;
  let stale = false;
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const historyResponse = await gmail.users.history
      .list({
        userId: "me",
        startHistoryId,
        historyTypes: ["messageAdded"],
        labelId: "INBOX",
        ...(pageToken ? { pageToken } : {}),
      })
      .catch((e: unknown) => {
        // Stale baseline: Gmail purged history past startHistoryId (404 notFound).
        // Re-throw anything else; null signals the re-baseline below.
        if (isHistoryNotFoundError(e)) return null;
        throw e;
      });
    if (historyResponse === null) {
      stale = true;
      break;
    }
    for (const h of historyResponse.data.history ?? []) {
      messages.push(...(h.messagesAdded ?? []));
    }
    latestHistoryId = historyResponse.data.historyId ?? latestHistoryId;
    pageToken = historyResponse.data.nextPageToken ?? undefined;
    if (!pageToken) break;
  }

  if (pageToken && !stale) {
    console.error("[monitor] history longer than the page cap; the rest is skipped", {
      coachId,
      pages: MAX_HISTORY_PAGES,
    });
  }

  if (stale) {
    // Re-baseline to the mailbox's current historyId so future runs query from
    // a valid point, and skip this delta (Gmail no longer has it). The passed
    // historyId is not enough: on the poll path it IS the stale baseline, so
    // writing it back would leave the poll stuck on the same 404 for good.
    let current = historyId;
    try {
      const profile = await gmail.users.getProfile({ userId: "me" });
      current = profile.data.historyId ?? historyId;
    } catch (e) {
      console.error("[monitor] getProfile failed while re-baselining", {
        coachId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
    await adminClient
      .from("integrations")
      .update({ metadata: { ...(meta ?? {}), last_history_id: current } })
      .eq("coach_id", coachId)
      .eq("provider", "gmail");
    return { eventsToFire: [] };
  }

  for (const { message } of messages) {
    if (!message?.id) continue;

    // format:full so we capture the inbound body + threadId once, here, the
    // reply generator reads it back from email_events instead of re-scraping.
    // G-062: a message deleted since the history entry 404s; skip only that one.
    const msg = await gmail.users.messages
      .get({
        userId: "me",
        id: message.id,
        format: "full",
      })
      .catch((e: unknown) => {
        if (isHistoryNotFoundError(e)) return null;
        throw e;
      });
    if (msg === null) continue;

    const headers = msg.data.payload?.headers ?? [];
    const fromAddress = extractHeader(headers, "from");
    const inReplyTo = extractHeader(headers, "in-reply-to");
    const subject = extractHeader(headers, "subject");
    const rfcMessageId = extractHeader(headers, "message-id").replace(/[<>]/g, "").trim();
    const threadId = msg.data.threadId ?? "";
    const snippet = msg.data.snippet ?? "";
    const body = msg.data.payload ? extractBody(msg.data.payload) : "";

    // COMPLY-005: MAILER-DAEMON detection for hard bounces
    if (isBounceMessage(headers)) {
      eventsToFire.push({
        name: LEAD_BOUNCED,
        data: {
          coachId,
          messageId: message.id,
          subject,
          fromAddress,
        },
      });
      continue;
    }

    // G-019: an out of office or other automatic reply is not the lead answering.
    if (isAutoReplyMessage(headers)) continue;

    const senderEmail = fromAddress ? senderEmailOf(fromAddress) : "";

    // GMAIL-008, D-14: Reply detection via In-Reply-To header
    if (inReplyTo) {
      // Strip angle brackets: "<msg-id@mail.gmail.com>" → "msg-id@mail.gmail.com"
      const cleanedMessageId = inReplyTo.replace(/[<>]/g, "").trim();

      const { data: emailEvent } = await adminClient
        .from("email_events")
        .select("lead_id")
        .eq("coach_id", coachId)
        .eq("gmail_message_id", cleanedMessageId)
        .maybeSingle();

      if (emailEvent?.lead_id) {
        // Guard against false triggers: a reply only counts if it actually came
        // FROM the lead. Our own threaded sends (coach is the sender) and any
        // third-party participant land in the same thread and carry In-Reply-To
        // too, without this they spawn phantom reply drafts answering nothing.
        const { data: lead } = await adminClient
          .from("leads")
          .select("email")
          .eq("id", emailEvent.lead_id)
          .maybeSingle();
        const leadEmail = lead?.email?.toLowerCase() ?? null;
        if (!leadEmail || senderEmail !== leadEmail) continue;

        const { isNew } = await recordInbound({
          coachId,
          leadId: emailEvent.lead_id as string,
          messageId: message.id,
          rfcMessageId,
          threadId,
          from: fromAddress,
          subject,
          snippet,
          body,
        });
        if (isNew) {
          eventsToFire.push({
            name: LEAD_REPLIED,
            data: {
              coachId,
              leadId: emailEvent.lead_id,
              messageId: message.id,
              threadId,
              inReplyToMessageId: cleanedMessageId,
            },
          });
        }
        continue;
      }
    }

    // D-18: Fresh email from lead currently in_sequence → fire LEAD_REPLIED, not intake card
    // D-22: Inbound email from known lead NOT in active sequence → surface intake card
    if (fromAddress) {
      if (senderEmail) {
        const lead = await findLeadBySender(coachId, senderEmail);

        if (lead && lead.status === "in_sequence") {
          // D-18: Fresh email (no In-Reply-To) from in_sequence lead → treat as reply
          const { isNew } = await recordInbound({
            coachId,
            leadId: lead.id,
            messageId: message.id,
            rfcMessageId,
            threadId,
            from: fromAddress,
            subject,
            snippet,
            body,
          });
          if (isNew) {
            eventsToFire.push({
              name: LEAD_REPLIED,
              data: { coachId, leadId: lead.id, messageId: message.id, threadId },
            });
          }
          continue;
        }

        // D-22: Surface intake card only if lead exists and is NOT in active sequence
        if (lead && lead.status !== "in_sequence") {
          const { data: existing } = await adminClient
            .from("pending_actions")
            .select("id")
            .eq("coach_id", coachId)
            .eq("lead_id", lead.id)
            .eq("type", "lead_intake")
            .is("dismissed_at", null)
            .maybeSingle();

          if (!existing) {
            await adminClient.from("pending_actions").insert({
              coach_id: coachId,
              lead_id: lead.id,
              type: "lead_intake",
              payload: { messageId: message.id, fromAddress },
            });
          }
        }
      }
    }
  }

  // Pitfall 8: Persist latest historyId so next poll starts from here
  await adminClient
    .from("integrations")
    .update({
      metadata: {
        ...(meta ?? {}),
        last_history_id: latestHistoryId ?? historyId,
      },
    })
    .eq("coach_id", coachId)
    .eq("provider", "gmail");

  return { eventsToFire };
}
