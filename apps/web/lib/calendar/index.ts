import { createHmac, timingSafeEqual } from "crypto";
import type { TCalendarEvent } from "@client/shared/types";

// ---------------------------------------------------------------------------
// Signature verification helpers, all use timingSafeEqual to prevent timing oracle (T-03-01)
// ---------------------------------------------------------------------------

// Calendly signs as `Calendly-Webhook-Signature: t=<unix seconds>,v1=<hex>`,
// v1 = hex(HMAC-SHA256(signing_key, "<t>." + raw_body)), see
// developer.calendly.com/docs/webhooks/overview. The timestamp is inside the
// signed input, and deliveries older (or newer) than the tolerance are
// rejected so a captured delivery cannot be replayed later.
export const CALENDLY_SIGNATURE_TOLERANCE_SECONDS = 180;

export function verifyCalendlySignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds: number = CALENDLY_SIGNATURE_TOLERANCE_SECONDS
): boolean {
  if (!header) return false;
  let t: string | null = null;
  const v1s: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") t = value;
    else if (key === "v1") v1s.push(value);
  }
  if (!t || !/^\d+$/.test(t) || v1s.length === 0) return false;
  if (Math.abs(nowSeconds - Number(t)) > toleranceSeconds) return false;

  const expected = Buffer.from(
    createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")
  );
  return v1s.some((v1) => {
    const given = Buffer.from(v1);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export function verifyCalComSignature(
  rawBody: string,
  header: string | null,
  secret: string
): boolean {
  if (!header) return false;
  const parsed = JSON.parse(rawBody) as unknown;
  const expected = createHmac("sha256", secret)
    .update(JSON.stringify(parsed))
    .digest("hex");
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyAcuitySignature(
  rawBody: string,
  header: string | null,
  apiKey: string
): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", apiKey).update(rawBody).digest("base64");
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifySquareSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  notificationUrl: string
): boolean {
  if (!header) return false;
  // Square HMAC input is notificationUrl + rawBody with NO separator (per Square docs)
  const expected = createHmac("sha256", secret)
    .update(notificationUrl + rawBody)
    .digest("base64");
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// Setmore, Microsoft Bookings and TidyCal offer NO HMAC webhook signature. They
// are verified instead by a per-coach URL token, see
// lib/calendar/verify-webhook-token.ts and issue #82. (The old accept-all stub
// verifiers were removed: they made coachId the only gate, which is a locator,
// not a secret.)

// ---------------------------------------------------------------------------
// Payload normalizers, return TCalendarEvent | null (null = unknown event type, ignore)
// ---------------------------------------------------------------------------

// First non-blank name, or the non-blank parts joined with a space. Returns
// undefined when nothing usable is present, so upsertLeadFromBooking falls
// back to its placeholder.
function pickName(
  full: string | null | undefined,
  ...parts: Array<string | null | undefined>
): string | undefined {
  const whole = typeof full === "string" ? full.trim() : "";
  if (whole) return whole;
  const joined = parts
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean)
    .join(" ");
  return joined || undefined;
}

// Calendly webhook v2: for invitee.* and invitee_no_show.* the payload is an
// Invitee object (email, name, uri, rescheduled, old_invitee, new_invitee,
// scheduled_event { uri, start_time, end_time }). The older flat fields
// (payload.event, payload.invitee.email, payload.start_time) are still read as
// a fallback so the normaliser stays tolerant.
interface CalendlyPayload {
  event?: string;
  payload?: {
    email?: string;
    name?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    rescheduled?: boolean;
    old_invitee?: string | null;
    scheduled_event?: { uri?: string; start_time?: string; end_time?: string };
    event?: string;
    invitee?: { email?: string };
    start_time?: string;
    end_time?: string;
  };
}

export function normalizeCalendlyPayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as CalendlyPayload;
  const eventType = p.event;
  let type: TCalendarEvent["eventType"] | null = null;

  const inv = p.payload ?? {};
  let previousExternalEventId: string | undefined;

  // A reschedule arrives as invitee.canceled (rescheduled: true) on the old
  // event plus invitee.created (old_invitee set) on a new event
  // (developer.calendly.com/docs/webhooks/handling-reschedules). The canceled
  // half is ignored; the created half moves the existing call to the new event.
  if (eventType === "invitee_no_show.created") type = "no_show";
  else if (eventType === "invitee.canceled") {
    if (inv.rescheduled === true) return null;
    type = "cancelled";
  } else if (eventType === "invitee.created") {
    previousExternalEventId = calendlyEventUriFromInvitee(inv.old_invitee);
    type = previousExternalEventId ? "rescheduled" : "booking_created";
  } else return null;

  const scheduled = inv.scheduled_event;
  const externalEventId = scheduled?.uri ?? inv.event;
  if (!externalEventId) return null;

  return {
    provider: "calendly",
    externalEventId,
    coachId,
    leadEmail: inv.email ?? inv.invitee?.email,
    leadName: pickName(inv.name, inv.first_name, inv.last_name),
    eventType: type,
    eventStartAt: scheduled?.start_time ?? inv.start_time ?? new Date().toISOString(),
    eventEndAt: scheduled?.end_time ?? inv.end_time ?? new Date().toISOString(),
    ...(previousExternalEventId ? { previousExternalEventId } : {}),
    rawPayload: body,
  };
}

// Invitee URIs are .../scheduled_events/<event uuid>/invitees/<invitee uuid>;
// the scheduled event URI is the part before /invitees/.
function calendlyEventUriFromInvitee(inviteeUri: string | null | undefined): string | undefined {
  if (typeof inviteeUri !== "string") return undefined;
  const m = /^(.+\/scheduled_events\/[^/]+)\/invitees\/[^/]+\/?$/.exec(inviteeUri);
  return m?.[1];
}

interface CalComPayload {
  triggerEvent: string;
  payload: {
    uid: string;
    rescheduleUid?: string;
    attendees?: Array<{ email?: string; name?: string }>;
    startTime?: string;
    endTime?: string;
  };
}

export function normalizeCalComPayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as CalComPayload;
  let type: TCalendarEvent["eventType"] | null = null;

  if (p.triggerEvent === "BOOKING_NO_SHOW_UPDATED") type = "no_show";
  else if (p.triggerEvent === "BOOKING_CREATED") type = "booking_created";
  else if (p.triggerEvent === "BOOKING_CANCELLED") type = "cancelled";
  else if (p.triggerEvent === "BOOKING_RESCHEDULED") type = "rescheduled";
  else return null;

  const leadEmail = p.payload.attendees?.[0]?.email;
  // On BOOKING_RESCHEDULED Cal.com gives the moved booking a new uid and
  // carries the original one as rescheduleUid. Cal.com's public docs do not
  // pin this down, so a missing or equal rescheduleUid is tolerated and the
  // receiver also looks the call up by uid.
  const previousExternalEventId =
    type === "rescheduled" &&
    typeof p.payload.rescheduleUid === "string" &&
    p.payload.rescheduleUid !== p.payload.uid
      ? p.payload.rescheduleUid
      : undefined;

  return {
    provider: "cal_com",
    externalEventId: p.payload.uid,
    coachId,
    leadEmail,
    leadName: pickName(p.payload.attendees?.[0]?.name),
    eventType: type,
    eventStartAt: p.payload.startTime ?? new Date().toISOString(),
    eventEndAt: p.payload.endTime ?? new Date().toISOString(),
    ...(previousExternalEventId ? { previousExternalEventId } : {}),
    rawPayload: body,
  };
}

// Acuity posts form encoded bodies: action=scheduled&id=123&calendarID=..&
// appointmentTypeID=.. (developers.acuityscheduling.com/docs/webhooks). Static
// webhooks send `scheduled`, `rescheduled`, `canceled`, `changed`; whether
// dynamic (API registered) webhooks send the same or `appointment.scheduled`
// is not documented, so both are accepted. A JSON body is accepted too.
export interface AcuityWebhookBody {
  action: string;
  id: string;
  email?: string;
  datetime?: string;
  endTime?: string;
}

export function parseAcuityWebhookBody(rawBody: string): AcuityWebhookBody | null {
  let fields: Record<string, unknown>;
  const trimmed = rawBody.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object") return null;
      fields = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  } else {
    fields = Object.fromEntries(new URLSearchParams(trimmed));
  }
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
  const action = str(fields.action);
  const id = str(fields.id);
  if (!action || !id) return null;
  return {
    action,
    id,
    email: str(fields.email),
    datetime: str(fields.datetime),
    endTime: str(fields.endTime),
  };
}

// GET /api/v1/appointments/{id}. `endTime` is a time of day ("11:00am"), so
// the end is computed from `datetime` plus `duration` minutes.
export interface AcuityAppointment {
  id?: number;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  datetime?: string;
  duration?: string | number;
  canceled?: boolean;
}

function acuityAction(action: string): string {
  return action.startsWith("appointment.") ? action.slice("appointment.".length) : action;
}

// Whether the route must fetch the appointment before normalising.
export function acuityActionNeedsAppointment(action: string): boolean {
  const a = acuityAction(action);
  return a === "scheduled" || a === "rescheduled";
}

function toIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

export function normalizeAcuityPayload(
  body: AcuityWebhookBody,
  coachId: string,
  appointment?: AcuityAppointment | null
): TCalendarEvent | null {
  const action = acuityAction(body.action);
  // `changed` is Acuity's catch-all and duplicates the specific actions; it is
  // not subscribed and is ignored here.
  if (action === "canceled" || (appointment?.canceled === true && action !== "changed")) {
    const now = new Date().toISOString();
    return {
      provider: "acuity",
      externalEventId: body.id,
      coachId,
      eventType: "cancelled",
      eventStartAt: now,
      eventEndAt: now,
      rawPayload: { webhook: body, appointment: appointment ?? null },
    };
  }
  if (action !== "scheduled" && action !== "rescheduled") return null;

  const start = toIso(appointment?.datetime) ?? toIso(body.datetime);
  // Without a real start time the prompt would fire right after booking; skip.
  if (!start) return null;
  const minutes = Number(appointment?.duration);
  const end =
    Number.isFinite(minutes) && minutes > 0
      ? new Date(Date.parse(start) + minutes * 60_000).toISOString()
      : toIso(body.endTime) ?? start;
  const name = [appointment?.firstName, appointment?.lastName]
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean)
    .join(" ");

  return {
    provider: "acuity",
    externalEventId: body.id,
    coachId,
    leadEmail: appointment?.email || body.email,
    leadName: name || undefined,
    leadPhone: appointment?.phone || undefined,
    eventType: action === "rescheduled" ? "rescheduled" : "booking_created",
    eventStartAt: start,
    eventEndAt: end,
    rawPayload: { webhook: body, appointment: appointment ?? null },
  };
}

interface SetmorePayload {
  BookingKey?: string;
  CustomerEmail?: string;
  CustomerName?: string;
  CustomerFirstName?: string;
  CustomerLastName?: string;
  StartTime?: string;
  EndTime?: string;
}

export function normalizeSetmorePayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as SetmorePayload;
  if (!p.BookingKey) return null;

  return {
    provider: "setmore",
    externalEventId: p.BookingKey,
    coachId,
    leadEmail: p.CustomerEmail,
    leadName: pickName(p.CustomerName, p.CustomerFirstName, p.CustomerLastName),
    eventType: "booking_created",
    eventStartAt: p.StartTime ?? new Date().toISOString(),
    eventEndAt: p.EndTime ?? new Date().toISOString(),
    rawPayload: body,
  };
}

interface SquarePayload {
  type: string;
  data?: {
    object?: {
      booking?: {
        id?: string;
        start_at?: string;
        status?: string;
        customer_id?: string;
      };
    };
  };
}

export function normalizeSquarePayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as SquarePayload;
  let type: TCalendarEvent["eventType"] | null = null;

  const booking = p.data?.object?.booking;
  if (!booking?.id) return null;

  // Square booking statuses: PENDING, ACCEPTED, CANCELLED_BY_CUSTOMER,
  // CANCELLED_BY_SELLER, DECLINED, NO_SHOW. booking.updated fires for any
  // change; a non-cancel update is treated as a possible reschedule and the
  // receiver drops it when the start time did not move.
  const status = booking.status ?? "";
  if (p.type === "booking.created") type = "booking_created";
  else if (p.type === "booking.updated") {
    if (status.startsWith("CANCELLED") || status === "DECLINED") type = "cancelled";
    else if (status === "NO_SHOW") type = "no_show";
    else type = "rescheduled";
  } else return null;

  return {
    provider: "square",
    externalEventId: booking.id,
    coachId,
    eventType: type,
    eventStartAt: booking.start_at ?? new Date().toISOString(),
    eventEndAt: new Date().toISOString(),
    rawPayload: body,
  };
}

interface MsBookingsPayload {
  id?: string;
  customerEmailAddress?: string;
  customerName?: string;
  customers?: Array<{ name?: string }>;
  startDateTime?: { dateTime?: string };
  endDateTime?: { dateTime?: string };
}

export function normalizeMsBookingsPayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as MsBookingsPayload;
  if (!p.id) return null;

  return {
    provider: "ms_bookings",
    externalEventId: p.id,
    coachId,
    leadEmail: p.customerEmailAddress,
    leadName: pickName(p.customerName ?? p.customers?.[0]?.name),
    eventType: "booking_created",
    eventStartAt: p.startDateTime?.dateTime ?? new Date().toISOString(),
    eventEndAt: p.endDateTime?.dateTime ?? new Date().toISOString(),
    rawPayload: body,
  };
}

interface TidyCalPayload {
  booking?: {
    id?: number;
    contact?: { email?: string; name?: string };
    starts_at?: string;
    ends_at?: string;
  };
}

export function normalizeTidyCalPayload(
  body: unknown,
  coachId: string
): TCalendarEvent | null {
  const p = body as TidyCalPayload;
  if (!p.booking?.id) return null;

  return {
    provider: "tidycal",
    externalEventId: String(p.booking.id),
    coachId,
    leadEmail: p.booking.contact?.email,
    leadName: pickName(p.booking.contact?.name),
    eventType: "booking_created",
    eventStartAt: p.booking.starts_at ?? new Date().toISOString(),
    eventEndAt: p.booking.ends_at ?? new Date().toISOString(),
    rawPayload: body,
  };
}
