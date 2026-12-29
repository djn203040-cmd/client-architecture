import "server-only";
import { getGmailClientForCoach } from "./client";
import type { gmail_v1 } from "googleapis";

export type TThreadEmail = {
  id: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  body: string;
};

export function decodeBody(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

/**
 * Depth first search for the first inline part of a MIME type. Parts with a
 * filename are attachments and are never read as the body.
 */
function findInlinePart(
  part: gmail_v1.Schema$MessagePart,
  mimeType: string,
): gmail_v1.Schema$MessagePart | null {
  if (part.filename) return null;
  if (part.mimeType === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findInlinePart(child, mimeType);
    if (found) return found;
  }
  return null;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Plain text from an HTML body: drops style/script, keeps line breaks. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m: string, ent: string) => {
      const lower = ent.toLowerCase();
      if (lower.startsWith("#")) {
        const code = lower.startsWith("#x")
          ? parseInt(lower.slice(2), 16)
          : parseInt(lower.slice(1), 10);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : m;
      }
      return HTML_ENTITIES[lower] ?? m;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The readable text of a message (G-056). Walks the whole MIME tree, so a
 * reply with an attachment (multipart/mixed around multipart/alternative) is
 * read too. Prefers text/plain; falls back to HTML with the tags stripped.
 */
export function extractBody(payload: gmail_v1.Schema$MessagePart): string {
  const plain = findInlinePart(payload, "text/plain");
  if (plain?.body?.data) return decodeBody(plain.body.data);
  const html = findInlinePart(payload, "text/html");
  if (html?.body?.data) return htmlToText(decodeBody(html.body.data));
  if (!payload.filename && payload.body?.data) return decodeBody(payload.body.data);
  return "";
}

export function extractHeader(
  headers: gmail_v1.Schema$MessagePartHeader[],
  name: string
): string {
  const lower = name.toLowerCase();
  return headers.find((h) => h.name?.toLowerCase() === lower)?.value ?? "";
}

/**
 * Fetch a single Gmail message by its internal id (the id Gmail history hands us
 * for an inbound reply). Used as the authoritative ground truth for a reply
 * draft, we answer THIS message, not a guess scraped from the send-thread.
 * Returns null on any failure so callers can degrade gracefully.
 */
export async function fetchMessageById(
  coachId: string,
  messageId: string
): Promise<TThreadEmail | null> {
  try {
    const gmail = await getGmailClientForCoach(coachId);
    const { data: msg } = await gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    });
    const headers = msg.payload?.headers ?? [];
    return {
      id: msg.id ?? messageId,
      from: extractHeader(headers, "from"),
      subject: extractHeader(headers, "subject"),
      date: msg.internalDate
        ? new Date(Number(msg.internalDate)).toISOString()
        : "",
      snippet: msg.snippet ?? "",
      body: msg.payload ? extractBody(msg.payload) : "",
    };
  } catch {
    return null;
  }
}

export async function fetchLeadThread(
  coachId: string,
  threadId: string
): Promise<TThreadEmail[]> {
  const gmail = await getGmailClientForCoach(coachId);
  const response = await gmail.users.threads.get({
    userId: "me",
    id: threadId,
    format: "full",
  });
  const messages = response.data.messages ?? [];
  return messages
    .map((msg) => {
      const headers = msg.payload?.headers ?? [];
      return {
        id: msg.id ?? "",
        from: extractHeader(headers, "from"),
        subject: extractHeader(headers, "subject"),
        date: msg.internalDate
          ? new Date(Number(msg.internalDate)).toISOString()
          : "",
        snippet: msg.snippet ?? "",
        body: msg.payload ? extractBody(msg.payload) : "",
      };
    })
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}
