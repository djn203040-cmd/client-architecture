import { inngest } from "@/inngest/client";
import { adminClient } from "@/lib/supabase/admin";
import { cancelActiveSequencesForLead } from "@/lib/sequences/cancel-active";
import { LEAD_CALL_BOOKED } from "@client/shared/constants/events";

/**
 * G-014: a lead who books a call must stop getting "shall we book a call"
 * follow ups. The sequence functions are cancelled through cancelOn, but the
 * sequence row and its approved drafts stayed live, so the due-draft
 * reconciler kept sending them. On every booking this cancels the lead's
 * active sequences and their pending and approved drafts, always scoped to
 * the coach from the event (set by the verified calendar webhook).
 */

export type BookingStopEvent = {
  data: { coachId: string; leadId: string };
};

export type BookingStopResult = {
  cancelledSequences: number;
  cancelledDrafts: number;
};

type BookingStopStep = {
  run(id: string, fn: () => Promise<BookingStopResult>): Promise<unknown>;
};

export async function stopSequencesForBooking(
  coachId: string,
  leadId: string,
): Promise<BookingStopResult> {
  const { sequenceIds, cancelledDrafts } = await cancelActiveSequencesForLead(coachId, leadId);
  if (sequenceIds.length === 0) {
    return { cancelledSequences: 0, cancelledDrafts: 0 };
  }

  // The lead now has a call booked, not a running sequence.
  await adminClient
    .from("leads")
    .update({ status: "call_booked" })
    .eq("id", leadId)
    .eq("coach_id", coachId)
    .eq("status", "in_sequence");

  await adminClient.from("lead_events").insert({
    lead_id: leadId,
    coach_id: coachId,
    event_type: "state_changed",
    payload: { reason: "call_booked", cancelled_sequences: sequenceIds },
    triggered_by: "system",
  });

  return { cancelledSequences: sequenceIds.length, cancelledDrafts };
}

export async function sequenceStopOnBookingHandler({
  event,
  step,
}: {
  event: BookingStopEvent;
  step: BookingStopStep;
}) {
  const { coachId, leadId } = event.data;
  if (!coachId || !leadId) return { skipped: true };
  const result = await step.run("cancel-sequences-on-booking", () =>
    stopSequencesForBooking(coachId, leadId),
  );
  return { skipped: false, result };
}

export const sequenceStopOnBooking = inngest.createFunction(
  {
    id: "sequence-stop-on-booking",
    name: "Stop the lead's follow up sequence when a call is booked",
    triggers: [{ event: LEAD_CALL_BOOKED }],
    concurrency: { key: "event.data.coachId", limit: 5 },
    retries: 3,
  },
  async ({ event, step }) =>
    sequenceStopOnBookingHandler({
      event: { data: event.data as BookingStopEvent["data"] },
      step,
    }),
);
