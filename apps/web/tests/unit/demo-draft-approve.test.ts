import { describe, it, expect, vi, beforeEach } from "vitest";

// G-050: approving the tour's demo draft must never send a real email.

const { state, rpc } = vi.hoisted(() => ({
  state: { demo: true },
  rpc: vi.fn(async () => ({ data: [{ ok: true, reason: "approved", new_status: "approved" }], error: null })),
}));

vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "eq", "update"]) chain[m] = vi.fn(() => chain);
    chain.maybeSingle = vi.fn(async () => ({
      data: { generation_context: state.demo ? { demo: true } : { truncation_applied: false } },
      error: null,
    }));
    return chain;
  });
  return { adminClient: { from, rpc } };
});

import { approveDraftAtomic } from "@/lib/drafts/approve-atomic";

beforeEach(() => {
  rpc.mockClear();
  state.demo = true;
});

describe("approveDraftAtomic, G-050 demo drafts", () => {
  it.each(["dashboard", "slack", "review_link", "mode_b"] as const)(
    "refuses a demo draft from %s without calling the approve RPC",
    async (actor) => {
      const res = await approveDraftAtomic("d1", actor);
      expect(res).toEqual({ ok: false, reason: "demo_draft", new_status: null });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("approves a real draft as before", async () => {
    state.demo = false;
    const res = await approveDraftAtomic("d1", "dashboard");
    expect(res.ok).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
