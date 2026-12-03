/**
 * Previous donor applications (Official Workflow §3.2: "Previous
 * applications remain available in History"; "The cancelled application
 * remains in History").
 *
 * donors/{uid} holds only the latest application: reapplying replaces it.
 * So when PRC closes an application (rejects it, or confirms its
 * cancellation) it also writes a copy that is never changed afterwards:
 *
 * donor_application_history/{uid}_{applicationKey}: userId, outcome
 * ('rejected' | 'cancelled'), reason, prcNote?, reapplicationAllowed,
 * bloodType (as declared), confirmedBloodType? (PRC), applicationKey, appliedAt, decidedAt, decidedBy.
 *
 * applicationKey is the submission time in milliseconds, the same key the
 * app uses to avoid listing the latest application twice.
 */
import { serverTimestamp } from "firebase/firestore";

export const DONOR_APPLICATION_HISTORY = "donor_application_history";

const millisOf = (value) => {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
};

/** The submission time of the application, in ms ("0" when unknown). */
export const applicationKeyOf = (donor) =>
  String(millisOf(donor?.appliedForDonorAt) ?? millisOf(donor?.createdAt) ?? 0);

export const historyIdOf = (donorId, donor) => `${donorId}_${applicationKeyOf(donor)}`;

/** The copy to keep for an application PRC just closed. */
export function closedApplicationEntry(donorId, donor, { outcome, reason, prcNote = "", reapplicationAllowed, adminUser }) {
  return {
    userId: donor?.userId || donorId,
    outcome,
    reason: String(reason || "").trim(),
    ...(String(prcNote || "").trim() ? { prcNote: String(prcNote).trim() } : {}),
    reapplicationAllowed: reapplicationAllowed === true,
    bloodType: donor?.bloodType || "",
    // PRC's blood typing at the visit (§3.4), when it happened.
    ...(donor?.confirmedBloodType ? { confirmedBloodType: donor.confirmedBloodType } : {}),
    applicationKey: applicationKeyOf(donor),
    appliedAt: donor?.appliedForDonorAt || donor?.createdAt || null,
    decidedAt: serverTimestamp(),
    decidedBy: adminUser?.uid || "",
  };
}
