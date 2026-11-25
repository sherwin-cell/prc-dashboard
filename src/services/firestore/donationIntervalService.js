// Firestore side of donation intervals (see ./donationInterval.js for the
// selection rules): the PRC interval setting, per-donor overrides, and the
// explicit recalculation of a donor's current next eligible date.
//
// settings/donation (admin-only, shape checked in firestore.rules):
//   { intervals: { whole_blood: { months, status, confirmationNote,
//                                  updatedAt, updatedBy } } }
// Saving a setting never touches donation records: each donation keeps the
// interval it was given (offer / collection record).
import { deleteField, doc, onSnapshot, runTransaction, serverTimestamp } from "firebase/firestore";

import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";
import {
  DonationType,
  IntervalStatus,
  SETTINGS_PATH,
  recalculationPreview,
  validateIntervalInput,
  validateOverrideInput,
} from "./donationInterval";

const requireAdmin = (adminUser) => {
  if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
};

/** Live settings/donation (null when PRC has not saved one yet). */
export function subscribeToDonationSettings(callback, onError) {
  return onSnapshot(
    doc(db, ...SETTINGS_PATH),
    (snap) => callback(snap.exists() ? snap.data() : null),
    (error) => {
      console.error("Error loading donation settings:", error);
      onError?.(error);
    }
  );
}

/** Save the default interval for one donation type (whole blood today). */
export async function saveDonationInterval(
  { donationType = DonationType.wholeBlood, months, confirmed, confirmationNote },
  adminUser
) {
  try {
    requireAdmin(adminUser);
    const value = Number(months);
    const error = validateIntervalInput({ months: value, confirmed, confirmationNote });
    if (error) throw new Error(error);
    if (donationType !== DonationType.wholeBlood) {
      throw new Error("Only the whole-blood interval can be set until PRC approves other donation types.");
    }

    const ref = doc(db, ...SETTINGS_PATH);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const intervals = (snap.exists() && snap.data().intervals) || {};
      tx.set(ref, {
        intervals: {
          ...intervals,
          [donationType]: {
            months: value,
            status: confirmed ? IntervalStatus.confirmed : IntervalStatus.awaiting,
            confirmationNote: confirmed ? String(confirmationNote).trim() : "",
            updatedAt: serverTimestamp(),
            updatedBy: adminUser.uid,
          },
        },
      });
    });

    await logAdminAction(
      adminUser,
      "UPDATE_DONATION_INTERVAL",
      `settings/donation/${donationType}`,
      `${donationType} interval set to ${value} month(s); ` +
        (confirmed ? `confirmed by PRC (${String(confirmationNote).trim()})` : "awaiting PRC confirmation")
    );
    return { success: true };
  } catch (error) {
    console.error("Error saving donation interval:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Set or clear a donor's own interval. It applies to FUTURE donations only;
 * the current next eligible date changes only through
 * recalculateNextEligibleDate (explicit, with preview).
 */
export async function setDonorIntervalOverride(donorId, override, adminUser) {
  try {
    requireAdmin(adminUser);
    if (!donorId) throw new Error("Donor ID is required.");
    const donorRef = doc(db, "donors", donorId);
    let update;
    if (override === null) {
      update = {
        donationIntervalOverrideMonths: deleteField(),
        donationIntervalOverrideReason: deleteField(),
        donationIntervalOverrideBy: deleteField(),
        donationIntervalOverrideAt: deleteField(),
        updatedAt: serverTimestamp(),
      };
    } else {
      const months = Number(override.months);
      const error = validateOverrideInput({ months, reason: override.reason });
      if (error) throw new Error(error);
      update = {
        donationIntervalOverrideMonths: months,
        donationIntervalOverrideReason: String(override.reason).trim(),
        donationIntervalOverrideBy: adminUser.uid,
        donationIntervalOverrideAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(donorRef);
      if (!snap.exists()) throw new Error("Donor record not found.");
      tx.update(donorRef, update);
    });

    await logAdminAction(
      adminUser,
      override === null ? "CLEAR_DONOR_INTERVAL_OVERRIDE" : "SET_DONOR_INTERVAL_OVERRIDE",
      donorId,
      override === null
        ? "Donor interval override removed (future donations use the default)."
        : `Donor interval override: ${Number(override.months)} month(s). Reason: ${String(override.reason).trim()}`
    );
    return { success: true };
  } catch (error) {
    console.error("Error updating donor interval override:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Explicit admin action: recalculate a donor's CURRENT next eligible date
 * from their last donation with the interval that applies now. The caller
 * shows recalculationPreview first; `expectedTo` must still match when it
 * runs, so nothing changed underneath the confirmation. Donation records
 * (offers, collection) are left as they were.
 */
export async function recalculateNextEligibleDate(donorId, expectedTo, adminUser) {
  try {
    requireAdmin(adminUser);
    if (!donorId) throw new Error("Donor ID is required.");
    const donorRef = doc(db, "donors", donorId);
    const settingsRef = doc(db, ...SETTINGS_PATH);
    let preview = null;

    await runTransaction(db, async (tx) => {
      const donorSnap = await tx.get(donorRef);
      const settingsSnap = await tx.get(settingsRef);
      if (!donorSnap.exists()) throw new Error("Donor record not found.");
      const donor = donorSnap.data();
      const userRef = doc(db, "users", donor.userId || donorId);
      const userSnap = await tx.get(userRef);

      preview = recalculationPreview({
        settings: settingsSnap.exists() ? settingsSnap.data() : null,
        donor,
      });
      if (!preview) throw new Error("This donor has no valid last donation date to recalculate from.");
      if (preview.to !== expectedTo) {
        throw new Error("The donor's records or the interval changed. Review the new preview and confirm again.");
      }
      if (!preview.changes) throw new Error("The next eligible date is already up to date.");

      const fields = {
        nextEligibleDonationDate: preview.to,
        donationIntervalMonths: preview.interval.months,
        donationIntervalSource: preview.interval.source,
        updatedAt: serverTimestamp(),
      };
      tx.update(donorRef, {
        ...fields,
        nextEligibleRecalculatedAt: serverTimestamp(),
        nextEligibleRecalculatedBy: adminUser.uid,
        nextEligibleRecalculatedFrom: preview.from,
      });
      if (userSnap.exists()) tx.update(userRef, fields);
    });

    await logAdminAction(
      adminUser,
      "RECALCULATE_NEXT_ELIGIBLE_DATE",
      donorId,
      `Next eligible date ${preview.from || "(none)"} -> ${preview.to} ` +
        `(${preview.interval.months} months, ${preview.interval.source}, from last donation ${preview.lastDonationDate}).`
    );
    return { success: true, preview };
  } catch (error) {
    console.error("Error recalculating next eligible date:", error);
    return { success: false, error: error.message };
  }
}
