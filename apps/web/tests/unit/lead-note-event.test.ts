import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { shouldLogNoteEvent } from "@/lib/leads/note-event";

function fakeClient(recent: unknown[]) {
  const calls: string[] = [];
  const chain = {
    from: (t: "lead_events") => {
      calls.push(t);
      return {
        select: (_c: "id") => ({
          eq: (_a: "lead_id", _v: string) => ({
            eq: (_b: "event_type", _w: "note_added") => ({
              gte: (_c2: "created_at", _s: string) => ({
                limit: async (_n: number) => ({ data: recent }),
              }),
            }),
          }),
        }),
      };
    },
  };
  return { chain: chain as unknown as SupabaseClient, calls };
}

describe("G-059 note autosave does not flood the timeline", () => {
  it("skips when the text did not change", async () => {
    const { chain } = fakeClient([]);
    expect(await shouldLogNoteEvent(chain, "lead-1", "hello", "hello")).toBe(false);
  });
  it("skips when a note event was logged in the window", async () => {
    const { chain } = fakeClient([{ id: "e1" }]);
    expect(await shouldLogNoteEvent(chain, "lead-1", "hello", "hello there")).toBe(false);
  });
  it("logs the first change in a window", async () => {
    const { chain } = fakeClient([]);
    expect(await shouldLogNoteEvent(chain, "lead-1", null, "first note")).toBe(true);
  });
});
