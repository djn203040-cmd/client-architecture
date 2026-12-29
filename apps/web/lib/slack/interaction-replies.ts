// Slack answers after a click that did not go through. Each one says what
// really happened instead of a fixed "already approved" (G-047) or the
// clicked outcome when another one was recorded (G-081).

export type TOutcome = "no_show" | "completed" | "converted";

const OUTCOMES: readonly TOutcome[] = ["no_show", "completed", "converted"];

export function isOutcome(value: unknown): value is TOutcome {
  return typeof value === "string" && (OUTCOMES as readonly string[]).includes(value);
}

export function approveFailureText(reason: string): string {
  switch (reason) {
    case "not_pending:approved":
    case "not_pending:edited":
    case "not_pending:sent":
      return "This draft was already approved from another channel.";
    case "not_pending:cancelled":
      return "This draft was cancelled, for example because the lead replied. Nothing was sent.";
    case "not_pending:held":
      return "This draft is on hold. Open it in the dashboard to decide what happens next.";
    default:
      return "This draft could not be approved. Open it in the dashboard.";
  }
}

// Which outcome the retired prompt should show: the clicked one only when it
// was recorded; otherwise the one stored on the row, or none (keep buttons).
export function outcomeToShow(
  recorded: boolean,
  clicked: TOutcome,
  stored: unknown,
): TOutcome | null {
  if (recorded) return clicked;
  return isOutcome(stored) ? stored : null;
}
