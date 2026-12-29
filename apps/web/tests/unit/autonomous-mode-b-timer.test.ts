import { describe, it, expect, vi, beforeEach } from "vitest";

// G-041: the Mode B timer must re-read the coach's mode after it wakes and only
// auto approve while the coach is still in mode_b.

const state = { mode: "mode_b" as string, draftStatus: "pending" as string };

vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn((table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "eq"]) chain[m] = vi.fn(() => chain);
    const row = () =>
      table === "coaches"
        ? { autonomous_mode: state.mode }
        : { status: state.draftStatus, lead_id: "l1", sequence_id: null, coach_id: "c1" };
    chain.single = vi.fn(async () => ({ data: row(), error: null }));
    chain.maybeSingle = vi.fn(async () => ({ data: row(), error: null }));
    return chain;
  });
  return { adminClient: { from } };
});
vi.mock("@/inngest/client", () => ({
  inngest: { createFunction: (opts: unknown, handler: unknown) => ({ opts, handler }) },
}));
vi.mock("@/lib/drafts/approve-atomic", () => ({
  approveDraftAtomic: vi.fn(async () => ({ ok: true, reason: "approved", new_status: "approved" })),
}));
vi.mock("@/inngest/functions/sequence-step", () => ({ runPreSendSafetyCheck: vi.fn(async () => null) }));

import { autonomousModeBTimerHandler } from "@/inngest/functions/autonomous-mode-b-timer";
import { approveDraftAtomic } from "@/lib/drafts/approve-atomic";

function makeStep() {
  return {
    run: vi.fn(async (_id: string, fn: () => unknown) => fn()),
    sleepUntil: vi.fn(async () => undefined),
    sendEvent: vi.fn(async (_id: string, _ev: unknown) => ({ ids: [] as string[] })),
  };
}

function invoke(step: ReturnType<typeof makeStep>) {
  return autonomousModeBTimerHandler({
    event: { name: "draft/created_mode_b", data: { draftId: "d1", coachId: "c1", scheduledSendAt: new Date().toISOString() } },
    step,
  } as unknown as Parameters<typeof autonomousModeBTimerHandler>[0]);
}

const names = (step: ReturnType<typeof makeStep>) =>
  step.sendEvent.mock.calls.map(([, ev]) => (ev as { name: string }).name);

beforeEach(() => {
  state.mode = "mode_b";
  state.draftStatus = "pending";
  vi.mocked(approveDraftAtomic).mockClear();
});

describe("autonomousModeBTimerHandler, G-041", () => {
  it("approves and sends while the coach is still in mode_b", async () => {
    const step = makeStep();
    await invoke(step);
    expect(approveDraftAtomic).toHaveBeenCalledWith("d1", "mode_b");
    expect(names(step)).toContain("draft/send_via_gmail");
  });

  it.each(["off", "mode_a"])("leaves the draft pending and hands it to the manual ladder when the mode is %s", async (mode) => {
    state.mode = mode;
    const step = makeStep();
    const res = await invoke(step);
    expect(approveDraftAtomic).not.toHaveBeenCalled();
    expect(names(step)).not.toContain("draft/send_via_gmail");
    const ev = step.sendEvent.mock.calls
      .map(([, e]) => e as { name: string; data: Record<string, unknown> })
      .find((e) => e.name === "draft/created_pending");
    expect(ev?.data).toMatchObject({ draftId: "d1", coachId: "c1" });
    expect(res).toMatchObject({ cancelled: true });
  });
});
