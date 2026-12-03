// Donor appointments (Official Workflow §3.3, §6.2 #4): PRC's slots, PRC's
// approval of each donor booking, emergency cancellation of a slot or a day,
// and walk-in visits.
//
// appointment_slots/{slotId}: date "YYYY-MM-DD", startTime/endTime "HH:mm"
//   (Philippine time), capacity, booked, location, status open | closed |
//   cancelled, cancelReason?.
// donors/{uid}.appointment: type scheduled | walk_in, slotId?, date,
//   startTime?, endTime?, time, location, status requested | scheduled |
//   declined | cancelled | completed | no_show, reason?, decided*?.
//   donors/{uid}.appointmentStatus mirrors the status.
//
// Donors book through blood_connect_backend (POST /api/appointments/book),
// which holds a place in one transaction; PRC approves or declines here.
// The backend notifies the donor of every PRC change and sends the
// day-before reminder.

import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where, writeBatch, deleteDoc, onSnapshot, setDoc } from "firebase/firestore";
import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";

export const SLOTS = "appointment_slots";
export const DEFAULT_LOCATION = "PRC Sorsogon Chapter blood bank";
/**
 * PRC's default opening day (owner decision 2026-12-02): Monday-Friday,
 * 8:00 AM - 3:00 PM, 5 places for app bookings and 5 separate places for
 * walk-ins. blood_connect_backend (appointments/reminders.py) keeps the next
 * 4 weeks open by itself; PRC cancels a day, changes its limits, or opens an
 * extra day. Donors book at least two days ahead.
 */
export const DEFAULT_DAY = { startTime: "08:00", endTime: "15:00", capacity: 5, walkInCapacity: 5, weekdays: [1, 2, 3, 4, 5], weeksAhead: 4 };
export const MIN_BOOKING_DAYS_AHEAD = 2;
export const BookingStatus = {
  requested: "requested",
  scheduled: "scheduled",
  declined: "declined",
  cancelled: "cancelled",
  completed: "completed",
  noShow: "no_show",
};
const HOLDS_PLACE = [BookingStatus.requested, BookingStatus.scheduled];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const norm = (value) => String(value ?? "").trim().toLowerCase();
const requireAdmin = (adminUser) => {
  if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
};

/** "8:00 AM - 9:00 AM" from "08:00" and "09:00". */
export function timeLabel(start, end) {
  const one = (value) => {
    const [h, m] = String(value || "").split(":").map(Number);
    if (Number.isNaN(h)) return value || "";
    const hour = ((h + 11) % 12) + 1;
    return `${hour}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  };
  return end ? `${one(start)} - ${one(end)}` : one(start);
}

/** Today's date in the Philippines (UTC+8), "YYYY-MM-DD". */
export const phToday = (now = new Date()) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);

/**
 * The slots for a date range and weekdays, e.g. Mon-Fri Dec 7-11 at 08:00,
 * 09:00 and 10:00 for an hour each. Pure, for the form preview and tests.
 * weekdays: 0 = Sunday ... 6 = Saturday.
 */
export function plannedSlots({ fromDate, toDate, weekdays, times, minutes = 60, capacity, location = DEFAULT_LOCATION }) {
  if (!DATE.test(fromDate) || !DATE.test(toDate) || fromDate > toDate) throw new Error("Choose a valid date range.");
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) throw new Error("Capacity must be 1 to 100 donors.");
  if (!times.length || !times.every((t) => TIME.test(t))) throw new Error("Add at least one start time (HH:MM).");
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 480) throw new Error("Each slot must last 15 minutes to 8 hours.");
  const slots = [];
  for (let d = new Date(`${fromDate}T00:00:00Z`); d <= new Date(`${toDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    if (!weekdays.includes(d.getUTCDay())) continue;
    const date = d.toISOString().slice(0, 10);
    for (const start of [...times].sort()) {
      const [h, m] = start.split(":").map(Number);
      const endMinutes = h * 60 + m + minutes;
      if (endMinutes > 24 * 60) throw new Error(`A slot starting at ${start} would end after midnight.`);
      const end = `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`;
      slots.push({ date, startTime: start, endTime: end, capacity, booked: 0, location: location.trim() || DEFAULT_LOCATION, status: "open" });
    }
  }
  if (slots.length === 0) throw new Error("No slots fall on the chosen weekdays.");
  if (slots.length > 300) throw new Error("That is more than 300 slots. Choose a shorter range.");
  return slots;
}

/** Deterministic id, so the same slot is never created twice. */
export const slotIdOf = (slot) => `${slot.date}_${slot.startTime.replace(":", "")}`;

export async function createSlots(plan, adminUser) {
  try {
    requireAdmin(adminUser);
    const slots = plannedSlots(plan);
    const existing = new Set((await getDocs(query(collection(db, SLOTS), where("date", "in", [...new Set(slots.map((s) => s.date))].slice(0, 30))))).docs.map((d) => d.id));
    const fresh = slots.filter((s) => !existing.has(slotIdOf(s)));
    for (let i = 0; i < fresh.length; i += 400) {
      const batch = writeBatch(db);
      for (const slot of fresh.slice(i, i + 400)) {
        batch.set(doc(db, SLOTS, slotIdOf(slot)), { ...slot, createdBy: adminUser.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      }
      await batch.commit();
    }
    await logAdminAction(adminUser, "CREATE_APPOINTMENT_SLOTS", "appointment_slots", `${fresh.length} slot(s) ${plan.fromDate} to ${plan.toDate}`);
    return { success: true, created: fresh.length, skipped: slots.length - fresh.length };
  } catch (error) {
    console.error("Could not create slots:", error);
    return { success: false, error: error.message || "Could not create the slots." };
  }
}

/** Live slots from a date on (sorted by date and time). */
export function subscribeToSlots(fromDate, callback, onError) {
  return onSnapshot(
    collection(db, SLOTS),
    (snapshot) => {
      const slots = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((s) => (s.date || "") >= fromDate)
        .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
      callback(slots);
    },
    onError
  );
}

/** Donors with a booking or appointment (live). */
export function subscribeToBookings(callback, onError) {
  return onSnapshot(
    collection(db, "donors"),
    (snapshot) =>
      callback(
        snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((d) => d.appointment && typeof d.appointment === "object" && d.appointment.status)
      ),
    onError
  );
}

export async function setSlotOpen(slotId, open, adminUser) {
  try {
    requireAdmin(adminUser);
    await runTransaction(db, async (tx) => {
      const ref = doc(db, SLOTS, slotId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("Slot not found.");
      if (norm(snap.data().status) === "cancelled") throw new Error("A cancelled slot cannot be reopened.");
      tx.update(ref, { status: open ? "open" : "closed", updatedAt: serverTimestamp() });
    });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message || "Could not update the slot." };
  }
}

export async function deleteSlot(slotId, adminUser) {
  try {
    requireAdmin(adminUser);
    const holders = await getDocs(query(collection(db, "donors"), where("appointment.slotId", "==", slotId)));
    if (holders.docs.some((d) => HOLDS_PLACE.includes(norm(d.data().appointment?.status)))) {
      throw new Error("Donors are booked in this slot. Cancel the slot instead, so they are told.");
    }
    await deleteDoc(doc(db, SLOTS, slotId));
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message || "Could not delete the slot." };
  }
}

/** Frees one place in the booking's slot (inside a transaction). */
async function freePlace(tx, appointment) {
  if (!appointment?.slotId) return;
  const ref = doc(db, SLOTS, appointment.slotId);
  const snap = await tx.get(ref);
  if (snap.exists()) {
    const booked = Number(snap.data().booked) || 0;
    tx.update(ref, { booked: Math.max(0, booked - 1), updatedAt: serverTimestamp() });
  }
}

async function decideBooking(donorId, adminUser, status, reason = "", visitSlotId = "") {
  requireAdmin(adminUser);
  const text = String(reason || "").trim();
  if (status !== BookingStatus.scheduled && !text) throw new Error("Give the donor a reason.");
  let visitDate = "";
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "donors", donorId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Donor not found.");
    let appointment = snap.data().appointment || {};
    const current = norm(appointment.status);
    // A visit request has no day yet: confirming sets it (the next open day).
    if (status === BookingStatus.scheduled && current === BookingStatus.requested && !appointment.slotId) {
      if (!visitSlotId) throw new Error("No open day with a free booking place. Open a day or change a day's places first.");
      const slotRef = doc(db, SLOTS, visitSlotId);
      const slotSnap = await tx.get(slotRef);
      const slot = slotSnap.exists() ? slotSnap.data() : null;
      if (!slot || norm(slot.status) !== "open") throw new Error("That visit day is no longer open. Refresh and try again.");
      if ((Number(slot.booked) || 0) >= (Number(slot.capacity) || 0)) throw new Error("That visit day just filled up. Refresh and try again.");
      tx.update(slotRef, { booked: (Number(slot.booked) || 0) + 1, updatedAt: serverTimestamp() });
      visitDate = slot.date;
      appointment = {
        ...appointment,
        slotId: visitSlotId,
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime || "",
        time: timeLabel(slot.startTime, slot.endTime),
        location: slot.location || DEFAULT_LOCATION,
        // Confirmed the day before: the confirmation is the day-before notice.
        ...(slot.date === addDays(phToday(), 1) ? { reminderSentFor: slot.date } : {}),
      };
    }
    if (status === BookingStatus.scheduled && current !== BookingStatus.requested) throw new Error("Only a requested booking can be approved.");
    if (status === BookingStatus.declined && current !== BookingStatus.requested) throw new Error("Only a requested booking can be declined.");
    if (status === BookingStatus.cancelled && !HOLDS_PLACE.includes(current)) throw new Error("Only a requested or confirmed booking can be cancelled.");
    if (status !== BookingStatus.scheduled) await freePlace(tx, appointment);
    tx.update(ref, {
      appointment: { ...appointment, status, reason: text, decidedAt: serverTimestamp(), decidedBy: adminUser.uid },
      appointmentStatus: status,
      appointmentUpdatedAt: serverTimestamp(),
      appointmentUpdatedBy: adminUser.uid,
      updatedAt: serverTimestamp(),
    });
  });
  await logAdminAction(adminUser, `APPOINTMENT_${status.toUpperCase()}`, donorId, text ? `Reason: ${text}` : `Booking approved${visitDate ? ` for ${visitDate}` : ""}`);
  return { success: true, visitDate };
}

const wrap = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (error) {
    console.error("Appointment action failed:", error);
    return { success: false, error: error.message || "Could not update the appointment." };
  }
};

/** PRC confirms a donor's booking. */
export const approveBooking = wrap((donorId, adminUser, visitSlotId = "") => decideBooking(donorId, adminUser, BookingStatus.scheduled, "", visitSlotId));
/** PRC declines a requested booking (reason required; the place is freed). */
export const declineBooking = wrap((donorId, adminUser, reason) => decideBooking(donorId, adminUser, BookingStatus.declined, reason));
/** PRC cancels a requested or confirmed booking (reason required). */
export const cancelBooking = wrap((donorId, adminUser, reason) => decideBooking(donorId, adminUser, BookingStatus.cancelled, reason));

/**
 * Open days a confirmed visit can move to (Official Workflow §6.2 #4,
 * "schedule or update appointments"): from tomorrow, open, with a free
 * booking place, and not the visit's current slot. Earliest first.
 */
export function moveTargets(slots, appointment, today) {
  const from = addDays(today, 1);
  return (slots || [])
    .filter((s) => s.id !== appointment?.slotId && norm(s.status) === "open" && s.date >= from)
    .filter((s) => (Number(s.booked) || 0) < (Number(s.capacity) || 0))
    .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
}

/**
 * PRC moves a confirmed visit to another open day (reason required). The old
 * place is freed and a place on the new day is taken in one transaction; the
 * visit stays confirmed. The backend sees the new date and tells the donor.
 */
export const moveBooking = wrap(async (donorId, adminUser, newSlotId, reason) => {
  requireAdmin(adminUser);
  const text = String(reason || "").trim();
  if (!text) throw new Error("Give the donor a reason.");
  if (!newSlotId) throw new Error("Choose the new day.");
  let visitDate = "";
  await runTransaction(db, async (tx) => {
    const ref = doc(db, "donors", donorId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Donor not found.");
    const appointment = snap.data().appointment || {};
    if (norm(appointment.status) !== BookingStatus.scheduled) throw new Error("Only a confirmed visit can be moved.");
    if (appointment.slotId === newSlotId) throw new Error("The visit is already on that day.");
    const slotRef = doc(db, SLOTS, newSlotId);
    const slotSnap = await tx.get(slotRef);
    const slot = slotSnap.exists() ? slotSnap.data() : null;
    if (!slot || norm(slot.status) !== "open") throw new Error("That day is no longer open. Refresh and try again.");
    if ((Number(slot.booked) || 0) >= (Number(slot.capacity) || 0)) throw new Error("That day just filled up. Refresh and try again.");
    // Reads before writes: the old slot is read inside freePlace.
    await freePlace(tx, appointment);
    tx.update(slotRef, { booked: (Number(slot.booked) || 0) + 1, updatedAt: serverTimestamp() });
    visitDate = slot.date;
    // A new day needs its own day-before notice.
    const rest = { ...appointment };
    delete rest.reminderSentFor;
    tx.update(ref, {
      appointment: {
        ...rest,
        slotId: newSlotId,
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime || "",
        time: timeLabel(slot.startTime, slot.endTime),
        location: slot.location || DEFAULT_LOCATION,
        movedFrom: { date: appointment.date || "", slotId: appointment.slotId || "" },
        // Moved to tomorrow: this notice is the day-before notice.
        ...(slot.date === addDays(phToday(), 1) ? { reminderSentFor: slot.date } : {}),
        status: BookingStatus.scheduled,
        reason: text,
        decidedAt: serverTimestamp(),
        decidedBy: adminUser.uid,
      },
      appointmentStatus: BookingStatus.scheduled,
      appointmentUpdatedAt: serverTimestamp(),
      appointmentUpdatedBy: adminUser.uid,
      updatedAt: serverTimestamp(),
    });
  });
  await logAdminAction(adminUser, "APPOINTMENT_MOVED", donorId, `Moved to ${visitDate}. Reason: ${text}`);
  return { success: true, visitDate };
});

/**
 * Emergency (PRC meeting, event): cancel a slot. Nobody can book it, and
 * every donor booked there is cancelled with the reason and notified.
 */
export const cancelSlot = wrap(async (slotId, adminUser, reason) => {
  requireAdmin(adminUser);
  const text = String(reason || "").trim();
  if (!text) throw new Error("Give the reason donors will see (e.g. PRC emergency meeting).");
  const holders = (await getDocs(query(collection(db, "donors"), where("appointment.slotId", "==", slotId)))).docs
    .filter((d) => HOLDS_PLACE.includes(norm(d.data().appointment?.status)))
    .map((d) => d.id);
  await runTransaction(db, async (tx) => {
    const slotRef = doc(db, SLOTS, slotId);
    const slotSnap = await tx.get(slotRef);
    if (!slotSnap.exists()) throw new Error("Slot not found.");
    const donorSnaps = [];
    for (const id of holders) donorSnaps.push(await tx.get(doc(db, "donors", id)));
    for (const snap of donorSnaps) {
      const appointment = snap.data()?.appointment || {};
      if (appointment.slotId !== slotId || !HOLDS_PLACE.includes(norm(appointment.status))) continue;
      tx.update(doc(db, "donors", snap.id), {
        appointment: { ...appointment, status: BookingStatus.cancelled, reason: text, decidedAt: serverTimestamp(), decidedBy: adminUser.uid },
        appointmentStatus: BookingStatus.cancelled,
        appointmentUpdatedAt: serverTimestamp(),
        appointmentUpdatedBy: adminUser.uid,
        updatedAt: serverTimestamp(),
      });
    }
    tx.update(slotRef, { status: "cancelled", cancelReason: text, booked: 0, cancelledBy: adminUser.uid, updatedAt: serverTimestamp() });
  });
  await logAdminAction(adminUser, "CANCEL_APPOINTMENT_SLOT", slotId, `${holders.length} donor(s) told: ${text}`);
  return { success: true, donorsCancelled: holders.length };
});

/** Emergency for a whole day: cancel every slot on that date. */
export const cancelDay = wrap(async (date, adminUser, reason) => {
  const slots = (await getDocs(query(collection(db, SLOTS), where("date", "==", date)))).docs.filter((d) => norm(d.data().status) !== "cancelled");
  let donors = 0;
  for (const slot of slots) {
    const result = await cancelSlot(slot.id, adminUser, reason);
    if (!result.success) throw new Error(result.error);
    donors += result.donorsCancelled;
  }
  return { success: true, slotsCancelled: slots.length, donorsCancelled: donors };
});

/**
 * A walk-in visit (Official Workflow §3.3, §7): the approved donor came to
 * PRC without booking. Recorded as a completed visit today.
 */
export const recordWalkIn = wrap(async (donorId, adminUser, note = "") => {
  requireAdmin(adminUser);
  const now = new Date();
  const ph = new Date(now.getTime() + 8 * 3600000);
  const time = `${String(ph.getUTCHours()).padStart(2, "0")}:${String(ph.getUTCMinutes()).padStart(2, "0")}`;
  const today = phToday(now);
  // Today's opening day, if PRC is open: walk-ins have their own places.
  const daySlot = (await getDocs(query(collection(db, SLOTS), where("date", "==", today)))).docs.find((d) => norm(d.data().status) !== "cancelled");
  await runTransaction(db, async (tx) => {
    const dayRef = daySlot ? doc(db, SLOTS, daySlot.id) : null;
    const daySnap = dayRef ? await tx.get(dayRef) : null;
    const ref = doc(db, "donors", donorId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Donor not found.");
    const donor = snap.data();
    if (norm(donor.applicationStatus || donor.donorStatus) !== "approved") throw new Error("Only an approved applicant can be recorded as a walk-in.");
    if (daySnap?.exists()) {
      const { used, limit } = walkInPlacesOf(daySnap.data());
      if (used >= limit) throw new Error(`Walk-in places are full for today (${used}/${limit}). Change today's limits on Appointments to take more.`);
    }
    const appointment = donor.appointment || {};
    // A booking they did not use: free its place.
    if (HOLDS_PLACE.includes(norm(appointment.status))) await freePlace(tx, appointment);
    if (daySnap?.exists()) tx.update(dayRef, { walkIns: (Number(daySnap.data().walkIns) || 0) + 1, updatedAt: serverTimestamp() });
    tx.update(ref, {
      appointment: {
        type: "walk_in",
        ...(daySnap?.exists() ? { slotId: daySnap.id } : {}),
        date: today,
        startTime: time,
        time: timeLabel(time),
        location: DEFAULT_LOCATION,
        status: BookingStatus.completed,
        reason: String(note || "").trim(),
        decidedAt: serverTimestamp(),
        decidedBy: adminUser.uid,
      },
      appointmentStatus: BookingStatus.completed,
      appointmentUpdatedAt: serverTimestamp(),
      appointmentUpdatedBy: adminUser.uid,
      updatedAt: serverTimestamp(),
    });
  });
  await logAdminAction(adminUser, "RECORD_WALK_IN", donorId, "Walk-in visit recorded");
  return { success: true };
});


/** "YYYY-MM-DD" plus days. */
export const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * The day-before reminder for a confirmed appointment (blood_connect_backend
 * appointments/reminders.py sends it once, the day before, to confirmed
 * bookings only). For PRC to see it is handled.
 */
export function reminderStatusOf(appointment, today) {
  if (norm(appointment?.status) !== BookingStatus.scheduled || !DATE.test(String(appointment?.date || ""))) return null;
  const date = appointment.date;
  if (appointment.reminderSentFor === date) return { state: "sent", text: "Reminder sent" };
  if (date === today) return { state: "none", text: "No reminder: the appointment is today" };
  if (date === addDays(today, 1)) return { state: "due", text: "Reminder goes out today" };
  if (date < today) return null;
  return { state: "scheduled", text: `Reminder on ${addDays(date, -1)}` };
}

/** Walk-in places of an opening day (older days without the field: default). */
export const walkInPlacesOf = (slot) => ({
  used: Number(slot?.walkIns) || 0,
  limit: Number.isInteger(slot?.walkInCapacity) ? slot.walkInCapacity : DEFAULT_DAY.walkInCapacity,
});

/** The earliest day a donor can book: the day after tomorrow. */
export const earliestBookingDay = (today) => addDays(today, MIN_BOOKING_DAYS_AHEAD);

const placesProblem = (value, label) => (!Number.isInteger(value) || value < 0 || value > 100 ? `${label} must be 0 to 100.` : "");

/** PRC changes one day's limits (never below the places already used). */
export const setDayLimits = wrap(async (slotId, { capacity, walkInCapacity }, adminUser) => {
  requireAdmin(adminUser);
  const problem = placesProblem(capacity, "Booking places") || placesProblem(walkInCapacity, "Walk-in places");
  if (problem) throw new Error(problem);
  await runTransaction(db, async (tx) => {
    const ref = doc(db, SLOTS, slotId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Day not found.");
    const slot = snap.data();
    if (capacity < (Number(slot.booked) || 0)) throw new Error(`${slot.booked} donor(s) already booked. Booking places cannot be lower.`);
    if (walkInCapacity < (Number(slot.walkIns) || 0)) throw new Error(`${slot.walkIns} walk-in(s) already came. Walk-in places cannot be lower.`);
    tx.update(ref, { capacity, walkInCapacity, updatedAt: serverTimestamp() });
  });
  await logAdminAction(adminUser, "SET_APPOINTMENT_DAY_LIMITS", slotId, `${capacity} booking / ${walkInCapacity} walk-in places`);
  return { success: true };
});

/** PRC opens a day outside the default schedule (e.g. a Saturday blood drive). */
export const openExtraDay = wrap(async ({ date, startTime, endTime, capacity, walkInCapacity, location }, adminUser) => {
  requireAdmin(adminUser);
  if (!DATE.test(String(date || "")) || date < phToday()) throw new Error("Choose today or a later date.");
  if (!TIME.test(String(startTime || "")) || !TIME.test(String(endTime || "")) || endTime <= startTime) throw new Error("Choose an opening time before the closing time.");
  const problem = placesProblem(capacity, "Booking places") || placesProblem(walkInCapacity, "Walk-in places");
  if (problem) throw new Error(problem);
  const existing = (await getDocs(query(collection(db, SLOTS), where("date", "==", date)))).docs.filter((d) => norm(d.data().status) !== "cancelled");
  if (existing.length) throw new Error("PRC is already open that day. Change its limits on the Schedule instead.");
  const slot = { date, startTime, endTime, capacity, booked: 0, walkInCapacity, walkIns: 0, location: String(location || "").trim() || DEFAULT_LOCATION, status: "open" };
  await setDoc(doc(db, SLOTS, slotIdOf(slot)), { ...slot, createdBy: adminUser.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await logAdminAction(adminUser, "OPEN_APPOINTMENT_DAY", slotIdOf(slot), `${date} ${startTime}-${endTime}`);
  return { success: true };
});

/**
 * The visit day a confirmation sets now (owner decision 2026-12-02): the
 * next day after today that PRC is open with a free booking place.
 */
export function visitDayFor(slots, today) {
  return (
    [...(slots || [])]
      .filter((s) => (s.date || "") > today && norm(s.status) === "open" && (Number(s.booked) || 0) < (Number(s.capacity) || 0))
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))[0] || null
  );
}

/** Still waiting for PRC or confirmed for today or later. */
export const isOpenBooking = (appointment, today) =>
  HOLDS_PLACE.includes(norm(appointment?.status)) && (!appointment?.date || appointment.date >= today);
