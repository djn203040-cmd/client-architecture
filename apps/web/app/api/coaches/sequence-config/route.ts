import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import type { Json } from "@client/database";

// G-026: the sequence loop expects ascending day offsets (it sleeps to each in
// order and settles on the last one), so sort and dedupe what the coach typed.
const sortedDays = (max: number) =>
  z
    .array(z.number().int().positive())
    .min(1)
    .max(max)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b));

const SequenceConfigSchema = z.object({
  no_show_delays: sortedDays(10),
  call_completed_delays: sortedDays(5),
});

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = SequenceConfigSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input", details: parsed.error.issues }, { status: 400 });
  }

  // G-080: merge into the stored config so keys this form does not own
  // (call_outcome_buffer_minutes, the re-engagement keys) are kept.
  const { data: coach } = await adminClient
    .from("coaches")
    .select("sequence_config")
    .eq("id", user.id)
    .maybeSingle();
  const current =
    coach?.sequence_config && typeof coach.sequence_config === "object" && !Array.isArray(coach.sequence_config)
      ? (coach.sequence_config as { [key: string]: Json | undefined })
      : {};

  const { error } = await adminClient
    .from("coaches")
    .update({ sequence_config: { ...current, ...parsed.data } })
    .eq("id", user.id);

  if (error) return NextResponse.json({ error: "Failed to save" }, { status: 500 });

  return NextResponse.json({ ok: true });
}
