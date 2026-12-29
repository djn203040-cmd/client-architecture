import { describe, it, expect, vi, beforeEach } from "vitest";

// G-089: the same bounce message must alert the coach once. The daily poll can
// replay the same history window and re-emit LEAD_BOUNCED for it.

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

function makeBuilder(table: string) {
  const eqs: Row = {};
  const ilikes: Record<string, string> = {};
  let op: "select" | "insert" | "update" = "select";
  let payload: Row = {};
  const get = (r: Row, k: string): unknown => {
    const m = k.match(/^(\w+)->>(\w+)$/);
    if (m) return (r[m[1]!] as Row | undefined)?.[m[2]!];
    return r[k];
  };
  const unescape = (p: string) => p.replace(/\\([\\%_])/g, "$1");
  const match = () =>
    (tables[table] ?? []).filter(
      (r) =>
        Object.entries(eqs).every(([k, v]) => get(r, k) === v) &&
        Object.entries(ilikes).every(([k, p]) => String(get(r, k)).toLowerCase() === unescape(p).toLowerCase()),
    );
  const run = () => {
    if (op === "insert") {
      (tables[table] ??= []).push(payload);
      return { data: null, error: null };
    }
    if (op === "update") return { data: null, error: null };
    return { data: match(), error: null };
  };
  const builder: Record<string, unknown> = {
    select() { return builder; },
    insert(p: Row) { op = "insert"; payload = p; return builder; },
    update(p: Row) { op = "update"; payload = p; return builder; },
    eq(col: string, val: unknown) { eqs[col] = val; return builder; },
    in() { return builder; },
    ilike(col: string, pattern: string) { ilikes[col] = pattern; return builder; },
    order() { return builder; },
    limit() { return builder; },
    maybeSingle() { return Promise.resolve({ data: match()[0] ?? null, error: null }); },
    then(onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
      return Promise.resolve(run()).then(onF, onR);
    },
  };
  return builder;
}

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn(async () => undefined) }));

vi.mock("@/lib/supabase/admin", () => ({ adminClient: { from: (t: string) => makeBuilder(t) } }));
vi.mock("@/inngest/client", () => ({
  inngest: {
    send: mockSend,
    createFunction: (_cfg: unknown, fn: unknown) => ({ fn }),
  },
}));
vi.mock("@/lib/gmail/client", () => ({
  getGmailClientForCoach: () =>
    Promise.resolve({
      users: {
        messages: {
          get: () =>
            Promise.resolve({
              data: {
                snippet: "Your message to anna@x.dk could not be delivered",
                payload: { headers: [{ name: "Subject", value: "Delivery Status Notification" }] },
              },
            }),
        },
      },
    }),
}));

import { bounceHandler } from "@/inngest/functions/bounce-handler";

type Handler = (ctx: { event: unknown; step: unknown }) => Promise<unknown>;
const handler = (bounceHandler as unknown as { fn: Handler }).fn;

const step = { run: async (_id: string, fn: () => unknown) => fn() };
const event = { name: "lead/bounced", data: { coachId: "c1", messageId: "bounce-1" } };

beforeEach(() => {
  mockSend.mockClear();
  tables = {
    leads: [{ id: "l1", coach_id: "c1", email: "anna@x.dk", name: "Anna", status: "in_sequence" }],
    lead_events: [],
    sequences: [],
  };
});

describe("bounce handler dedup (G-089)", () => {
  it("alerts and logs a bounce once even when the same message is replayed", async () => {
    await handler({ event, step });
    await handler({ event, step });

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(tables.lead_events!.filter((e) => e.event_type === "email_bounced")).toHaveLength(1);
  });

  it("still handles a different bounce message for the same coach", async () => {
    await handler({ event, step });
    await handler({ event: { ...event, data: { coachId: "c1", messageId: "bounce-2" } }, step });

    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});

describe("G-091 bounce finds the lead whatever the case of the stored address", () => {
  it("marks a lead stored as Anna@X.dk", async () => {
    tables.leads = [{ id: "l1", coach_id: "c1", email: "Anna@X.dk", name: "Anna", status: "in_sequence" }];
    const res = (await handler({ event, step })) as { ok?: boolean; reason?: string };
    expect(res.reason).not.toBe("lead_not_found");
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});
