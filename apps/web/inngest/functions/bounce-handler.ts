import { inngest } from "@/inngest/client";
import { adminClient } from "@/lib/supabase/admin";
import { LEAD_BOUNCED } from "@client/shared/constants/events";
import { getGmailClientForCoach } from "@/lib/gmail/client";
import { extractBouncedEmail } from "@/lib/gmail/bounce-detector";
import { extractHeader } from "@/lib/gmail/thread";
import { escapeLike, normalizeEmail } from "@/lib/gmail/address";

export const bounceHandler = inngest.createFunction(
  { id: "bounce-handler", triggers: [{ event: LEAD_BOUNCED }] },
  async ({ event, step }) => {
    const { coachId, messageId, subject: subjectFromEvent } = event.data as {
      coachId: string;
      messageId: string;
      subject?: string;
      fromAddress?: string;
    };

    // G-089: the daily poll can replay a history window and re-emit the same
    // bounce. Handle each bounce message once (keyed on the Gmail message id
    // recorded in the email_bounced lead event), so the coach is not alerted
    // again every day.
    const alreadyHandled = await step.run("check-duplicate-bounce", async () => {
      const { data } = await adminClient
        .from("lead_events")
        .select("id")
        .eq("coach_id", coachId)
        .eq("event_type", "email_bounced")
        .eq("payload->>messageId", messageId)
        .limit(1);
      return (data?.length ?? 0) > 0;
    });
    if (alreadyHandled) {
      return { ok: true, reason: "duplicate_bounce" };
    }

    const bouncedEmail = await step.run("extract-bounced-email", async () => {
      try {
        const gmail = await getGmailClientForCoach(coachId);
        const msg = await gmail.users.messages.get({
          userId: "me",
          id: messageId,
          format: "metadata",
          metadataHeaders: ["Subject", "From"],
        });

        const headers = msg.data.payload?.headers ?? [];
        const subject = extractHeader(headers, "subject");
        const snippet = msg.data.snippet ?? "";

        return extractBouncedEmail(subject || subjectFromEvent || "", snippet);
      } catch {
        return null;
      }
    });

    if (!bouncedEmail) {
      return { ok: false, reason: "could_not_extract_email" };
    }

    const lead = await step.run("find-lead", async () => {
      // Case-insensitive: lead emails are stored as typed (G-091, like G-025).
      const wanted = normalizeEmail(bouncedEmail);
      const { data } = await adminClient
        .from("leads")
        .select("id, status, email, name")
        .eq("coach_id", coachId)
        .ilike("email", escapeLike(wanted))
        .order("created_at", { ascending: true })
        .limit(5);
      const rows = (data ?? []) as { id: string; status: string; email: string; name: string }[];
      return rows.find((r) => normalizeEmail(r.email) === wanted) ?? null;
    });

    if (!lead) {
      return { ok: false, reason: "lead_not_found", bouncedEmail };
    }

    await step.run("mark-lead-bounced", async () => {
      await adminClient
        .from("leads")
        .update({ bounced: true })
        .eq("id", lead.id);

      await adminClient
        .from("sequences")
        .update({ status: "cancelled" })
        .eq("lead_id", lead.id)
        .eq("coach_id", coachId)
        .in("status", ["active", "paused"]);

      await adminClient.from("lead_events").insert({
        lead_id: lead.id,
        coach_id: coachId,
        event_type: "email_bounced",
        payload: {
          bouncedEmail,
          messageId,
          reason: "hard_bounce",
        },
        triggered_by: "system",
      });
    });

    // Fan out multi-channel notifications via the dispatcher
    await step.run("fire-bounce-notification", async () => {
      await inngest.send({
        name: "notification/hard_bounce",
        data: {
          coachId,
          eventType: "hard_bounce",
          payload: {
            leadId: lead.id,
            leadName: lead.name ?? undefined,
            leadEmail: bouncedEmail,
          },
        },
      });
    });

    return {
      ok: true,
      leadId: lead.id,
      bouncedEmail,
      sequencesCancelled: true,
      notificationQueued: true,
    };
  }
);
