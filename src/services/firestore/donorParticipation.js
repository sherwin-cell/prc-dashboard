// An active donor who does not want to donate (app: My Donor Application).
//
// - donorPause { paused, since, until? }: the donor's own "not available for
//   now". No PRC approval; PRC only sees it. A PRC medical hold is separate.
// - withdrawalRequest { reason, requestedAt, requestedBy, status }: the donor
//   asks to stop being a donor. PRC confirms (donorActivationStatus
//   "withdrawn", no longer a donor; donation history kept) or declines with
//   a reason. The backend notifies the donor of the decision.

import { doc, runTransaction, serverTimestamp, Timestamp } from "firebase/firestore";
import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";

const norm = (value) => String(value ?? "").trim().toLowerCase();
const toDate = (value) => (value?.toDate ? value.toDate() : value ? new Date(value) : null);

/** { until: Date|null } while the donor has paused donating, else null. */
export function donorPauseOf(donor, now = new Date()) {
  const pause = donor?.donorPause;
  if (!pause || pause.paused !== true) return null;
  const until = toDate(pause.until);
  if (until && until <= now) return null;
  return { until, since: toDate(pause.since) };
}

export const pendingWithdrawalOf = (donor) =>
  norm(donor?.withdrawalRequest?.status) === "pending" ? donor.withdrawalRequest : null;

export const isWithdrawnDonor = (donor) => norm(donor?.donorActivationStatus) === "withdrawn";

async function decide(donorId, adminUser, decision, note) {
  if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
  const text = String(note || "").trim();
  if (decision === "declined" && !text) throw new Error("Give the donor a reason for keeping them as a donor.");
  const donorRef = doc(db, "donors", donorId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(donorRef);
    if (!snap.exists()) throw new Error("Donor not found.");
    const pending = pendingWithdrawalOf(snap.data());
    if (!pending) throw new Error("This donor has no request to stop being a donor waiting for PRC.");
    const decided = { ...pending, status: decision, decidedAt: Timestamp.now(), decidedBy: adminUser.uid, decisionNote: text };
    tx.update(donorRef, {
      withdrawalRequest: decided,
      ...(decision === "approved"
        ? {
            donorActivationStatus: "withdrawn",
            isDonor: false,
            isAvailableForDonation: false,
            withdrawnAt: serverTimestamp(),
            withdrawnBy: adminUser.uid,
          }
        : {}),
      updatedAt: serverTimestamp(),
    });
  });
  await logAdminAction(
    adminUser,
    decision === "approved" ? "APPROVE_DONOR_WITHDRAWAL" : "DECLINE_DONOR_WITHDRAWAL",
    donorId,
    decision === "approved" ? `Donor withdrawn at their request${text ? `: ${text}` : ""}` : `Withdrawal declined: ${text}`
  );
  return { success: true };
}

export async function approveDonorWithdrawal(donorId, adminUser, note = "") {
  try {
    return await decide(donorId, adminUser, "approved", note);
  } catch (error) {
    console.error("Could not confirm the withdrawal:", error);
    return { success: false, error: error.message || "Could not confirm the request." };
  }
}

export async function declineDonorWithdrawal(donorId, adminUser, note) {
  try {
    return await decide(donorId, adminUser, "declined", note);
  } catch (error) {
    console.error("Could not decline the withdrawal:", error);
    return { success: false, error: error.message || "Could not decline the request." };
  }
}
