// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "crypto";

// G-074: the Acuity receiver must read Acuity's form encoded body, fetch the
// appointment with the coach's token, and never crash on what it receives.

const { rpc, processCalendarEvent, coachRow } = vi.hoisted(() => ({
  rpc: vi.fn(),
  processCalendarEvent: vi.fn(),
  coachRow: { id: "coach-1", active_calendar_provider: "acuity" as string | null },
}));

vi.mock("@/lib/supabase/admin", () => {
  const coachQuery = {
    select: () => coachQuery,
    eq: () => coachQuery,
    maybeSingle: async () => ({ data: coachRow, error: null }),
  };
  return {
    adminClient: {
      schema: () => ({ rpc }),
      from: () => coachQuery,
    },
  };
});
vi.mock("@/lib/calendar/webhook-secrets", () => ({
  verifyUrlTokenIfProvisioned: async () => true,
}));
vi.mock("@/lib/calendar/process-event", () => ({ processCalendarEvent }));

import { POST } from "@/app/api/webhooks/calendar/acuity/route";

const API_KEY = "acuity-test-key";

function post(body: string): Request {
  const sig = createHmac("sha256", API_KEY).update(body).digest("base64");
  return new Request("https://app.test/api/webhooks/calendar/acuity?coachId=coach-1", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-acuity-signature": sig,
    },
    body,
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ACUITY_API_KEY = API_KEY;
  vi.stubGlobal("fetch", fetchMock);
  coachRow.active_calendar_provider = "acuity";
  rpc.mockResolvedValue({ data: { access_token: "coach-token" }, error: null });
  fetchMock.mockResolvedValue(
    new Response(
      JSON.stringify({
        id: 4711,
        firstName: "Anna",
        lastName: "Jensen",
        email: "anna@example.com",
        datetime: "2026-05-01T10:00:00+0000",
        duration: "30",
      }),
      { status: 200 },
    ),
  );
});

describe("POST /api/webhooks/calendar/acuity", () => {
  it("handles a form encoded scheduled delivery and books the fetched appointment", async () => {
    const res = await POST(post("action=scheduled&id=4711&calendarID=1&appointmentTypeID=2"));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://acuityscheduling.com/api/v1/appointments/4711",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer coach-token" }),
      }),
    );
    expect(processCalendarEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "acuity",
        externalEventId: "4711",
        eventType: "booking_created",
        leadEmail: "anna@example.com",
        leadName: "Anna Jensen",
        eventStartAt: "2026-05-01T10:00:00.000Z",
        eventEndAt: "2026-05-01T10:30:00.000Z",
      }),
    );
  });

  it("returns 200 and books nothing when the coach has no Acuity token", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const res = await POST(post("action=scheduled&id=4711"));
    expect(res.status).toBe(200);
    expect(processCalendarEvent).not.toHaveBeenCalled();
  });

  it("asks Acuity to retry when the appointment lookup fails", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    const res = await POST(post("action=scheduled&id=4711"));
    expect(res.status).toBe(502);
    expect(processCalendarEvent).not.toHaveBeenCalled();
  });

  it("returns 200 on a body it cannot read instead of crashing", async () => {
    const res = await POST(post("garbage"));
    expect(res.status).toBe(200);
    expect(processCalendarEvent).not.toHaveBeenCalled();
  });

  it("still rejects a bad signature", async () => {
    const req = new Request("https://app.test/api/webhooks/calendar/acuity?coachId=coach-1", {
      method: "POST",
      headers: { "x-acuity-signature": "wrong" },
      body: "action=scheduled&id=4711",
    });
    expect((await POST(req)).status).toBe(401);
  });

  it("drops events from a calendar the coach switched away from (G-077)", async () => {
    coachRow.active_calendar_provider = "calendly";
    const res = await POST(post("action=scheduled&id=4711"));
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(processCalendarEvent).not.toHaveBeenCalled();
  });
});
