import { describe, it, expect, vi, beforeEach } from "vitest";

// G-024: an approved draft the pre-send check blocks must not be re-emitted
// every 10 minutes forever (and sent at a random time once the block clears).
// The reconciler now cancels it instead of re-sending it.

const { state, updates } = vi.hoisted(() => ({
  state: {
    stranded: [
      { id: "d-blocked", coach_id: "c1", lead_id: "l1", sequence_id: "s1" },
      { id: "d-ok", coach_id: "c1", lead_id: "l2", sequence_id: "s2" },
    ],
  },
  updates: [] as Array<{ payload: unknown; filters: Array<[string, string, unknown]> }>,
}));

vi.mock("@/inngest/functions/sequence-step", () => ({
  runPreSendSafetyCheck: vi.fn(async (leadId: string) => (leadId === "l1" ? "sequence_inactive" : null)),
}));
vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn((table: string) => {
    const rec = { payload: undefined as unknown, filters: [] as Array<[string, string, unknown]>, op: "select" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "order", "limit"]) chain[m] = vi.fn(() => chain);
    for (const m of ["eq", "in", "not", "lte", "lt", "contains"]) {
      chain[m] = vi.fn((col: string, ...rest: unknown[]) => {
        rec.filters.push([m, col, rest.at(-1)]);
        return chain;
      });
    }
    chain.update = vi.fn((p: unknown) => {
      rec.op = "update";
      rec.payload = p;
      if (table === "drafts") updates.push(rec);
      return chain;
    });
    chain.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => {
      if (table === "drafts" && rec.op === "select") {
        const status = rec.filters.find(([, c]) => c === "status");
        return resolve({ data: status?.[0] === "eq" && status[2] === "sending" ? [] : state.stranded, error: null });
      }
      return resolve({ data: [], error: null });
    };
    return chain;
  });
  return { adminClient: { from } };
});

import { dueDraftReconcilerHandler } from "@/inngest/functions/due-draft-reconciler";

function makeStep() {
  return {
    run: vi.fn(async (_id: string, fn: () => unknown) => fn()),
    sendEvent: vi.fn(async (_id: string, _ev: unknown) => ({ ids: [] as string[] })),
  };
}

beforeEach(() => {
  updates.length = 0;
});

describe("due-draft reconciler, G-024 blocked drafts", () => {
  it("cancels a blocked approved draft and re-emits only the sendable one", async () => {
    const step = makeStep();
    await dueDraftReconcilerHandler({
      event: { name: "cron", data: {} },
      step,
    } as unknown as Parameters<typeof dueDraftReconcilerHandler>[0]);

    const emitted = step.sendEvent.mock.calls.map(([, ev]) => (ev as { data: { draftId: string } }).data.draftId);
    expect(emitted).toEqual(["d-ok"]);

    const cancel = updates.find((u) => (u.payload as { status?: string }).status === "cancelled");
    expect(cancel?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "d-blocked"],
        ["eq", "coach_id", "c1"],
        ["in", "status", ["approved", "edited"]],
      ]),
    );
  });
});
