import { describe, it, expect, vi, beforeEach } from "vitest";

// processHistoryUpdate gap fixes. A small in-memory table store stands in for
// Supabase so the filters the monitor uses (eq, ilike, ...) are actually
// applied, and a stubbed Gmail client stands in for the API.

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const updates: Array<{ table: string; payload: Row; filters: Row }> = [];

function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\" && i + 1 < pattern.length) {
      out += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    } else if (c === "%") out += ".*";
    else if (c === "_") out += ".";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

function makeBuilder(table: string) {
  const eqs: Row = {};
  const likes: Array<[string, RegExp]> = [];
  let op: "select" | "insert" | "update" = "select";
  let payload: Row = {};
  let limit = Infinity;
  const match = () =>
    (tables[table] ?? [])
      .filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v))
      .filter((r) => likes.every(([k, re]) => typeof r[k] === "string" && re.test(r[k] as string)))
      .slice(0, limit);
  const run = (): { data: unknown; error: { code: string } | null } => {
    if (op === "insert") {
      if (
        table === "email_events" &&
        payload.event_type === "received" &&
        (tables.email_events ?? []).some(
          (r) => r.event_type === "received" && r.coach_id === payload.coach_id && r.gmail_message_id === payload.gmail_message_id,
        )
      ) {
        return { data: null, error: { code: "23505" } };
      }
      (tables[table] ??= []).push(payload);
      return { data: null, error: null };
    }
    if (op === "update") {
      updates.push({ table, payload, filters: { ...eqs } });
      for (const r of match()) Object.assign(r, payload);
      return { data: null, error: null };
    }
    return { data: match(), error: null };
  };
  const builder: Record<string, unknown> = {
    select() { return builder; },
    insert(p: Row) { op = "insert"; payload = p; return builder; },
    update(p: Row) { op = "update"; payload = p; return builder; },
    eq(col: string, val: unknown) { eqs[col] = val; return builder; },
    ilike(col: string, pattern: string) { likes.push([col, likeToRegExp(pattern)]); return builder; },
    is() { return builder; },
    not() { return builder; },
    in() { return builder; },
    order() { return builder; },
    limit(n: number) { limit = n; return builder; },
    maybeSingle() {
      const res = run();
      const rows = res.data as Row[];
      if (rows.length > 1) return Promise.resolve({ data: null, error: { code: "PGRST116" } });
      return Promise.resolve({ data: rows[0] ?? null, error: null });
    },
    single() {
      const rows = run().data as Row[];
      return Promise.resolve({ data: rows[0] ?? null, error: rows.length === 1 ? null : { code: "PGRST116" } });
    },
    then(onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
      return Promise.resolve(run()).then(onF, onR);
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: { from: (t: string) => makeBuilder(t) },
}));

const mockHistoryList = vi.fn();
const mockMessagesGet = vi.fn();
const mockGetProfile = vi.fn();
vi.mock("@/lib/gmail/client", () => ({
  getGmailClientForCoach: () =>
    Promise.resolve({
      users: {
        history: { list: mockHistoryList },
        messages: { get: mockMessagesGet },
        getProfile: mockGetProfile,
      },
    }),
}));

import { processHistoryUpdate } from "@/lib/gmail/monitor";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

function gmailMsg(opts: { id: string; from: string; extraHeaders?: Array<{ name: string; value: string }> }) {
  return {
    data: {
      id: opts.id,
      threadId: "thread-1",
      snippet: "snippet",
      payload: {
        headers: [
          { name: "From", value: opts.from },
          { name: "Subject", value: "Hej" },
          ...(opts.extraHeaders ?? []),
        ],
        body: { data: b64("svar") },
      },
    },
  };
}

beforeEach(() => {
  updates.length = 0;
  tables = {
    integrations: [{ coach_id: "c1", provider: "gmail", metadata: { last_history_id: "100" } }],
    leads: [],
    email_events: [],
    pending_actions: [],
  };
  mockHistoryList.mockReset();
  mockMessagesGet.mockReset();
  mockGetProfile.mockReset();
  mockHistoryList.mockResolvedValue({
    data: { historyId: "150", history: [{ messagesAdded: [{ message: { id: "in-1" } }] }] },
  });
});

describe("lead lookup by sender (G-025)", () => {
  it("matches a lead stored with mixed case email", async () => {
    tables.leads = [{ id: "l1", coach_id: "c1", email: "Anna@X.dk", status: "in_sequence" }];
    mockMessagesGet.mockResolvedValue(gmailMsg({ id: "in-1", from: "Anna <anna@x.dk>" }));

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(1);
    expect(eventsToFire[0]).toMatchObject({ name: "lead/replied", data: { leadId: "l1" } });
  });

  it("does not treat LIKE wildcards in the sender as a pattern", async () => {
    tables.leads = [{ id: "l1", coach_id: "c1", email: "anna@x.dk", status: "in_sequence" }];
    mockMessagesGet.mockResolvedValue(gmailMsg({ id: "in-1", from: "a%@x.dk" }));

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(0);
  });

  it("still finds the in_sequence lead when two leads differ only by case", async () => {
    tables.leads = [
      { id: "old", coach_id: "c1", email: "anna@x.dk", status: "lost" },
      { id: "l2", coach_id: "c1", email: "Anna@x.dk", status: "in_sequence" },
    ];
    mockMessagesGet.mockResolvedValue(gmailMsg({ id: "in-1", from: "anna@x.dk" }));

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(1);
    expect(eventsToFire[0]).toMatchObject({ data: { leadId: "l2" } });
  });
});

describe("auto replies (G-019)", () => {
  beforeEach(() => {
    tables.leads = [{ id: "l1", coach_id: "c1", email: "anna@x.dk", status: "in_sequence" }];
  });

  it.each([
    [{ name: "Auto-Submitted", value: "auto-replied" }],
    [{ name: "X-Autoreply", value: "yes" }],
    [{ name: "Precedence", value: "auto_reply" }],
    [{ name: "Precedence", value: "bulk" }],
  ])("does not count an out of office reply (%o) as a lead reply", async (header) => {
    mockMessagesGet.mockResolvedValue(gmailMsg({ id: "in-1", from: "anna@x.dk", extraHeaders: [header] }));

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(0);
    expect(tables.email_events).toHaveLength(0);
  });

  it("still counts a reply marked Auto-Submitted: no", async () => {
    mockMessagesGet.mockResolvedValue(
      gmailMsg({ id: "in-1", from: "anna@x.dk", extraHeaders: [{ name: "Auto-Submitted", value: "no" }] }),
    );

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(1);
  });
});

const notFound = () => Object.assign(new Error("Requested entity was not found."), { code: 404 });
const storedBaseline = () =>
  (tables.integrations![0]!.metadata as { last_history_id?: string }).last_history_id;

describe("history sync (G-062)", () => {
  beforeEach(() => {
    tables.leads = [{ id: "l1", coach_id: "c1", email: "anna@x.dk", status: "in_sequence" }];
  });

  it("moves the baseline to the historyId Gmail returns, not the one passed in", async () => {
    // The daily poll passes the stored baseline itself as the historyId.
    mockHistoryList.mockResolvedValue({ data: { historyId: "180", history: [] } });

    await processHistoryUpdate("c1", "100");

    expect(storedBaseline()).toBe("180");
  });

  it("reads every page of history", async () => {
    mockHistoryList
      .mockResolvedValueOnce({ data: { historyId: "160", history: [], nextPageToken: "p2" } })
      .mockResolvedValueOnce({
        data: { historyId: "170", history: [{ messagesAdded: [{ message: { id: "in-2" } }] }] },
      });
    mockMessagesGet.mockResolvedValue(gmailMsg({ id: "in-2", from: "anna@x.dk" }));

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(mockHistoryList).toHaveBeenCalledTimes(2);
    expect(mockHistoryList.mock.calls[1]![0]).toMatchObject({ pageToken: "p2", startHistoryId: "100" });
    expect(eventsToFire).toHaveLength(1);
    expect(storedBaseline()).toBe("170");
  });

  it("skips a message that was deleted before it could be read", async () => {
    mockHistoryList.mockResolvedValue({
      data: {
        historyId: "150",
        history: [{ messagesAdded: [{ message: { id: "gone" } }, { message: { id: "in-1" } }] }],
      },
    });
    mockMessagesGet.mockImplementation(({ id }: { id: string }) =>
      id === "gone" ? Promise.reject(notFound()) : Promise.resolve(gmailMsg({ id, from: "anna@x.dk" })),
    );

    const { eventsToFire } = await processHistoryUpdate("c1", "150");

    expect(eventsToFire).toHaveLength(1);
    expect(storedBaseline()).toBe("150");
  });

  it("re-baselines to the mailbox's current historyId after a stale baseline 404", async () => {
    mockHistoryList.mockRejectedValue(notFound());
    mockGetProfile.mockResolvedValue({ data: { emailAddress: "coach@x.dk", historyId: "900" } });

    // Poll path: the passed id is the stale stored baseline itself.
    await processHistoryUpdate("c1", "100");

    expect(storedBaseline()).toBe("900");
  });

  it("does not advance the baseline when a message read fails for another reason", async () => {
    mockMessagesGet.mockRejectedValue(Object.assign(new Error("backend"), { code: 500 }));

    await expect(processHistoryUpdate("c1", "150")).rejects.toThrow("backend");
    expect(storedBaseline()).toBe("100");
  });
});
