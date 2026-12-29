import type { TLeadStatus } from "@client/shared/types";

export type TManualTrack = "no_show" | "call_completed";

/**
 * G-022: which sequence the "Start Intake Sequence" button starts. A lead
 * whose call happened (call_completed) gets the call completed track; the
 * no-show track opens by naming the missed call, so it is only right for a
 * no-show. Other statuses (identified, call_booked, replied) keep the old
 * no-show default until a product decision says otherwise.
 */
export function trackForLeadStatus(status: TLeadStatus): TManualTrack {
  return status === "call_completed" ? "call_completed" : "no_show";
}
