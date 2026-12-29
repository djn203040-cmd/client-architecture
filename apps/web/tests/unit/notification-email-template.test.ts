import { describe, it, expect, vi, beforeEach } from "vitest";

// G-048: the coach email must pick the template by the draft's followup_count
// (like SMS and WhatsApp): the 24 h reminder (followup_count >= 1, sent with
// eventType draft_ready) is a reminder, a fresh lead reply is not.

const state = { followupCount: 0 };

vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn((table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "eq"]) chain[m] = vi.fn(() => chain);
    chain.single = vi.fn(async () => ({
      data:
        table === "coaches"
          ? { email: "coach@example.test", name: "Coach" }
          : { id: "d1", review_token_nonce: "n1", body: "b", subject: "s", followup_count: state.followupCount },
      error: null,
    }));
    return chain;
  });
  return { adminClient: { from } };
});
vi.mock("@/lib/resend/client", () => ({
  getResendClient: () => ({ emails: { send: vi.fn(async () => ({ data: { id: "r1" }, error: null })) } }),
}));
vi.mock("@/lib/notifications/log-write", () => ({ writeNotificationLog: vi.fn(async () => undefined) }));
vi.mock("@/lib/review-token", () => ({ generateReviewToken: () => "tok", buildReviewUrl: () => "https://x/r" }));
vi.mock("@/lib/email/templates/draft-ready", () => ({
  buildDraftReadyEmail: vi.fn(() => ({ html: "", text: "", subject: "ready" })),
  buildDraftFollowupEmail: vi.fn(() => ({ html: "", text: "", subject: "followup" })),
  buildHardBounceEmail: vi.fn(() => ({ html: "", text: "", subject: "bounce" })),
}));

import { sendEmail } from "@/lib/notifications/channels/email";
import { buildDraftReadyEmail, buildDraftFollowupEmail } from "@/lib/email/templates/draft-ready";

beforeEach(() => {
  vi.mocked(buildDraftReadyEmail).mockClear();
  vi.mocked(buildDraftFollowupEmail).mockClear();
  state.followupCount = 0;
});

describe("sendEmail template choice, G-048", () => {
  it("uses the reminder template for the 24 h follow-up (draft_ready, followup_count 1)", async () => {
    state.followupCount = 1;
    await sendEmail({ coachId: "c1", eventType: "draft_ready", payload: { draftId: "d1" } });
    expect(buildDraftFollowupEmail).toHaveBeenCalledTimes(1);
    expect(buildDraftReadyEmail).not.toHaveBeenCalled();
  });

  it("uses the draft ready template for a lead reply draft (followup_count 0)", async () => {
    await sendEmail({ coachId: "c1", eventType: "lead_replied", payload: { draftId: "d1" } });
    expect(buildDraftReadyEmail).toHaveBeenCalledTimes(1);
    expect(buildDraftFollowupEmail).not.toHaveBeenCalled();
  });

  it("uses the draft ready template for a new draft", async () => {
    await sendEmail({ coachId: "c1", eventType: "draft_ready", payload: { draftId: "d1" } });
    expect(buildDraftReadyEmail).toHaveBeenCalledTimes(1);
  });
});
