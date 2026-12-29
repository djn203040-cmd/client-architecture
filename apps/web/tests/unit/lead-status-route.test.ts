import { describe, it, expect, vi, beforeEach } from "vitest";

// apps/web/app/api/leads/[id]/route.ts PATCH, G-015: a coach setting a lead to
// converted or lost must stop the lead's active sales sequence.

const state = { existingStatus: "in_sequence" as string };

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    const makeChain = (table: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
      const chain: any = {};
      for (const m of ["select", "update", "insert", "eq", "gte", "limit"]) chain[m] = vi.fn(() => chain);
      chain.maybeSingle = vi.fn(async () =>
        table === "leads" ? { data: { status: state.existingStatus }, error: null } : { data: null, error: null },
      );
      chain.single = vi.fn(async () => ({ data: { id: "l1" }, error: null }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
      chain.then = (resolve: any) => resolve({ data: null, error: null });
      return chain;
    };
    return {
      auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) },
      from: vi.fn((t: string) => makeChain(t)),
    };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({ adminClient: { from: vi.fn() } }));
vi.mock("@/lib/audit/log", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/sequences/cancel-active", () => ({
  cancelActiveSequencesForLead: vi.fn(async () => ({ sequenceIds: ["s1"], cancelledDrafts: 1 })),
}));

import { PATCH } from "@/app/api/leads/[id]/route";
import { cancelActiveSequencesForLead } from "@/lib/sequences/cancel-active";

const mockCancel = vi.mocked(cancelActiveSequencesForLead);

function patch(body: unknown) {
  const req = new Request("http://x/api/leads/l1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
  return PATCH(req, { params: Promise.resolve({ id: "l1" }) });
}

beforeEach(() => {
  mockCancel.mockClear();
  state.existingStatus = "in_sequence";
});

describe("lead PATCH, G-015", () => {
  it.each(["converted", "lost"])("cancels the coach's active sequences when set to %s", async (status) => {
    const res = await patch({ status });
    expect(res.status).toBe(200);
    expect(mockCancel).toHaveBeenCalledWith("coach-1", "l1");
  });

  it("leaves sequences alone for other updates", async () => {
    await patch({ coach_notes: "note" });
    await patch({ status: "replied" });
    expect(mockCancel).not.toHaveBeenCalled();
  });
});
