import { describe, it, expect, vi, beforeEach } from "vitest";

// G-068: a temporary AI error (429, 5xx, 529 overloaded) must be re-thrown so
// the Inngest step retries it; any other error keeps the old ai_error result.

const { gen } = vi.hoisted(() => ({ gen: vi.fn() }));

vi.mock("@client/ai-engine", () => ({ generateDraft: gen, updateLeadDescription: vi.fn() }));
vi.mock("@/lib/crypto/transcript-cipher", () => ({ decryptTranscript: () => null }));
vi.mock("@client/shared/validators", async (orig) => {
  const real = await orig<typeof import("@client/shared/validators")>();
  return { ...real, VoiceProfileSchema: { safeParse: () => ({ success: true, data: {} }) } };
});
vi.mock("@/lib/supabase/admin", () => {
  const from = vi.fn((table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub
    const chain: any = {};
    for (const m of ["select", "eq", "order", "limit"]) chain[m] = vi.fn(() => chain);
    const row =
      table === "leads"
        ? { id: "l1", name: "Lead", coach_id: "c1" }
        : table === "coaches"
          ? { name: "Coach", voice_model: {}, autonomous_mode: "off", language: "en" }
          : null;
    chain.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- thenable stub
    chain.then = (resolve: any) => resolve({ data: [], error: null });
    return chain;
  });
  return { adminClient: { from } };
});

import { generateTouchpointDraft } from "@/lib/sequences/generate-touchpoint";
import { isRetryableAiError } from "@/lib/drafts/ai-errors";

const params = {
  coachId: "c1",
  leadId: "l1",
  sequenceId: "s1",
  touchpointIndex: 1,
  totalTouchpoints: 3,
  track: "no_show" as const,
  scheduledSendAt: new Date().toISOString(),
};

beforeEach(() => {
  gen.mockReset();
});

describe("G-068 retryable AI errors", () => {
  it("classifies 429, 5xx and 529 as retryable, others not", () => {
    for (const status of [429, 500, 502, 503, 529]) {
      expect(isRetryableAiError(Object.assign(new Error("x"), { status }))).toBe(true);
    }
    for (const status of [400, 401, 404]) {
      expect(isRetryableAiError(Object.assign(new Error("x"), { status }))).toBe(false);
    }
    expect(isRetryableAiError(new Error("parse"))).toBe(false);
    expect(isRetryableAiError(null)).toBe(false);
  });

  it("re-throws an overloaded error from touchpoint generation", async () => {
    const err = Object.assign(new Error("overloaded"), { status: 529 });
    gen.mockRejectedValue(err);
    await expect(generateTouchpointDraft(params)).rejects.toBe(err);
  });

  it("keeps ai_error for a non-retryable error", async () => {
    gen.mockRejectedValue(Object.assign(new Error("bad request"), { status: 400 }));
    await expect(generateTouchpointDraft(params)).resolves.toEqual({ ok: false, reason: "ai_error" });
  });
});
