import { describe, it, expect, vi, beforeEach } from "vitest";

// G-022: the Start Intake Sequence button picks the track from the lead status.
// G-084: enrolling in the call completed track must send the event the call
// completed function listens to (lead/call_completed), not only
// lead/manually_enrolled, which nothing starts on.

const { sent } = vi.hoisted(() => ({ sent: [] as Array<{ name: string; data: Record<string, unknown> }> }));

vi.mock("@/inngest/client", () => ({
  inngest: {
    send: vi.fn(async (ev: { name: string; data: Record<string, unknown> }) => {
      sent.push(ev);
      return { ids: [] };
    }),
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "coach-1" } } }) },
  })),
}));
vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "eq"]) chain[m] = vi.fn(() => chain);
    chain.maybeSingle = vi.fn(async () => ({ data: { id: "11111111-1111-4111-8111-111111111111", status: "call_completed", email: "a@b.c" }, error: null }));
    return chain;
  });
  return { adminClient: { from } };
});

import { POST } from "@/app/api/sequences/enroll/route";
import { trackForLeadStatus } from "@/lib/sequences/track-for-status";
import { LEAD_CALL_COMPLETED, LEAD_NO_SHOW } from "@client/shared/constants/events";

const LEAD = "11111111-1111-4111-8111-111111111111";

function enroll(body: unknown) {
  return POST(new Request("http://x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
}

beforeEach(() => {
  sent.length = 0;
});

describe("G-022 track for the Start Intake Sequence button", () => {
  it("uses the call completed track when the call happened", () => {
    expect(trackForLeadStatus("call_completed")).toBe("call_completed");
  });
  it("uses the no-show track for a no-show", () => {
    expect(trackForLeadStatus("no_show")).toBe("no_show");
  });
});

describe("G-084 manual enroll in the call completed track", () => {
  it("sends lead/call_completed so the sequence starts", async () => {
    const res = await enroll({ leadId: LEAD, track: "call_completed" });
    expect(res.status).toBe(202);
    const ev = sent.find((e) => e.name === LEAD_CALL_COMPLETED);
    expect(ev?.data).toMatchObject({ coachId: "coach-1", leadId: LEAD });
  });

  it("still sends lead/no_show for the no-show track", async () => {
    await enroll({ leadId: LEAD, track: "no_show" });
    expect(sent.map((e) => e.name)).toEqual([LEAD_NO_SHOW]);
  });
});
