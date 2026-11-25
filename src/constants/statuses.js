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
    case RequestStatus.approved:
    case RequestStatus.active:
      return "Open to donors";
    case RequestStatus.matched:
      return "Donor matched";
    case RequestStatus.readyForPickup:
      return "Ready for pickup";
    case RequestStatus.fulfilled:
      return "Fulfilled";
    case RequestStatus.cancelled:
      return "Cancelled by requester";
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

/** Statuses the requester may still cancel from (firestore.rules cancellableRequestStatuses). */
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
 * Why cancelling this request needs PRC's review (empty: the requester may
 * cancel directly). Same as bloodCommitted() in firestore.rules and
 * RequestCancellation in the app: a PRC-confirmed donor (matchedDonorCodes,
 * or status matched), a CURRENT PRC reservation (prcStock.reservedUnits is a
 * number > 0; prcStockNotices is only the notice log), or ready for pickup.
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

/** The requester's cancellation request waiting for PRC, or null. */
export const pendingCancellationOf = (request) =>
  norm(request?.cancellationRequest?.status) === CancellationRequestStatus.pending &&
  isRequestCancellable(request?.status)
    ? request.cancellationRequest
    : null;

export const offerStatusLabel = (status, rejectionReason) => {
  switch (norm(status)) {
    case "":
    case OfferStatus.pending:
      return "Waiting for PRC";
    case OfferStatus.approved:
    case OfferStatus.legacyAccepted:
      return "Confirmed by PRC";
    case OfferStatus.rejected:
      return norm(rejectionReason) === OfferClosedReason.requestCancelled
        ? "Closed: request cancelled"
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
 * "verified" | "needs_review" (automatic match failed) | "rejected" | "not_started".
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
    needs_review: "Needs review",
    rejected: "Rejected by PRC",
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
    attempt_limit: "Daily limit reached",
    id_image_unavailable: "ID image unavailable",
    no_face_in_selfie: "No face in selfie",
    no_face_in_id: "No face on ID",
    matcher_unavailable: "Matcher unavailable",
    upload_failed: "Selfie upload failed",
  })[norm(outcome)] || outcome || "Unknown";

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
