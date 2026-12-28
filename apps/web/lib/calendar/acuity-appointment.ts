import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import type { AcuityAppointment } from "@/lib/calendar";

// Acuity webhooks carry only `action`, `id`, `calendarID` and
// `appointmentTypeID` (developers.acuityscheduling.com/docs/webhooks), so the
// booker's email, name and time come from GET /api/v1/appointments/{id},
// called with the coach's own OAuth token from Vault.

export type AcuityAppointmentResult =
  | { ok: true; appointment: AcuityAppointment }
  | { ok: false; reason: "no_token" | "bad_id" | "fetch_failed" };

export async function fetchAcuityAppointment(
  coachId: string,
  appointmentId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AcuityAppointmentResult> {
  if (!/^\d+$/.test(appointmentId)) return { ok: false, reason: "bad_id" };

  const { data, error } = await adminClient.schema("private").rpc("get_calendar_tokens", {
    p_coach_id: coachId,
    p_provider: "acuity",
  });
  const accessToken =
    !error && data && typeof data === "object"
      ? (data as { access_token?: unknown }).access_token
      : undefined;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    return { ok: false, reason: "no_token" };
  }

  try {
    const res = await fetchImpl(
      `https://acuityscheduling.com/api/v1/appointments/${appointmentId}`,
      { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } },
    );
    if (!res.ok) return { ok: false, reason: "fetch_failed" };
    const json = (await res.json()) as unknown;
    if (!json || typeof json !== "object") return { ok: false, reason: "fetch_failed" };
    return { ok: true, appointment: json as AcuityAppointment };
  } catch {
    return { ok: false, reason: "fetch_failed" };
  }
}
