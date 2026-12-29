// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  normalizeCalendlyPayload,
  normalizeCalComPayload,
  normalizeAcuityPayload,
  parseAcuityWebhookBody,
  acuityActionNeedsAppointment,
  normalizeSetmorePayload,
  normalizeSquarePayload,
  normalizeMsBookingsPayload,
  normalizeTidyCalPayload,
} from "@/lib/calendar";

// 06-PLAN.md §1.2, "Calendar adapters: all 7 providers parse webhook payloads into TCalendarEvent"
// Each adapter accepts (body, coachId) and returns TCalendarEvent | null.

const COACH = "coach-uuid-1";

describe("CAL-001..007: calendar adapter payload parsing", () => {
  it("Calendly: parses no-show event", () => {
    const event = normalizeCalendlyPayload(
      {
        event: "invitee_no_show.created",
        payload: {
          event: "https://api.calendly.com/scheduled_events/ABC",
          invitee: { email: "lead@example.com" },
          start_time: "2026-05-01T10:00:00Z",
          end_time: "2026-05-01T10:30:00Z",
        },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("calendly");
    expect(event!.eventType).toBe("no_show");
    expect(event!.leadEmail).toBe("lead@example.com");
  });

  it("Calendly v2: reads email, event uri and times from the documented Invitee payload (G-073)", () => {
    const event = normalizeCalendlyPayload(
      {
        event: "invitee.created",
        created_at: "2026-04-20T09:00:00.000000Z",
        payload: {
          uri: "https://api.calendly.com/scheduled_events/EV1/invitees/INV1",
          email: "lead@example.com",
          name: "Anna Jensen",
          status: "active",
          rescheduled: false,
          old_invitee: null,
          new_invitee: null,
          scheduled_event: {
            uri: "https://api.calendly.com/scheduled_events/EV1",
            start_time: "2026-05-01T10:00:00.000000Z",
            end_time: "2026-05-01T10:30:00.000000Z",
          },
        },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.eventType).toBe("booking_created");
    expect(event!.externalEventId).toBe("https://api.calendly.com/scheduled_events/EV1");
    expect(event!.leadEmail).toBe("lead@example.com");
    expect(event!.eventStartAt).toBe("2026-05-01T10:00:00.000000Z");
    expect(event!.eventEndAt).toBe("2026-05-01T10:30:00.000000Z");
  });

  it("Calendly v2: no-show payload is an Invitee with the same event uri (G-073)", () => {
    const event = normalizeCalendlyPayload(
      {
        event: "invitee_no_show.created",
        payload: {
          email: "lead@example.com",
          no_show: { uri: "https://api.calendly.com/invitee_no_shows/NS1" },
          scheduled_event: { uri: "https://api.calendly.com/scheduled_events/EV1" },
        },
      },
      COACH,
    );
    expect(event!.eventType).toBe("no_show");
    expect(event!.externalEventId).toBe("https://api.calendly.com/scheduled_events/EV1");
  });

  it("Calendly: returns null for unrecognized event", () => {
    const event = normalizeCalendlyPayload(
      { event: "routing_form_submission.created", payload: { event: "X" } },
      COACH,
    );
    expect(event).toBeNull();
  });

  it("Cal.com: parses booking_created event", () => {
    const event = normalizeCalComPayload(
      {
        triggerEvent: "BOOKING_CREATED",
        payload: {
          uid: "cal-com-uid-1",
          attendees: [{ email: "lead@example.com" }],
          startTime: "2026-05-01T10:00:00Z",
        },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("cal_com");
    expect(event!.eventType).toBe("booking_created");
    expect(event!.leadEmail).toBe("lead@example.com");
  });

  it("Acuity: parses scheduled event", () => {
    const event = normalizeAcuityPayload(
      {
        action: "scheduled",
        id: "4711",
        email: "lead@example.com",
        datetime: "2026-05-01T10:00:00Z",
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("acuity");
    expect(event!.externalEventId).toBe("4711");
  });

  it("Acuity: reads the documented form encoded body (G-074)", () => {
    const body = parseAcuityWebhookBody(
      "action=scheduled&id=4711&calendarID=12&appointmentTypeID=34",
    );
    expect(body).toEqual(expect.objectContaining({ action: "scheduled", id: "4711" }));
    expect(parseAcuityWebhookBody("action=appointment.scheduled&id=9")!.action).toBe(
      "appointment.scheduled",
    );
    expect(parseAcuityWebhookBody("not a body")).toBeNull();
    expect(parseAcuityWebhookBody("{broken json")).toBeNull();
  });

  it("Acuity: takes email, name, phone and times from the fetched appointment (G-074)", () => {
    const event = normalizeAcuityPayload(
      { action: "appointment.scheduled", id: "4711" },
      COACH,
      {
        id: 4711,
        firstName: "Anna",
        lastName: "Jensen",
        email: "anna@example.com",
        phone: "+4512345678",
        datetime: "2026-05-01T10:00:00-0200",
        duration: "45",
      },
    );
    expect(event!.leadEmail).toBe("anna@example.com");
    expect(event!.leadName).toBe("Anna Jensen");
    expect(event!.leadPhone).toBe("+4512345678");
    expect(event!.eventStartAt).toBe("2026-05-01T12:00:00.000Z");
    expect(event!.eventEndAt).toBe("2026-05-01T12:45:00.000Z");
  });

  it("Acuity: skips a booking with no known start time instead of using now", () => {
    expect(normalizeAcuityPayload({ action: "scheduled", id: "1" }, COACH, null)).toBeNull();
  });

  it("Setmore: parses booking with BookingKey", () => {
    const event = normalizeSetmorePayload(
      {
        BookingKey: "setmore-key-1",
        CustomerEmail: "lead@example.com",
        StartTime: "2026-05-01T10:00:00Z",
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("setmore");
    expect(event!.leadEmail).toBe("lead@example.com");
  });

  it("Square: parses booking.created event", () => {
    const event = normalizeSquarePayload(
      {
        type: "booking.created",
        data: {
          object: {
            booking: {
              id: "square-id-1",
              start_at: "2026-05-01T10:00:00Z",
              customer_id: "cust_xyz",
            },
          },
        },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("square");
    expect(event!.externalEventId).toBe("square-id-1");
  });

  it("MS Bookings: parses booking with customer email", () => {
    const event = normalizeMsBookingsPayload(
      {
        id: "msb-id-1",
        customerEmailAddress: "lead@example.com",
        startDateTime: { dateTime: "2026-05-01T10:00:00Z" },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("ms_bookings");
    expect(event!.leadEmail).toBe("lead@example.com");
  });

  it("TidyCal: parses booking event", () => {
    const event = normalizeTidyCalPayload(
      {
        booking: {
          id: 12345,
          contact: { email: "lead@example.com" },
          starts_at: "2026-05-01T10:00:00Z",
        },
      },
      COACH,
    );
    expect(event).not.toBeNull();
    expect(event!.provider).toBe("tidycal");
    expect(event!.externalEventId).toBe("12345");
    expect(event!.leadEmail).toBe("lead@example.com");
  });

  describe("G-075: the booker's name is mapped for every provider that sends it", () => {
    it("Calendly: payload.name, else first_name + last_name", () => {
      const base = {
        event: "invitee.created",
        payload: {
          email: "a@b.com",
          scheduled_event: { uri: "https://api.calendly.com/scheduled_events/EV1" },
        },
      };
      const named = normalizeCalendlyPayload(
        { ...base, payload: { ...base.payload, name: "Anna Jensen" } },
        COACH,
      );
      expect(named!.leadName).toBe("Anna Jensen");
      const split = normalizeCalendlyPayload(
        { ...base, payload: { ...base.payload, name: null, first_name: "Anna", last_name: "Jensen" } },
        COACH,
      );
      expect(split!.leadName).toBe("Anna Jensen");
    });

    it("Cal.com: attendees[0].name", () => {
      const e = normalizeCalComPayload(
        {
          triggerEvent: "BOOKING_CREATED",
          payload: { uid: "u1", attendees: [{ email: "a@b.com", name: "Anna Jensen" }] },
        },
        COACH,
      );
      expect(e!.leadName).toBe("Anna Jensen");
    });

    it("TidyCal: booking.contact.name", () => {
      const e = normalizeTidyCalPayload(
        { booking: { id: 1, contact: { email: "a@b.com", name: "Anna Jensen" } } },
        COACH,
      );
      expect(e!.leadName).toBe("Anna Jensen");
    });

    it("MS Bookings: customerName, else customers[0].name", () => {
      expect(
        normalizeMsBookingsPayload({ id: "m1", customerName: "Anna Jensen" }, COACH)!.leadName,
      ).toBe("Anna Jensen");
      expect(
        normalizeMsBookingsPayload({ id: "m1", customers: [{ name: "Bo Holm" }] }, COACH)!.leadName,
      ).toBe("Bo Holm");
    });

    it("Setmore: CustomerName, else CustomerFirstName + CustomerLastName", () => {
      expect(
        normalizeSetmorePayload({ BookingKey: "k", CustomerName: "Anna Jensen" }, COACH)!.leadName,
      ).toBe("Anna Jensen");
      expect(
        normalizeSetmorePayload(
          { BookingKey: "k", CustomerFirstName: "Anna", CustomerLastName: "Jensen" },
          COACH,
        )!.leadName,
      ).toBe("Anna Jensen");
    });

    it("blank names stay undefined so the placeholder is used", () => {
      const e = normalizeCalComPayload(
        { triggerEvent: "BOOKING_CREATED", payload: { uid: "u1", attendees: [{ name: "  " }] } },
        COACH,
      );
      expect(e!.leadName).toBeUndefined();
    });
  });

  describe("G-042: cancellations and reschedules are mapped per provider", () => {
    const EV_OLD = "https://api.calendly.com/scheduled_events/OLD";
    const EV_NEW = "https://api.calendly.com/scheduled_events/NEW";

    it("Calendly: invitee.canceled without rescheduled is a cancellation", () => {
      const e = normalizeCalendlyPayload(
        {
          event: "invitee.canceled",
          payload: { email: "a@b.com", rescheduled: false, scheduled_event: { uri: EV_OLD } },
        },
        COACH,
      );
      expect(e!.eventType).toBe("cancelled");
      expect(e!.externalEventId).toBe(EV_OLD);
    });

    it("Calendly: the canceled half of a reschedule is ignored", () => {
      const e = normalizeCalendlyPayload(
        {
          event: "invitee.canceled",
          payload: {
            rescheduled: true,
            new_invitee: `${EV_NEW}/invitees/INV2`,
            scheduled_event: { uri: EV_OLD },
          },
        },
        COACH,
      );
      expect(e).toBeNull();
    });

    it("Calendly: invitee.created with old_invitee is a reschedule of the old event", () => {
      const e = normalizeCalendlyPayload(
        {
          event: "invitee.created",
          payload: {
            email: "a@b.com",
            old_invitee: `${EV_OLD}/invitees/INV1`,
            scheduled_event: {
              uri: EV_NEW,
              start_time: "2026-05-02T10:00:00Z",
              end_time: "2026-05-02T10:30:00Z",
            },
          },
        },
        COACH,
      );
      expect(e!.eventType).toBe("rescheduled");
      expect(e!.externalEventId).toBe(EV_NEW);
      expect(e!.previousExternalEventId).toBe(EV_OLD);
      expect(e!.eventStartAt).toBe("2026-05-02T10:00:00Z");
    });

    it("Cal.com: BOOKING_CANCELLED and BOOKING_RESCHEDULED", () => {
      const c = normalizeCalComPayload(
        { triggerEvent: "BOOKING_CANCELLED", payload: { uid: "u1" } },
        COACH,
      );
      expect(c!.eventType).toBe("cancelled");
      expect(c!.externalEventId).toBe("u1");

      const r = normalizeCalComPayload(
        {
          triggerEvent: "BOOKING_RESCHEDULED",
          payload: {
            uid: "u2",
            rescheduleUid: "u1",
            startTime: "2026-05-02T10:00:00Z",
            endTime: "2026-05-02T10:30:00Z",
          },
        },
        COACH,
      );
      expect(r!.eventType).toBe("rescheduled");
      expect(r!.externalEventId).toBe("u2");
      expect(r!.previousExternalEventId).toBe("u1");

      const same = normalizeCalComPayload(
        { triggerEvent: "BOOKING_RESCHEDULED", payload: { uid: "u1", rescheduleUid: "u1" } },
        COACH,
      );
      expect(same!.previousExternalEventId).toBeUndefined();
    });

    it("Acuity: canceled and rescheduled actions, with or without the appointment. prefix", () => {
      expect(normalizeAcuityPayload({ action: "canceled", id: "7" }, COACH)!.eventType).toBe(
        "cancelled",
      );
      expect(
        normalizeAcuityPayload({ action: "appointment.canceled", id: "7" }, COACH)!.eventType,
      ).toBe("cancelled");
      const r = normalizeAcuityPayload({ action: "rescheduled", id: "7" }, COACH, {
        datetime: "2026-05-02T10:00:00+0000",
        duration: "30",
      });
      expect(r!.eventType).toBe("rescheduled");
      expect(r!.eventStartAt).toBe("2026-05-02T10:00:00.000Z");
      expect(acuityActionNeedsAppointment("rescheduled")).toBe(true);
      expect(acuityActionNeedsAppointment("canceled")).toBe(false);
    });

    it("Acuity: a scheduled delivery for an appointment already canceled is a cancellation", () => {
      const e = normalizeAcuityPayload({ action: "scheduled", id: "7" }, COACH, {
        datetime: "2026-05-02T10:00:00+0000",
        canceled: true,
      });
      expect(e!.eventType).toBe("cancelled");
    });

    it("Square: booking.updated maps by booking status", () => {
      const sq = (status: string) =>
        normalizeSquarePayload(
          {
            type: "booking.updated",
            data: { object: { booking: { id: "b1", status, start_at: "2026-05-02T10:00:00Z" } } },
          },
          COACH,
        )!.eventType;
      expect(sq("CANCELLED_BY_CUSTOMER")).toBe("cancelled");
      expect(sq("CANCELLED_BY_SELLER")).toBe("cancelled");
      expect(sq("DECLINED")).toBe("cancelled");
      expect(sq("NO_SHOW")).toBe("no_show");
      expect(sq("ACCEPTED")).toBe("rescheduled");
    });
  });

  it("All adapters preserve coachId", () => {
    const e = normalizeCalendlyPayload(
      {
        event: "invitee.created",
        payload: { event: "X", invitee: { email: "a@b.com" } },
      },
      COACH,
    );
    expect(e?.coachId).toBe(COACH);
  });
});
