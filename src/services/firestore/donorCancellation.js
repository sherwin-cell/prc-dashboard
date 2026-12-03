// Donor application cancellation (Official Workflow §3.2, W12).
//
// The applicant asks from the app (donors/{uid}: status
// cancellation_requested, cancellationRequest { reason, requestedAt,
// requestedBy, status: "pending", previousStatus }). PRC either confirms it
// (status cancelled; PRC decides whether the applicant may apply again) or
// declines it (the previous status comes back). Every decision is added to
// cancellationHistory and the backend notifies the applicant.

import { arrayUnion, doc, runTransaction, serverTimestamp, Timestamp } from "firebase/firestore";
import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";
import { DONOR_APPLICATION_HISTORY, closedApplicationEntry, historyIdOf } from "./donorApplicationHistory";

export const DONOR_CANCELLATION_REQUESTED = "cancellation_requested";
export const DONOR_CANCELLED = "cancelled";

const norm = (value) => String(value ?? "").trim().toLowerCase();

export const donorApplicationStatusOf = (donor) =>
  norm(donor?.applicationStatus || donor?.donorStatus || donor?.status || "pending");

/** The cancellation request PRC must decide now, or null. */
export const pendingDonorCancellationOf = (donor) =>
  donorApplicationStatusOf(donor) === DONOR_CANCELLATION_REQUESTED && norm(donor?.cancellationRequest?.status) === "pending"
    ? donor.cancellationRequest
    : null;

/** Status to restore when PRC declines (never cancellation_requested). */
export const statusBeforeDonorCancellationOf = (donor) => {
  const previous = norm(donor?.cancellationRequest?.previousStatus);
  return previous === "pending" || previous === "approved" ? previous : "pending";
};

async function decide(donorId, adminUser, decision, { note = "", reapplicationAllowed = null } = {}) {
  if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
  const text = String(note || "").trim();
  if (decision === "declined" && !text) throw new Error("Give the applicant a reason for keeping the application open.");
  if (decision === "approved" && typeof reapplicationAllowed !== "boolean") {
    throw new Error("Choose whether the applicant may apply again (Yes or No).");
  }
  const donorRef = doc(db, "donors", donorId);
  let restored = null;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(donorRef);
    if (!snap.exists()) throw new Error("Donor application not found.");
    const donor = snap.data();
    const pending = pendingDonorCancellationOf(donor);
    if (!pending) throw new Error("There is no cancellation request waiting for PRC on this application.");
    if (decision === "approved" && (donor.isDonor === true || donor.donorActivationStatus === "active")) {
      throw new Error("This donor is already active (screened and collected): the application can no longer be cancelled. Keep it open.");
    }

    const decidedAt = Timestamp.now(); // array entries cannot hold server timestamps
    const decided = {
      ...pending,
      status: decision,
      decidedAt,
      decidedBy: adminUser.uid,
      decisionNote: text,
    };
    const status = decision === "approved" ? DONOR_CANCELLED : statusBeforeDonorCancellationOf(donor);
    restored = status;
    if (decision === "approved") {
      // The cancelled application stays in History (Official Workflow §3.2).
      tx.set(
        doc(db, DONOR_APPLICATION_HISTORY, historyIdOf(donorId, donor)),
        closedApplicationEntry(donorId, donor, {
          outcome: "cancelled",
          reason: pending.reason,
          prcNote: text,
          reapplicationAllowed,
          adminUser,
        })
      );
    }
    tx.update(donorRef, {
      applicationStatus: status,
      donorStatus: status,
      status,
      cancellationRequest: decided,
      cancellationHistory: arrayUnion(decided),
      ...(decision === "approved"
        ? {
            reapplicationAllowed,
            // A cancelled applicant is not available to donate.
            isAvailableForDonation: false,
            cancelledAt: serverTimestamp(),
            cancelledBy: adminUser.uid,
          }
        : {}),
      updatedAt: serverTimestamp(),
    });
  });
  await logAdminAction(
    adminUser,
    decision === "approved" ? "APPROVE_DONOR_APPLICATION_CANCELLATION" : "DECLINE_DONOR_APPLICATION_CANCELLATION",
    donorId,
    decision === "approved"
      ? `Donor application cancelled${text ? `: ${text}` : ""}. Reapplication allowed: ${reapplicationAllowed ? "Yes" : "No"}`
      : `Cancellation declined, application back to ${restored}: ${text}`
  );
  return { success: true, status: restored };
}

/** PRC confirms: the application is cancelled (it stays in History). */
export async function approveDonorCancellation(donorId, adminUser, { note = "", reapplicationAllowed } = {}) {
  try {
    return await decide(donorId, adminUser, "approved", { note, reapplicationAllowed });
  } catch (error) {
    console.error("Could not confirm the donor cancellation:", error);
    return { success: false, error: error.message || "Could not confirm the cancellation." };
  }
}

/** PRC declines: the application returns to its previous status. */
export async function declineDonorCancellation(donorId, adminUser, note) {
  try {
    return await decide(donorId, adminUser, "declined", { note });
  } catch (error) {
    console.error("Could not decline the donor cancellation:", error);
    return { success: false, error: error.message || "Could not decline the cancellation." };
  }
}
