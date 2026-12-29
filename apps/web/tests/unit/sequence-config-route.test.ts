import { describe, it, expect, vi, beforeEach } from "vitest";

// G-026 + G-080 (server part): cadence days are sorted and deduped, and the
// save merges into sequence_config instead of wiping its other keys.

const { updates, existing } = vi.hoisted(() => ({
  updates: [] as Array<{ payload: unknown; filters: Array<[string, unknown]> }>,
  existing: {
    value: {
      no_show_delays: [1, 3, 7],
      call_completed_delays: [1, 4, 10],
      call_outcome_buffer_minutes: 30,
      reengage_silence_days: 3,
      reengage_max_attempts: 2,
    } as Record<string, unknown>,
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) },
  })),
}));
vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn(() => {
    const rec = { payload: undefined as unknown, filters: [] as Array<[string, unknown]> };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    chain.select = vi.fn(() => chain);
    chain.update = vi.fn((p: unknown) => {
      rec.payload = p;
      updates.push(rec);
      return chain;
    });
    chain.eq = vi.fn((c: string, v: unknown) => {
      rec.filters.push([c, v]);
      return chain;
    });
    chain.maybeSingle = vi.fn(async () => ({ data: { sequence_config: existing.value }, error: null }));
    chain.single = chain.maybeSingle;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => resolve({ data: null, error: null });
    return chain;
  });
  return { adminClient: { from } };
});

import { PATCH } from "@/app/api/coaches/sequence-config/route";

function patch(body: unknown) {
  return PATCH(
    new Request("http://x", { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  );
}

beforeEach(() => {
  updates.length = 0;
});

describe("sequence-config PATCH", () => {
  it("G-026: sorts and dedupes the cadence days", async () => {
    const res = await patch({ no_show_delays: [14, 1, 3, 3], call_completed_delays: [10, 1, 4] });
    expect(res.status).toBe(200);
    const cfg = (updates[0]?.payload as { sequence_config: Record<string, unknown> }).sequence_config;
    expect(cfg["no_show_delays"]).toEqual([1, 3, 14]);
    expect(cfg["call_completed_delays"]).toEqual([1, 4, 10]);
  });

  it("G-080: keeps the other sequence_config keys", async () => {
    await patch({ no_show_delays: [2], call_completed_delays: [5] });
    const u = updates[0];
    const cfg = (u?.payload as { sequence_config: Record<string, unknown> }).sequence_config;
    expect(cfg).toMatchObject({
      call_outcome_buffer_minutes: 30,
      reengage_silence_days: 3,
      reengage_max_attempts: 2,
      no_show_delays: [2],
      call_completed_delays: [5],
    });
    expect(u?.filters).toContainEqual(["id", "coach-1"]);
  });
});
