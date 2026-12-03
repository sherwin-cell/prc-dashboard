/**
 * Donation records (Official Workflow §3.4-§3.6, W14-W16).
 *
 * Every visit PRC screens is recorded here. A passed screening with blood
 * collected creates donations/{donorId}_{collectionDate}:
 *   donorId, userId, confirmedBloodType, collectionDate, units, screening
 *   {result, notes}, outcome "completed", availabilityStatus (pending_lab ->
 *   available | not_usable, later assigned / released / prc_stock), interval
 *   record (donationType, intervalAppliedMonths, intervalSource,
 *   nextEligibleDonationDate), recordedBy / recordedAt.
 * Deferred or not-eligible visits create no donation: the donor gets
 * lastScreening {result, notes, date, deferredUntil?}.
 *
 * The donor keeps the PRC-confirmed blood type (confirmedBloodType), the
 * last donation and the next eligible date. The first donation also makes
 * the applicant an active donor (owner decision 2026-12-03).
 */
import { doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";
import { eligibilityAfterDonation, isValidDate } from "./donationInterval";

export const DONATIONS = "donations";
export const BLOOD_TYPES = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
export const ScreeningResult = { passed: "eligible", deferred: "deferred", ineligible: "ineligible" };
export const Availability = {
  pendingLab: "pending_lab",
  available: "available",
  notUsable: "not_usable",
  assigned: "assigned",
  released: "released",
  prcStock: "prc_stock",
};

const SETTINGS_PATH = ["settings", "donation"];
const norm = (v) => String(v ?? "").trim().toLowerCase();
const phToday = (now = new Date()) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);

export const donationIdOf = (donorId, collectionDate) => `${donorId}_${collectionDate}`;

/** The visit happened (completed booking or walk-in) and PRC has not recorded it yet. */
export function needsVisitRecord(donor) {
  const a = donor?.appointment;
  if (!a || typeof a !== "object") return false;
  return norm(a.status) === "completed" && !a.visitRecordedAt && !a.donationId;
}

/** The blood type to start the form with: PRC-confirmed, else the applicant's own (not "Unknown"). */
export const startingBloodType = (donor) => {
  const confirmed = donor?.confirmedBloodType;
  if (BLOOD_TYPES.includes(confirmed)) return confirmed;
  return BLOOD_TYPES.includes(donor?.bloodType) ? donor.bloodType : "";
};

/**
 * The blood type to show for a donor in lists: PRC-confirmed first, else the
 * type on the application. A donor who answered "I don't know" on the form has
 * bloodType "Unknown"; show that as not known yet instead of the raw word.
 */
export const donorBloodTypeLabel = (donor) => {
  const confirmed = donor?.confirmedBloodType;
  if (BLOOD_TYPES.includes(confirmed)) return confirmed;
  return BLOOD_TYPES.includes(donor?.bloodType) ? donor.bloodType : "Type not known yet";
};

/** What is wrong with the visit form, or "" (pure, for the form and the save). */
export function visitProblem(visit, today = phToday()) {
  if (!BLOOD_TYPES.includes(visit?.confirmedBloodType)) return "Choose the PRC-confirmed blood type.";
  const result = visit?.screeningResult;
  if (!Object.values(ScreeningResult).includes(result)) return "Choose the screening result.";
  if (result !== ScreeningResult.passed && !String(visit.screeningNotes || "").trim()) return "Give the reason for the screening result.";
  if (result === ScreeningResult.deferred && visit.deferredUntil && (!isValidDate(visit.deferredUntil) || visit.deferredUntil <= today)) {
    return "The come-back date must be after today.";
  }
  if (result === ScreeningResult.passed) {
    if (!isValidDate(visit.collectionDate)) return "Enter the blood collection date.";
    if (visit.collectionDate > today) return "The collection date cannot be in the future.";
    const units = Number(visit.units);
    if (!Number.isInteger(units) || units < 1 || units > 3) return "Collected quantity must be 1 to 3 units.";
  }
  return "";
}

/**
 * PRC records a visit: confirmed blood type, screening result, and (when
 * passed) the collected blood. One transaction, so a visit is recorded once.
 */
export async function recordVisit(donorId, visit, adminUser) {
  try {
    if (!adminUser?.uid) throw new Error("Admin authentication is required.");
    const today = phToday();
    const problem = visitProblem(visit, today);
    if (problem) throw new Error(problem);
    const passed = visit.screeningResult === ScreeningResult.passed;
    const notes = String(visit.screeningNotes || "").trim();
    let donationId = "";
    let nextDate = "";

    await runTransaction(db, async (tx) => {
      const donorRef = doc(db, "donors", donorId);
      const donorSnap = await tx.get(donorRef);
      if (!donorSnap.exists()) throw new Error("Donor not found.");
      const donor = donorSnap.data();
      if (norm(donor.applicationStatus || donor.donorStatus) !== "approved") throw new Error("Only approved donors can be screened.");
      if (norm(donor.donorActivationStatus) === "withdrawn") throw new Error("This person stopped being a donor.");
      if (!needsVisitRecord(donor)) throw new Error("Record a visit after the donor came in (Came in or walk-in on Appointments).");

      const userRef = doc(db, "users", donor.userId || donorId);
      const userSnap = await tx.get(userRef);
      let donationRef = null;
      let settings = null;
      if (passed) {
        donationId = donationIdOf(donorId, visit.collectionDate);
        donationRef = doc(db, DONATIONS, donationId);
        if ((await tx.get(donationRef)).exists()) throw new Error("A donation on that date is already recorded for this donor.");
        const settingsSnap = await tx.get(doc(db, ...SETTINGS_PATH));
        settings = settingsSnap.exists() ? settingsSnap.data() : null;
      }

      const firstTime = norm(donor.donorActivationStatus) !== "active";
      const screening = { result: visit.screeningResult, notes, screenedAt: new Date().toISOString(), screenedBy: adminUser.uid };
      const donorUpdate = {
        confirmedBloodType: visit.confirmedBloodType,
        confirmedBloodTypeAt: serverTimestamp(),
        confirmedBloodTypeBy: adminUser.uid,
        lastScreening: { ...screening, date: today, ...(visit.deferredUntil ? { deferredUntil: visit.deferredUntil } : {}) },
        appointment: { ...(donor.appointment || {}), visitRecordedAt: serverTimestamp(), ...(passed ? { donationId } : {}) },
        updatedAt: serverTimestamp(),
      };
      let userUpdate = { confirmedBloodType: visit.confirmedBloodType, updatedAt: serverTimestamp() };

      if (passed) {
        const { donorFields, record } = eligibilityAfterDonation({ settings, donor, donationDate: visit.collectionDate, today });
        nextDate = record.nextEligibleDonationDate;
        tx.set(donationRef, {
          donorId,
          userId: donor.userId || donorId,
          confirmedBloodType: visit.confirmedBloodType,
          collectionDate: visit.collectionDate,
          units: Number(visit.units),
          screening,
          collectionNotes: String(visit.collectionNotes || "").trim(),
          outcome: "completed",
          availabilityStatus: Availability.pendingLab,
          donationType: record.donationType,
          intervalAppliedMonths: record.intervalAppliedMonths,
          intervalSource: record.intervalSource,
          nextEligibleDonationDate: record.nextEligibleDonationDate,
          firstDonation: firstTime,
          recordedBy: adminUser.uid,
          recordedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        Object.assign(donorUpdate, donorFields, {
          lastDonationId: donationId,
          donationCount: (Number(donor.donationCount) || 0) + 1,
          donationStatus: "completed",
        });
        userUpdate = { ...userUpdate, ...donorFields };
        if (firstTime) {
          // The first donation makes the applicant an active donor; the older
          // screening / collection fields stay filled for the screens that read them.
          Object.assign(donorUpdate, {
            screening,
            screeningStatus: "completed",
            collection: { date: visit.collectionDate, units: Number(visit.units), status: "completed", recordedAt: new Date().toISOString(), recordedBy: adminUser.uid, donationId },
            collectionStatus: "completed",
            donorActivationStatus: "active",
            isDonor: true,
            activatedAt: serverTimestamp(),
            activatedBy: adminUser.uid,
          });
          userUpdate = { ...userUpdate, isDonor: true, donorActivationStatus: "active", donorActivatedAt: serverTimestamp() };
        }
      } else {
        if (visit.screeningResult === ScreeningResult.deferred && visit.deferredUntil) {
          donorUpdate.nextEligibleDonationDate = visit.deferredUntil;
          userUpdate.nextEligibleDonationDate = visit.deferredUntil;
        }
        if (firstTime) Object.assign(donorUpdate, { screening, screeningStatus: visit.screeningResult });
      }

      tx.update(donorRef, donorUpdate);
      if (userSnap.exists()) tx.update(userRef, userUpdate);
    });

    await logAdminAction(
      adminUser,
      passed ? "RECORD_DONATION" : "RECORD_SCREENING_NOT_PASSED",
      donorId,
      passed ? `Donation ${donationId}: ${visit.confirmedBloodType}, ${visit.units} unit(s). Next eligible ${nextDate}.` : `Screening ${visit.screeningResult}: ${notes}`
    );
    return { success: true, donationId, nextEligibleDonationDate: nextDate };
  } catch (error) {
    console.error("Could not record the visit:", error);
    return { success: false, error: error.message || "Could not record the visit." };
  }
}

const AVAILABILITY_MOVES = {
  // after the lab test
  [Availability.available]: [Availability.pendingLab],
  [Availability.notUsable]: [Availability.pendingLab, Availability.available],
  // nobody chose it (owner decision 2026-12-03): PRC keeps it as stock
  [Availability.prcStock]: [Availability.available],
};

/**
 * PRC sets a donation's availability (Official Workflow §3.6): Available
 * for matching after the lab, Not usable (reason), or moved to PRC stock
 * when no donor selection came. Assignment to a request is the donor's
 * Respond (W19/W20), not this.
 */
export async function setDonationAvailability(donationId, status, adminUser, note = "") {
  try {
    if (!adminUser?.uid) throw new Error("Admin authentication is required.");
    const allowedFrom = AVAILABILITY_MOVES[status];
    if (!allowedFrom) throw new Error("Choose a valid availability.");
    const text = String(note || "").trim();
    if (status !== Availability.available && !text) throw new Error("Give a short reason (kept by PRC).");
    await runTransaction(db, async (tx) => {
      const ref = doc(db, DONATIONS, donationId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("Donation not found.");
      const current = snap.data().availabilityStatus;
      if (!allowedFrom.includes(current)) throw new Error(`A donation that is "${current}" cannot be changed to "${status}".`);
      tx.update(ref, {
        availabilityStatus: status,
        availabilityNote: text,
        availabilityUpdatedAt: serverTimestamp(),
        availabilityUpdatedBy: adminUser.uid,
        ...(status === Availability.available ? { availableAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp(),
      });
    });
    await logAdminAction(adminUser, "SET_DONATION_AVAILABILITY", donationId, `${status}${text ? `: ${text}` : ""}`);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message || "Could not update the donation." };
  }
}

/**
 * PRC cannot use a donor's chosen donation for that request (the request
 * was cancelled, no longer needs it, or the final check before release
 * failed): the selection becomes "not_used" with a reason, the donation is
 * Available again for another request, and the donor is notified (owner
 * decision 2026-12-03). Only before PRC assessed the collection.
 */
export async function returnDonation(requestId, offerId, adminUser, reason) {
  try {
    if (!adminUser?.uid) throw new Error("Admin authentication is required.");
    const text = String(reason || "").trim();
    if (!text) throw new Error("Give the reason the donor will see (e.g. The request was cancelled).");
    await runTransaction(db, async (tx) => {
      const requestRef = doc(db, "blood_requests", requestId);
      const offerRef = doc(db, "blood_requests", requestId, "offers", offerId);
      const requestSnap = await tx.get(requestRef);
      const offerSnap = await tx.get(offerRef);
      if (!requestSnap.exists() || !offerSnap.exists()) throw new Error("Request or selection not found.");
      const offer = offerSnap.data();
      if (!offer.donationId || norm(offer.status) !== "donated") throw new Error("Only a donor's chosen donation can be returned.");
      const collections = requestSnap.data().donorCollections || {};
      if (collections[offerId]) throw new Error("PRC already assessed this donation for the request. Use the request's fulfillment steps instead.");
      const donationRef = doc(db, DONATIONS, offer.donationId);
      const donationSnap = await tx.get(donationRef);
      if (!donationSnap.exists()) throw new Error("Donation not found.");
      const donation = donationSnap.data();
      tx.update(offerRef, { status: "not_used", notUsedReason: text, notUsedAt: serverTimestamp(), notUsedBy: adminUser.uid, updatedAt: serverTimestamp() });
      tx.update(donationRef, {
        availabilityStatus: Availability.available,
        allocatedRequestId: null,
        offerId: null,
        returnedFrom: [...(Array.isArray(donation.returnedFrom) ? donation.returnedFrom : []), { requestId, reason: text, at: new Date().toISOString() }],
        updatedAt: serverTimestamp(),
      });
      const codes = Array.isArray(requestSnap.data().matchedDonorCodes) ? requestSnap.data().matchedDonorCodes : [];
      tx.update(requestRef, { matchedDonorCodes: codes.filter((c) => c !== offer.donorCode), updatedAt: serverTimestamp() });
    });
    await logAdminAction(adminUser, "RETURN_DONATION", requestId, `Selection ${offerId} not used: ${text}`);
    return { success: true };
  } catch (error) {
    console.error("Could not return the donation:", error);
    return { success: false, error: error.message || "Could not return the donation." };
  }
}
