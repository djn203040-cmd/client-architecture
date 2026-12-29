import { describe, it, expect, vi, beforeEach } from "vitest";

// G-063: one coach's Gmail error must not stop watch renewal or polling for
// the coaches after them, and a new connection must start its watch at once.

vi.hoisted(() => {
  process.env["NEXT_PUBLIC_APP_URL"] ??= "https://app.test";
});

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

function makeBuilder(table: string) {
  const eqs: Row = {};
  const match = () => (tables[table] ?? []).filter((r) => Object.entries(eqs).every(([k, v]) => r[k] === v));
  const builder: Record<string, unknown> = {
    select() { return builder; },
    upsert() { return builder; },
    update() { return builder; },
    eq(col: string, val: unknown) { eqs[col] = val; return builder; },
    maybeSingle() { return Promise.resolve({ data: match()[0] ?? null, error: null }); },
    then(onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
      return Promise.resolve({ data: match(), error: null }).then(onF, onR);
    },
  };
  return builder;
}

const { mockSetupWatch, mockProcess, mockGetToken, mockStoreTokens } = vi.hoisted(() => ({
  mockSetupWatch: vi.fn(),
  mockProcess: vi.fn(),
  mockGetToken: vi.fn(),
  mockStoreTokens: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: {
    from: (t: string) => makeBuilder(t),
    schema: () => ({ rpc: mockStoreTokens }),
  },
}));
vi.mock("@/inngest/client", () => ({
  inngest: { send: vi.fn(), createFunction: (_cfg: unknown, fn: unknown) => ({ fn }) },
}));
vi.mock("@/lib/gmail/monitor", () => ({
  setupGmailWatch: mockSetupWatch,
  processHistoryUpdate: mockProcess,
}));
vi.mock("@/lib/gmail/error-handler", () => ({
  isInvalidGrantError: () => false,
  handleInvalidGrant: vi.fn(),
}));
vi.mock("@/lib/gmail/auth", () => ({
  createOAuth2Client: () => ({ getToken: mockGetToken }),
  verifyGmailOAuthState: (s: string) => (s === "good-state" ? { coachId: "c1", t: Date.now() } : null),
  REQUIRED_GMAIL_SCOPES: [
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
  ],
}));

import { gmailWatch } from "@/inngest/functions/gmail-watch";
import { gmailMonitor } from "@/inngest/functions/gmail-monitor";
import { GET as gmailCallback } from "@/app/api/auth/gmail/callback/route";

type Handler = (ctx: { event: unknown; step: unknown }) => Promise<unknown>;
const fnOf = (f: unknown) => (f as { fn: Handler }).fn;

const step = {
  run: async (_id: string, fn: () => unknown) => fn(),
  sendEvent: vi.fn(async () => undefined),
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mockSetupWatch.mockReset();
  mockProcess.mockReset();
  mockGetToken.mockReset();
  mockStoreTokens.mockReset();
  tables = {
    integrations: ["c1", "c2", "c3"].map((id) => ({
      coach_id: id,
      provider: "gmail",
      status: "connected",
      watch_expiry_at: null,
      metadata: { last_history_id: "10" },
    })),
    coaches: [{ id: "c1", onboarding_completed_at: "2026-01-01" }],
  };
});

describe("gmail-watch (G-063)", () => {
  it("keeps renewing the coaches after one that fails", async () => {
    mockSetupWatch.mockImplementation(async (id: string) => {
      if (id === "c2") throw new Error("Gmail 500");
    });

    await fnOf(gmailWatch)({ event: {}, step });

    expect(mockSetupWatch.mock.calls.map((c) => c[0])).toEqual(["c1", "c2", "c3"]);
  });
});

describe("gmail-monitor poll (G-063)", () => {
  it("keeps polling the coaches after one that fails", async () => {
    mockProcess.mockImplementation(async (id: string) => {
      if (id === "c2") throw new Error("Gmail 500");
      return { eventsToFire: [] };
    });

    await fnOf(gmailMonitor)({ event: {}, step });

    expect(mockProcess.mock.calls.map((c) => c[0])).toEqual(["c1", "c2", "c3"]);
  });
});

describe("Gmail OAuth callback (G-063)", () => {
  const url =
    "https://app.test/api/auth/gmail/callback?code=abc&state=good-state&scope=" +
    encodeURIComponent(
      "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
    );

  beforeEach(() => {
    mockGetToken.mockResolvedValue({ tokens: { access_token: "a", refresh_token: "r" } });
    mockStoreTokens.mockResolvedValue({ data: "vault-1", error: null });
  });

  it("starts the Gmail watch right after connecting", async () => {
    mockSetupWatch.mockResolvedValue(undefined);

    const res = await gmailCallback(new Request(url));

    expect(mockSetupWatch).toHaveBeenCalledWith("c1", { connecting: true });
    expect(res.headers.get("location")).toContain("connected=gmail");
  });

  it("still finishes the connection when starting the watch fails", async () => {
    mockSetupWatch.mockRejectedValue(new Error("Pub/Sub down"));

    const res = await gmailCallback(new Request(url));

    expect(res.headers.get("location")).toContain("connected=gmail");
  });
});
