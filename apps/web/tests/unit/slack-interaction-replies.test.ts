import { describe, it, expect } from "vitest";
import { approveFailureText, outcomeToShow } from "@/lib/slack/interaction-replies";

describe("G-047 Slack approve failure says what happened", () => {
  it("does not call a cancelled or held draft approved", () => {
    expect(approveFailureText("not_pending:cancelled")).not.toMatch(/already approved/);
    expect(approveFailureText("not_pending:held")).toMatch(/on hold/);
    expect(approveFailureText("rpc_error:500")).not.toMatch(/already approved/);
  });
  it("still says already approved when it was", () => {
    expect(approveFailureText("not_pending:approved")).toMatch(/already approved/);
    expect(approveFailureText("not_pending:sent")).toMatch(/already approved/);
  });
});

describe("G-081 Slack shows the stored call outcome", () => {
  it("shows the clicked outcome only when it was recorded", () => {
    expect(outcomeToShow(true, "completed", null)).toBe("completed");
  });
  it("shows the stored outcome when the click lost", () => {
    expect(outcomeToShow(false, "completed", "no_show")).toBe("no_show");
  });
  it("shows nothing when nothing is stored", () => {
    expect(outcomeToShow(false, "completed", null)).toBeNull();
  });
});
