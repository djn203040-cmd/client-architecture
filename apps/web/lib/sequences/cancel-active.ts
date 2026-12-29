import "server-only";
import { adminClient } from "@/lib/supabase/admin";

export type CancelActiveResult = {
  sequenceIds: string[];
  cancelledDrafts: number;
};

/**
 * Cancels a lead's active sequences and their pending and approved drafts.
 * Always scoped to the coach, so a caller can only reach its own rows. Used
 * when a booking (G-014) or the coach (converted or lost, G-015) ends the
 * follow up for that lead.
 */
export async function cancelActiveSequencesForLead(
  coachId: string,
  leadId: string,
): Promise<CancelActiveResult> {
  const { data: sequences } = await adminClient
    .from("sequences")
    .update({ status: "cancelled" })
    .eq("coach_id", coachId)
    .eq("lead_id", leadId)
    .eq("status", "active")
    .select("id");

  const sequenceIds = (sequences ?? []).map((s) => s.id as string);
  if (sequenceIds.length === 0) return { sequenceIds, cancelledDrafts: 0 };

  const { data: drafts } = await adminClient
    .from("drafts")
    .update({ status: "cancelled" })
    .eq("coach_id", coachId)
    .eq("lead_id", leadId)
    .in("sequence_id", sequenceIds)
    .in("status", ["pending", "approved"])
    .select("id");

  return { sequenceIds, cancelledDrafts: (drafts ?? []).length };
}
