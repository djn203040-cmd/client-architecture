import { describe, it, expect } from "vitest";
import { mergeReanalysis } from "@/lib/voice/merge-reanalysis";
import type { TVoiceProfile } from "@client/shared/validators";

const base: TVoiceProfile = {
  tone_adjectives: ["warm", "direct", "calm"],
  formality_level: "conversational",
  sentence_length: "short",
  emoji_usage: "rare",
  opener_phrases: ["Hej", "Hi"],
  closer_phrases: ["Bedste", "Kh"],
  never_say_list: ["synergy"],
  selected_examples: Array.from({ length: 8 }, (_, i) => `example ${i}`),
};

describe("G-052 re-analysis keeps what the coach taught", () => {
  it("keeps usage rules and hand added never-say phrases", () => {
    const previous: TVoiceProfile = {
      ...base,
      never_say_list: ["synergy", "circle back"],
      usage_rules: [{ rule: "Never open with a question", source: "feedback", added_at: "2026-12-01T00:00:00Z" }],
    };
    const analyzed: TVoiceProfile = { ...base, tone_adjectives: ["warm", "playful", "brief"], never_say_list: ["Synergy", "leverage"] };
    const merged = mergeReanalysis(previous, analyzed);
    expect(merged.tone_adjectives).toEqual(["warm", "playful", "brief"]);
    expect(merged.usage_rules?.map((r) => r.rule)).toEqual(["Never open with a question"]);
    expect(merged.never_say_list).toEqual(["Synergy", "leverage", "circle back"]);
  });
  it("is the new analysis when there was no profile", () => {
    expect(mergeReanalysis(null, base)).toBe(base);
  });
});
