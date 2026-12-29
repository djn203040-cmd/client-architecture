import { describe, it, expect, vi, beforeEach } from "vitest";

type Op = {
  table: string;
  op: "select" | "update" | "insert";
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
};
const ops: Op[] = [];
const state = { activeSequences: [{ id: "seq-1" }] as Array<{ id: string }> };

vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn((table: string) => {
    const rec: Op = { table, op: "select", filters: [] };
    ops.push(rec);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    chain.select = vi.fn(() => chain);
    chain.update = vi.fn((p: unknown) => {
      rec.op = "update";
      rec.payload = p;
      return chain;
    });
    chain.insert = vi.fn((p: unknown) => {
      rec.op = "insert";
      rec.payload = p;
      return chain;
    });
    for (const m of ["eq", "in"]) {
      chain[m] = vi.fn((col: string, val: unknown) => {
        rec.filters.push([m, col, val]);
        return chain;
      });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => {
      if (table === "sequences" && rec.op === "update") {
        return resolve({ data: state.activeSequences, error: null });
      }
      if (table === "drafts" && rec.op === "update") {
        return resolve({ data: [{ id: "d1" }, { id: "d2" }], error: null });
      }
      return resolve({ data: null, error: null });
    };
    return chain;
  });
  return { adminClient: { from } };
});

import { sequenceStopOnBookingHandler } from "@/inngest/functions/sequence-stop-on-booking";
import { inngestFunctions } from "@/inngest/registry";
import { LEAD_CALL_BOOKED } from "@client/shared/constants/events";

function makeStep() {
  return { run: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()) };
}

beforeEach(() => {
  ops.length = 0;
  state.activeSequences = [{ id: "seq-1" }];
});

describe("G-014, a booking stops the lead's sequence", () => {
  it("cancels the coach's active sequences and their pending and approved drafts", async () => {
    const step = makeStep();
    const res = await sequenceStopOnBookingHandler({
      event: { data: { coachId: "c1", leadId: "l1" } },
      step,
    });
    expect(res).toEqual({ skipped: false, result: { cancelledSequences: 1, cancelledDrafts: 2 } });

    const seq = ops.find((o) => o.table === "sequences" && o.op === "update");
    expect(seq?.payload).toEqual({ status: "cancelled" });
    expect(seq?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "coach_id", "c1"],
        ["eq", "lead_id", "l1"],
        ["eq", "status", "active"],
      ]),
    );

    const drafts = ops.find((o) => o.table === "drafts" && o.op === "update");
    expect(drafts?.payload).toEqual({ status: "cancelled" });
    expect(drafts?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "coach_id", "c1"],
        ["eq", "lead_id", "l1"],
        ["in", "sequence_id", ["seq-1"]],
        ["in", "status", ["pending", "approved"]],
      ]),
    );

    const lead = ops.find((o) => o.table === "leads" && o.op === "update");
    expect(lead?.payload).toEqual({ status: "call_booked" });
    expect(lead?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "coach_id", "c1"],
        ["eq", "status", "in_sequence"],
      ]),
    );
  });

  it("does nothing more when the lead has no active sequence", async () => {
    state.activeSequences = [];
    await sequenceStopOnBookingHandler({
      event: { data: { coachId: "c1", leadId: "l1" } },
      step: makeStep(),
    });
    expect(ops.filter((o) => o.op === "update").map((o) => o.table)).toEqual(["sequences"]);
  });

  it("is registered and triggered by the booking event", () => {
    const fn = inngestFunctions.find(
      (f) => (f as unknown as { opts?: { id?: string } }).opts?.id === "sequence-stop-on-booking",
    ) as unknown as { opts: { triggers: Array<{ event: string }> } } | undefined;
    expect(fn).toBeDefined();
    expect(fn?.opts.triggers).toContainEqual({ event: LEAD_CALL_BOOKED });
  });
});
