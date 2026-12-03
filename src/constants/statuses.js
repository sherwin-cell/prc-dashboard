// Status values stored in Firestore.
//
// Keep these in sync with the mobile app (blood_connect/lib/core/constants/
// statuses.dart) and firestore.rules. They are persisted data: never rename a
// value without migrating the documents that already use it.

const norm = (status) => String(status ?? "").trim().toLowerCase();

// blood_requests/{id}.status
// pending → approved/active → matched → fulfilled,
// with cancelled / rejected / expired as terminal states.
export const RequestStatus = {
  pending: "pending",
  approved: "approved",
  active: "active", // legacy alias of approved
  matched: "matched",
  // PRC confirmed blood is ready for release; the requester follows PRC's
  // pickup arrangements within the pickup window (Step 4).
  readyForPickup: "ready_for_pickup",
  // The requester asked to cancel; PRC is reviewing it (Official Workflow
  // §2.3). cancellationRequest.previousStatus is restored if PRC declines.
  // Not open: no offer approvals, PRC stock or fulfillment until PRC decides.
  cancellationRequested: "cancellation_requested",
  fulfilled: "fulfilled",
  cancelled: "cancelled", // withdrawn by the requester
  rejected: "rejected",
  expired: "expired",
  // Legacy only: older admin builds overwrote status with "archived", which
  // the mobile app and backend do not know. Archiving now sets the admin-only
  // `archived: true` flag and keeps the real status. Never write this value.
  archived: "archived",
};

const REQUEST_OPEN = [
  RequestStatus.approved,
  RequestStatus.active,
  RequestStatus.matched,
  RequestStatus.readyForPickup,
];
const REQUEST_CLOSED = [
  RequestStatus.fulfilled,
  RequestStatus.cancelled,
  RequestStatus.rejected,
  RequestStatus.expired,
  RequestStatus.archived,
];

/** Approved by PRC and still waiting for blood: offers can be handled and it can be fulfilled. */
export const isRequestOpen = (status) => REQUEST_OPEN.includes(norm(status));

/** No further PRC action makes sense on this request. */
export const isRequestClosed = (status) => REQUEST_CLOSED.includes(norm(status));

/**
 * Finished requests PRC may archive or delete. Their request_summaries entry
 * is already closed (fulfilled/cancelled/expired) or never existed (rejected),
 * so donors no longer see them.
 */
const REQUEST_ARCHIVABLE = [
  RequestStatus.fulfilled,
  RequestStatus.cancelled,
  RequestStatus.rejected,
  RequestStatus.expired,
];
export const canArchiveRequest = (status) => REQUEST_ARCHIVABLE.includes(norm(status));

/** Hidden from the active list: the admin-only flag, or the legacy status value. */
export const isRequestArchived = (request) =>
  request?.archived === true || norm(request?.status) === RequestStatus.archived;

export const requestStatusLabel = (status) => {
  switch (norm(status)) {
    case "":
    case RequestStatus.pending:
      return "Pending review";
    // Official Workflow name. "matched" (all units covered by confirmed
    // donors) is not a workflow status; coverage is shown as progress.
    case RequestStatus.approved:
    case RequestStatus.active:
    case RequestStatus.matched:
      return "Approved";
    case RequestStatus.readyForPickup:
      return "Ready for pickup";
    case RequestStatus.cancellationRequested:
      return "Cancellation requested";
    case RequestStatus.fulfilled:
      return "Fulfilled";
    case RequestStatus.cancelled:
      return "Cancelled";
    case RequestStatus.rejected:
      return "Rejected";
    case RequestStatus.expired:
      return "Expired";
    case RequestStatus.archived:
      return "Archived";
    default:
      return status;
  }
};

/**
 * Label for a request, not just a status: a fulfilled request with fewer
 * units released than requested reads "Completed — Partially Fulfilled"
 * (some units released) or "Closed — No Units Released" (none released)
 * (Step 4). Requests closed before Step 4 have no fulfillment record and
 * keep "Fulfilled".
 */
export const PARTIALLY_FULFILLED_LABEL = "Completed — Partially Fulfilled";
export const NO_UNITS_RELEASED_LABEL = "Closed — No Units Released";

export const requestStateLabel = (request) => {
  const status = norm(request?.status);
  const released = releasedUnitsOf(request);
  const needed = unitsNeededOf(request);
  if (status === RequestStatus.fulfilled && request?.fulfillment && released < needed) {
    return released > 0 ? PARTIALLY_FULFILLED_LABEL : NO_UNITS_RELEASED_LABEL;
  }
  // Released units stay on the record when PRC approves a cancellation.
  if ((status === RequestStatus.cancelled || status === RequestStatus.expired) && released > 0) {
    return `${requestStatusLabel(status)} — ${released} of ${needed} released`;
  }
  return requestStatusLabel(request?.status);
};

/** Released units as "2 of 3", or "" when nothing was released (Step 4). */
export const releasedProgressOf = (request) => {
  const released = releasedUnitsOf(request);
  return released > 0 ? `${released} of ${unitsNeededOf(request)} released` : "";
};

export const requestStatusClasses = (status) => {
  switch (norm(status)) {
    case RequestStatus.readyForPickup:
      return "bg-teal-100 text-teal-800";
    case RequestStatus.approved:
    case RequestStatus.active:
    case RequestStatus.matched:
      return "bg-emerald-100 text-emerald-800";
    case RequestStatus.fulfilled:
      return "bg-blue-100 text-blue-800";
    case RequestStatus.rejected:
      return "bg-rose-100 text-rose-800";
    case RequestStatus.cancelled:
    case RequestStatus.expired:
    case RequestStatus.archived:
      return "bg-gray-200 text-gray-700";
    default:
      return "bg-amber-100 text-amber-800";
  }
};

// blood_requests/{id}/offers/{offerId}.status
// pending → approved (PRC confirmed) → donated,
// with rejected (PRC declined) / withdrawn (donor) as terminal states.
export const OfferStatus = {
  pending: "pending",
  approved: "approved",
  rejected: "rejected",
  withdrawn: "withdrawn",
  donated: "donated",
  legacyAccepted: "accepted", // older requester-side "Accept"; counts as approved
  // A donor's chosen donation PRC could not use for this request; the
  // donation is available again (Official Workflow §4.5, owner decision).
  notUsed: "not_used",
};

/** PRC confirmed the match but the donation is not recorded yet. */
export const isOfferConfirmed = (status) =>
  [OfferStatus.approved, OfferStatus.legacyAccepted].includes(norm(status));

export const isOfferPending = (status) => norm(status || OfferStatus.pending) === OfferStatus.pending;

/**
 * Offers that cover a unit of the request: PRC confirmed (approved / legacy
 * accepted) or already donated. Same as OfferStatus.isConfirmed in the app.
 */
export const countsTowardMatch = (status) =>
  isOfferConfirmed(status) || norm(status) === OfferStatus.donated;

/** Units the request needs. */
export const unitsNeededOf = (request) =>
  Math.max(1, Number(request?.unitsRequired ?? request?.unitsNeeded ?? 1) || 1);

/** Units PRC reserved from its own stock (latest PRC stock notice). */
export const reservedUnitsOf = (request) =>
  Math.max(0, Number(request?.prcStock?.reservedUnits) || 0);

/**
 * Units still to come from donors after PRC's reservation (Chapter 1:
 * "matching applies to the outstanding units"). Same as outstanding_units in
 * blood_connect_backend (prc_stock/model.py).
 */
export const outstandingUnitsOf = (request) =>
  // Step 4: units already released to the requester (from stock AND from
  // donors) are no longer outstanding: N - S - Rs - Rd.
  Math.max(0, unitsNeededOf(request) - reservedUnitsOf(request) - releasedUnitsOf(request));

/**
 * Units released to the requester (Step 4): fulfillment.releasedFromStock +
 * releasedFromDonors, whole numbers only (anything else counts as 0), the
 * same as fulfillment.js, the backend and firestore.rules releasedUnits().
 */
export function releasedUnitsOf(request) {
  const f = request?.fulfillment;
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  return n(f?.releasedFromStock) + n(f?.releasedFromDonors);
}

// ---------------------------------------------------------------------------
// Cancellation (X2)
// ---------------------------------------------------------------------------

/**
 * Statuses the requester may ask PRC to cancel from (firestore.rules
 * cancellableRequestStatuses). Every cancellation is reviewed by PRC (W8).
 */
const REQUEST_CANCELLABLE = [
  RequestStatus.pending,
  RequestStatus.approved,
  RequestStatus.active,
  RequestStatus.matched,
  RequestStatus.readyForPickup,
];
export const isRequestCancellable = (status) => REQUEST_CANCELLABLE.includes(norm(status));

// blood_requests/{id}.cancellationRequest.status
export const CancellationRequestStatus = {
  pending: "pending",
  approved: "approved",
  declined: "declined",
};

// offers/{id}.rejectionReason when PRC closes an offer because the request closed.
export const OfferClosedReason = {
  requestFulfilled: "request_fulfilled",
  requestCancelled: "request_cancelled",
  // The request was deleted; the backend closed the offer (request_cleanup.py).
  requestRemoved: "request_removed",
};

export const CancellationReviewReason = {
  confirmedDonor: "confirmed_donor",
  prcStock: "prc_stock",
  readyForPickup: "ready_for_pickup",
  unitsReleased: "units_released",
};

export const cancellationReviewLabel = (reason) =>
  ({
    [CancellationReviewReason.confirmedDonor]: "A donor has been confirmed by PRC",
    [CancellationReviewReason.prcStock]: "PRC has reserved blood from its stock",
    [CancellationReviewReason.readyForPickup]: "Blood is ready for pickup",
    [CancellationReviewReason.unitsReleased]: "Blood has already been released for this request",
  })[reason] || reason;

/**
 * What PRC has already committed to this request, shown when PRC reviews a
 * cancellation (every cancellation is reviewed, W8; empty means nothing is
 * committed yet). Same as RequestCancellation.reviewReasons in the app: a
 * PRC-confirmed donor (matchedDonorCodes, or status matched), a CURRENT PRC
 * reservation (prcStock.reservedUnits is a number > 0; prcStockNotices is
 * only the notice log), ready for pickup, or units already released.
 */
export function cancellationReviewReasons(request) {
  const reasons = [];
  const status = norm(request?.status);
  const codes = request?.matchedDonorCodes;
  if ((Array.isArray(codes) && codes.length > 0) || status === RequestStatus.matched) {
    reasons.push(CancellationReviewReason.confirmedDonor);
  }
  const reserved = request?.prcStock?.reservedUnits;
  if (typeof reserved === "number" && reserved > 0) reasons.push(CancellationReviewReason.prcStock);
  if (status === RequestStatus.readyForPickup) reasons.push(CancellationReviewReason.readyForPickup);
  if (releasedUnitsOf(request) > 0) reasons.push(CancellationReviewReason.unitsReleased);
  return reasons;
}

export const needsCancellationReview = (request) => cancellationReviewReasons(request).length > 0;

/**
 * The requester's cancellation request waiting for PRC, or null. The request
 * shows cancellation_requested while PRC reviews it (W8); requests asked
 * before W8 kept their status with a pending cancellationRequest and still
 * count until PRC decides.
 */
export const pendingCancellationOf = (request) =>
  norm(request?.cancellationRequest?.status) === CancellationRequestStatus.pending &&
  (norm(request?.status) === RequestStatus.cancellationRequested || isRequestCancellable(request?.status))
    ? request.cancellationRequest
    : null;

/**
 * The status PRC restores when it declines a cancellation (W8): the
 * request's status before the requester asked, or null for requests asked
 * before W8 (their status never changed). Only a cancellable status is
 * accepted, so a bad value can never reopen a closed request.
 */
export const statusBeforeCancellationOf = (request) => {
  if (norm(request?.status) !== RequestStatus.cancellationRequested) return null;
  const previous = norm(request?.cancellationRequest?.previousStatus);
  return isRequestCancellable(previous) ? previous : RequestStatus.active;
};

export const offerStatusLabel = (status, rejectionReason) => {
  switch (norm(status)) {
    case OfferStatus.notUsed:
      return "Not used for this request";
    case "":
    case OfferStatus.pending:
      return "Waiting for PRC";
    case OfferStatus.approved:
    case OfferStatus.legacyAccepted:
      return "Confirmed by PRC";
    case OfferStatus.rejected:
      return norm(rejectionReason) === OfferClosedReason.requestCancelled
        ? "Closed: request cancelled"
        : norm(rejectionReason) === OfferClosedReason.requestRemoved
          ? "Closed: request removed"
          : "Declined";
    case OfferStatus.withdrawn:
      return "Withdrawn by donor";
    case OfferStatus.donated:
      return "Donated";
    default:
      return status;
  }
};

export const offerStatusClasses = (status) => {
  switch (norm(status)) {
    case OfferStatus.approved:
    case OfferStatus.legacyAccepted:
      return "bg-emerald-100 text-emerald-800";
    case OfferStatus.donated:
      return "bg-blue-100 text-blue-800";
    case OfferStatus.rejected:
      return "bg-rose-100 text-rose-800";
    case OfferStatus.withdrawn:
    case OfferStatus.notUsed:
      return "bg-gray-200 text-gray-700";
    default:
      return "bg-amber-100 text-amber-800";
  }
};

// users/{uid}.faceVerification.result
// verified / failed: written by blood_connect_backend (automatic face match).
// approved_by_admin / rejected_by_admin: written by PRC here.
// Keep in sync with FaceVerificationResult in statuses.dart.
export const FaceVerificationResult = {
  verified: "verified",
  failed: "failed",
  approvedByAdmin: "approved_by_admin",
  rejectedByAdmin: "rejected_by_admin",
};

/**
 * Where a user stands on identity verification:
 * "verified" | "needs_review" (automatic face match failed; shown as "Face match
 * failed", no PRC action) | "rejected" (legacy PRC decision) | "not_started".
 */
export const faceReviewState = (user) => {
  const result = norm(user?.faceVerification?.result);
  if (user?.faceVerified === true) return "verified";
  if (result === FaceVerificationResult.rejectedByAdmin) return "rejected";
  if (result === FaceVerificationResult.failed) return "needs_review";
  return "not_started";
};

export const faceReviewLabel = (state) =>
  ({
    verified: "Verified",
    needs_review: "Face match failed",
    rejected: "Rejected (legacy PRC decision)",
    not_started: "Not verified",
  })[state] || "Not verified";

export const faceReviewClasses = (state) =>
  ({
    verified: "bg-emerald-100 text-emerald-800",
    needs_review: "bg-amber-100 text-amber-800",
    rejected: "bg-rose-100 text-rose-800",
  })[state] || "bg-gray-100 text-gray-700";

// face_verification_attempts/{id}.outcome (blood_connect_backend Code values)
export const faceAttemptLabel = (outcome) =>
  ({
    verified: "Matched",
    not_matched: "Did not match",
    already_verified: "Already verified",
    id_required: "No ID on file",
    invalid_id_image_url: "ID image not on PRC Cloudinary",
    invalid_selfie: "Invalid selfie",
    selfie_too_large: "Selfie too large",
    not_configured: "Server not configured",
    attempt_limit: "Face verification locked (too many failed attempts)",
    id_check_limit: "ID verification locked",
    id_check_required: "ID not checked yet (not counted)",
    server_busy: "Server busy, retry (not counted)",
    id_image_unavailable: "ID image unavailable",
    no_face_in_selfie: "No face in selfie",
    no_face_in_id: "No face on ID (user retakes ID)",
    matcher_unavailable: "Matcher unavailable",
    upload_failed: "Selfie upload failed",
    profile_incomplete: "Profile incomplete",
    id_resubmit_required: "ID needs resubmission",
    id_number_unreadable: "ID number unreadable (user retakes ID, not counted)",
    birthday_unreadable: "Date of birth unreadable (user retakes ID, not counted)",
    name_unreadable: "Name unreadable (user retakes ID, not counted)",
    address_unreadable: "Address unreadable (user retakes ID, not counted)",
    id_profile_mismatch: "ID does not match profile",
    id_unreadable: "ID unreadable (not counted)",
    identity_check_unavailable: "ID reader unavailable",
    duplicate_id: "ID registered to another account",
  })[norm(outcome)] || outcome || "Unknown";

// id_verifications/{uid}.identityCheck.result: the backend read the ID,
// compared its name, date of birth and (for IDs that print one) address with
// the profile, and read its ID number.
export const identityCheckLabel = (result) =>
  ({
    match: "Matches profile",
    name_mismatch: "Name does not match profile",
    name_unreadable: "Name could not be read",
    birthday_mismatch: "Date of birth does not match profile",
    birthday_unreadable: "Date of birth could not be read",
    address_mismatch: "Address does not match profile",
    address_unreadable: "Address could not be read",
    id_number_mismatch: "ID number not found on ID",
    unreadable: "ID could not be read",
    profile_incomplete: "Profile incomplete",
    duplicate_id: "ID registered to another account",
    id_number_unreadable: "ID number could not be read",
  })[norm(result)] || (result ? result : "Not checked yet");

// donors/{uid} application status: applicationStatus, then donorStatus,
// then status (the same precedence as the backend). The app knows pending /
// approved / rejected only (DonorStatus in statuses.dart).
export const donorApplicationStatus = (donor) =>
  norm(donor?.applicationStatus || donor?.donorStatus || donor?.status || "pending");

/**
 * Archived donor applications are hidden from PRC's lists. Current archives
 * use the admin-only `archived: true` flag and keep the real status; older
 * admin builds overwrote the status fields with "archived" (legacy).
 */
export const isDonorLegacyArchived = (donor) =>
  [donor?.applicationStatus, donor?.donorStatus, donor?.status].some((v) => norm(v) === "archived");

export const isDonorArchived = (donor) => donor?.archived === true || isDonorLegacyArchived(donor);

/**
 * Only rejected applications may be archived or deleted: the donor already
 * sees the decision (and PRC's reason) in the app. Pending applications must
 * be reviewed first, and approved donors are managed through availability.
 */
export const canArchiveDonor = (donor) =>
  donor?.donorActivationStatus !== "active" && donorApplicationStatus(donor) === "rejected";
