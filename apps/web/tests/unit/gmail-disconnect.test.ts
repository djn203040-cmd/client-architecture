import { describe, it, expect, vi, beforeEach } from "vitest";

// G-003 (code part): after Disconnect Gmail nothing may go out from the
// coach's Gmail. The client refuses unless the integration is `connected`,
// Disconnect revokes the Google grant and pauses the coach's sequences, and
// the send path skips a draft while Gmail is not connected.

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const updates: Array<{ table: string; payload: Row; filters: Row }> = [];

function makeBuilder(table: string) {
  const eqs: Row = {};
  let op: "select" | "update" = "select";
  let payload: Row = {};
  const match = () => (tables[table] ?? []).filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v));
  const run = () => {
    if (op === "update") {
      updates.push({ table, payload, filters: { ...eqs } });
      for (const r of match()) Object.assign(r, payload);
      return { data: null, error: null };
    }
    return { data: match(), error: null };
  };
  const builder: Record<string, unknown> = {
    select() { return builder; },
    update(p: Row) { op = "update"; payload = p; return builder; },
    eq(col: string, val: unknown) { eqs[col] = val; return builder; },
    not() { return builder; },
    order() { return builder; },
    limit() { return builder; },
    maybeSingle() { return Promise.resolve({ data: match()[0] ?? null, error: null }); },
    single() { return Promise.resolve({ data: match()[0] ?? null, error: null }); },
    then(onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
      return Promise.resolve(run()).then(onF, onR);
    },
  };
  return builder;
}

const { mockGetTokens, mockRevoke, mockAudit } = vi.hoisted(() => ({
  mockGetTokens: vi.fn(),
  mockRevoke: vi.fn(),
  mockAudit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: {
    from: (t: string) => makeBuilder(t),
    rpc: vi.fn(async () => ({ data: null, error: null })),
    schema: () => ({ rpc: mockGetTokens }),
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "c1", email: "anna@x.dk" } } }) },
    from: (t: string) => makeBuilder(t),
  }),
}));
vi.mock("@/lib/gmail/auth", () => ({
  createOAuth2Client: () => ({ setCredentials: vi.fn(), on: vi.fn(), revokeToken: mockRevoke }),
}));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn() } }));
vi.mock("@/lib/audit/log", () => ({ writeAuditLog: mockAudit }));
vi.mock("@/lib/resend/client", () => ({ getResendClient: () => ({ emails: { send: vi.fn() } }) }));
vi.mock("@/lib/account/purge", () => ({ purgeCoachVaultSecrets: vi.fn() }));
vi.mock("@/lib/i18n/confirm-phrases", () => ({
  DANGER_PHRASES: { "disconnect-gmail": ["DISCONNECT"] },
  matchesConfirmPhrase: (input: string) => input === "DISCONNECT",
}));

import { getGmailClientForCoach } from "@/lib/gmail/client";
import { loadSendContext } from "@/lib/gmail/send";
import { POST as dangerRoute } from "@/app/api/settings/danger/[action]/route";
import type { NextRequest } from "next/server";

beforeEach(() => {
  updates.length = 0;
  mockGetTokens.mockReset();
  mockRevoke.mockReset();
  mockGetTokens.mockResolvedValue({ data: { access_token: "at", refresh_token: "rt" }, error: null });
  mockRevoke.mockResolvedValue({});
  tables = {
    integrations: [{ coach_id: "c1", provider: "gmail", status: "connected", vault_secret_id: "v1" }],
    coaches: [{ id: "c1", email: "anna@x.dk", name: "Anna" }],
    sequences: [
      { id: "s1", coach_id: "c1", status: "active" },
      { id: "s2", coach_id: "c1", status: "completed" },
    ],
    drafts: [
      { id: "d1", coach_id: "c1", lead_id: "l1", status: "approved", body: "Hej", subject: "Hi", touchpoint_index: null, scheduled_send_at: null, sequence_id: null },
    ],
    leads: [{ id: "l1", coach_id: "c1", name: "Bo", email: "bo@x.dk" }],
    email_events: [],
  };
});

describe("getGmailClientForCoach (G-003)", () => {
  it("refuses when the Gmail integration is disconnected, without reading tokens", async () => {
    tables.integrations![0]!.status = "disconnected";
    await expect(getGmailClientForCoach("c1")).rejects.toThrow(/not connected/);
    expect(mockGetTokens).not.toHaveBeenCalled();
  });

  it("builds a client when connected", async () => {
    await expect(getGmailClientForCoach("c1")).resolves.toBeTruthy();
  });
});

describe("loadSendContext (G-003)", () => {
  it("skips a draft while Gmail is not connected, so it is never claimed", async () => {
    tables.integrations![0]!.status = "disconnected";
    const res = await loadSendContext("d1", "c1");
    expect(res.skip).toBe("gmail_not_connected");
  });
});

describe("Disconnect Gmail (G-003)", () => {
  function disconnect() {
    const req = new Request("https://app.test/api/settings/danger/disconnect-gmail", {
      method: "POST",
      body: JSON.stringify({ confirmPhrase: "DISCONNECT" }),
    }) as unknown as NextRequest;
    return dangerRoute(req, { params: Promise.resolve({ action: "disconnect-gmail" }) });
  }

  it("revokes the Google grant and pauses the coach's active sequences", async () => {
    const res = await disconnect();

    expect(res.status).toBe(200);
    expect(mockRevoke).toHaveBeenCalledWith("rt");
    expect(tables.integrations![0]!.status).toBe("disconnected");
    expect(tables.sequences!.find((s) => s.id === "s1")!.status).toBe("paused");
    expect(tables.sequences!.find((s) => s.id === "s2")!.status).toBe("completed");
  });

  it("still disconnects when the revoke call fails", async () => {
    mockRevoke.mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await disconnect();

    expect(res.status).toBe(200);
    expect(tables.integrations![0]!.status).toBe("disconnected");
    expect(tables.sequences!.find((s) => s.id === "s1")!.status).toBe("paused");
  });
});
