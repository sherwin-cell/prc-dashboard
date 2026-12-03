import { needsVisitRecord } from "../../services/firestore/donations";

// Where a donor is in the Official Workflow donor journey (§3) and what PRC
// does next. Used by the Donor Applications list (tabs, next-step line) and
// the application page (progress bar, Next step panel). Pure, for tests.
//
//   1 Applied · 2 PRC review · 3 Appointment (walk-in or booked)
//   · 4 Screening & donation · 5 Active donor

const norm = (value) => String(value ?? "").trim().toLowerCase();

export const DONOR_STAGES = ["Applied", "PRC review", "Appointment", "Screening & donation", "Active donor"];

export const DONOR_TABS = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs review" },
  { id: "cancellation", label: "Cancellation requested" },
  { id: "appointment", label: "Appointment" },
  { id: "screening", label: "Screening & donation" },
  { id: "active", label: "Active donors" },
  { id: "closed", label: "Rejected / cancelled" },
  // Archived donors have their own module (Official Workflow §6.2 #7):
  // the Archived Donors page, not a tab here.
];

export const applicationStatusOf = (donor) =>
  norm(donor?.applicationStatus || donor?.donorStatus || donor?.status || "pending");

export const isArchivedDonor = (donor) => donor?.archived === true || applicationStatusOf(donor) === "archived";
export const isActiveDonor = (donor) => donor?.isDonor === true || norm(donor?.donorActivationStatus) === "active";
export const isWithdrawnDonor = (donor) => norm(donor?.donorActivationStatus) === "withdrawn";

const appointmentOf = (donor) => (donor?.appointment && typeof donor.appointment === "object" ? donor.appointment : {});
const appointmentStatus = (donor) => norm(appointmentOf(donor).status || donor?.appointmentStatus);

/** The visit happened: a completed appointment or walk-in, or screening started. */
const visited = (donor) =>
  appointmentStatus(donor) === "completed" || Boolean(norm(donor?.screeningStatus)) || Boolean(donor?.screening);

/** The one list tab a donor belongs to (besides "All"). */
export function donorTabOf(donor) {
  if (isArchivedDonor(donor)) return "archived";
  const status = applicationStatusOf(donor);
  if (status === "cancellation_requested") return "cancellation";
  if (status === "pending") return "review";
  if (status === "rejected" || status === "cancelled" || isWithdrawnDonor(donor)) return "closed";
  if (isActiveDonor(donor)) return "active";
  return visited(donor) ? "screening" : "appointment";
}

/**
 * Progress bar state: `current` stage index (0-based), `ending` for a
 * journey that stopped (Rejected, Cancelled, Stopped donating), `done` once
 * active, `flag` for something PRC must look at on the current stage.
 */
export function donorStageOf(donor) {
  const status = applicationStatusOf(donor);
  const tab = donorTabOf(donor);
  if (status === "rejected") return { current: 1, ending: "Rejected" };
  if (status === "cancelled") return { current: visited(donor) ? 3 : 2, ending: "Cancelled" };
  if (isWithdrawnDonor(donor)) return { current: 4, ending: "Stopped donating" };
  if (tab === "cancellation") {
    const previous = norm(donor?.cancellationRequest?.previousStatus);
    return { current: previous === "approved" ? (visited(donor) ? 3 : 2) : 1, flag: "Cancellation requested" };
  }
  if (tab === "review") return { current: 1 };
  if (tab === "appointment") return { current: 2, flag: appointmentStatus(donor) === "requested" ? "Booking to confirm" : null };
  if (tab === "screening") return { current: 3 };
  if (tab === "active") {
    const withdrawal = norm(donor?.withdrawalRequest?.status) === "pending";
    return { current: 4, done: true, flag: withdrawal ? "Wants to stop donating" : null };
  }
  return { current: 0 };
}

const dayLabel = (date) =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))
    ? new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric" })
    : "";

/** The one thing PRC does next on this donor, in plain words. */
export function donorNextStepOf(donor) {
  const tab = donorTabOf(donor);
  const a = appointmentOf(donor);
  switch (tab) {
    case "review":
      return { tone: "amber", text: "Review the application and ID, then approve or reject" };
    case "cancellation":
      return { tone: "amber", text: "Confirm the cancellation or keep the application" };
    case "appointment": {
      const status = appointmentStatus(donor);
      if (status === "requested") return { tone: "amber", text: `Confirm or decline the booking for ${dayLabel(a.date)}, ${a.time || ""}`.trim() };
      if (status === "scheduled") return { tone: "sky", text: `Appointment on ${dayLabel(a.date)}${a.time ? `, ${a.time}` : ""}: record the visit after it` };
      return { tone: "sky", text: "Waiting for the donor to book an appointment or walk in" };
    }
    case "screening": {
      if (needsVisitRecord(donor)) return { tone: "amber", text: "Record the visit: blood type, screening and donation" };
      const last = norm(donor?.lastScreening?.result);
      if (last === "deferred") return { tone: "gray", text: `Deferred${donor.lastScreening.deferredUntil ? ` until ${donor.lastScreening.deferredUntil}` : ""}: waiting for the next visit` };
      if (last === "ineligible") return { tone: "gray", text: "Not eligible to donate" };
      const screening = norm(donor?.screeningStatus);
      if (!screening) return { tone: "amber", text: "Record the screening result" };
      if (screening !== "completed") return { tone: "gray", text: `Screening result: ${screening.replace(/_/g, " ")}` };
      if (norm(donor?.collectionStatus) !== "completed") return { tone: "amber", text: "Record the blood collection" };
      return { tone: "amber", text: "Activate the donor" };
    }
    case "active": {
      if (needsVisitRecord(donor)) return { tone: "amber", text: "Record today's visit: screening and donation" };
      if (norm(donor?.withdrawalRequest?.status) === "pending") return { tone: "amber", text: "Decide the donor's request to stop donating" };
      const pause = donor?.donorPause;
      if (pause?.paused === true) return { tone: "gray", text: "Active donor, paused by the donor" };
      return { tone: "teal", text: "Active donor: no action needed" };
    }
    case "archived":
      return { tone: "gray", text: "Archived. Restore it to bring it back to the list" };
    default: {
      const status = applicationStatusOf(donor);
      if (isWithdrawnDonor(donor)) return { tone: "gray", text: "No longer a donor (stopped at their request)" };
      if (status === "cancelled") return { tone: "gray", text: `Cancelled at the applicant's request. May apply again: ${donor?.reapplicationAllowed ? "Yes" : "No"}` };
      return { tone: "gray", text: `Rejected. May apply again: ${donor?.reapplicationAllowed ? "Yes" : "No"}` };
    }
  }
}

/** Display name (applications store fullName, or first/middle/last). */
export const donorNameOf = (donor) =>
  donor?.fullName || [donor?.firstName, donor?.middleName, donor?.lastName].filter(Boolean).join(" ") || donor?.displayName || "Name not available";

/**
 * What is waiting for PRC on each donor page (sidebar counts):
 *   applications - needs review + cancellation requests
 *   appointments - bookings to confirm (today or later)
 *   screening    - visited, waiting for screening / collection / activation
 *   active       - active donors asking to stop donating
 * `today` is the Philippine date "YYYY-MM-DD".
 */
export function donorSectionCounts(donors, today) {
  const counts = { applications: 0, appointments: 0, screening: 0, active: 0 };
  for (const donor of donors || []) {
    const tab = donorTabOf(donor);
    if (tab === "review" || tab === "cancellation") counts.applications += 1;
    const appointment = donor?.appointment || {};
    // Visit requests have no day until PRC confirms (any donor, first or repeat).
    if (norm(appointment.status) === "requested" && (!appointment.date || String(appointment.date) >= today)) {
      counts.appointments += 1;
    }
    if (needsVisitRecord(donor) || (tab === "screening" && donorNextStepOf(donor).tone === "amber")) counts.screening += 1;
    if (tab === "active" && norm(donor?.withdrawalRequest?.status) === "pending") counts.active += 1;
  }
  return { ...counts, total: counts.applications + counts.appointments + counts.screening + counts.active };
}
