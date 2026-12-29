import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import type { CalendarProviderId } from "@/lib/calendar/providers";

export type CalendarReceiverCheck = "ok" | "no_coach" | "inactive";

/**
 * Whether a calendar webhook for this coach and provider should be processed
 * (G-077). Only the coach's active calendar counts: after a switch or a
 * disconnect the old calendar's webhook can still be signed and delivered
 * (its subscription and secret may outlive the disconnect), and must not
 * create leads or call prompts. Coaches with no active calendar recorded
 * fall back to the integration row being connected (or in error, which a
 * reconnect fixes without losing bookings meanwhile).
 */
export async function checkCalendarReceiver(
  coachId: string,
  provider: CalendarProviderId,
): Promise<CalendarReceiverCheck> {
  const { data: coach } = await adminClient
    .from("coaches")
    .select("id, active_calendar_provider")
    .eq("id", coachId)
    .maybeSingle();
  if (!coach) return "no_coach";

  const active = (coach as { active_calendar_provider?: string | null }).active_calendar_provider;
  if (active) return active === provider ? "ok" : "inactive";

  const { data: integration } = await adminClient
    .from("integrations")
    .select("status")
    .eq("coach_id", coachId)
    .eq("provider", provider)
    .maybeSingle();
  const status = (integration as { status?: string } | null)?.status;
  return status === "connected" || status === "error" ? "ok" : "inactive";
}
