import "server-only";
import { getResendClient } from "@/lib/resend/client";
import { adminClient } from "@/lib/supabase/admin";
import { writeNotificationLog } from "@/lib/notifications/log-write";
import { buildReviewUrl, generateReviewToken } from "@/lib/review-token";
import { escapeHtml } from "@/lib/html/escape";
import {
  buildDraftReadyEmail,
  buildDraftFollowupEmail,
  buildHardBounceEmail,
} from "@/lib/email/templates/draft-ready";
import type { TNotificationEvent, TChannelResult } from "@client/shared";

// Coach-notification sender. The domain here MUST be a verified domain in the
// Resend account, or every send is rejected with a 403. Override the whole
// address via the RESEND_FROM env var (e.g. "Acme Coaching <drafts@acme.com>");
// falls back to the sonorousdigital.com sender (the verified Resend domain) when
// unset.
const FROM_ADDRESS =
  process.env.RESEND_FROM ?? "Sonorous Drafts <drafts@sonorousdigital.com>";

export async function sendEmail(
  event: TNotificationEvent,
): Promise<TChannelResult> {
  const { coachId, eventType, payload } = event;

  // Resolve coach email address
  const { data: coach } = await adminClient
    .from("coaches")
    .select("email, name")
    .eq("id", coachId)
    .single();

  if (!coach?.email) {
    await writeNotificationLog({
      coach_id: coachId,
      channel: "email",
      status: "failed",
      error_message: "coach_email_missing",
    });
    return {
      channel: "email",
      status: "failed",
      external_id: null,
      error_message: "coach_email_missing",
    };
  }

  let templateOut: { html: string; text: string; subject: string };

  try {
    if (eventType === "draft_ready" || eventType === "lead_replied") {
      if (!payload.draftId) {
        throw new Error("draftId required for draft_ready / lead_replied");
      }

      const { data: draft } = await adminClient
        .from("drafts")
        .select("id, review_token_nonce, body, subject, followup_count")
        .eq("id", payload.draftId)
        .single();

      if (!draft) throw new Error("draft not found");

      const token = generateReviewToken({
        draftId: draft.id,
        coachId,
        nonce: draft.review_token_nonce ?? draft.id,
      });
      const reviewUrl = buildReviewUrl(token);

      // G-048: choose by followup_count, like SMS and WhatsApp. The 24 h
      // reminder is sent with eventType draft_ready after followup_count is
      // bumped; a lead reply draft is new (followup_count 0).
      const builder =
        ((draft.followup_count as number | null) ?? 0) >= 1
          ? buildDraftFollowupEmail
          : buildDraftReadyEmail;

      templateOut = builder({
        leadName: payload.leadName ?? "your lead",
        subject: payload.subject ?? (draft.subject as string) ?? "",
        body: payload.body ?? (draft.body as string) ?? "",
        sendTime: payload.sendTime ?? "soon",
        confidenceLevel: payload.confidenceLevel ?? "high",
        reviewUrl,
        settingsUrl: `${process.env.NEXT_PUBLIC_APP_URL}/settings/notifications`,
        unsubscribeUrl: `${process.env.NEXT_PUBLIC_APP_URL}/settings/notifications`,
      });
    } else if (eventType === "call_outcome_pending") {
      // D-16: nudge the coach to record the call outcome in the dashboard.
      const leadName = payload.leadName ?? "your lead";
      const leadNameHtml = escapeHtml(leadName);
      const callsUrl = `${process.env.NEXT_PUBLIC_APP_URL}/calls`;
      templateOut = {
        subject: `How did the call with ${leadName} go?`,
        html: `<p>Your call with ${leadNameHtml} just wrapped. Let us know how it went so we can take the next step.</p><p><a href="${callsUrl}">Record the outcome</a></p>`,
        text: `Your call with ${leadName} just wrapped. Record the outcome: ${callsUrl}`,
      };
    } else if (eventType === "hard_bounce") {
      templateOut = buildHardBounceEmail({
        leadEmail: payload.leadEmail ?? "unknown",
        leadName: payload.leadName ?? "lead",
        settingsUrl: `${process.env.NEXT_PUBLIC_APP_URL}/leads`,
      });
    } else {
      // integration_broken, name the provider when we know it.
      const what = payload.provider
        ? `Your ${payload.provider} connection`
        : "One of your integrations";
      templateOut = {
        subject: payload.provider
          ? `Your ${payload.provider} connection needs attention`
          : "Sonorous integration needs attention",
        html: `<p>${what} needs attention, please reconnect it from your Sonorous dashboard.</p>`,
        text: `${what} needs attention, please reconnect it from your Sonorous dashboard.`,
      };
    }

    const resend = getResendClient();
    const { data, error } = await resend.emails.send({
      from: FROM_ADDRESS,
      to: coach.email,
      replyTo: coach.email,
      subject: templateOut.subject,
      html: templateOut.html,
      text: templateOut.text,
    });

    if (error || !data) throw error ?? new Error("resend returned no id");

    await writeNotificationLog({
      coach_id: coachId,
      draft_id: payload.draftId ?? null,
      channel: "email",
      external_id: data.id,
      status: "sent",
    });

    return {
      channel: "email",
      status: "sent",
      external_id: data.id,
      error_message: null,
    };
  } catch (err) {
    // Resend surfaces failures as a plain { name, message } object (not an Error
    // instance), so `err.message` alone would be lost and logged as a generic
    // "send_failed". Narrow both shapes so notification_log captures the real
    // reason (e.g. "The sonorous.com domain is not verified.").
    const msg =
      err instanceof Error
        ? err.message
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : "send_failed";
    await writeNotificationLog({
      coach_id: coachId,
      draft_id: payload.draftId ?? null,
      channel: "email",
      status: "failed",
      error_message: msg,
    });
    return {
      channel: "email",
      status: "failed",
      external_id: null,
      error_message: msg,
    };
  }
}
