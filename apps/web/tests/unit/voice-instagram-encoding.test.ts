import { describe, it, expect } from "vitest";
import { parseChannel } from "@/lib/voice/parse-speakers";

describe("G-054 Instagram export with Meta's double encoded UTF-8", () => {
  it("restores æ, ø, å and emoji in names and text", () => {
    // Meta writes each UTF-8 byte as its own \u00XX escape.
    const raw =
      '{"messages":[{"sender_name":"S\\u00c3\\u00b8ren Kj\\u00c3\\u00a6r","timestamp_ms":1700000000000,' +
      '"content":"Det g\\u00c3\\u00a5r fint \\u00f0\\u009f\\u0098\\u008a"}]}';
    const [m] = parseChannel("instagram", raw);
    expect(m?.speaker).toBe("Søren Kjær");
    expect(m?.content).toBe("Det går fint 😊");
  });
  it("leaves correctly encoded text alone", () => {
    const raw = JSON.stringify({ messages: [{ sender_name: "Søren", content: "Café går", timestamp_ms: 1 }] });
    const [m] = parseChannel("instagram", raw);
    expect(m?.speaker).toBe("Søren");
    expect(m?.content).toBe("Café går");
  });
});
