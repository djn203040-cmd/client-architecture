/**
 * G-068: true for a temporary AI provider error that is worth retrying:
 * rate limited (429), a server error (5xx) or overloaded (529). Generation
 * code re-throws these so the Inngest step retries; anything else (bad input,
 * parse errors, auth) still becomes an ai_error result.
 */
export function isRetryableAiError(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("status" in err)) return false;
  const status = (err as { status: unknown }).status;
  if (typeof status !== "number") return false;
  return status === 429 || status >= 500;
}
