import { describe, it, expect, vi, beforeEach } from "vitest";

// loadSendContext: G-018 (In-Reply-To must be an RFC Message-ID, never Gmail's
// internal hex id of an inbound row) and G-010 (the lead must belong to the
// same coach as the draft).

type Row = Record<string, unknown>;
type Query = { table: string; filters: Record<string, unknown>; isNull: string[]; notNull: string[] };

let tables: Record<string, Row[]>;
const queries: Query[] = [];

function makeBuilder(table: string) {
  const q: Query = { table, filters: {}, isNull: [], notNull: [] };
  queries.push(q);
  const rows = () =>
    (tables[table] ?? [])
      .filter((r) => Object.entries(q.filters).every(([k, v]) => r[k] === v))
      .filter((r) => q.notNull.every((k) => r[k] !== null && r[k] !== undefined))
      .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  const builder: Record<string, unknown> = {
    select() { return builder; },
    eq(col: string, val: unknown) { q.filters[col] = val; return builder; },
    not(col: string) { q.notNull.push(col); return builder; },
    order() { return builder; },
    limit() { return builder; },
    maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }); },
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: { from: (t: string) => makeBuilder(t) },
}));
vi.mock("@/lib/gmail/client", () => ({
  getGmailClientForCoach: vi.fn(),
  isGmailConnected: vi.fn(async () => true),
}));

import { loadSendContext } from "@/lib/gmail/send";

const draft = {
  id: "d1",
  coach_id: "c1",
  lead_id: "l1",
  status: "approved",
  body: "Hej",
  subject: "Opfoelgning",
  touchpoint_index: null,
  scheduled_send_at: null,
  sequence_id: null,
};

beforeEach(() => {
  queries.length = 0;
  tables = {
    drafts: [draft],
    leads: [{ id: "l1", coach_id: "c1", name: "Anna", email: "anna@example.com" }],
    email_events: [],
  };
});

describe("loadSendContext In-Reply-To (G-018)", () => {
  it("uses the inbound row's RFC Message-ID, not Gmail's internal id", async () => {
    tables.email_events = [
      { coach_id: "c1", lead_id: "l1", event_type: "sent", gmail_message_id: "sent-1@mail.gmail.com", gmail_thread_id: "t1", raw_payload: { subject: "Hej" }, created_at: "2026-01-01" },
      { coach_id: "c1", lead_id: "l1", event_type: "received", gmail_message_id: "18c2f0a9b1d2e3f4", gmail_thread_id: "t1", raw_payload: { subject: "Re: Hej", rfc_message_id: "CAF123@mail.gmail.com" }, created_at: "2026-01-02" },
    ];
    const { ctx } = await loadSendContext("d1", "c1");
    expect(ctx?.threadId).toBe("t1");
    expect(ctx?.inReplyTo).toBe("CAF123@mail.gmail.com");
  });

  it("falls back to the last sent Message-ID in the thread for an older inbound row", async () => {
    tables.email_events = [
      { coach_id: "c1", lead_id: "l1", event_type: "sent", gmail_message_id: "sent-1@mail.gmail.com", gmail_thread_id: "t1", raw_payload: { subject: "Hej" }, created_at: "2026-01-01" },
      { coach_id: "c1", lead_id: "l1", event_type: "received", gmail_message_id: "18c2f0a9b1d2e3f4", gmail_thread_id: "t1", raw_payload: { subject: "Re: Hej" }, created_at: "2026-01-02" },
    ];
    const { ctx } = await loadSendContext("d1", "c1");
    expect(ctx?.inReplyTo).toBe("sent-1@mail.gmail.com");
  });

  it("keeps the sent row's Message-ID when the newest row is a send", async () => {
    tables.email_events = [
      { coach_id: "c1", lead_id: "l1", event_type: "sent", gmail_message_id: "sent-2@mail.gmail.com", gmail_thread_id: "t1", raw_payload: { subject: "Hej" }, created_at: "2026-01-03" },
    ];
    const { ctx } = await loadSendContext("d1", "c1");
    expect(ctx?.inReplyTo).toBe("sent-2@mail.gmail.com");
  });
});

describe("loadSendContext lead ownership (G-010)", () => {
  it("does not load a lead that belongs to another coach", async () => {
    tables.leads = [{ id: "l1", coach_id: "other-coach", name: "Bob", email: "bob@example.com" }];
    const res = await loadSendContext("d1", "c1");
    expect(res.skip).toBe("no_lead_email");
    expect(res.ctx).toBeUndefined();
  });
});
