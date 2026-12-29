import { describe, it, expect } from "vitest";
import { parseChannel } from "@/lib/voice/parse-speakers";

describe("G-057 WhatsApp Danish placeholders and system lines", () => {
  it("drops Danish media placeholders and deleted messages", () => {
    const raw = [
      "24/03/2024, 14:32 - Daniel: <Medier udeladt>",
      "24/03/2024, 14:33 - Daniel: Denne besked blev slettet",
      "[24/03/2024, 14:34:00] Daniel: billede udeladt",
      "24/03/2024, 14:35 - Daniel: Hej Bo, tak for i dag",
    ].join("\n");
    const out = parseChannel("whatsapp", raw);
    expect(out.map((m) => m.content)).toEqual(["Hej Bo, tak for i dag"]);
  });
  it("does not glue a system line onto the previous message", () => {
    const raw = [
      "24/03/2024, 14:35 - Daniel: Hej Bo, tak for i dag",
      "24/03/2024, 14:36 - Søren tilføjede Bo",
      "24/03/2024, 14:37 - Bo: Tak selv",
    ].join("\n");
    const out = parseChannel("whatsapp", raw);
    expect(out.map((m) => m.content)).toEqual(["Hej Bo, tak for i dag", "Tak selv"]);
  });
});
