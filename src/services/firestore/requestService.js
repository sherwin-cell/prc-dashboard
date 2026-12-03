import {
  arrayUnion,
  collection,
  onSnapshot,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  runTransaction,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { logAdminAction } from '../auditService'; // Adjust relative path based on where auditService.js is located
import {
  CancellationRequestStatus,
  OfferClosedReason,
  OfferStatus,
  RequestStatus,
  canArchiveRequest,
  isOfferConfirmed,
  isOfferPending,
  isRequestCancellable,
  isRequestOpen,
  offerStatusLabel,
  pendingCancellationOf,
  releasedUnitsOf,
  requestStatusLabel,
  reservedUnitsOf,
  statusBeforeCancellationOf,
} from '../../constants/statuses';
import {
  SETTINGS_PATH,
  eligibilityAfterDonation,
  isValidDate,
  phDateOf,
  todayPhilippines,
  validateDonationDate,
} from './donationInterval';
import { DonorMatchingStatus, LogType, acceptingOffersFor, donorFacingUnits, quantities } from './fulfillment';
import { clearingWrites } from './fulfillmentService';

/**
 * Subscribe to one blood request so the detail page reflects changes made
 * elsewhere (e.g. the requester cancelling from the mobile app).
 */
export function subscribeToRequest(requestId, callback, onError) {
  return onSnapshot(
    doc(db, 'blood_requests', requestId),
    (snap) => callback(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    onError
  );
}

/**
 * Subscribe to the donor offers on a request.
 */
export function subscribeToRequestOffers(requestId, callback, onError) {
  return onSnapshot(
    collection(db, 'blood_requests', requestId, 'offers'),
    (snapshot) =>
      callback(snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))),
    onError
  );
}

/**
 * PRC marks an approved request as fulfilled (blood was received).
 *
 * In the same transaction: closes the donor-facing summary and declines every
 * offer still waiting for PRC (rejectionReason "request_fulfilled"). The
 * backend tells those donors "Offer not selected"; confirmed offers are left
 * so PRC can still record their donations.
 */
export async function markRequestFulfilled(requestId, adminUser, { returnStock = false, expectedRevision } = {}) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    // Transactions cannot run queries: find pending offers first, then
    // re-read each one inside the transaction.
    const pendingRefs = (await getDocs(collection(db, 'blood_requests', requestId, 'offers'))).docs
      .filter((offer) => isOfferPending(offer.data().status))
      .map((offer) => offer.ref);
    let declined = 0;

    await runTransaction(db, async (tx) => {
      const requestSnap = await tx.get(requestRef);
      const summarySnap = await tx.get(summaryRef);
      const pendingSnaps = [];
      for (const ref of pendingRefs) pendingSnaps.push(await tx.get(ref));

      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');
      const status = requestSnap.data().status;
      if (!isRequestOpen(status)) {
        throw new Error(
          `This request is "${requestStatusLabel(status)}" and can no longer be marked fulfilled.`
        );
      }
      // The confirmation showed released/remaining counts: refuse if they changed.
      if (
        expectedRevision !== undefined &&
        (Number(requestSnap.data().fulfillmentRevision) || 0) !== (Number(expectedRevision) || 0)
      ) {
        throw new Error('The fulfillment records changed since you opened this. Review the latest numbers and try again.');
      }
      // Official Workflow §2.3 / §5: a request is Fulfilled only after PRC
      // released blood to the requester. Closing with nothing released is
      // not a workflow outcome (it would need the unapproved WA-3).
      if (releasedUnitsOf(requestSnap.data()) < 1) {
        throw new Error(
          'No units have been released yet. Record the release in Blood & donors first: a request is fulfilled only after PRC releases blood.'
        );
      }

      // Step 4 (closing short is allowed): units still ready go back to
      // not-ready, allocated-unreleased donor units go back to PRC, and, if
      // PRC chose so, reserved PRC stock is returned. Always one
      // cleared_on_completion log entry, so the request records how many
      // units were released when it was completed (the app and portal then
      // show "Completed — Partially Fulfilled" when fewer than requested);
      // released units are kept.
      const clearing = clearingWrites(requestSnap.data(), [], LogType.clearedOnCompletion, adminUser, {
        returnStock,
        always: true,
      });

      tx.update(requestRef, {
        ...(clearing || {}),
        status: RequestStatus.fulfilled,
        fulfilledAt: serverTimestamp(),
        fulfilledBy: adminUser?.uid || 'admin',
        updatedAt: serverTimestamp(),
      });

      if (summarySnap.exists()) {
        tx.update(summaryRef, { status: RequestStatus.fulfilled, acceptingOffers: false, updatedAt: serverTimestamp() });
      }

      declined = 0;
      for (const snap of pendingSnaps) {
        // Skip offers withdrawn or handled since they were listed.
        if (!snap.exists() || !isOfferPending(snap.data().status)) continue;
        tx.update(snap.ref, {
          status: OfferStatus.rejected,
          rejectedAt: serverTimestamp(),
          rejectedBy: adminUser?.uid || 'admin',
          rejectionReason: 'request_fulfilled',
          updatedAt: serverTimestamp(),
        });
        declined += 1;
      }
    });

    await logAdminAction(
      adminUser,
      'UPDATE_REQUEST_STATUS_FULFILLED',
      requestId,
      `Blood request marked fulfilled; ${declined} pending offer(s) declined`
    );

    return { success: true, declined };
  } catch (error) {
    console.error('Error marking request fulfilled:', error);
    return { success: false, error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Cancellation requests (X2)
// ---------------------------------------------------------------------------

/**
 * Firestore commits at most 500 writes per transaction. Approving a
 * cancellation writes the request, its summary and every offer it closes in
 * ONE transaction (all or nothing), so it refuses above this, leaving
 * everything unchanged, instead of closing only some offers.
 */
export const MAX_OFFERS_CLOSED_PER_CANCELLATION = 450;

export const cancellationDecisionNoteError = (note, { required }) => {
  const text = String(note ?? "").trim();
  if (required && !text) return "Write a note for the requester explaining PRC's decision.";
  if (text.length > 500) return "Keep the note under 500 characters.";
  return null;
};

/** Offers a PRC-approved cancellation closes: still waiting for PRC, or confirmed but not donated. */
export const closesOnCancellation = (status) => isOfferPending(status) || isOfferConfirmed(status);

/** The decided request, kept in cancellationHistory (array items cannot hold server timestamps). */
const decidedEntry = (pending, status, adminUser, note) => ({
  ...pending,
  status,
  decidedAt: Timestamp.now(),
  decidedBy: adminUser?.uid || 'admin',
  decisionNote: String(note ?? "").trim(),
});

/**
 * PRC approves the requester's cancellation request, atomically:
 * - the request becomes cancelled (cancelledBy = the admin, so the backend
 *   tells the requester PRC approved it) with the requester's reason;
 * - the decision is recorded (cancellationRequest + cancellationHistory);
 * - the donor-facing summary closes;
 * - offers still waiting for PRC AND confirmed-but-not-donated offers become
 *   rejected with rejectionReason "request_cancelled" (approvedAt, approvedBy
 *   and donorCode are kept, so history shows they were confirmed). Donated,
 *   withdrawn and already rejected offers are left as they are.
 * Each donor whose offer closes gets one notification from the backend.
 * PRC stock reservations are released by PRC in person; the result reports
 * the reserved units so the portal can remind them.
 */
export async function approveCancellation(requestId, adminUser, note = "") {
  try {
    if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
    const noteError = cancellationDecisionNoteError(note, { required: false });
    if (noteError) throw new Error(noteError);

    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    // Transactions cannot run queries: list the offers first, then re-read
    // each one inside the transaction.
    const offerRefs = (await getDocs(collection(db, 'blood_requests', requestId, 'offers'))).docs
      .filter((offer) => closesOnCancellation(offer.data().status))
      .map((offer) => offer.ref);
    if (offerRefs.length > MAX_OFFERS_CLOSED_PER_CANCELLATION) {
      throw new Error(
        `This request has ${offerRefs.length} open donor offers, more than can be closed safely in one step ` +
          `(${MAX_OFFERS_CLOSED_PER_CANCELLATION}). Nothing was changed. Contact the system administrator.`
      );
    }

    const closed = { pending: 0, confirmed: 0 };
    let reservedUnits = 0;
    await runTransaction(db, async (tx) => {
      // Read everything in parallel: with many offers, one-by-one reads would
      // hold the transaction (and its locks) open far longer.
      const [requestSnap, summarySnap, ...offerSnaps] = await Promise.all([
        tx.get(requestRef),
        tx.get(summaryRef),
        ...offerRefs.map((ref) => tx.get(ref)),
      ]);

      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');
      const request = requestSnap.data();
      const pending = pendingCancellationOf(request);
      if (!pending) {
        throw new Error(
          isRequestCancellable(request.status)
            || request.status === RequestStatus.cancellationRequested
            ? 'There is no cancellation request waiting for PRC on this request.'
            : `This request is "${requestStatusLabel(request.status)}" and can no longer be cancelled.`
        );
      }
      reservedUnits = reservedUnitsOf(request);

      // Step 4: ready units go back to not-ready and allocated-but-unreleased
      // donor units go back to PRC (one cleared_by_cancellation log entry);
      // released units and assessments are kept. While PRC reviews, the
      // request shows cancellation_requested (W8); the fulfillment plan works
      // on the status it had before, and the update below sets cancelled.
      const before = statusBeforeCancellationOf(request);
      const clearing = clearingWrites(
        before ? { ...request, status: before } : request,
        offerSnaps.filter((s) => s.exists()).map((s) => ({ id: s.id, ...s.data() })),
        LogType.clearedByCancellation,
        adminUser
      );

      const uid = adminUser.uid;
      tx.update(requestRef, {
        ...(clearing || {}),
        status: RequestStatus.cancelled,
        cancelledAt: serverTimestamp(),
        cancelledBy: uid,
        cancellationReason: pending.reason,
        cancellationRequest: {
          ...pending,
          status: CancellationRequestStatus.approved,
          decidedAt: serverTimestamp(),
          decidedBy: uid,
          decisionNote: String(note ?? '').trim(),
        },
        cancellationHistory: arrayUnion(decidedEntry(pending, CancellationRequestStatus.approved, adminUser, note)),
        updatedAt: serverTimestamp(),
      });
      if (summarySnap.exists()) {
        tx.update(summaryRef, { status: RequestStatus.cancelled, acceptingOffers: false, updatedAt: serverTimestamp() });
      }

      closed.pending = 0;
      closed.confirmed = 0;
      for (const snap of offerSnaps) {
        // Skip offers withdrawn, donated or handled since they were listed.
        if (!snap.exists() || !closesOnCancellation(snap.data().status)) continue;
        if (isOfferConfirmed(snap.data().status)) closed.confirmed += 1;
        else closed.pending += 1;
        tx.update(snap.ref, {
          status: OfferStatus.rejected,
          rejectedAt: serverTimestamp(),
          rejectedBy: uid,
          rejectionReason: OfferClosedReason.requestCancelled,
          updatedAt: serverTimestamp(),
        });
      }
    });

    await logAdminAction(
      adminUser,
      'APPROVE_REQUEST_CANCELLATION',
      requestId,
      `Cancellation approved; closed ${closed.confirmed} confirmed and ${closed.pending} pending offer(s)` +
        (reservedUnits ? `; ${reservedUnits} PRC stock unit(s) were reserved` : '')
    );
    return { success: true, closed, reservedUnits };
  } catch (error) {
    console.error('Error approving cancellation:', error);
    return { success: false, error: error.message };
  }
}

/**
 * PRC keeps the request open; the requester sees the note and may ask again.
 * The request goes back to the status it had before the requester asked
 * (cancellationRequest.previousStatus), and the donor summary to its
 * previousSummaryStatus, so donors see it again (W8).
 */
export async function declineCancellation(requestId, note, adminUser) {
  try {
    if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
    const noteError = cancellationDecisionNoteError(note, { required: true });
    if (noteError) throw new Error(noteError);

    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    await runTransaction(db, async (tx) => {
      const [requestSnap, summarySnap] = await Promise.all([tx.get(requestRef), tx.get(summaryRef)]);
      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');
      const request = requestSnap.data();
      const pending = pendingCancellationOf(request);
      if (!pending) throw new Error('There is no cancellation request waiting for PRC on this request.');
      const restoreStatus = statusBeforeCancellationOf(request);
      const restoreSummary = String(pending.previousSummaryStatus ?? '').trim();
      if (restoreStatus && summarySnap.exists() && summarySnap.data().status === RequestStatus.cancellationRequested) {
        tx.update(summaryRef, {
          status: restoreSummary || restoreStatus,
          updatedAt: serverTimestamp(),
        });
      }
      tx.update(requestRef, {
        ...(restoreStatus ? { status: restoreStatus } : {}),
        cancellationRequest: {
          ...pending,
          status: CancellationRequestStatus.declined,
          decidedAt: serverTimestamp(),
          decidedBy: adminUser.uid,
          decisionNote: String(note).trim(),
        },
        cancellationHistory: arrayUnion(decidedEntry(pending, CancellationRequestStatus.declined, adminUser, note)),
        updatedAt: serverTimestamp(),
      });
    });

    await logAdminAction(adminUser, 'DECLINE_REQUEST_CANCELLATION', requestId, `Cancellation declined: ${String(note).trim()}`);
    return { success: true };
  } catch (error) {
    console.error('Error declining cancellation:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Anonymised donor codes: DNR-0001, DNR-0002, ... one per confirmed offer
 * (never per donor, so a donor cannot be linked across requests). The
 * requester's app shows only this code; PRC searches it on the Blood
 * Requests page via blood_requests/{id}.matchedDonorCodes.
 *
 * counters/donorCodes {last} is shared with blood_connect_backend
 * (notifications/donor_code.py), which assigns codes to offers confirmed
 * without one.
 */
const DONOR_CODE_COUNTER = ['counters', 'donorCodes'];

export const formatDonorCode = (number) => `DNR-${String(number).padStart(4, '0')}`;

export function nextDonorCode(counter) {
  const last = Number(counter?.last);
  const number = (Number.isFinite(last) ? Math.trunc(last) : 0) + 1;
  return { number, code: formatDonorCode(number) };
}

/**
 * PRC handles a donor offer:
 *   pending            → approved (Confirm Match) | rejected (Decline)
 *   approved/accepted  → donated
 *
 * Re-reads the offer and request inside a transaction so PRC cannot act on
 * an offer the donor has withdrawn or a request the requester has cancelled.
 *
 * Recording a donation (newStatus "donated") needs `options.donatedOn`, the
 * actual donation date (YYYY-MM-DD, defaults to today). The interval is
 * chosen exactly as at walk-in activation (eligibilityAfterDonation), and
 * what was applied is stored on the offer as this donation's record.
 */
export async function updateOfferStatus(requestId, offerId, newStatus, adminUser, options = {}) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);
    const offerRef = doc(db, 'blood_requests', requestId, 'offers', offerId);

    await runTransaction(db, async (tx) => {
      const requestSnap = await tx.get(requestRef);
      const offerSnap = await tx.get(offerRef);

      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');
      if (!offerSnap.exists()) throw new Error('This offer no longer exists.');

      const requestStatus = requestSnap.data().status;
      const offerStatus = offerSnap.data().status;

      // Recording a donation also puts the donor on interval (see below), so
      // read their records now: a transaction must read before it writes.
      let donorRef = null;
      let donorSnap = null;
      let userRef = null;
      let userSnap = null;
      let settings = null;
      const donorId = offerSnap.data().donorId;
      if (newStatus === OfferStatus.donated && donorId) {
        donorRef = doc(db, 'donors', donorId);
        donorSnap = await tx.get(donorRef);
        const userId = (donorSnap.exists() && donorSnap.data().userId) || donorId;
        userRef = doc(db, 'users', userId);
        userSnap = await tx.get(userRef);
        const settingsSnap = await tx.get(doc(db, ...SETTINGS_PATH));
        settings = settingsSnap.exists() ? settingsSnap.data() : null;
      }

      // Confirming a donor gives the offer its anonymised code (the only
      // donor detail the requester sees); see nextDonorCode below.
      let counterRef = null;
      let donorCode = null;
      if (newStatus === OfferStatus.approved && !offerSnap.data().donorCode) {
        counterRef = doc(db, DONOR_CODE_COUNTER[0], DONOR_CODE_COUNTER[1]);
        const counterSnap = await tx.get(counterRef);
        donorCode = nextDonorCode(counterSnap.exists() ? counterSnap.data() : null);
      }

      const allowed =
        newStatus === OfferStatus.rejected
          ? isOfferPending(offerStatus)
          : newStatus === OfferStatus.approved
            ? isOfferPending(offerStatus) && isRequestOpen(requestStatus)
            : newStatus === OfferStatus.donated
              ? isOfferConfirmed(offerStatus) &&
                (isRequestOpen(requestStatus) || requestStatus === RequestStatus.fulfilled)
              : false;

      if (!allowed) {
        throw new Error(
          `Cannot change this offer to "${offerStatusLabel(newStatus)}": the offer is ` +
            `"${offerStatusLabel(offerStatus)}" and the request is "${requestStatusLabel(requestStatus)}".`
        );
      }

      const uid = adminUser?.uid || 'admin';
      const update = { status: newStatus, updatedAt: serverTimestamp() };
      if (newStatus === OfferStatus.approved) Object.assign(update, { approvedAt: serverTimestamp(), approvedBy: uid });
      if (newStatus === OfferStatus.rejected) Object.assign(update, { rejectedAt: serverTimestamp(), rejectedBy: uid });
      if (newStatus === OfferStatus.donated) Object.assign(update, { donatedAt: serverTimestamp(), donatedBy: uid });

      // Recording a donation: validate the actual date, then apply the same
      // interval selection as walk-in activation. The offer keeps what was
      // applied (its own record), so later Settings changes never rewrite it.
      let donation = null;
      if (newStatus === OfferStatus.donated) {
        const today = todayPhilippines();
        const donatedOn = options.donatedOn || today;
        const dateError = validateDonationDate(donatedOn, {
          today,
          notBefore: phDateOf(offerSnap.data().createdAt),
        });
        if (dateError) throw new Error(dateError);
        const donor = donorSnap?.exists() ? donorSnap.data() : {};
        if (isValidDate(donor.lastDonationDate) && donor.lastDonationDate > donatedOn) {
          throw new Error(
            `This donor already has a later donation recorded (${donor.lastDonationDate}). Check the donation date.`
          );
        }
        donation = eligibilityAfterDonation({ settings, donor, donationDate: donatedOn, today });
        Object.assign(update, {
          donatedOn,
          donationType: donation.record.donationType,
          intervalAppliedMonths: donation.record.intervalAppliedMonths,
          intervalSource: donation.record.intervalSource,
          nextEligibleDonationDate: donation.record.nextEligibleDonationDate,
        });
      }

      if (donorCode) {
        update.donorCode = donorCode.code;
        tx.set(counterRef, { last: donorCode.number, updatedAt: serverTimestamp() }, { merge: true });
        // Lets PRC find the request from a DNR code in the request search.
        tx.update(requestRef, { matchedDonorCodes: arrayUnion(donorCode.code) });
      }

      tx.update(offerRef, update);

      // Same fields as walk-in activation: the mobile app, backend matching
      // and firestore.rules then stop the donor offering until PRC marks
      // them available again after the interval.
      if (donation && donorSnap?.exists()) {
        const availability = donation.donorFields;
        tx.update(donorRef, {
          ...availability,
          lastDonationRequestId: requestId,
          updatedAt: serverTimestamp(),
        });
        if (userSnap?.exists()) {
          tx.update(userRef, { ...availability, updatedAt: serverTimestamp() });
        }
      }
    });

    await logAdminAction(
      adminUser,
      `UPDATE_OFFER_STATUS_${newStatus.toUpperCase()}`,
      requestId,
      newStatus === OfferStatus.donated && options.donatedOn
        ? `Offer ${offerId} changed to ${newStatus} (donated on ${options.donatedOn})`
        : `Offer ${offerId} changed to ${newStatus}`
    );

    // A newly confirmed donor may complete the request.
    let match = null;
    if (newStatus === OfferStatus.approved) {
      match = await reconcileMatchedStatus(requestId, adminUser);
    }

    return { success: true, match };
  } catch (error) {
    console.error('Error updating offer status:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Hide a finished request from the active list.
 *
 * Archiving is an admin-only flag: the status stays fulfilled / cancelled /
 * rejected / expired, which the mobile app and backend understand, and the
 * request_summaries entry is already closed for those statuses, so donors are
 * unaffected. Open or pending requests must be closed first.
 */
export async function archiveRequest(requestId, adminUser) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(requestRef);
      if (!snap.exists()) throw new Error('Blood request no longer exists.');
      const status = snap.data().status;
      if (!canArchiveRequest(status)) {
        throw new Error(
          `Only finished requests can be archived; this one is "${requestStatusLabel(status || RequestStatus.pending)}". ` +
            'Reject it, mark it fulfilled, or wait for it to expire first.'
        );
      }
      tx.update(requestRef, {
        archived: true,
        archivedAt: serverTimestamp(),
        archivedBy: adminUser?.uid || 'admin',
        updatedAt: serverTimestamp(),
      });
    });

    await logAdminAction(adminUser, 'ARCHIVE_REQUEST', requestId, 'Blood request archived');
    return { success: true };
  } catch (error) {
    console.error('Error archiving request:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Bring an archived request back to the active list.
 *
 * Current archives only clear the flag. Legacy archives overwrote the status
 * with "archived"; they get back the status their donor-facing summary still
 * shows (the summary was never updated when they were archived), or
 * "pending" if PRC never approved them.
 */
export async function restoreRequest(requestId, adminUser) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    let restoredStatus = null;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(requestRef);
      const summarySnap = await tx.get(summaryRef);
      if (!snap.exists()) throw new Error('Blood request no longer exists.');

      const update = {
        archived: false,
        restoredAt: serverTimestamp(),
        restoredBy: adminUser?.uid || 'admin',
        updatedAt: serverTimestamp(),
      };

      const status = String(snap.data().status || '').trim().toLowerCase();
      if (status === RequestStatus.archived) {
        const summaryStatus = summarySnap.exists()
          ? String(summarySnap.data().status || '').trim().toLowerCase()
          : '';
        restoredStatus =
          summaryStatus && summaryStatus !== RequestStatus.archived
            ? summaryStatus
            : RequestStatus.pending;
        update.status = restoredStatus;
      }

      tx.update(requestRef, update);
    });

    await logAdminAction(
      adminUser,
      'RESTORE_REQUEST',
      requestId,
      restoredStatus
        ? `Legacy archived request restored as ${restoredStatus}`
        : 'Blood request restored from archive'
    );
    return { success: true, restoredStatus };
  } catch (error) {
    console.error('Error restoring request:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Permanently delete a finished request together with its donor offers and
 * its request_summaries entry, so nothing is left for donors to see.
 */
export async function deleteRequest(requestId, adminUser) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);
    const requestSnap = await getDoc(requestRef);
    if (!requestSnap.exists()) return { success: true };

    const status = requestSnap.data().status;
    const legacyArchived = String(status || '').trim().toLowerCase() === RequestStatus.archived;
    if (!canArchiveRequest(status) && !legacyArchived) {
      throw new Error(
        `Only finished requests can be deleted; this one is "${requestStatusLabel(status || RequestStatus.pending)}".`
      );
    }

    const offersSnap = await getDocs(collection(db, 'blood_requests', requestId, 'offers'));
    // One batch holds 500 writes; a request never has close to that many offers.
    const batch = writeBatch(db);
    offersSnap.docs.forEach((offer) => batch.delete(offer.ref));
    batch.delete(doc(db, 'request_summaries', requestId));
    batch.delete(requestRef);
    await batch.commit();

    await logAdminAction(
      adminUser,
      'DELETE_REQUEST',
      requestId,
      `Blood request deleted with ${offersSnap.size} offer(s) and its summary`
    );
    return { success: true };
  } catch (error) {
    console.error('Error deleting request:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Keep blood_requests and request_summaries "matched" in step with the offers.
 *
 * - approved/active and confirmed donors cover the units needed -> matched.
 *   The app then hides it from donors (openToDonors is approved/active) and
 *   firestore.rules stop new offers.
 * - matched but a confirmed donor withdrew -> active again (what approval
 *   writes), so the request is shown to donors and accepts offers.
 *
 * Each confirmed or donated offer covers one unit. Safe to call repeatedly.
 * Resolves to { success, status, changed }.
 */
/**
 * The status a request should move to, or null to keep it.
 *
 * Official Workflow statuses only: an open request is "approved" whether or
 * not confirmed donors cover its units (coverage is shown as progress, and
 * acceptingOffers on the summary stops new offers once it is covered). The
 * legacy values "active" and "matched" are moved to "approved" when seen.
 * The extra arguments are kept for callers. Pure, for tests.
 */
// eslint-disable-next-line no-unused-vars
export function nextMatchStatus(status, confirmedDonors, outstandingUnits) {
  const s = String(status || '').trim().toLowerCase();
  return s === RequestStatus.active || s === RequestStatus.matched ? RequestStatus.approved : null;
}

/** "Bulan, Sorsogon" from the request's hospital municipality, or null. */
export const generalLocationOf = (request) => {
  const municipality = String(request?.hospitalMunicipality ?? "").trim();
  return municipality ? `${municipality}, ${String(request?.hospitalProvince ?? "").trim() || "Sorsogon"}` : null;
};

/**
 * The donor-facing summary of an approved request: the Official Workflow
 * §4.3 card items only (System Request ID, blood type, urgency, units,
 * hospital, general location, required date and time) plus what the app
 * needs to list it. No patient identity, requester contact details, BRF or
 * blood component (the component stays in the BRF for PRC).
 */
export const summaryFieldsOf = (request) => ({
  requestId: request.id,
  // BR-YYYY-NNNNNN: the System Request ID donors see (backend-assigned).
  ...(request.requestNumber ? { requestNumber: request.requestNumber } : {}),
  bloodType: request.bloodType ?? null,
  unitsRequired: request.unitsRequired ?? null,
  urgency: request.urgency ?? null,
  // The hospital is shown to donors; the patient stays anonymous.
  hospitalName: request.hospitalName ?? null,
  generalLocation: generalLocationOf(request),
  neededByDate: request.neededByDate ?? request.neededBy ?? request.requiredDate ?? null,
  ...(request.neededByTime ? { neededByTime: request.neededByTime } : {}),
  createdAt: request.createdAt ?? serverTimestamp(),
});

/**
 * PRC authorizes donor matching for some or all of the outstanding units
 * (Official Workflow §2.2 B, §4.1 #4). Donors see the request and can
 * respond only after this; the backend alerts matching donors when it
 * happens. Calling it again changes the authorized units (1 to the current
 * outstanding units); it cannot be withdrawn.
 */
export async function authorizeDonorMatching(requestId, { units, note = "" }, adminUser) {
  try {
    const wanted = Number(units);
    if (!Number.isInteger(wanted) || wanted < 1) throw new Error('Enter how many units donors may cover (at least 1).');
    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    const offerRefs = (await getDocs(collection(db, 'blood_requests', requestId, 'offers'))).docs.map((d) => d.ref);
    let first = false;
    await runTransaction(db, async (tx) => {
      const [requestSnap, summarySnap, ...offerSnaps] = await Promise.all([
        tx.get(requestRef),
        tx.get(summaryRef),
        ...offerRefs.map((ref) => tx.get(ref)),
      ]);
      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');
      const request = { id: requestSnap.id, ...requestSnap.data() };
      if (request.archived === true || !isRequestOpen(request.status)) {
        throw new Error(`This request is "${requestStatusLabel(request.status)}"; donor matching can only be authorized for an approved request.`);
      }
      const offers = offerSnaps.filter((s) => s.exists()).map((s) => ({ id: s.id, ...s.data() }));
      const q = quantities(request, offers);
      if (q.outstanding < 1) throw new Error('PRC stock and released blood already cover every unit: no donors are needed.');
      if (wanted > q.outstanding) throw new Error(`At most ${q.outstanding} unit(s) are outstanding.`);
      const previous = request.donorMatching || {};
      first = previous.status !== DonorMatchingStatus.authorized;
      const donorMatching = {
        status: DonorMatchingStatus.authorized,
        units: wanted,
        note: String(note || '').trim(),
        authorizedBy: first ? adminUser.uid : previous.authorizedBy || adminUser.uid,
        authorizedAt: first ? serverTimestamp() : previous.authorizedAt || serverTimestamp(),
        updatedBy: adminUser.uid,
        updatedAt: serverTimestamp(),
      };
      const after = { ...request, donorMatching };
      tx.update(requestRef, { donorMatching, updatedAt: serverTimestamp() });
      const summary = {
        status: request.status,
        outstandingUnits: donorFacingUnits(after, q),
        acceptingOffers: acceptingOffersFor(request.status, q, after),
        updatedAt: serverTimestamp(),
      };
      if (summarySnap.exists()) tx.update(summaryRef, summary);
      else tx.set(summaryRef, { ...summaryFieldsOf(request), ...summary });
    });
    await logAdminAction(
      adminUser,
      first ? 'AUTHORIZE_DONOR_MATCHING' : 'UPDATE_DONOR_MATCHING',
      requestId,
      `Donor matching authorized for ${wanted} unit(s)${note ? `: ${String(note).trim()}` : ''}`
    );
    return { success: true, first };
  } catch (error) {
    console.error('Error authorizing donor matching:', error);
    return { success: false, error: error.message };
  }
}

export async function reconcileMatchedStatus(requestId, adminUser) {
  try {
    const requestRef = doc(db, 'blood_requests', requestId);
    const summaryRef = doc(db, 'request_summaries', requestId);
    const offerRefs = (await getDocs(collection(db, 'blood_requests', requestId, 'offers'))).docs.map((d) => d.ref);

    let result = { status: null, changed: false };
    let covered = 0;
    await runTransaction(db, async (tx) => {
      const [requestSnap, summarySnap, ...offerSnaps] = await Promise.all([
        tx.get(requestRef),
        tx.get(summaryRef),
        ...offerRefs.map((ref) => tx.get(ref)),
      ]);
      if (!requestSnap.exists()) throw new Error('Blood request no longer exists.');

      const request = requestSnap.data();
      const offers = offerSnaps.filter((s) => s.exists()).map((s) => ({ id: s.id, ...s.data() }));
      // Step 4 accounting: donor coverage = confirmed + collected-not-assessed
      // (1 expected each) + allocated-not-released units.
      const q = quantities(request, offers);
      covered = q.coverage;
      const status = String(request.status || '').trim().toLowerCase();
      const next = nextMatchStatus(status, q.coverage, q.outstanding);
      result = {
        status: next || status,
        changed: Boolean(next),
        // Confirmed donors now cover every outstanding unit (no new offers).
        coversAll: q.outstanding > 0 && q.coverage >= q.outstanding,
      };
      const finalStatus = next || status;

      if (next) {
        tx.update(requestRef, { status: next, updatedAt: serverTimestamp() });
      }
      // Keep the donor-facing summary in step even when the status stays.
      if (summarySnap.exists()) {
        tx.update(summaryRef, {
          ...(next ? { status: next } : {}),
          outstandingUnits: donorFacingUnits(request, q),
          acceptingOffers: acceptingOffersFor(finalStatus, q, request),
          updatedAt: serverTimestamp(),
        });
      }
    });

    if (result.changed) {
      await logAdminAction(
        adminUser,
        `UPDATE_REQUEST_STATUS_${result.status.toUpperCase()}`,
        requestId,
        `Status set to the workflow value "approved" (confirmed donors: ${covered})`
      );
    }
    return { success: true, ...result, covered };
  } catch (error) {
    console.error('Error updating matched status:', error);
    return { success: false, error: error.message };
  }
}

/**
 * PRC's review checklist on a pending request (admin-only field; requesters
 * cannot change it, see firestore.rules):
 *   reviewChecklist: { brfMatches, physicianVerified, idMatches, updatedAt, updatedBy }
 */
export async function saveReviewChecklistItem(requestId, item, checked, adminUser) {
  await updateDoc(doc(db, 'blood_requests', requestId), {
    [`reviewChecklist.${item}`]: checked,
    'reviewChecklist.updatedAt': serverTimestamp(),
    'reviewChecklist.updatedBy': adminUser?.uid || 'admin',
  });
}

/** Blood components PRC can record for a request (as the app used to offer). */
export const BLOOD_COMPONENTS = [
  'Whole Blood',
  'Red Blood Cells',
  'Platelets',
  'Plasma',
  'Cryoprecipitate',
];
export const MAX_REQUEST_UNITS = 20;

/**
 * Units and component of a pending request, confirmed (or corrected) by PRC
 * against the Blood Request Form. The requester enters them when submitting
 * (Official Workflow §2.1); unitsConfirmedAt marks them as PRC-confirmed and
 * approval requires it. After submission requesters cannot change any of
 * these fields, and they can never set unitsConfirmedAt (firestore.rules).
 */
export async function saveRequestedUnits(requestId, { units, component }, adminUser) {
  const count = Number(units);
  if (!Number.isInteger(count) || count < 1 || count > MAX_REQUEST_UNITS) {
    throw new Error(`Enter between 1 and ${MAX_REQUEST_UNITS} units, as written on the BRF.`);
  }
  if (!BLOOD_COMPONENTS.includes(component)) {
    throw new Error('Choose the blood component written on the BRF.');
  }
  const ref = doc(db, 'blood_requests', requestId);
  await runTransaction(db, async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists()) throw new Error('This request no longer exists.');
    if ((snapshot.data().status || RequestStatus.pending) !== RequestStatus.pending) {
      throw new Error('Units can only be set while the request is pending review.');
    }
    tx.update(ref, {
      unitsRequired: count,
      unitsNeeded: count,
      component,
      unitsConfirmedAt: serverTimestamp(),
      unitsConfirmedBy: adminUser?.uid || 'admin',
      updatedAt: serverTimestamp(),
    });
  });
}

/** True once PRC has confirmed the units and component from the BRF. */
export const hasPrcUnits = (request) =>
  Boolean(request?.unitsConfirmedAt) &&
  Number.isInteger(request?.unitsRequired) &&
  request.unitsRequired >= 1 &&
  Boolean(request?.component);
