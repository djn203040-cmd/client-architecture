import type { TVoiceProfile } from "@client/shared/validators";

const MAX_RULES = 60;

// A re-analysis returns a fresh profile with no usage rules. The rules the
// coach taught through the "sounds off" loop and the never-say phrases they
// added must survive it (G-052). New analysis wins for everything else.
export function mergeReanalysis(previous: TVoiceProfile | null, analyzed: TVoiceProfile): TVoiceProfile {
  if (!previous) return analyzed;

  const neverSay: string[] = [];
  const seen = new Set<string>();
  for (const phrase of [...analyzed.never_say_list, ...previous.never_say_list]) {
    const key = phrase.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    neverSay.push(phrase);
  }

  const rules = [...(previous.usage_rules ?? [])];
  const ruleKeys = new Set(rules.map((r) => r.rule.trim().toLowerCase()));
  for (const r of analyzed.usage_rules ?? []) {
    const key = r.rule.trim().toLowerCase();
    if (ruleKeys.has(key)) continue;
    ruleKeys.add(key);
    rules.push(r);
  }

  const merged: TVoiceProfile = { ...analyzed, never_say_list: neverSay };
  if (rules.length > 0) merged.usage_rules = rules.slice(-MAX_RULES);
  return merged;
}
