// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// G-077: a calendar's webhooks only count while that calendar is the coach's
// connected, active calendar.

const h = vi.hoisted(() => ({
  coach: null as Record<string, unknown> | null,
  integration: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: {
    from: (table: string) => {
      const b = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => ({
          data: table === "coaches" ? h.coach : h.integration,
          error: null,
        }),
      };
      return b;
    },
  },
}));

import { checkCalendarReceiver } from "@/lib/calendar/active-provider";

beforeEach(() => {
  h.coach = { id: "coach-1", active_calendar_provider: "calendly" };
  h.integration = { status: "connected" };
});

describe("checkCalendarReceiver", () => {
  it("accepts the active calendar", async () => {
    expect(await checkCalendarReceiver("coach-1", "calendly")).toBe("ok");
  });

  it("ignores a calendar the coach switched away from", async () => {
    expect(await checkCalendarReceiver("coach-1", "acuity")).toBe("inactive");
  });

  it("ignores a disconnected calendar when no calendar is active", async () => {
    h.coach = { id: "coach-1", active_calendar_provider: null };
    h.integration = { status: "disconnected" };
    expect(await checkCalendarReceiver("coach-1", "calendly")).toBe("inactive");
    h.integration = null;
    expect(await checkCalendarReceiver("coach-1", "calendly")).toBe("inactive");
  });

  it("accepts a connected calendar for a coach with no active calendar recorded", async () => {
    h.coach = { id: "coach-1", active_calendar_provider: null };
    expect(await checkCalendarReceiver("coach-1", "calendly")).toBe("ok");
  });

  it("reports an unknown coach", async () => {
    h.coach = null;
    expect(await checkCalendarReceiver("coach-1", "calendly")).toBe("no_coach");
  });
});
