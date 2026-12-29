import { describe, it, expect, vi } from "vitest";

// G-092: marking a lead "closed" (converted) from a pending action must stop
// its sales sequence, like the lead PATCH route does (G-015), and the lead
// update must be scoped to the coach.

const { cancelMock, updates } = vi.hoisted(() => ({
  cancelMock: vi.fn(async () => ({ sequenceIds: ["s1"], cancelledDrafts: 2 })),
  updates: [] as { table: string; filters: Record<string, unknown> }[],
}));

vi.mock("@/lib/sequences/cancel-active", () => ({ cancelActiveSequencesForLead: cancelMock }));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: {
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let isUpdate = false;
      const chain: Record<string, unknown> = {};
      chain["select"] = () => chain;
      chain["insert"] = async () => ({ error: null });
      chain["update"] = () => {
        isUpdate = true;
        return chain;
      };
      chain["eq"] = (k: string, v: unknown) => {
        filters[k] = v;
        return chain;
      };
      chain["is"] = () => chain;
      chain["maybeSingle"] = async () => ({
        data: { id: "pa-1", lead_id: "lead-1", coach_id: "coach-1", type: "call_follow_up", payload: {}, dismissed_at: null },
      });
      chain["then"] = (resolve: (v: unknown) => unknown) => {
        if (isUpdate) updates.push({ table, filters: { ...filters } });
        return resolve({ data: null, error: null });
      };
      return chain;
    },
  },
}));

describe("G-092 pending action 'closed' ends the sequence", () => {
  it("cancels the lead's active sequences and scopes the update to the coach", async () => {
    const { POST } = await import("@/app/api/pending-actions/[id]/dismiss/route");
    const res = await POST(
      new Request("https://x.test", { method: "POST", body: JSON.stringify({ action: "closed" }) }),
      { params: Promise.resolve({ id: "pa-1" }) },
    );
    expect(res.status).toBe(200);
    expect(cancelMock).toHaveBeenCalledWith("coach-1", "lead-1");
    const leadUpdate = updates.find((u) => u.table === "leads");
    expect(leadUpdate?.filters["coach_id"]).toBe("coach-1");
  });
});
