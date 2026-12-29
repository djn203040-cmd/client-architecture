import { describe, it, expect, vi } from "vitest";

// G-060: admin totals must come from database counts, not from fetched rows
// (PostgREST returns at most 1000 rows, so counting in code undercounts).

vi.mock("@/lib/auth/invite-coach", () => ({ getInviteStatus: async () => null }));
vi.mock("@/lib/supabase/admin", () => {
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    let head = false;
    const chain: Record<string, unknown> = {};
    chain["select"] = (_c: string, opts?: { head?: boolean }) => {
      head = Boolean(opts?.head);
      return chain;
    };
    for (const m of ["eq", "in", "not", "order"]) {
      chain[m] = (k: string, v: unknown) => {
        filters[k] = v;
        return chain;
      };
    }
    chain["then"] = (resolve: (v: unknown) => unknown) => {
      if (table === "coaches") return resolve({ data: [{ id: "c1" }] });
      if (table === "integrations") return resolve({ data: [] });
      // Row fetches are capped at 1000, exact counts are not.
      if (table === "leads") return resolve(head ? { count: 1500 } : { data: Array.from({ length: 1000 }, () => ({ coach_id: "c1" })) });
      if (table === "sequences")
        return resolve(head ? { count: 1200 } : { data: Array.from({ length: 1000 }, () => ({ coach_id: "c1", status: "active" })) });
      return resolve({ data: null });
    };
    return chain;
  };
  return { adminClient: { from, rpc: async () => ({ data: [] }) } };
});

describe("G-060 admin roster counts", () => {
  it("reports counts beyond 1000 rows", async () => {
    const { fetchCoachRoster } = await import("@/app/admin/admin-data");
    const [row] = await fetchCoachRoster();
    expect(row?.lead_count).toBe(1500);
    expect(row?.active_sequence_count).toBe(1200);
  });
});
