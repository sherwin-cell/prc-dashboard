// User Management (Official Workflow §6.2 #8): registered accounts, their
// identity verification status (done automatically by Blood-Connect, never
// approved by PRC) and related records (blood requests, donor application).

import { donorApplicationStatus, faceReviewState, identityCheckLabel } from "../../constants/statuses";
import { userMatchesSearch } from "./userSearch";

const VERIFICATION = {
  verified: { label: "Verified", classes: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  face_failed: { label: "Face check failed", classes: "bg-amber-50 text-amber-800 ring-amber-200" },
  not_verified: { label: "Not verified", classes: "bg-gray-100 text-gray-600 ring-gray-200" },
};

/** { state, label, classes } of a user's automatic verification. */
export function verificationOf(user) {
  const s = faceReviewState(user);
  const state = s === "verified" ? "verified" : s === "needs_review" ? "face_failed" : "not_verified";
  return { state, ...VERIFICATION[state] };
}

/**
 * The three verification steps (§1.2): ID check against the Complete
 * Profile, face check against the ID photo, then verified.
 * status: done | failed | waiting.
 */
export function verificationSteps(user, idSubmission) {
  const check = idSubmission?.data?.identityCheck;
  const verified = verificationOf(user).state === "verified";
  const idStep = verified || check?.passed === true
    ? { status: "done", detail: "ID matches the profile" }
    : check && check.passed !== true
      ? { status: "failed", detail: identityCheckLabel(check.result) }
      : { status: "waiting", detail: idSubmission?.submitted ? "ID saved, not checked yet" : "No ID submitted yet" };
  const faceStep = verified
    ? { status: "done", detail: "Face matches the ID photo" }
    : verificationOf(user).state === "face_failed"
      ? { status: "failed", detail: "Face did not match the ID photo" }
      : { status: "waiting", detail: "Not done yet" };
  return [
    { label: "ID check", ...idStep },
    { label: "Face check", ...faceStep },
    { label: "Verified", status: verified ? "done" : "waiting", detail: verified ? "Main services unlocked" : "Waiting for both checks" },
  ];
}

const DONOR_LABEL = {
  pending: "Donor application under review",
  approved: "Donor application approved",
  rejected: "Donor application not approved",
  cancellation_requested: "Donor cancellation requested",
  cancelled: "Donor application cancelled",
};

const donorLabelOf = (donor) => {
  if (!donor) return null;
  if (donor.isDonor === true && donorApplicationStatus(donor) === "approved") return "Active donor";
  return DONOR_LABEL[donorApplicationStatus(donor)] || "Donor application";
};

/** Users (admins left out) with their request count and donor record. */
export function buildUserRows(users, donors = [], requests = []) {
  const donorById = new Map(donors.map((d) => [d.id, d]));
  const requestCount = new Map();
  for (const r of requests) {
    const owner = r.requesterId || r.userId;
    if (owner) requestCount.set(owner, (requestCount.get(owner) || 0) + 1);
  }
  return users
    .filter((u) => u.role !== "admin")
    .map((u) => {
      const donor = donorById.get(u.uid) || null;
      return {
        ...u,
        verification: verificationOf(u),
        requestCount: requestCount.get(u.uid) || 0,
        donor,
        donorLabel: donorLabelOf(donor),
        // PRC's blood typing wins over what the user typed (§3.4).
        bloodType: donor?.confirmedBloodType || u.confirmedBloodType || u.bloodType || "",
      };
    });
}

export function countUsers(rows) {
  const counts = { all: rows.length, verified: 0, not_verified: 0, face_failed: 0 };
  for (const r of rows) counts[r.verification.state] += 1;
  return counts;
}

/** state: all | verified | not_verified | face_failed; role: all | requesters | donors. */
export function filterUserRows(rows, { state = "all", role = "all", term = "" } = {}) {
  return rows.filter(
    (r) =>
      (state === "all" || r.verification.state === state) &&
      (role === "all" || (role === "requesters" ? r.requestCount > 0 : r.donor != null)) &&
      userMatchesSearch(r, term)
  );
}

export function initialsOf(user) {
  const name = String(user?.fullName || user?.name || user?.email || "").trim();
  if (!name) return "?";
  const parts = name.split(/\s+/).filter(Boolean);
  const first = parts[0][0];
  const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return `${first}${last}`.toUpperCase();
}
