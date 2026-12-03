// Firestore side of request fulfillment (see ./fulfillment.js for the
// accounting). Every action is ONE transaction that re-reads the request,
// its summary and its offers, refuses if the fulfillment revision the admin
// saw has changed (no double submit), validates against the current numbers,
// then writes the request (+1 revision, exactly one fulfillmentLog entry)
// and its donor-facing summary together.
import {
  Timestamp,
  arrayUnion,
  collection,
  deleteField,
  doc,
  getDocs,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";

import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";
import {
  LogType,
  MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION,
  acceptingOffersFor,
  donorFacingUnits,
  planAction,
} from "./fulfillment";

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Request + summary fields for a plan (shared by every writer in the portal). */
export function fulfillmentWrites(plan, request, adminUser, nowMs = Date.now()) {
  const uid = adminUser.uid;
  const at = Timestamp.fromMillis(nowMs);
  const collections = Object.fromEntries(
    Object.entries(plan.donorCollections).map(([offerId, c]) => {
      const { assessedAtMs, ...rest } = c;
      return [
        offerId,
        {
          ...rest,
          ...(assessedAtMs ? { assessedAt: Timestamp.fromMillis(assessedAtMs), assessedBy: uid } : {}),
        },
      ];
    })
  );
  const { deadlineMs, collections: entryCollections, ...entryRest } = plan.entry;
  const entry = {
    ...entryRest,
    id: newId(),
    at,
    by: uid,
    collections: entryCollections.map(({ offerId, after }) => {
      const { assessedAtMs, ...counts } = after;
      void assessedAtMs;
      return { offerId, after: counts };
    }),
    ...(deadlineMs ? { deadline: Timestamp.fromMillis(deadlineMs) } : {}),
  };

  const requestUpdate = {
    donorCollections: collections,
    fulfillment: plan.fulfillment,
    fulfillmentLog: arrayUnion(entry),
    fulfillmentRevision: (Number(request.fulfillmentRevision) || 0) + 1,
    updatedAt: serverTimestamp(),
  };
  if (plan.pickupChanged) {
    requestUpdate.pickup = plan.pickup
      ? {
          fromStock: plan.pickup.fromStock,
          instructions: plan.pickup.instructions,
          windowHours: plan.pickup.windowHours,
          readyAt: plan.pickup.readyAt || serverTimestamp(),
          readyBy: plan.pickup.readyBy || uid,
        }
      : deleteField();
  }
  if (plan.reservedChanged) requestUpdate["prcStock.reservedUnits"] = plan.reservedUnits;
  return { requestUpdate, entry };
}

/**
 * Run one fulfillment action. `expectedRevision` is the fulfillmentRevision
 * the admin's screen showed; a different value means someone (or this same
 * screen, on a double submit) already changed the records.
 */
export async function runFulfillmentAction(requestId, action, adminUser, expectedRevision) {
  try {
    if (!adminUser?.uid) throw new Error("Administrator authentication is required.");
    const requestRef = doc(db, "blood_requests", requestId);
    const summaryRef = doc(db, "request_summaries", requestId);
    const offerRefs = (await getDocs(collection(db, "blood_requests", requestId, "offers"))).docs.map((d) => d.ref);

    let result = null;
    await runTransaction(db, async (tx) => {
      const [requestSnap, summarySnap, ...offerSnaps] = await Promise.all([
        tx.get(requestRef),
        tx.get(summaryRef),
        ...offerRefs.map((ref) => tx.get(ref)),
      ]);
      if (!requestSnap.exists()) throw new Error("Blood request no longer exists.");
      const request = requestSnap.data();
      if ((Number(request.fulfillmentRevision) || 0) !== (Number(expectedRevision) || 0)) {
        throw new Error("These records changed since you opened them. Review the latest numbers and try again.");
      }
      const offers = offerSnaps.filter((s) => s.exists()).map((s) => ({ id: s.id, ref: s.ref, ...s.data() }));
      // A donor's chosen donation (Respond) is marked Released with its units
      // (Official Workflow §5: PRC updates the donation records on release).
      const releasedDonations = [];
      if (action.type === "released") {
        for (const unit of action.donorUnits || []) {
          const offer = offers.find((o) => o.id === unit.offerId);
          if (offer?.donationId && Number(unit.units) > 0) {
            const ref = doc(db, "donations", offer.donationId);
            const snap = await tx.get(ref);
            if (snap.exists()) releasedDonations.push(ref);
          }
        }
      }
      const plan = planAction(request, offers, action);
      const { requestUpdate, entry } = fulfillmentWrites(plan, request, adminUser);

      // The last release completes the request: same closing as Mark fulfilled.
      let pendingToDecline = [];
      if (plan.status === "fulfilled") {
        pendingToDecline = offers.filter((o) => String(o.status || "pending").toLowerCase() === "pending");
        if (pendingToDecline.length > MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION) {
          throw new Error(
            `Completing this request would also close ${pendingToDecline.length} waiting donor offers, more than ` +
              `can be closed safely in one step (${MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION}). Nothing was changed.`
          );
        }
        Object.assign(requestUpdate, { fulfilledAt: serverTimestamp(), fulfilledBy: adminUser.uid });
      }
      if (plan.status !== request.status) requestUpdate.status = plan.status;

      tx.update(requestRef, requestUpdate);
      for (const ref of releasedDonations) {
        tx.update(ref, { availabilityStatus: "released", releasedAt: serverTimestamp(), releasedBy: adminUser.uid, updatedAt: serverTimestamp() });
      }
      if (summarySnap.exists()) {
        tx.update(summaryRef, {
          status: plan.status,
          outstandingUnits: donorFacingUnits(request, plan.quantities),
          acceptingOffers: acceptingOffersFor(plan.status, plan.quantities, request),
          updatedAt: serverTimestamp(),
        });
      }
      for (const offer of pendingToDecline) {
        tx.update(offer.ref, {
          status: "rejected",
          rejectedAt: serverTimestamp(),
          rejectedBy: adminUser.uid,
          rejectionReason: "request_fulfilled",
          updatedAt: serverTimestamp(),
        });
      }
      result = { status: plan.status, quantities: plan.quantities, entry, declined: pendingToDecline.length };
    });

    await logAdminAction(
      adminUser,
      `FULFILLMENT_${String(action.type).toUpperCase()}`,
      requestId,
      `${action.type}: stock ${result.entry.fromStock || 0}, donors ` +
        `${(result.entry.donorUnits || []).map((d) => `${d.offerId}:${d.units}`).join(",") || "-"}; ` +
        `released ${result.quantities.released}/${result.quantities.N}; status ${result.status}`
    );
    return { success: true, ...result };
  } catch (error) {
    console.error("Fulfillment action failed:", error);
    return { success: false, error: error.message };
  }
}

/**
 * For approveCancellation / markRequestFulfilled: clear readiness and
 * allocations in their transaction. Null when there is nothing to clear,
 * unless `always` (Mark fulfilled records the release counts every time).
 */
export function clearingWrites(request, offers, type, adminUser, { returnStock = false, always = false } = {}) {
  const hasSomethingToClear =
    always ||
    request.pickup ||
    Object.values(request.donorCollections || {}).some(
      (c) => (c.readyUnits || 0) > 0 || (c.allocatedUnits || 0) !== (c.releasedUnits || 0)
    ) ||
    (returnStock && Number(request?.prcStock?.reservedUnits) > 0);
  if (!hasSomethingToClear) return null;
  const plan = planAction(request, offers, { type, returnStock });
  return fulfillmentWrites(plan, request, adminUser).requestUpdate;
}

export { LogType };
