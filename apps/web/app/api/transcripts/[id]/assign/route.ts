import { NextResponse, after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

const AssignSchema = z.object({
  leadId: z.string().uuid(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = AssignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input", details: parsed.error.issues }, { status: 400 });
  }

  const { leadId } = parsed.data;

  // Verify transcript belongs to this coach
  const { data: transcript } = await supabase
    .from("transcripts")
    .select("id")
    .eq("id", id)
    .eq("coach_id", user.id)
    .maybeSingle();
  if (!transcript) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Verify lead belongs to this coach
  const { data: lead } = await supabase.from("leads").select("id, name").eq("id", leadId).maybeSingle();
  if (!lead) return NextResponse.json({ error: "Lead not found" }, { status: 404 });

  const { error } = await supabase
    .from("transcripts")
    .update({ lead_id: leadId, matched_by: "manual" })
    .eq("id", id)
    .eq("coach_id", user.id);

  if (error) return NextResponse.json({ error: "Failed to assign transcript" }, { status: 500 });

  // Draft generation runs after the response, as this coach: the generate
  // route authenticates from the session cookie, so forward it (G-008).
  // A cookie-less call got 401 and no draft was ever made.
  const generateUrl = new URL("/api/drafts/generate", request.url).toString();
  const cookie = request.headers.get("cookie") ?? "";
  after(async () => {
    const res = await fetch(generateUrl, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ leadId }),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.error("[transcripts/assign] draft generation failed", { status: res?.status ?? "network" });
    }
  });

  return NextResponse.json({ success: true, leadName: lead.name });
}
