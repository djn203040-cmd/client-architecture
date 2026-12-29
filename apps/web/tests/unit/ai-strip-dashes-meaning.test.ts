import { describe, it, expect } from "vitest";
import { stripDashes } from "@client/ai-engine/guardrails";

const EN = "\u2013";
const EM = "\u2014";

describe("G-069 dash stripping keeps the meaning", () => {
  it("turns a number range into a hyphen range", () => {
    expect(stripDashes(`kl. 10${EN}11`)).toBe("kl. 10-11");
    expect(stripDashes(`10 ${EN} 11 maj`)).toBe("10-11 maj");
  });
  it("keeps dash bullet lists as separate lines", () => {
    expect(stripDashes(`Du får:\n${EN} en plan\n${EM} en opfølgning`)).toBe("Du får:\n- en plan\n- en opfølgning");
  });
  it("still turns a punctuation dash into a comma", () => {
    expect(stripDashes(`Tak for i dag ${EM} det var godt`)).toBe("Tak for i dag, det var godt");
  });
  it("leaves no em or en dash anywhere", () => {
    const out = stripDashes(`a ${EN} b\n${EM} c\n1${EN}2 ${EM}`);
    expect(out).not.toMatch(/[\u2013\u2014]/);
  });
});
