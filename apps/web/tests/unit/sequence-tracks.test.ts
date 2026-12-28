import { describe, it, expect, vi, beforeEach } from "vitest";

// Tests the two sales sequence functions (call completed and no-show) with a
// fake `step`. inngest.createFunction is replaced so the inline handler and the
// function config can be read straight off the export.

vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: (opts: unknown, handler: unknown) => ({ opts, handler }),
    send: vi.fn(async () => ({ ids: [] as string[] })),
  },
}));

vi.mock("@/lib/sequences/generate-touchpoint", () => ({
  generateTouchpointDraft: vi.fn(),
}));

vi.mock("@/inngest/functions/sequence-step", () => ({
  runPreSendSafetyCheck: vi.fn(async () => null),
}));

const state = {
  leadStatus: "in_sequence" as string,
  sequenceStatus: "active" as string,
  config: { call_completed_delays: [1], no_show_delays: [1] } as Record<string, unknown>,
};

type Op = {
  table: string;
  op: "select" | "update" | "insert";
  payload?: unknown;
  filters: Array<[string, unknown]>;
};
const ops: Op[] = [];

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
    for (const m of ["eq", "in", "neq"]) {
      chain[m] = vi.fn((col: string, val: unknown) => {
        rec.filters.push([col, val]);
        return chain;
      });
    }
    const row = (): unknown => {
      if (table === "coaches") return { sequence_config: state.config, autonomous_mode: "off" };
      if (table === "leads") return { status: state.leadStatus };
      if (table === "sequences") return { id: "seq-1", status: state.sequenceStatus };
      return null;
    };
    chain.single = vi.fn(async () => ({ data: row(), error: null }));
    chain.maybeSingle = vi.fn(async () => ({ data: row(), error: null }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => {
      if (rec.op === "update") {
        // Conditional updates only match when every filter on status matches.
        const leadFilter = rec.filters.find(([c]) => c === "status");
        if (table === "leads" && leadFilter && leadFilter[1] !== state.leadStatus) {
          return resolve({ data: [], error: null });
        }
        if (table === "sequences" && leadFilter && leadFilter[1] !== state.sequenceStatus) {
          return resolve({ data: [], error: null });
        }
        return resolve({ data: [{ id: "row" }], error: null });
      }
      return resolve({ data: null, error: null });
    };
    return chain;
  });
  return { adminClient: { from } };
});

import { generateTouchpointDraft } from "@/lib/sequences/generate-touchpoint";
import { sequenceCallCompleted } from "@/inngest/functions/sequence-call-completed";
import { sequenceNoShow } from "@/inngest/functions/sequence-no-show";

const mockGen = vi.mocked(generateTouchpointDraft);

type Handler = (ctx: unknown) => Promise<unknown>;
type Captured = { opts: { cancelOn?: Array<{ event: string; if?: string }> }; handler: Handler };
const callCompleted = sequenceCallCompleted as unknown as Captured;
const noShow = sequenceNoShow as unknown as Captured;

function makeStep() {
  return {
    run: vi.fn(async (_id: string, fn: () => unknown) => fn()),
    sleepUntil: vi.fn(async (_id: string, _when: unknown) => undefined),
    sendEvent: vi.fn(async (_id: string, _ev: unknown) => ({ ids: [] as string[] })),
  };
}

function run(fn: Captured, step: ReturnType<typeof makeStep>) {
  return fn.handler({
    event: { name: "x", data: { coachId: "c1", leadId: "l1" } },
    step,
    runId: "run-1",
  });
}

const sentNames = (step: ReturnType<typeof makeStep>) =>
  step.sendEvent.mock.calls.map(([, ev]) => (ev as { name: string }).name);

beforeEach(() => {
  ops.length = 0;
  mockGen.mockReset();
  state.leadStatus = "in_sequence";
  state.sequenceStatus = "active";
});

describe.each([
  ["call completed", callCompleted],
  ["no-show", noShow],
])("%s sequence, G-013 manual ladder", (_label, fn) => {
  it("starts the 24 h follow-up ladder for a pending draft in manual mode", async () => {
    mockGen.mockResolvedValue({
      ok: true,
      draftId: "d1",
      leadName: "Lead",
      status: "pending",
      confidenceLevel: "high",
      autonomousMode: "off",
    });
    const step = makeStep();
    await run(fn, step);
    const ev = step.sendEvent.mock.calls
      .map(([, e]) => e as { name: string; data: Record<string, unknown> })
      .find((e) => e.name === "draft/created_pending");
    expect(ev).toBeDefined();
    expect(ev?.data).toMatchObject({ draftId: "d1", coachId: "c1" });
    expect(typeof ev?.data["createdAt"]).toBe("string");
  });

  it("does not start the manual ladder in mode_b or for an approved draft", async () => {
    mockGen.mockResolvedValue({
      ok: true,
      draftId: "d1",
      leadName: "Lead",
      status: "pending",
      confidenceLevel: "high",
      autonomousMode: "mode_b",
    });
    const stepB = makeStep();
    await run(fn, stepB);
    expect(sentNames(stepB)).not.toContain("draft/created_pending");

    mockGen.mockResolvedValue({
      ok: true,
      draftId: "d2",
      leadName: "Lead",
      status: "approved",
      confidenceLevel: "high",
      autonomousMode: "mode_a",
    });
    const stepA = makeStep();
    await run(fn, stepA);
    expect(sentNames(stepA)).not.toContain("draft/created_pending");
  });
});

describe("call completed sequence, G-014 booking", () => {
  it("is cancelled by a new booking for the same lead and coach", () => {
    expect(callCompleted.opts.cancelOn).toContainEqual(
      expect.objectContaining({ event: "lead/call_booked" }),
    );
    expect((callCompleted.opts.cancelOn ?? []).length).toBeLessThanOrEqual(5);
  });
});
