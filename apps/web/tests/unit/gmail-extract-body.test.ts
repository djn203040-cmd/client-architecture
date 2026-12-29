import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/gmail/client", () => ({ getGmailClientForCoach: vi.fn() }));

import { extractBody } from "@/lib/gmail/thread";
import type { gmail_v1 } from "googleapis";

// G-056: a reply with an attachment is multipart/mixed around
// multipart/alternative. The text sits two levels down and must be found.

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

describe("extractBody (G-056)", () => {
  it("finds text/plain nested inside multipart/mixed > multipart/alternative", () => {
    const payload: gmail_v1.Schema$MessagePart = {
      mimeType: "multipart/mixed",
      body: { size: 0 },
      parts: [
        {
          mimeType: "multipart/alternative",
          body: { size: 0 },
          parts: [
            { mimeType: "text/plain", body: { data: b64("Ja tak, lad os tale fredag.") } },
            { mimeType: "text/html", body: { data: b64("<p>Ja tak, lad os tale fredag.</p>") } },
          ],
        },
        { mimeType: "application/pdf", filename: "cv.pdf", body: { attachmentId: "att-1", size: 1234 } },
      ],
    };
    expect(extractBody(payload)).toBe("Ja tak, lad os tale fredag.");
  });

  it("falls back to nested HTML with the tags stripped", () => {
    const payload: gmail_v1.Schema$MessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "text/html",
              body: { data: b64("<html><head><style>p{color:red}</style></head><body><p>Hej &amp; tak</p><div>Anna</div></body></html>") },
            },
          ],
        },
      ],
    };
    const out = extractBody(payload);
    expect(out).not.toMatch(/<[a-z]/i);
    expect(out).not.toContain("color:red");
    expect(out).toContain("Hej & tak");
    expect(out).toContain("Anna");
  });

  it("strips tags from a single part HTML body", () => {
    const payload: gmail_v1.Schema$MessagePart = {
      mimeType: "text/html",
      body: { data: b64("<p>Hello<br>there</p>") },
    };
    expect(extractBody(payload)).toBe("Hello\nthere");
  });

  it("still returns a single part plain body as is", () => {
    expect(extractBody({ mimeType: "text/plain", body: { data: b64("plain text") } })).toBe("plain text");
    expect(extractBody({ body: { data: b64("no mime type") } })).toBe("no mime type");
  });

  it("does not read a text/plain attachment as the body", () => {
    const payload: gmail_v1.Schema$MessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/plain", filename: "notes.txt", body: { data: b64("attachment text") } },
        { mimeType: "text/plain", body: { data: b64("real body") } },
      ],
    };
    expect(extractBody(payload)).toBe("real body");
  });
});

describe("htmlToText", () => {
  it("decodes numeric entities and leaves out of range ones alone", async () => {
    const { htmlToText } = await import("@/lib/gmail/thread");
    expect(htmlToText("&#248;&#xE6; &#99999999;")).toBe("øæ &#99999999;");
  });
});
