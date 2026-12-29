// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TCalendarEvent } from "@client/shared";

// G-042: cancellations and reschedules reach process-event; reschedules are
// deduped by start time and follow a booking whose provider id changed.

type Row = Record<string, unknown>;
type Call = { table: string; op: string; filters: Array<[string, string, unknown]>; values?: unknown };

const h = vi.hoisted(() => ({
  calls: [] as Call[],
  outcomes: [] as Row[],
  calendarEvents: [] as Row[],
  send: vi.fn(),
  upsertLead: vi.fn(),
}));

function matches(row: Row, filters: Call["filters"]): boolean {
  return filters.every(([kind, col, val]) =>
    kind === "in" ? (val as unknown[]).includes(row[col]) : row[col] === val,
  );
}

function builder(table: string) {
  const call: Call = { table, op: "select", filters: [] };
  h.calls.push(call);
  const rows = (): Row[] =>
    table === "call_outcomes" ? h.outcomes : table === "calendar_events" ? h.calendarEvents : [];
  const run = () => {
    if (call.op === "update") {
      for (const r of rows().filter((r) => matches(r, call.filters))) Object.assign(r, call.values);
    }
    if ((call.op === "insert" || call.op === "upsert") && table === "calendar_events") {
      h.calendarEvents.push(call.values as Row);
    }
    return { data: null, error: null };
  };
  const b = {
    select: () => b,
    eq: (col: string, val: unknown) => (call.filters.push(["eq", col, val]), b),
    in: (col: string, val: unknown[]) => (call.filters.push(["in", col, val]), b),
    insert: (values: unknown) => ((call.op = "insert"), (call.values = values), b),
    upsert: (values: unknown) => ((call.op = "upsert"), (call.values = values), b),
    update: (values: unknown) => ((call.op = "update"), (call.values = values), b),
    maybeSingle: async () => {
      if (call.op !== "select") return run();
      return { data: rows().find((r) => matches(r, call.filters)) ?? null, error: null };
    },
    single: async () => (run(), { data: { id: "cal-ev-1" }, error: null }),
    then: (resolve: (v: unknown) => void) => resolve(run()),
  };
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({ adminClient: { from: (t: string) => builder(t) } }));
vi.mock("@/inngest/client", () => ({ inngest: { send: h.send } }));
vi.mock("@/lib/calendar/upsert-lead", () => ({ upsertLeadFromBooking: h.upsertLead }));
vi.mock("@/lib/call-outcomes/record-atomic", () => ({ recordCallOutcomeAtomic: vi.fn() }));

import { processCalendarEvent } from "@/lib/calendar/process-event";

function ev(over: Partial<TCalendarEvent>): TCalendarEvent {
  return {
    provider: "acuity",
    externalEventId: "7",
    coachId: "coach-1",
    eventType: "rescheduled",
    eventStartAt: "2026-05-02T10:00:00.000Z",
    eventEndAt: "2026-05-02T10:30:00.000Z",
    rawPayload: {},
    ...over,
  };
}

function outcome(over: Row = {}): Row {
  return {
    id: "out-1",
    lead_id: "lead-1",
    coach_id: "coach-1",
    external_event_id: "7",
    scheduled_at: "2026-05-01T10:00:00+00:00",
    status: "scheduled",
    ...over,
  };
}

const sentNames = () => h.send.mock.calls.map((c) => (c[0] as { name: string }).name);

beforeEach(() => {
  h.calls.length = 0;
  h.outcomes.length = 0;
  h.calendarEvents.length = 0;
  h.send.mockReset();
  h.upsertLead.mockReset().mockResolvedValue("lead-new");
});

describe("processCalendarEvent reschedules (G-042)", () => {
  it("moves the call and re-arms the monitor when the start time changes", async () => {
    h.outcomes.push(outcome());
    await processCalendarEvent(ev({}));
    expect(h.outcomes[0]).toMatchObject({
      scheduled_at: "2026-05-02T10:00:00.000Z",
      status: "scheduled",
    });
    expect(sentNames()).toEqual(["calendar/rescheduled", "lead/call_booked"]);
  });

  it("handles a second reschedule of the same booking id (dedup by start time, not by type)", async () => {
    h.outcomes.push(outcome());
    await processCalendarEvent(ev({}));
    await processCalendarEvent(ev({ eventStartAt: "2026-05-03T10:00:00.000Z" }));
    expect(h.outcomes[0]?.scheduled_at).toBe("2026-05-03T10:00:00.000Z");
    expect(sentNames()).toHaveLength(4);
  });

  it("ignores an update that did not move the start time", async () => {
    h.outcomes.push(outcome({ scheduled_at: "2026-05-02T10:00:00+00:00" }));
    await processCalendarEvent(ev({}));
    expect(h.send).not.toHaveBeenCalled();
  });

  it("follows a booking whose id changed on reschedule (Calendly, Cal.com)", async () => {
    h.outcomes.push(outcome({ external_event_id: "old-uid" }));
    await processCalendarEvent(
      ev({ provider: "cal_com", externalEventId: "new-uid", previousExternalEventId: "old-uid" }),
    );
    expect(h.outcomes[0]).toMatchObject({
      external_event_id: "new-uid",
      scheduled_at: "2026-05-02T10:00:00.000Z",
    });
    expect(sentNames()).toContain("lead/call_booked");
    // A redelivery of the same reschedule finds the call under its new id.
    h.send.mockReset();
    await processCalendarEvent(
      ev({ provider: "cal_com", externalEventId: "new-uid", previousExternalEventId: "old-uid" }),
    );
    expect(h.send).not.toHaveBeenCalled();
    expect(h.upsertLead).not.toHaveBeenCalled();
  });

  it("books a reschedule whose original booking was never seen", async () => {
    await processCalendarEvent(ev({ previousExternalEventId: "unknown" }));
    expect(h.upsertLead).toHaveBeenCalled();
    expect(sentNames()).toEqual(["lead/call_booked"]);
  });

  it("leaves a call that already has an outcome alone", async () => {
    h.outcomes.push(outcome({ status: "resolved" }));
    await processCalendarEvent(ev({}));
    expect(h.outcomes[0]?.status).toBe("resolved");
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("processCalendarEvent cancellations (G-042)", () => {
  it("cancels an open call and stops its prompt", async () => {
    h.outcomes.push(outcome());
    await processCalendarEvent(ev({ eventType: "cancelled" }));
    expect(h.outcomes[0]?.status).toBe("cancelled");
    expect(sentNames()).toEqual(["calendar/cancelled"]);
  });

  it("does not overwrite a call that already has an outcome", async () => {
    h.outcomes.push(outcome({ status: "resolved" }));
    await processCalendarEvent(ev({ eventType: "cancelled" }));
    expect(h.outcomes[0]?.status).toBe("resolved");
  });
});
