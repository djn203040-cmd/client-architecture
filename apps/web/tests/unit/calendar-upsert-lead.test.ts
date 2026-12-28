// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TCalendarEvent } from "@client/shared";

// Minimal fake of the supabase query builder used by upsertLeadFromBooking:
// records every filter and every insert so the tests can assert on them.
type Filter = [string, unknown];
const calls: { table: string; op: string; filters: Filter[]; values?: unknown }[] = [];
let selectResult: { data: unknown } = { data: null };

function builder(table: string) {
  const call: { table: string; op: string; filters: Filter[]; values?: unknown } = {
    table,
    op: "select",
    filters: [],
  };
  calls.push(call);
  const b = {
    select: () => b,
    eq: (col: string, val: unknown) => {
      call.filters.push([col, val]);
      return b;
    },
    ilike: (col: string, val: unknown) => {
      call.filters.push([`${col}:ilike`, val]);
      return b;
    },
    order: () => b,
    limit: () => b,
    insert: (values: unknown) => {
      call.op = "insert";
      call.values = values;
      return b;
    },
    update: (values: unknown) => {
      call.op = "update";
      call.values = values;
      return b;
    },
    maybeSingle: async () => selectResult,
    single: async () => ({ data: { id: "new-lead" }, error: null }),
    then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
  };
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: { from: (table: string) => builder(table) },
}));

import { upsertLeadFromBooking } from "@/lib/calendar/upsert-lead";

function booking(over: Partial<TCalendarEvent> = {}): TCalendarEvent {
  return {
    provider: "cal_com",
    externalEventId: "uid-1",
    coachId: "coach-1",
    eventType: "booking_created",
    eventStartAt: "2026-05-01T10:00:00Z",
    eventEndAt: "2026-05-01T10:30:00Z",
    rawPayload: {},
    ...over,
  };
}

beforeEach(() => {
  calls.length = 0;
  selectResult = { data: null };
});

describe("upsertLeadFromBooking", () => {
  it("uses the booker's name when the normaliser found one", async () => {
    await upsertLeadFromBooking(booking({ leadEmail: "anna@x.dk", leadName: "Anna Jensen" }));
    const insert = calls.find((c) => c.op === "insert");
    expect((insert?.values as { name: string }).name).toBe("Anna Jensen");
  });

  it("falls back to a placeholder name with no comma (G-075)", async () => {
    await upsertLeadFromBooking(booking({ leadEmail: "anna@x.dk" }));
    const insert = calls.find((c) => c.op === "insert");
    const name = (insert?.values as { name: string }).name;
    expect(name).not.toContain(",");
    expect(name.length).toBeGreaterThan(0);
  });

  it("stores the email lowercased (G-025)", async () => {
    await upsertLeadFromBooking(booking({ leadEmail: "  Anna@X.dk " }));
    const insert = calls.find((c) => c.op === "insert");
    expect((insert?.values as { email: string }).email).toBe("anna@x.dk");
  });

  it("finds an existing lead whatever the case of either email (G-025)", async () => {
    selectResult = { data: { id: "lead-1", status: "call_booked", do_not_contact: false } };
    const id = await upsertLeadFromBooking(booking({ leadEmail: "Anna@X.dk" }));
    expect(id).toBe("lead-1");
    const lookup = calls.find((c) => c.table === "leads" && c.op === "select");
    expect(lookup?.filters).toContainEqual(["email:ilike", "anna@x.dk"]);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("escapes LIKE wildcards so an underscore matches only itself", async () => {
    await upsertLeadFromBooking(booking({ leadEmail: "a_b%c@x.dk" }));
    const lookup = calls.find((c) => c.table === "leads" && c.op === "select");
    expect(lookup?.filters).toContainEqual(["email:ilike", "a\\_b\\%c@x.dk"]);
  });
});
