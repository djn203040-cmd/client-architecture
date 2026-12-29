import "server-only";
import { checkCalendarReceiver } from "@/lib/calendar/active-provider";
import { normalizeMsBookingsPayload } from "@/lib/calendar";
import { verifyCalendarWebhookToken } from "@/lib/calendar/verify-webhook-token";
import { processCalendarEvent } from "@/lib/calendar/process-event";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const url = new URL(request.url);
  const coachId = url.searchParams.get("coachId");
  if (!coachId) return new Response("Missing coachId", { status: 400 });

  // Microsoft Bookings offers no HMAC signature, verify the per-coach URL token (#82).
  const token = url.searchParams.get("token");
  if (!(await verifyCalendarWebhookToken(coachId, "ms_bookings", token))) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Verify coach exists (T-07-01) and that this is the coach's active
  // calendar (G-077): a switched or disconnected calendar's events are
  // acknowledged and dropped so the provider stops retrying.
  const receiver = await checkCalendarReceiver(coachId, "ms_bookings");
  if (receiver === "no_coach") return new Response("Coach not found", { status: 400 });
  if (receiver === "inactive") return new Response("OK", { status: 200 });

  const event = normalizeMsBookingsPayload(JSON.parse(rawBody), coachId);
  if (!event) return new Response("OK", { status: 200 });

  await processCalendarEvent(event);
  return new Response("OK", { status: 200 });
}
