import { describe, it, expect } from "vitest";
import { buildRawEmail } from "@/lib/gmail/send";

// G-021: an ASCII display name with RFC 5322 specials (a comma above all) must
// be sent as a quoted string, otherwise "Smith, John <john@example.com>" is
// read as two addresses and Gmail rejects the send.

function toHeaderOf(toName: string): string {
  const mime = Buffer.from(
    buildRawEmail({
      toEmail: "john@example.com",
      toName,
      subject: "Hi",
      textBody: "x",
      htmlBody: "<p>x</p>",
      boundary: "B",
    }),
    "base64url",
  ).toString("utf8");
  return mime.split("\r\n").find((l) => l.startsWith("To: ")) ?? "";
}

describe("buildRawEmail To header (G-021)", () => {
  it("quotes a display name that contains a comma", () => {
    expect(toHeaderOf("Smith, John")).toBe('To: "Smith, John" <john@example.com>');
  });

  it("escapes quotes and backslashes inside a quoted display name", () => {
    expect(toHeaderOf('John "JJ" Smith')).toBe('To: "John \\"JJ\\" Smith" <john@example.com>');
    expect(toHeaderOf("A\\B")).toBe('To: "A\\\\B" <john@example.com>');
  });

  it("leaves a plain name unquoted", () => {
    expect(toHeaderOf("Jane Doe")).toBe("To: Jane Doe <john@example.com>");
  });

  it("never lets a line break into the header", () => {
    const header = toHeaderOf("Eve\r\nBcc: x@evil.test");
    expect(header.startsWith("To: ")).toBe(true);
    expect(header).toContain("<john@example.com>");
  });

  it("keeps RFC 2047 encoding for non-ASCII names", () => {
    expect(toHeaderOf("Søren, Hansen")).toMatch(/^To: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <john@example\.com>$/);
  });
});
