// @vitest-environment node
import { describe, it, expect } from "vitest";
import { createHmac } from "crypto";
import { verifyCalendlySignature } from "@/lib/calendar";
// Testing: CAL-004, HMAC timing-safe verification for the calendar providers

// Calendly documents the header as `Calendly-Webhook-Signature: t=<unix>,v1=<hex>`
// where v1 = hex(HMAC-SHA256(signing_key, "<t>." + raw_body)), with a 180 s
// tolerance in its examples (developer.calendly.com/docs/webhooks/overview).
const SECRET = "calendly-signing-key";
const BODY = JSON.stringify({ event: "invitee.created", payload: { email: "a@b.com" } });
const NOW = 1_800_000_000;

function sign(body: string, t: number, secret = SECRET): string {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

describe("calendar webhook signature verification", () => {
  describe("Calendly, t=<ts>,v1=<hex HMAC of 't.body'>", () => {
    it("accepts a valid signature from calendly-webhook-signature header", () => {
      expect(verifyCalendlySignature(BODY, sign(BODY, NOW), SECRET, NOW)).toBe(true);
    });

    it("accepts a signature a little older than now, inside the tolerance", () => {
      expect(verifyCalendlySignature(BODY, sign(BODY, NOW - 60), SECRET, NOW)).toBe(true);
    });

    it("rejects missing header", () => {
      expect(verifyCalendlySignature(BODY, null, SECRET, NOW)).toBe(false);
      expect(verifyCalendlySignature(BODY, "", SECRET, NOW)).toBe(false);
    });

    it("rejects wrong secret", () => {
      expect(verifyCalendlySignature(BODY, sign(BODY, NOW, "other"), SECRET, NOW)).toBe(false);
    });

    it("rejects tampered body", () => {
      expect(verifyCalendlySignature(BODY + " ", sign(BODY, NOW), SECRET, NOW)).toBe(false);
    });

    it("rejects a replay older than the tolerance", () => {
      expect(verifyCalendlySignature(BODY, sign(BODY, NOW - 600), SECRET, NOW)).toBe(false);
    });

    it("rejects a timestamp far in the future", () => {
      expect(verifyCalendlySignature(BODY, sign(BODY, NOW + 600), SECRET, NOW)).toBe(false);
    });

    it("rejects a header whose t was swapped after signing", () => {
      const v1 = sign(BODY, NOW - 1000).split("v1=")[1];
      expect(verifyCalendlySignature(BODY, `t=${NOW},v1=${v1}`, SECRET, NOW)).toBe(false);
    });

    it("rejects the old sha256=<hex of body> form and malformed headers", () => {
      const legacy = "sha256=" + createHmac("sha256", SECRET).update(BODY).digest("hex");
      expect(verifyCalendlySignature(BODY, legacy, SECRET, NOW)).toBe(false);
      expect(verifyCalendlySignature(BODY, `t=abc,v1=00`, SECRET, NOW)).toBe(false);
      expect(verifyCalendlySignature(BODY, `v1=00`, SECRET, NOW)).toBe(false);
    });
  });

  describe("Cal.com, x-cal-signature-256, HMAC of JSON-stringified payload", () => {
    it.todo("accepts valid signature");
    it.todo("rejects invalid signature");
  });

  describe("Acuity, x-acuity-signature, base64(HMAC-SHA256(body, apiKey))", () => {
    it.todo("accepts valid signature");
    it.todo("rejects invalid signature");
  });

  describe("Square, x-square-hmacsha256-signature, HMAC of (url + body)", () => {
    it.todo("accepts valid signature including notification URL in hash input");
    it.todo("rejects signature computed without notification URL");
  });
});
