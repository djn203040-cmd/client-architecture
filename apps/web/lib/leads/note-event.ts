// The notes field autosaves after every 800 ms pause and on blur, so a
// "note added" timeline event per save filled the timeline (G-059). Log one
// only when the text changed and no note event was logged in the last window.

import type { SupabaseClient } from "@supabase/supabase-js";

export const NOTE_EVENT_WINDOW_MS = 15 * 60 * 1000;

export async function shouldLogNoteEvent(
  client: SupabaseClient,
  leadId: string,
  previousNotes: string | null | undefined,
  nextNotes: string | null,
  now: Date = new Date(),
): Promise<boolean> {
  if ((previousNotes ?? "") === (nextNotes ?? "")) return false;
  const since = new Date(now.getTime() - NOTE_EVENT_WINDOW_MS).toISOString();
  const { data } = await client
    .from("lead_events")
    .select("id")
    .eq("lead_id", leadId)
    .eq("event_type", "note_added")
    .gte("created_at", since)
    .limit(1);
  return !data || data.length === 0;
}
