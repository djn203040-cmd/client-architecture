import { describe, it, expect, vi, beforeEach } from "vitest";

// G-061: pushes must reach the coach whose connected Gmail account sent them,
// even when that address differs from the coach's login email or its case.

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\" && i + 1 < pattern.length) out += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%") out += ".*";
    else if (c === "_") out += ".";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

function makeBuilder(table: string) {
  const eqs: Row = {};
  const likes: Array<[string, RegExp]> = [];
  const ins: Array<[string, unknown[]]> = [];
  let op: "select" | "update" = "select";
  let payload: Row = {};
  const match = () =>
    (tables[table] ?? [])
      .filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v))
      .filter((r) => likes.every(([k, re]) => typeof r[k] === "string" && re.test(r[k] as string)))
      .filter((r) => ins.every(([k, vals]) => vals.includes(r[k])));
  const run = () => {
    if (op === "update") {
      for (const r of match()) Object.assign(r, payload);
      return { data: null, error: null };
    }
    return { data: match(), error: null };
  };
  const builder: Record<string, unknown> = {
    select() { return builder; },
    update(p: Row) { op = "update"; payload = p; return builder; },
    eq(col: string, val: unknown) { eqs[col] = val; return builder; },
    ilike(col: string, pattern: string) { likes.push([col, likeToRegExp(pattern)]); return builder; },
    in(col: string, vals: unknown[]) { ins.push([col, vals]); return builder; },
    limit() { return builder; },
    maybeSingle() {
      const rows = match();
      return Promise.resolve(rows.length > 1 ? { data: null, error: { code: "PGRST116" } } : { data: rows[0] ?? null, error: null });
    },
    single() { return Promise.resolve({ data: match()[0] ?? null, error: null }); },
    then(onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
      return Promise.resolve(run()).then(onF, onR);
    },
  };
  return builder;
}

const { mockSend, mockWatch, mockGetProfile } = vi.hoisted(() => ({
  mockSend: vi.fn(async () => ({ ids: [] })),
  mockWatch: vi.fn(),
  mockGetProfile: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ adminClient: { from: (t: string) => makeBuilder(t) } }));
vi.mock("@/inngest/client", () => ({ inngest: { send: mockSend } }));
vi.mock("@/lib/security/verify-gmail-pubsub", () => ({
  verifyGmailPubSubJwt: async () => ({ ok: true }),
}));
vi.mock("@/lib/gmail/client", () => ({
  getGmailClientForCoach: async () => ({ users: { watch: mockWatch, getProfile: mockGetProfile } }),
}));

import { POST as pushRoute } from "@/app/api/webhooks/gmail/push/route";
import { setupGmailWatch } from "@/lib/gmail/monitor";

function push(emailAddress: string) {
  const data = Buffer.from(JSON.stringify({ emailAddress, historyId: "555" })).toString("base64url");
  return pushRoute(
    new Request("https://app.test/api/webhooks/gmail/push", {
      method: "POST",
      headers: { authorization: "Bearer x" },
      body: JSON.stringify({ message: { data, messageId: "m1", publishTime: "" }, subscription: "s" }),
    }),
  );
}

function routedCoachIds(): string[] {
  return mockSend.mock.calls.flatMap((call) => {
    const arg = (call as unknown[])[0];
    const events = (Array.isArray(arg) ? arg : [arg]) as Array<{ data: { coachId: string } }>;
    return events.map((e) => e.data.coachId);
  });
}

beforeEach(() => {
  mockSend.mockClear();
  mockWatch.mockReset();
  mockGetProfile.mockReset();
  tables = { coaches: [], integrations: [] };
});

describe("push routing (G-061)", () => {
  it("routes by the connected Gmail address, not the login email", async () => {
    tables.coaches = [{ id: "c1", email: "anna@annacoaching.dk" }];
    tables.integrations = [
      { coach_id: "c1", provider: "gmail", status: "connected", external_account_id: "anna.coach@gmail.com" },
    ];

    await push("Anna.Coach@gmail.com");

    expect(routedCoachIds()).toEqual(["c1"]);
  });

  it("falls back to the login email case-insensitively for older connections", async () => {
    tables.coaches = [{ id: "c1", email: "Anna@X.dk" }];
    tables.integrations = [{ coach_id: "c1", provider: "gmail", status: "connected", external_account_id: null }];

    await push("anna@x.dk");

    expect(routedCoachIds()).toEqual(["c1"]);
  });

  it("does not fall back to a coach who connected a different Gmail account", async () => {
    tables.coaches = [{ id: "c1", email: "anna@x.dk" }];
    tables.integrations = [
      { coach_id: "c1", provider: "gmail", status: "connected", external_account_id: "anna.coach@gmail.com" },
    ];

    await push("anna@x.dk");

    expect(routedCoachIds()).toEqual([]);
  });

  it("acknowledges and drops a push for an unknown mailbox", async () => {
    const res = await push("nobody@x.dk");
    expect(res.status).toBe(200);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("setupGmailWatch account and baseline (G-061)", () => {
  const row = () => tables.integrations![0]!;

  beforeEach(() => {
    mockGetProfile.mockResolvedValue({ data: { emailAddress: "Anna.Coach@Gmail.com", historyId: "700" } });
    mockWatch.mockResolvedValue({ data: { historyId: "701", expiration: String(Date.now() + 7 * 864e5) } });
  });

  it("stores the lowercased account address and the watch historyId as the first baseline", async () => {
    tables.integrations = [{ coach_id: "c1", provider: "gmail", external_account_id: null, metadata: {} }];

    await setupGmailWatch("c1", { connecting: true });

    expect(row().external_account_id).toBe("anna.coach@gmail.com");
    expect(row().metadata).toMatchObject({ last_history_id: "701" });
    expect(row().watch_expiry_at).toBeTruthy();
  });

  it("keeps the existing baseline when a renewal sees the same account", async () => {
    tables.integrations = [
      { coach_id: "c1", provider: "gmail", external_account_id: "anna.coach@gmail.com", metadata: { last_history_id: "650", x: 1 } },
    ];

    await setupGmailWatch("c1");

    expect(row().metadata).toEqual({ last_history_id: "650", x: 1 });
  });

  it("resets the baseline when the coach connects a different account", async () => {
    tables.integrations = [
      { coach_id: "c1", provider: "gmail", external_account_id: "old@x.dk", metadata: { last_history_id: "99999" } },
    ];

    await setupGmailWatch("c1", { connecting: true });

    expect(row().external_account_id).toBe("anna.coach@gmail.com");
    expect(row().metadata).toMatchObject({ last_history_id: "701" });
  });

  it("backfills the address on renewal for an older connection without moving its baseline", async () => {
    tables.integrations = [
      { coach_id: "c1", provider: "gmail", external_account_id: null, metadata: { last_history_id: "650" } },
    ];

    await setupGmailWatch("c1");

    expect(row().external_account_id).toBe("anna.coach@gmail.com");
    expect(row().metadata).toMatchObject({ last_history_id: "650" });
  });
});
