import { beforeEach, describe, expect, it, vi } from "vitest";

// Appointment Management (Official Workflow §6.2 #4): slots, PRC approval
// of bookings, emergency cancellation, walk-in visits.

const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { approveBooking, cancelDay, cancelSlot, createSlots, declineBooking, deleteSlot, plannedSlots, recordWalkIn, timeLabel } = await import(
  "./appointmentSlots"
);

const ADMIN = { uid: "prc-admin" };
const SLOT = "appointment_slots/2026-12-08_0900";
const booking = (status = "requested") => ({
  applicationStatus: "approved",
  appointment: { type: "scheduled", slotId: "2026-12-08_0900", date: "2026-12-08", startTime: "09:00", status },
  appointmentStatus: status,
});

beforeEach(() => {
  fake.store.reset();
  fake.store.seed(SLOT, { date: "2026-12-08", startTime: "09:00", endTime: "10:00", capacity: 5, booked: 2, status: "open" });
  fake.store.seed("donors/d1", booking("requested"));
  fake.store.seed("donors/d2", booking("scheduled"));
});

describe("slots", () => {
  it("plans weekday slots for a range", () => {
    const slots = plannedSlots({ fromDate: "2026-12-07", toDate: "2026-12-13", weekdays: [1, 2, 3, 4, 5], times: ["09:00", "08:00"], minutes: 60, capacity: 5 });
    expect(slots).toHaveLength(10); // Mon-Fri x 2
    expect(slots[0]).toMatchObject({ date: "2026-12-07", startTime: "08:00", endTime: "09:00", capacity: 5, booked: 0, status: "open" });
    expect(() => plannedSlots({ fromDate: "2026-12-12", toDate: "2026-12-13", weekdays: [1], times: ["08:00"], minutes: 60, capacity: 5 })).toThrow(/No slots/);
    expect(timeLabel("13:30", "14:30")).toBe("1:30 PM - 2:30 PM");
  });

  it("creates them once (same id for the same date and time)", async () => {
    const plan = { fromDate: "2026-12-14", toDate: "2026-12-14", weekdays: [1], times: ["08:00"], minutes: 60, capacity: 3 };
    expect((await createSlots(plan, ADMIN)).created).toBe(1);
    expect(fake.store.read("appointment_slots/2026-12-14_0800")).toMatchObject({ capacity: 3, booked: 0 });
    expect(await createSlots(plan, ADMIN)).toMatchObject({ created: 0, skipped: 1 });
  });

  it("will not delete a slot donors are booked in", async () => {
    expect((await deleteSlot("2026-12-08_0900", ADMIN)).success).toBe(false);
    expect(fake.store.read(SLOT)).toBeDefined();
  });
});

describe("PRC approves every booking", () => {
  it("confirms a requested booking", async () => {
    expect((await approveBooking("d1", ADMIN)).success).toBe(true);
    expect(fake.store.read("donors/d1")).toMatchObject({ appointmentStatus: "scheduled", appointment: { status: "scheduled", decidedBy: "prc-admin" } });
    expect(fake.store.read(SLOT).booked).toBe(2); // the place stays taken
  });

  it("declines with a reason and frees the place", async () => {
    expect((await declineBooking("d1", ADMIN, "  ")).success).toBe(false);
    expect((await declineBooking("d1", ADMIN, "Fully booked by walk-ins")).success).toBe(true);
    expect(fake.store.read("donors/d1").appointment).toMatchObject({ status: "declined", reason: "Fully booked by walk-ins" });
    expect(fake.store.read(SLOT).booked).toBe(1);
  });

  it("cannot approve a booking that is already confirmed", async () => {
    expect((await approveBooking("d2", ADMIN)).success).toBe(false);
  });
});

describe("emergency cancellation", () => {
  it("cancels a slot: booked donors cancelled with the reason, nobody can book it", async () => {
    const result = await cancelSlot("2026-12-08_0900", ADMIN, "PRC emergency meeting");
    expect(result).toMatchObject({ success: true, donorsCancelled: 2 });
    for (const id of ["d1", "d2"]) {
      expect(fake.store.read(`donors/${id}`).appointment).toMatchObject({ status: "cancelled", reason: "PRC emergency meeting" });
    }
    expect(fake.store.read(SLOT)).toMatchObject({ status: "cancelled", booked: 0, cancelReason: "PRC emergency meeting" });
  });

  it("needs a reason, and cancels a whole day", async () => {
    expect((await cancelSlot("2026-12-08_0900", ADMIN, "")).success).toBe(false);
    fake.store.seed("appointment_slots/2026-12-08_1000", { date: "2026-12-08", startTime: "10:00", capacity: 5, booked: 0, status: "open" });
    expect(await cancelDay("2026-12-08", ADMIN, "Blood drive event")).toMatchObject({ success: true, slotsCancelled: 2, donorsCancelled: 2 });
  });
});

describe("walk-in visit", () => {
  it("records a completed walk-in today and releases an unused booking", async () => {
    expect((await recordWalkIn("d1", ADMIN, "Came in the morning")).success).toBe(true);
    expect(fake.store.read("donors/d1")).toMatchObject({ appointmentStatus: "completed", appointment: { type: "walk_in", status: "completed" } });
    expect(fake.store.read(SLOT).booked).toBe(1);
  });

  it("only for approved applicants", async () => {
    fake.store.seed("donors/d3", { applicationStatus: "pending" });
    expect((await recordWalkIn("d3", ADMIN)).success).toBe(false);
  });
});

describe("day-before reminder status", async () => {
  const { reminderStatusOf } = await import("./appointmentSlots");
  const today = "2026-12-02";
  it("is shown for confirmed bookings only", () => {
    expect(reminderStatusOf({ status: "requested", date: "2026-12-08" }, today)).toBeNull();
    expect(reminderStatusOf({ status: "scheduled", date: "2026-12-08" }, today)).toEqual({ state: "scheduled", text: "Reminder on 2026-12-07" });
    expect(reminderStatusOf({ status: "scheduled", date: "2026-12-03" }, today).state).toBe("due");
    expect(reminderStatusOf({ status: "scheduled", date: "2026-12-03", reminderSentFor: "2026-12-03" }, today).state).toBe("sent");
    expect(reminderStatusOf({ status: "scheduled", date: "2026-12-02" }, today).state).toBe("none");
  });
});

describe("default opening days: separate walk-in places", async () => {
  const { setDayLimits, openExtraDay, earliestBookingDay, phToday, addDays } = await import("./appointmentSlots");
  const today = phToday();
  const TODAY = `appointment_slots/${today}_0800`;

  it("a walk-in uses one of today's walk-in places, not a booking place", async () => {
    fake.store.seed(TODAY, { date: today, startTime: "08:00", endTime: "15:00", capacity: 5, booked: 5, walkInCapacity: 5, walkIns: 1, status: "open" });
    expect((await recordWalkIn("d1", ADMIN)).success).toBe(true);
    expect(fake.store.read(TODAY)).toMatchObject({ booked: 5, walkIns: 2 });
    expect(fake.store.read("donors/d1").appointment.slotId).toBe(`${today}_0800`);
  });

  it("refuses when today's walk-in places are full", async () => {
    fake.store.seed(TODAY, { date: today, startTime: "08:00", endTime: "15:00", capacity: 5, booked: 0, walkInCapacity: 5, walkIns: 5, status: "open" });
    const result = await recordWalkIn("d1", ADMIN);
    expect(result.success).toBe(false);
    expect(result.error).toContain("full for today (5/5)");
  });

  it("PRC changes a day's limits, never below what is used", async () => {
    expect((await setDayLimits("2026-12-08_0900", { capacity: 3, walkInCapacity: 8 }, ADMIN)).success).toBe(true);
    expect(fake.store.read(SLOT)).toMatchObject({ capacity: 3, walkInCapacity: 8 });
    expect((await setDayLimits("2026-12-08_0900", { capacity: 1, walkInCapacity: 8 }, ADMIN)).success).toBe(false);
  });

  it("PRC opens an extra day once", async () => {
    const date = addDays(today, 10);
    const day = { date, startTime: "08:00", endTime: "12:00", capacity: 10, walkInCapacity: 10 };
    expect((await openExtraDay(day, ADMIN)).success).toBe(true);
    expect(fake.store.read(`appointment_slots/${date}_0800`)).toMatchObject({ capacity: 10, walkInCapacity: 10, walkIns: 0, status: "open" });
    expect((await openExtraDay(day, ADMIN)).success).toBe(false);
  });

  it("donors book from the day after tomorrow", () => {
    expect(earliestBookingDay("2026-12-02")).toBe("2026-12-04");
  });
});

describe("visit requests: PRC's confirmation sets the day", async () => {
  const { visitDayFor, isOpenBooking, phToday, addDays } = await import("./appointmentSlots");
  const today = phToday();
  const tomorrow = addDays(today, 1);

  it("the visit day is the next open day after today with a free place", () => {
    const slots = [
      { id: "t", date: today, startTime: "08:00", capacity: 5, booked: 0, status: "open" },
      { id: "a", date: tomorrow, startTime: "08:00", capacity: 5, booked: 5, status: "open" },
      { id: "b", date: addDays(today, 2), startTime: "08:00", capacity: 5, booked: 1, status: "cancelled" },
      { id: "c", date: addDays(today, 3), startTime: "08:00", capacity: 5, booked: 1, status: "open" },
    ];
    expect(visitDayFor(slots, today).id).toBe("c");
    expect(visitDayFor([], today)).toBeNull();
  });

  it("confirming sets the day, takes a place, and counts as the day-before notice", async () => {
    const day = `appointment_slots/${tomorrow}_0800`;
    fake.store.seed(day, { date: tomorrow, startTime: "08:00", endTime: "15:00", capacity: 5, booked: 2, status: "open" });
    fake.store.seed("donors/v1", { applicationStatus: "approved", appointment: { type: "scheduled", status: "requested" }, appointmentStatus: "requested" });
    const result = await approveBooking("v1", ADMIN, `${tomorrow}_0800`);
    expect(result).toMatchObject({ success: true, visitDate: tomorrow });
    expect(fake.store.read(day).booked).toBe(3);
    expect(fake.store.read("donors/v1").appointment).toMatchObject({ status: "scheduled", date: tomorrow, time: "8:00 AM - 3:00 PM", reminderSentFor: tomorrow });
  });

  it("refuses when there is no open day", async () => {
    fake.store.seed("donors/v2", { applicationStatus: "approved", appointment: { status: "requested" } });
    expect((await approveBooking("v2", ADMIN)).success).toBe(false);
  });

  it("a request with no day yet is still open", () => {
    expect(isOpenBooking({ status: "requested" }, today)).toBe(true);
    expect(isOpenBooking({ status: "scheduled", date: addDays(today, -1) }, today)).toBe(false);
  });
});

describe("PRC changes the day of a confirmed visit (§6.2 #4)", async () => {
  const { moveBooking, moveTargets, phToday, addDays } = await import("./appointmentSlots");
  const today = phToday();
  const later = addDays(today, 3);
  const NEW = `appointment_slots/${later}_0800`;

  beforeEach(() => {
    fake.store.seed(NEW, { date: later, startTime: "08:00", endTime: "15:00", capacity: 5, booked: 1, status: "open" });
  });

  it("offers open days from tomorrow with a free place, never the current one", () => {
    const slots = [
      { id: "now", date: today, startTime: "08:00", capacity: 5, booked: 0, status: "open" },
      { id: "cur", date: addDays(today, 2), startTime: "08:00", capacity: 5, booked: 1, status: "open" },
      { id: "full", date: addDays(today, 2), startTime: "10:00", capacity: 2, booked: 2, status: "open" },
      { id: "shut", date: addDays(today, 4), startTime: "08:00", capacity: 5, booked: 0, status: "cancelled" },
      { id: "ok2", date: addDays(today, 5), startTime: "08:00", capacity: 5, booked: 0, status: "open" },
      { id: "ok1", date: addDays(today, 1), startTime: "08:00", capacity: 5, booked: 4, status: "open" },
    ];
    expect(moveTargets(slots, { slotId: "cur" }, today).map((s) => s.id)).toEqual(["ok1", "ok2"]);
  });

  it("moves the visit: old place freed, new place taken, reason kept", async () => {
    const result = await moveBooking("d2", ADMIN, `${later}_0800`, "PRC blood drive that day");
    expect(result).toMatchObject({ success: true, visitDate: later });
    expect(fake.store.read(SLOT).booked).toBe(1);
    expect(fake.store.read(NEW).booked).toBe(2);
    const donor = fake.store.read("donors/d2");
    expect(donor.appointmentStatus).toBe("scheduled");
    expect(donor.appointment).toMatchObject({
      status: "scheduled",
      slotId: `${later}_0800`,
      date: later,
      time: "8:00 AM - 3:00 PM",
      reason: "PRC blood drive that day",
      movedFrom: { date: "2026-12-08", slotId: "2026-12-08_0900" },
      decidedBy: "prc-admin",
    });
    expect(donor.appointment.reminderSentFor).toBeUndefined();
  });

  it("needs a reason, a confirmed visit and a free open day", async () => {
    expect((await moveBooking("d2", ADMIN, `${later}_0800`, " ")).success).toBe(false);
    expect((await moveBooking("d1", ADMIN, `${later}_0800`, "Clash")).success).toBe(false); // only requested
    fake.store.seed(NEW, { date: later, startTime: "08:00", capacity: 1, booked: 1, status: "open" });
    expect((await moveBooking("d2", ADMIN, `${later}_0800`, "Clash")).error).toMatch(/filled up/);
    expect(fake.store.read(SLOT).booked).toBe(2); // nothing changed
  });
});
