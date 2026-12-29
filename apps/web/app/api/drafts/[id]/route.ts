import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import {
  approveDraftAtomic,
  holdDraftAtomic,
} from "@/lib/drafts/approve-atomic";
import { inngest } from "@/inngest/client";
import { runPreSendSafetyCheck } from "@/inngest/functions/sequence-step";
import { syncSlackDraftMessage } from "@/lib/slack/sync-draft-message";
import { markDemoDraftSent } from "@/lib/onboarding/demo-approve";

const BodySchema = z
  .object({
    status: z.enum(["approved", "held", "cancelled"]).optional(),
    body: z.string().min(1).max(50_000).optional(),
    subject: z.string().min(1).max(500).optional(),
  })
  .refine(
    (v) =>
      v.status !== undefined || v.body !== undefined || v.subject !== undefined,
    { message: "At least one of status, body, subject required" },
  );

// Draft statuses that have not gone out and can still be edited or cancelled.
const OPEN_STATUSES = ["pending", "held"] as const;

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { data: draft } = await adminClient
    .from("drafts")
    .select("id, coach_id, lead_id, sequence_id, status, body, subject, generation_context")
    .eq("id", id)
    .maybeSingle();
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.coach_id !== user.id)
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { status, body, subject } = parsed.data;

  // G-020: edits and cancel only apply to a draft that has not gone out. An
  // approved, sending or sent draft keeps its text (the send reads it, and the
  // sent row is history for later drafts).
  const isOpen = (OPEN_STATUSES as readonly string[]).includes(draft.status);
  if ((body !== undefined || subject !== undefined || status === "cancelled") && !isOpen) {
    return NextResponse.json({ ok: false, reason: "not_editable" }, { status: 409 });
  }

  // Body / subject edits: update the draft (still open, own coach), then record
  // to draft_edits (VOICE-006) only when the row actually changed.
  if (body !== undefined || subject !== undefined) {
    const { data: edited } = await adminClient
      .from("drafts")
      .update({
        body: body ?? draft.body,
        ...(subject !== undefined ? { subject } : {}),
      })
      .eq("id", id)
      .eq("coach_id", draft.coach_id)
      .in("status", [...OPEN_STATUSES])
      .select("id");
    if (!edited || edited.length === 0) {
      return NextResponse.json({ ok: false, reason: "not_editable" }, { status: 409 });
    }
    await adminClient.from("draft_edits").insert({
      coach_id: draft.coach_id,
      draft_id: draft.id,
      original_body: draft.body,
      edited_body: body ?? draft.body,
    });
  }

  // Status transitions
  if (status === "approved") {
    // G-050: the onboarding tour asks the coach to approve its demo draft. It
    // goes to a fake address, so complete it without the send path.
    const ctx = draft.generation_context as Record<string, unknown> | null;
    if (ctx?.["demo"] === true) {
      const done = await markDemoDraftSent({
        coachId: draft.coach_id,
        draftId: draft.id,
        leadId: draft.lead_id,
      });
      if (!done.ok) {
        return NextResponse.json({ ok: false, reason: "demo_update_failed" }, { status: 500 });
      }
      return NextResponse.json({ ok: true, new_status: "sent" });
    }

    // Sequence-driven drafts run the pre-send safety check (terminal lead / DNC /
    // inactive sequence). Standalone drafts (sequence_id=null, generated ad-hoc
    // from the lead profile, #41) have no sequence to gate against; the lead's
    // own hard-block states are already enforced upstream at generation time.
    if (draft.sequence_id) {
      const blocked = await runPreSendSafetyCheck(draft.lead_id, draft.sequence_id);
      if (blocked) {
        return NextResponse.json({ ok: false, reason: blocked }, { status: 409 });
      }
    }
    // CAS pending -> approved. approve_draft_atomic only updates the drafts row,
    // so it tolerates a null sequence_id with no migration change.
    const result = await approveDraftAtomic(id, "dashboard");
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, reason: result.reason },
        { status: 409 },
      );
    }
    // B-1: cancel sleeping Inngest timers (Mode B / follow-up / hold cascade).
    // Only sequence-driven drafts arm those timers, skip the signal for
    // standalone drafts so we don't emit no-op cancellations.
    if (draft.sequence_id) {
      await inngest.send({
        name: "draft/approved_manually",
        data: { draftId: id, coachId: draft.coach_id },
      });
    }
    await inngest.send({
      name: "draft/send_via_gmail",
      data: { draftId: id, coachId: draft.coach_id, source: "dashboard" },
    });
    // Retire the buttons on the Slack message for this draft (if any) so it no
    // longer shows Approve/Edit/Hold after a dashboard approval.
    await syncSlackDraftMessage({ draftId: id, coachId: draft.coach_id, state: "approved" });
    return NextResponse.json({ ok: true, new_status: result.new_status });
  }

  if (status === "held") {
    const result = await holdDraftAtomic(id, "dashboard");
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, reason: result.reason },
        { status: 409 },
      );
    }
    // B-1: cancel sleeping Inngest timers
    await inngest.send({
      name: "draft/held_manually",
      data: { draftId: id, coachId: draft.coach_id },
    });
    await syncSlackDraftMessage({ draftId: id, coachId: draft.coach_id, state: "held" });
    return NextResponse.json({ ok: true, new_status: result.new_status });
  }

  if (status === "cancelled") {
    // Terminal cleanup, no advisory lock needed; conditional so a draft that
    // started sending meanwhile is not marked cancelled (G-020).
    const { data: cancelled } = await adminClient
      .from("drafts")
      .update({ status: "cancelled" })
      .eq("id", id)
      .eq("coach_id", draft.coach_id)
      .in("status", [...OPEN_STATUSES])
      .select("id");
    if (!cancelled || cancelled.length === 0) {
      return NextResponse.json({ ok: false, reason: "not_editable" }, { status: 409 });
    }
    // B-1: emit cancellation so cancelOn consumers exit cleanly
    await inngest.send({
      name: "draft/cancelled",
      data: { draftId: id, coachId: draft.coach_id },
    });
    await syncSlackDraftMessage({ draftId: id, coachId: draft.coach_id, state: "cancelled" });
    return NextResponse.json({ ok: true, new_status: "cancelled" });
  }

  return NextResponse.json({ ok: true }); // body/subject-only edit
}

// Hard delete. Distinct from PATCH status='cancelled' (a soft, recoverable
// terminal state): this removes the row entirely. It's the operator's escape
// hatch for junk drafts (e.g. a reply draft generated with no inbound to
// answer). draft_edits cascade with the row; email_events / notification_log
// keep their history with draft_id nulled (ON DELETE SET NULL).
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: draft } = await adminClient
    .from("drafts")
    .select("id, coach_id")
    .eq("id", id)
    .maybeSingle();
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.coach_id !== user.id)
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  // Wind down side effects while the row still exists: cancel any sleeping
  // Inngest timers (cancelOn consumers exit on this event) and retire the
  // Slack buttons (the sync resolves its message via notification_log.draft_id,
  // which the delete nulls). Both are best-effort: an Inngest outage must not
  // block the delete, and a lost cancellation is backstopped by the post-sleep
  // eligibility re-check (a missing draft/lead self-cancels the run).
  try {
    await inngest.send({
      name: "draft/cancelled",
      data: { draftId: id, coachId: draft.coach_id },
    });
  } catch (err) {
    console.error("[drafts/delete] inngest cancel event failed (delete proceeds)", {
      draftId: id,
      reason: err instanceof Error ? err.message : "unknown",
    });
  }
  await syncSlackDraftMessage({ draftId: id, coachId: draft.coach_id, state: "cancelled" });

  const { error } = await adminClient.from("drafts").delete().eq("id", id);
  if (error) {
    return NextResponse.json({ ok: false, error: "delete_failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
