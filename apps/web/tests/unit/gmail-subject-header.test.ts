import { describe, it, expect } from "vitest";
import { buildRawEmail } from "@/lib/gmail/send";

// G-090: a line break in an ASCII subject must not start a new header.
describe("G-090 subject cannot inject a header", () => {
  it("flattens line breaks in the subject", () => {
    const raw = buildRawEmail({
      toEmail: "jane@example.com",
      toName: "Jane Doe",
      subject: "Hello\r\nBcc: attacker@example.com",
      textBody: "Hi",
      htmlBody: "<p>Hi</p>",
      boundary: "B",
    });
    const mime = Buffer.from(raw, "base64url").toString("utf8");
    const headerBlock = mime.split("\r\n\r\n")[0] ?? "";
    expect(headerBlock).not.toMatch(/^Bcc:/m);
    expect(headerBlock).toMatch(/^Subject: Hello Bcc: attacker@example.com$/m);
  });
});
