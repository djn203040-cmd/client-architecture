import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// Route under test: app/api/review/[token]/route.ts (the public review link).
// Every collaborator is mocked; the test checks the order of operations and
// which rows the route is allowed to touch.

const state = {
  draftStatus: "pending" as string,
  consume: { ok: true, reason: "consumed_for:approve" } as { ok: boolean; reason: string },
  blocked: null as string | null,
};

type Op = {
  table: string;
  op: "select" | "update" | "insert";
  payload?: unknown;
  filters: Array<[string, unknown]>;
};
const ops: Op[] = [];
const order: string[] = [];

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
      order.push(`update:${table}`);
      return chain;
    });
    chain.insert = vi.fn((p: unknown) => {
      rec.op = "insert";
      rec.payload = p;
      order.push(`insert:${table}`);
      return chain;
    });
    chain.eq = vi.fn((col: string, val: unknown) => {
      rec.filters.push([col, val]);
      return chain;
    });
    chain.in = vi.fn((col: string, val: unknown) => {
      rec.filters.push([col, val]);
      return chain;
    });
    const row = () => ({
      body: "original body",
      status: state.draftStatus,
      lead_id: "lead-1",
      sequence_id: "seq-1",
      coach_id: "coach-1",
    });
    chain.single = vi.fn(async () => ({ data: row(), error: null }));
    chain.maybeSingle = vi.fn(async () => ({ data: row(), error: null }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => {
      if (rec.op === "update" && table === "drafts") {
        const statusFilter = rec.filters.find(([c]) => c === "status");
        const matches = !statusFilter || statusFilter[1] === state.draftStatus;
        return resolve({ data: matches ? [{ id: "draft-1" }] : [], error: null });
      }
      return resolve({ data: null, error: null });
    };
    return chain;
  });
  return { adminClient: { from } };
});

vi.mock("@/lib/review-token", () => ({
  verifyReviewToken: vi.fn((token: string) =>
    token.endsWith(".bad")
      ? null
      : { draftId: "draft-1", coachId: "coach-1", nonce: "nonce-1", exp: Date.now() + 1000 },
  ),
}));

vi.mock("@/lib/drafts/approve-atomic", () => ({
  consumeReviewToken: vi.fn(async () => {
    order.push("consume");
    return state.consume;
  }),
  approveDraftAtomic: vi.fn(async () => {
    order.push("approve");
    return { ok: true, reason: "approved", new_status: "approved" };
  }),
  holdDraftAtomic: vi.fn(async () => ({ ok: true, reason: "held", new_status: "held" })),
}));

vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

vi.mock("@/inngest/functions/sequence-step", () => ({
  runPreSendSafetyCheck: vi.fn(async () => {
    order.push("safety");
    return state.blocked;
  }),
}));

vi.mock("@/lib/security/ratelimit", () => ({
  reviewTokenLimiter: {},
  enforce: vi.fn(async () => ({ success: true })),
  ipFromRequest: vi.fn(() => "1.2.3.4"),
}));

vi.mock("@/lib/slack/sync-draft-message", () => ({
  syncSlackDraftMessage: vi.fn(async () => undefined),
}));

import { PATCH } from "@/app/api/review/[token]/route";
import { enforce } from "@/lib/security/ratelimit";
import { consumeReviewToken } from "@/lib/drafts/approve-atomic";

function call(token: string, body: unknown) {
  const req = {
    json: async () => body,
    headers: new Headers(),
  } as unknown as NextRequest;
  return PATCH(req, { params: Promise.resolve({ token }) });
}

const draftUpdates = () => ops.filter((o) => o.table === "drafts" && o.op === "update");
const editInserts = () => ops.filter((o) => o.table === "draft_edits" && o.op === "insert");

beforeEach(() => {
  ops.length = 0;
  order.length = 0;
  state.draftStatus = "pending";
  state.consume = { ok: true, reason: "consumed_for:approve" };
  state.blocked = null;
  vi.mocked(enforce).mockClear();
  vi.mocked(consumeReviewToken).mockClear();
});

describe("review link route, G-005 body edits", () => {
  it("does not touch the draft when the link was already used", async () => {
    state.consume = { ok: false, reason: "already_consumed" };
    const res = await call("payload.sig", { status: "approved", body: "rewritten" });
    expect(res.status).toBe(410);
    expect(draftUpdates()).toHaveLength(0);
    expect(editInserts()).toHaveLength(0);
  });

  it("only edits a pending draft, and never one already approved or sent", async () => {
    state.draftStatus = "approved";
    await call("payload.sig", { status: "held", body: "rewritten" });
    for (const u of draftUpdates()) {
      expect(u.filters).toContainEqual(["status", "pending"]);
    }
    expect(editInserts()).toHaveLength(0);
  });

  it("consumes the nonce before the edit is written", async () => {
    await call("payload.sig", { status: "approved", body: "new text" });
    expect(order.indexOf("consume")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("consume")).toBeLessThan(order.indexOf("update:drafts"));
    expect(editInserts()).toHaveLength(1);
    const u = draftUpdates()[0];
    expect(u?.payload).toEqual({ body: "new text" });
    expect(u?.filters).toContainEqual(["status", "pending"]);
    expect(u?.filters).toContainEqual(["coach_id", "coach-1"]);
  });

  it("rejects a body over 50,000 characters", async () => {
    const res = await call("payload.sig", { status: "approved", body: "x".repeat(50_001) });
    expect(res.status).toBe(400);
    expect(consumeReviewToken).not.toHaveBeenCalled();
  });
});

describe("review link route, G-006 rate limit key", () => {
  it("gives two links with the same payload prefix their own bucket", async () => {
    const a = `${Buffer.from('{"draftId":"aaaa-1111"}').toString("base64url")}.abc123`;
    const b = `${Buffer.from('{"draftId":"bbbb-2222"}').toString("base64url")}.def456`;
    expect(a.slice(0, 16)).toBe(b.slice(0, 16));
    await call(a, { status: "held" });
    await call(b, { status: "held" });
    const keys = vi.mocked(enforce).mock.calls.map((c) => c[1]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("review link route, G-049 blocked approve keeps the link", () => {
  it("does not consume the nonce when the safety check blocks the approve", async () => {
    state.blocked = "sequence_inactive";
    const res = await call("payload.sig", { status: "approved" });
    expect(res.status).toBe(409);
    expect(consumeReviewToken).not.toHaveBeenCalled();
  });

  it("runs the safety check before consuming on a normal approve", async () => {
    const res = await call("payload.sig", { status: "approved" });
    expect(res.status).toBe(200);
    expect(order.indexOf("safety")).toBeLessThan(order.indexOf("consume"));
    expect(order.indexOf("consume")).toBeLessThan(order.indexOf("approve"));
  });
});
