import "server-only";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Completes the onboarding tour's demo draft without sending anything: marks
 * the demo draft sent and soft-archives the demo lead. Scoped to the coach and
 * to rows marked demo (generation_context.demo = true), so it can never touch
 * a real draft. Used by /api/onboarding/demo-approve and, for G-050, by the
 * dashboard approve when the tour's draft is approved from the lead page.
 */
export async function markDemoDraftSent(args: {
  coachId: string;
  draftId: string;
  leadId: string | null;
}): Promise<{ ok: boolean }> {
  const { coachId, draftId, leadId } = args;
  const { error } = await adminClient
    .from("drafts")
    .update({ status: "sent", sent_at: new Date().toISOString() })
    .eq("id", draftId)
    .eq("coach_id", coachId)
    .eq("generation_context->>demo" as never, "true");
  if (error) return { ok: false };

  if (leadId) {
    await adminClient
      .from("leads")
      .update({ status: "lost" })
      .eq("id", leadId)
      .eq("coach_id", coachId);
  }
  return { ok: true };
}
