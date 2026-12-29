import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// G-020: edit, regenerate and cancel must only work on a draft that has not
// gone out: pending or held (regenerate also from error, a failed generation).

const state = { draftStatus: "pending" as string, demo: false };

type Op = {
  table: string;
  op: "select" | "update" | "insert";
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
};
const ops: Op[] = [];

function makeClient() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) },
    from: vi.fn((table: string) => {
      const rec: Op = { table, op: "select", filters: [] };
      ops.push(rec);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
      const chain: any = {};
      chain.select = vi.fn(() => chain);
      chain.order = vi.fn(() => chain);
      chain.update = vi.fn((p: unknown) => {
        rec.op = "update";
        rec.payload = p;
        return chain;
      });
      chain.insert = vi.fn((p: unknown) => {
        rec.op = "insert";
        rec.payload = p;
        return chain;
      });
      for (const m of ["eq", "in"]) {
        chain[m] = vi.fn((col: string, val: unknown) => {
          rec.filters.push([m, col, val]);
          return chain;
        });
      }
      const row = () => {
        if (table === "drafts")
          return {
            id: "d1",
            coach_id: "coach-1",
            lead_id: "l1",
            sequence_id: "s1",
            status: state.draftStatus,
            body: "old",
            subject: "subj",
            touchpoint_index: 1,
            generation_context: state.demo ? { demo: true } : null,
          };
        if (table === "leads") return { id: "l1", name: "Lead", status: "in_sequence" };
        if (table === "coaches") return { voice_model: null, name: "Coach" };
        return null;
      };
      chain.maybeSingle = vi.fn(async () => ({ data: row(), error: null }));
      chain.single = vi.fn(async () => ({ data: row(), error: null }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
      chain.then = (resolve: any) => {
        if (rec.op === "update" && table === "drafts") {
          const f = rec.filters.find(([m, c]) => c === "status" && (m === "in" || m === "eq"));
          const allowed = !f || (Array.isArray(f[2]) ? (f[2] as string[]).includes(state.draftStatus) : f[2] === state.draftStatus);
          return resolve({ data: allowed ? [{ id: "d1" }] : [], error: null });
        }
        return resolve({ data: null, error: null });
      };
      return chain;
    }),
  };
}

vi.mock("@/lib/supabase/admin", () => ({ adminClient: makeClient() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => makeClient()) }));
vi.mock("@/lib/drafts/approve-atomic", () => ({
  approveDraftAtomic: vi.fn(),
  holdDraftAtomic: vi.fn(),
}));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));
vi.mock("@/lib/onboarding/demo-approve", () => ({ markDemoDraftSent: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/inngest/functions/sequence-step", () => ({ runPreSendSafetyCheck: vi.fn(async () => null) }));
vi.mock("@/lib/slack/sync-draft-message", () => ({ syncSlackDraftMessage: vi.fn(async () => undefined) }));
vi.mock("@/lib/security/ratelimit", () => ({
  draftsRegenerateLimiter: {},
  enforce: vi.fn(async () => ({ success: true })),
}));
vi.mock("@client/ai-engine", () => ({ isHardBlocked: () => false, generateDraft: vi.fn() }));
vi.mock("next/server", async (orig) => {
  const real = await orig<typeof import("next/server")>();
  return { ...real, after: vi.fn() };
});

import { PATCH } from "@/app/api/drafts/[id]/route";
import { POST as REGENERATE } from "@/app/api/drafts/[id]/regenerate/route";
import { approveDraftAtomic } from "@/lib/drafts/approve-atomic";
import { markDemoDraftSent } from "@/lib/onboarding/demo-approve";
import { inngest } from "@/inngest/client";

function patch(body: unknown) {
  const req = { json: async () => body } as unknown as NextRequest;
  return PATCH(req, { params: Promise.resolve({ id: "d1" }) });
}
function regenerate() {
  return REGENERATE(new Request("http://x"), { params: Promise.resolve({ id: "d1" }) });
}

const draftWrites = () => ops.filter((o) => o.table === "drafts" && o.op === "update");
const editLogs = () => ops.filter((o) => o.table === "draft_edits" && o.op === "insert");

beforeEach(() => {
  ops.length = 0;
  state.draftStatus = "pending";
  state.demo = false;
  vi.mocked(approveDraftAtomic).mockClear();
  vi.mocked(inngest.send).mockClear();
});

describe("G-020 draft status guards", () => {
  it.each(["approved", "sent", "sending", "cancelled"])("refuses an edit on a %s draft", async (s) => {
    state.draftStatus = s;
    const res = await patch({ body: "new text" });
    expect(res.status).toBe(409);
    expect(editLogs()).toHaveLength(0);
    for (const w of draftWrites()) {
      expect(w.filters).toContainEqual(["in", "status", ["pending", "held"]]);
    }
  });

  it.each(["pending", "held"])("allows an edit on a %s draft", async (s) => {
    state.draftStatus = s;
    const res = await patch({ body: "new text" });
    expect(res.status).toBe(200);
    expect(editLogs()).toHaveLength(1);
    expect(draftWrites()[0]?.filters).toContainEqual(["in", "status", ["pending", "held"]]);
    expect(draftWrites()[0]?.filters).toContainEqual(["eq", "coach_id", "coach-1"]);
  });

  it.each(["approved", "sent"])("refuses to cancel a %s draft", async (s) => {
    state.draftStatus = s;
    const res = await patch({ status: "cancelled" });
    expect(res.status).toBe(409);
  });

  it("cancels a pending draft", async () => {
    const res = await patch({ status: "cancelled" });
    expect(res.status).toBe(200);
  });

  it.each(["approved", "sent", "sending", "cancelled"])("refuses to regenerate a %s draft", async (s) => {
    state.draftStatus = s;
    const res = await regenerate();
    expect(res.status).toBe(409);
    const toGenerating = draftWrites().filter((w) => (w.payload as { status?: string }).status === "generating");
    for (const w of toGenerating) {
      expect(w.filters).toContainEqual(["in", "status", ["pending", "held", "error"]]);
    }
  });
});

describe("G-050 demo draft approve from the dashboard", () => {
  it("completes the tour draft without the approve or send path", async () => {
    state.demo = true;
    const res = await patch({ status: "approved" });
    expect(res.status).toBe(200);
    expect(approveDraftAtomic).not.toHaveBeenCalled();
    const sent = vi.mocked(inngest.send).mock.calls.map(([e]) => (e as { name: string }).name);
    expect(sent).not.toContain("draft/send_via_gmail");
    expect(markDemoDraftSent).toHaveBeenCalledWith({ coachId: "coach-1", draftId: "d1", leadId: "l1" });
  });
});
