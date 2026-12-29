/** Canonical form of an email address for matching: trimmed and lowercased. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Escape LIKE / ILIKE wildcards (and the escape character itself) so a user
 * controlled value matches only itself. Used for case-insensitive equality
 * on email columns that are stored as typed.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
