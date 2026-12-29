import { inngest } from "@/inngest/client";
import { adminClient } from "@/lib/supabase/admin";
import {
  LEAD_NO_SHOW,
  LEAD_REPLIED,
  LEAD_CALL_BOOKED,
  LEAD_UNSUBSCRIBED,
  DRAFT_SCHEDULED_SEND,
} from "@client/shared/constants/events";
import { runPreSendSafetyCheck } from "./sequence-step";
import {
  generateTouchpointDraft,
  type GenerateTouchpointResult,
} from "@/lib/sequences/generate-touchpoint";

// A touchpoint's draft is generated this far ahead of its fixed send time, giving
// the coach a review window. The send still fires at the cadence time regardless
// of when (or whether) they approve.
const GENERATE_LEAD_MS = 24 * 60 * 60 * 1000;

// Grace period after the final send time before auto-closing the lead, so the
// last touchpoint's scheduled-send timer settles before we terminal-ize the lead.
const SEND_SETTLE_MS = 15 * 60 * 1000;

export const sequenceNoShow = inngest.createFunction(
  {
    id: "sequence-no-show",
    concurrency: {
      limit: 3,
      key: "event.data.coachId",
    },
    cancelOn: [
      {
        event: LEAD_REPLIED,
        if: "async.data.leadId == event.data.leadId && async.data.coachId == event.data.coachId",
      },
      {
        event: LEAD_CALL_BOOKED,
        if: "async.data.leadId == event.data.leadId && async.data.coachId == event.data.coachId",
      },
      {
        event: LEAD_UNSUBSCRIBED,
        if: "async.data.leadId == event.data.leadId",
      },
    ],
    triggers: [{ event: LEAD_NO_SHOW }],
  },
  async ({ event, step, runId }) => {
    const { coachId, leadId } = event.data as { coachId: string; leadId: string };

    const sequenceId = await step.run("create-sequence", async () => {
      await adminClient
        .from("sequences")
        .update({ status: "cancelled" })
        .eq("coach_id", coachId)
        .eq("lead_id", leadId)
        .eq("status", "active");

      const { data } = await adminClient
        .from("sequences")
        .insert({
          coach_id: coachId,
          lead_id: leadId,
          track: "no_show",
          module: 1,
          status: "active",
          inngest_run_id: runId,
        })
        .select("id")
        .single();
      return data!.id as string;
    });

    await step.run("set-lead-in-sequence", async () => {
      await adminClient.from("leads").update({ status: "in_sequence" }).eq("id", leadId);
      await adminClient.from("lead_events").insert({
        lead_id: leadId,
        coach_id: coachId,
        event_type: "state_changed",
        payload: { to: "in_sequence", track: "no_show" },
        triggered_by: "system",
      });
    });

    const delays: number[] = await step.run("load-cadence", async () => {
      const { data } = await adminClient
        .from("coaches")
        .select("sequence_config")
        .eq("id", coachId)
        .single();
      const config = data?.sequence_config as { no_show_delays?: number[] } | null;
      return config?.no_show_delays ?? [1, 3, 7, 14, 21];
    });

    // Anchor the cadence to enrollment time. This MUST be captured inside a
    // memoized step: Inngest re-executes the whole handler body on every step
    // boundary, so a bare `new Date()` here would be recomputed to the wake time
    // after each sleepUntil, compounding every touchpoint's send date far past
    // its fixed cadence offset.
    const sequenceStartIso = await step.run("sequence-start", () =>
      new Date().toISOString(),
    );
    const sequenceStart = new Date(sequenceStartIso);
    const totalTouchpoints = delays.length;

    for (let i = 0; i < delays.length; i++) {
      const dayOffset = delays[i]!;
      const sendAt = new Date(sequenceStart);
      sendAt.setDate(sendAt.getDate() + dayOffset);
      const scheduledSendAt = sendAt.toISOString();
      // Wake up ~24h before the send time to generate the draft for review.
      const generateAt = new Date(sendAt.getTime() - GENERATE_LEAD_MS);

      await step.sleepUntil(`generate-wait-${i}`, generateAt);

      const blocked = await step.run(`safety-check-${i}`, () =>
        runPreSendSafetyCheck(leadId, sequenceId)
      );

      if (blocked) {
        await step.run(`cancel-on-block-${i}`, async () => {
          await adminClient
            .from("sequences")
            .update({ status: "cancelled" })
            .eq("id", sequenceId);
        });
        return { cancelled: true, reason: blocked };
      }

      // G-068: a temporary AI error is re-thrown inside the step so Inngest
      // retries it; once the retries are used up, skip this touchpoint as
      // before instead of failing the whole sequence.
      let generated: GenerateTouchpointResult;
      try {
        generated = await step.run(`generate-touchpoint-${i}`, () =>
          generateTouchpointDraft({
            coachId,
            leadId,
            sequenceId,
            touchpointIndex: i + 1,
            totalTouchpoints,
            track: "no_show",
            scheduledSendAt,
          })
        );
      } catch {
        generated = { ok: false, reason: "ai_error_retries_exhausted" };
      }

      if (generated.ok) {
        // Hand the draft to its own scheduled-send timer, which owns the actual
        // send at the cadence time (decoupled from approval timing).
        await step.sendEvent(`schedule-send-${i}`, {
          name: DRAFT_SCHEDULED_SEND,
          data: { draftId: generated.draftId, coachId, leadId, sequenceId, scheduledSendAt },
        });

        // Notify the coach there's a draft to review, skipped in Send-without-
        // review mode (mode_a), where the draft is already approved.
        if (generated.status === "pending") {
          await step.sendEvent(`notify-${i}`, {
            name: "notification/draft_ready",
            data: {
              coachId,
              eventType: "draft_ready",
              payload: {
                draftId: generated.draftId,
                leadName: generated.leadName,
                confidenceLevel: generated.confidenceLevel,
              },
            },
          });

          // G-013: in manual mode the draft also gets the 24 h reminder and the
          // 48 h HOLD (draft-followup-cta). Mode B has its own timer instead.
          if (generated.autonomousMode !== "mode_b") {
            const createdAt = await step.run(`created-at-${i}`, () =>
              new Date().toISOString(),
            );
            await step.sendEvent(`followup-ladder-${i}`, {
              name: "draft/created_pending",
              data: { draftId: generated.draftId, coachId, createdAt },
            });
          }
        }
      }
    }

    // The final touchpoint sends ~24h after it was generated, via its own
    // scheduled-send timer. Wait until that send has settled before closing the
    // lead, otherwise we'd mark it terminal while the last message is pending,
    // and the safety check would block that send.
    if (delays.length > 0) {
      const lastSendAt = new Date(sequenceStart);
      lastSendAt.setDate(lastSendAt.getDate() + delays[delays.length - 1]!);
      await step.sleepUntil(
        "settle-final-send",
        new Date(lastSendAt.getTime() + SEND_SETTLE_MS)
      );
    }

    // G-015: close only this sequence, and only while it is still active (a
    // coach action, a booking or a newer sequence may have ended it), and mark
    // the lead lost only while it is still in_sequence, so a converted lead
    // keeps its status.
    const closed = await step.run("auto-close-lead", async () => {
      const { data: completedSeq } = await adminClient
        .from("sequences")
        .update({ status: "completed" })
        .eq("id", sequenceId)
        .eq("coach_id", coachId)
        .eq("status", "active")
        .select("id");
      if (!completedSeq || completedSeq.length === 0) return false;

      const { data: lostLead } = await adminClient
        .from("leads")
        .update({ status: "lost" })
        .eq("id", leadId)
        .eq("coach_id", coachId)
        .eq("status", "in_sequence")
        .select("id");
      if (!lostLead || lostLead.length === 0) return false;

      await adminClient.from("lead_events").insert({
        lead_id: leadId,
        coach_id: coachId,
        event_type: "state_changed",
        payload: { to: "lost", reason: "sequence_exhausted" },
        triggered_by: "system",
      });
      return true;
    });

    return { completed: true, leadClosed: closed };
  }
);
