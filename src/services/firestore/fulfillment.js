// Blood request fulfillment accounting (Step 4: Ready for Pickup, partial
// fulfillment, per-offer donor collections). Pure functions, no Firebase:
// the portal's transactions, the UI and the tests all use these, and
// blood_connect_backend (prc_stock/model.py) and the app
// (request_fulfillment.dart) mirror the same formulas.
//
// Chapter 1: "Ready for Pickup" is the status where PRC confirmed blood is
// ready for release; "Partial Fulfillment" records the units fulfilled.
// Chapter 3 Sprint 6D: 12-hour reservation for available blood; progress
// is kept until all requested units are released or the request is resolved.
//
// Every requested unit is in exactly one place:
//   Rs  released to the requester from PRC stock   fulfillment.releasedFromStock
//   Rd  released to the requester from donors      fulfillment.releasedFromDonors
//   S   PRC stock reserved, not released           prcStock.reservedUnits
//   allocated-not-released donor units             donorCollections[o].allocated - released
//   1 expected unit per collected offer PRC has not assessed yet
//   Cc  confirmed donors not collected yet         offers approved / accepted
//   U   still needed from new donors
// Unallocated usable units (a collection that produced more than this
// request needs) stay available to PRC and count nowhere here.

export const PICKUP_WINDOW_HOURS = 12; // approved "12-hour reservation period"
export const PICKUP_EXTENSION_HOURS = 12;
/** Writes in one Firestore transaction stay well under its 500 limit. */
export const MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION = 450;

export const READY_FOR_PICKUP = "ready_for_pickup";
const OPEN_FOR_FULFILLMENT = ["approved", "active", "matched", READY_FOR_PICKUP];
const ACCEPTING_STATUSES = ["approved", "active", READY_FOR_PICKUP];

export const LogType = {
  assessed: "assessed",
  allocated: "allocated",
  deallocated: "deallocated",
  ready: "ready",
  unready: "unready",
  released: "released",
  markedUnusable: "marked_unusable",
  reassessed: "reassessed",
  returnedToStock: "returned_to_stock",
  extended: "extended",
  clearedByCancellation: "cleared_by_cancellation",
  clearedOnCompletion: "cleared_on_completion",
};

const norm = (v) => String(v ?? "").trim().toLowerCase();
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const unitsNeeded = (request) =>
  Math.max(1, Number(request?.unitsRequired ?? request?.unitsNeeded ?? 1) || 1);
const reservedStock = (request) => Math.max(0, Number(request?.prcStock?.reservedUnits) || 0);

export const isOpenForFulfillment = (status) => OPEN_FOR_FULFILLMENT.includes(norm(status));

/** donorCollections with every count normalised to a whole number >= 0. */
export function collectionsOf(request) {
  const raw = request?.donorCollections;
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [offerId, c] of Object.entries(raw)) {
    if (!c || typeof c !== "object") continue;
    out[offerId] = {
      ...c,
      assessed: true,
      usableUnits: count(c.usableUnits),
      unusableUnits: count(c.unusableUnits),
      allocatedUnits: count(c.allocatedUnits),
      readyUnits: count(c.readyUnits),
      releasedUnits: count(c.releasedUnits),
    };
  }
  return out;
}

export function fulfillmentOf(request) {
  const f = request?.fulfillment || {};
  return { releasedFromStock: count(f.releasedFromStock), releasedFromDonors: count(f.releasedFromDonors) };
}

/** The current pickup (units ready), or null. */
export function pickupOf(request) {
  const p = request?.pickup;
  if (!p || typeof p !== "object") return null;
  return { ...p, fromStock: count(p.fromStock), windowHours: count(p.windowHours) || PICKUP_WINDOW_HOURS };
}

const millisOf = (value) => {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
};

/** Pickup deadline in ms: readyAt + windowHours (null until readyAt is set). */
export function pickupDeadlineMs(pickup) {
  const ready = millisOf(pickup?.readyAt);
  return ready == null ? null : ready + count(pickup.windowHours || PICKUP_WINDOW_HOURS) * 3_600_000;
}

export const isPickupOverdue = (request, nowMs = Date.now()) => {
  const pickup = pickupOf(request);
  const deadline = pickupDeadlineMs(pickup);
  return norm(request?.status) === READY_FOR_PICKUP && deadline != null && nowMs > deadline;
};

/**
 * All quantities for a request. `offers` = [{ id, status }] for its offers.
 */
export function quantities(request, offers = []) {
  const N = unitsNeeded(request);
  const S = reservedStock(request);
  const { releasedFromStock: Rs, releasedFromDonors: Rd } = fulfillmentOf(request);
  const collections = collectionsOf(request);
  const pickup = pickupOf(request);

  let Cc = 0;
  let unassessed = 0;
  for (const offer of offers) {
    const s = norm(offer.status);
    // K and Cc never overlap: each offer has one status.
    if (s === "approved" || s === "accepted") Cc += 1;
    else if (s === "donated" && !collections[offer.id]) unassessed += 1;
  }
  let allocatedTotal = 0;
  let allocatedOpen = 0;
  let readyDonor = 0;
  let releasedByCollections = 0;
  for (const c of Object.values(collections)) {
    allocatedTotal += c.allocatedUnits;
    allocatedOpen += c.allocatedUnits - c.releasedUnits;
    readyDonor += c.readyUnits;
    releasedByCollections += c.releasedUnits;
  }
  const readyStock = pickup ? pickup.fromStock : 0;
  const released = Rs + Rd;
  const remaining = Math.max(0, N - Rs - Rd);
  const outstanding = Math.max(0, N - S - Rs - Rd);
  const coverage = Cc + unassessed + allocatedOpen;
  const stillNeeded = Math.max(0, outstanding - coverage);
  return {
    N,
    S,
    Rs,
    Rd,
    Cc,
    unassessed,
    allocatedTotal,
    allocatedOpen,
    readyStock,
    readyDonor,
    readyTotal: readyStock + readyDonor,
    released,
    remaining,
    outstanding,
    coverage,
    stillNeeded,
    // Firm commitments may never exceed the request.
    firm: Rs + S + allocatedTotal,
    releasedByCollections,
  };
}

/**
 * Bounds for a new PRC stock notice (it REPLACES prcStock.reservedUnits):
 * firm commitments Rs + S + allocated may not exceed N, and the reservation
 * cannot drop below the stock already marked ready. Same as
 * reservation_limits in blood_connect_backend prc_stock/model.py.
 */
export function reservationLimits(request, offers = []) {
  const q = quantities(request, offers);
  const max = Math.max(0, q.N - q.Rs - q.allocatedTotal);
  return { max, min: max === 0 ? 0 : Math.max(1, q.readyStock) };
}

// --- Donor matching authorization (Official Workflow §2.2 B, §4.1 #4) ------
// blood_requests/{id}.donorMatching = { status: "not_authorized" | "authorized",
//   units, note, authorizedBy, authorizedAt, updatedAt }. Approving a request
// does not open it to donors: PRC checks its stock, then may authorize donor
// matching for the outstanding units. Requests approved before this field
// existed have no donorMatching and stay open as they were (legacy).
// Same as matching_authorized / donor_units_wanted in prc_stock/model.py.
export const DonorMatchingStatus = { notAuthorized: "not_authorized", authorized: "authorized" };

export const matchingAuthorized = (request) => {
  const m = request?.donorMatching;
  if (!m || typeof m !== "object") return true;
  return norm(m.status) === DonorMatchingStatus.authorized;
};

/** Whether PRC has decided on donor matching for this request yet (false for legacy requests). */
export const matchingDecisionPending = (request) => {
  const m = request?.donorMatching;
  return Boolean(m && typeof m === "object" && norm(m.status) !== DonorMatchingStatus.authorized);
};

/** The units PRC authorized, or null (legacy or not authorized). */
export const authorizedUnitsOf = (request) => {
  const m = request?.donorMatching;
  if (!m || norm(m.status) !== DonorMatchingStatus.authorized) return null;
  return Number.isInteger(m.units) && m.units > 0 ? m.units : null;
};

/** Units donors are asked for: the outstanding units, capped at what PRC authorized. */
export const donorFacingUnits = (request, q) => {
  const cap = authorizedUnitsOf(request);
  return cap == null ? q.outstanding : Math.min(cap, q.outstanding);
};

/** Units still wanted from new donors: 0 until PRC authorizes matching. */
export const donorUnitsWanted = (request, q) =>
  matchingAuthorized(request) ? Math.max(0, donorFacingUnits(request, q) - q.coverage) : 0;

/**
 * Donors may still offer: open to donors, matching authorized and units
 * still wanted. Without `request` only the quantities count (the shared
 * fulfillment_cases.json table).
 */
export const acceptingOffersFor = (status, q, request) =>
  ACCEPTING_STATUSES.includes(norm(status)) && (request ? donorUnitsWanted(request, q) : q.stillNeeded) > 0;

/** Status after an accounting change (open requests only). */
export function nextStatusFor(currentStatus, q) {
  const s = norm(currentStatus);
  if (q.remaining === 0) return "fulfilled";
  if (q.readyTotal > 0) return READY_FOR_PICKUP;
  // Official Workflow: open requests are "approved"; donor coverage is not a
  // status (legacy "active" / "matched" become "approved").
  void s;
  return "approved";
}

/**
 * Closing short: fulfilled with fewer units released than requested.
 * partial = some released ("Completed — Partially Fulfilled");
 * noneReleased = none released ("Closed — No Units Released").
 */
export function completionOf(request) {
  if (norm(request?.status) !== "fulfilled" || !request?.fulfillment) return null;
  const N = unitsNeeded(request);
  const { releasedFromStock, releasedFromDonors } = fulfillmentOf(request);
  const released = releasedFromStock + releasedFromDonors;
  return {
    requested: N,
    released,
    remaining: Math.max(0, N - released),
    partial: released > 0 && released < N,
    noneReleased: released === 0,
  };
}

// ---------------------------------------------------------------------------
// Actions. planAction validates against the CURRENT request and returns the
// new accounting state plus one log entry, or throws with a message for PRC.
// ---------------------------------------------------------------------------

const fail = (message) => {
  throw new Error(message);
};
const positive = (v, what) => {
  if (!Number.isInteger(v) || v < 0) fail(`${what} must be a whole number of 0 or more.`);
  return v;
};
const reasonOf = (reason, what = "a reason") => {
  const text = String(reason ?? "").trim();
  if (!text) fail(`Give ${what}.`);
  if (text.length > 500) fail("Keep the reason under 500 characters.");
  return text;
};
const unitsText = (n) => `${n} unit${n === 1 ? "" : "s"}`;

/**
 * action.type is one of LogType's action values (not the clear types):
 *   assessed { offerId, usableUnits, unusableUnits, allocatedUnits }
 *   allocated { offerId, units }        deallocated { offerId, units, reason }
 *   ready { fromStock, donorUnits:[{offerId, units}], instructions }
 *   unready { fromStock, donorUnits }   released { fromStock, donorUnits, note }
 *   marked_unusable { offerId, units, from: "unallocated"|"allocated"|"ready", reason }
 *   reassessed { offerId, usableUnits, unusableUnits, reason }
 *   returned_to_stock { units, reason }  extended { reason }
 *   cleared_by_cancellation | cleared_on_completion { returnStock?: boolean }
 */
export function planAction(request, offers, action, nowMs = Date.now()) {
  const type = action?.type;
  const status = norm(request?.status);
  if (!isOpenForFulfillment(status)) {
    fail(`This request is "${status || "pending"}": blood can only be readied or released on an open request.`);
  }
  const q = quantities(request, offers);
  const collections = structuredClone(collectionsOf(request));
  const fulfillment = fulfillmentOf(request);
  const before = pickupOf(request);
  let pickup = before ? { ...before } : null;
  let reservedUnits = q.S;
  const entry = { type, fromStock: 0, donorUnits: [], collections: [] };
  const offerStatus = Object.fromEntries(offers.map((o) => [o.id, norm(o.status)]));
  const touched = new Set();

  const record = (offerId) => {
    const c = collections[offerId];
    if (!c) fail("Assess this collection first: PRC has not recorded its usable units yet.");
    return c;
  };
  const donorList = (list) => {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .filter((d) => d && d.units)
      .map((d) => {
        if (seen.has(d.offerId)) fail("Each collection may appear only once.");
        seen.add(d.offerId);
        return { offerId: String(d.offerId), units: positive(d.units, "Units") };
      });
  };
  const firmCheck = (extraAllocated) => {
    if (q.Rs + q.S + q.allocatedTotal + extraAllocated > q.N) {
      fail(
        `That would commit more than the ${unitsText(q.N)} requested ` +
          `(already: ${q.Rs} released from stock, ${q.S} reserved, ${q.allocatedTotal} allocated from donors).`
      );
    }
  };

  switch (type) {
    case LogType.assessed: {
      const { offerId } = action;
      if (offerStatus[offerId] !== "donated") fail("Only a collected (donated) offer can be assessed.");
      if (collections[offerId]) fail("This collection is already assessed. Use reassess to change it.");
      const usable = positive(action.usableUnits, "Usable units");
      const unusable = positive(action.unusableUnits ?? 0, "Unusable units");
      const allocated = positive(action.allocatedUnits ?? 0, "Allocated units");
      if (allocated > usable) fail("You cannot allocate more units than are usable.");
      firmCheck(allocated);
      collections[offerId] = {
        assessed: true,
        usableUnits: usable,
        unusableUnits: unusable,
        allocatedUnits: allocated,
        readyUnits: 0,
        releasedUnits: 0,
        assessedAtMs: nowMs,
      };
      touched.add(offerId);
      break;
    }
    case LogType.allocated: {
      const c = record(action.offerId);
      const n = positive(action.units, "Units");
      if (n < 1) fail("Allocate at least 1 unit.");
      if (c.allocatedUnits + n > c.usableUnits) fail(`Only ${c.usableUnits - c.allocatedUnits} usable unit(s) are unallocated.`);
      firmCheck(n);
      c.allocatedUnits += n;
      touched.add(action.offerId);
      break;
    }
    case LogType.deallocated: {
      const c = record(action.offerId);
      const n = positive(action.units, "Units");
      entry.reason = reasonOf(action.reason);
      const free = c.allocatedUnits - c.readyUnits - c.releasedUnits;
      if (n < 1 || n > free) fail(`Only ${free} allocated unit(s) are neither ready nor released.`);
      c.allocatedUnits -= n;
      touched.add(action.offerId);
      break;
    }
    case LogType.ready: {
      const fromStock = positive(action.fromStock ?? 0, "Stock units");
      const donors = donorList(action.donorUnits);
      const total = fromStock + donors.reduce((s, d) => s + d.units, 0);
      if (total < 1) fail("Mark at least 1 unit ready.");
      if (fromStock > q.S - q.readyStock) fail(`Only ${q.S - q.readyStock} reserved PRC unit(s) are not ready yet.`);
      for (const d of donors) {
        const c = record(d.offerId);
        const free = c.allocatedUnits - c.readyUnits - c.releasedUnits;
        if (d.units > free) fail(`Only ${free} allocated unit(s) from that collection can be marked ready.`);
        c.readyUnits += d.units;
        touched.add(d.offerId);
      }
      if (q.readyTotal + total > q.remaining) fail(`Only ${q.remaining - q.readyTotal} more unit(s) are still to be released.`);
      // The PRC stock notice's instructions were written for reserved PRC
      // stock, so they are reused only for a stock-only pickup. Donor-
      // collected units need instructions PRC gives (or confirms) for this
      // pickup.
      const given = String(action.instructions ?? "").trim();
      if (donors.length > 0 && !given) {
        fail(
          "Give the pickup instructions for the donor-collected units: the PRC stock notice's instructions are not reused for donor blood."
        );
      }
      const instructions =
        given || String(before?.instructions || request?.prcStock?.pickupInstructions || "").trim();
      if (!instructions) fail("Give the pickup instructions for the requester.");
      if (instructions.length > 500) fail("Keep the pickup instructions under 500 characters.");
      pickup = before
        ? { ...before, fromStock: before.fromStock + fromStock, instructions }
        : { fromStock, instructions, windowHours: PICKUP_WINDOW_HOURS, readyAt: null /* server time */ };
      entry.fromStock = fromStock;
      entry.donorUnits = donors;
      entry.instructions = instructions;
      break;
    }
    case LogType.unready:
    case LogType.released: {
      if (!before && q.readyDonor === 0) fail("Nothing is ready for pickup.");
      const fromStock = positive(action.fromStock ?? 0, "Stock units");
      const donors = donorList(action.donorUnits);
      const total = fromStock + donors.reduce((s, d) => s + d.units, 0);
      if (total < 1) fail(type === LogType.released ? "Release at least 1 unit." : "Choose at least 1 unit.");
      if (fromStock > q.readyStock) fail(`Only ${q.readyStock} PRC stock unit(s) are ready.`);
      for (const d of donors) {
        const c = record(d.offerId);
        if (d.units > c.readyUnits) fail(`Only ${c.readyUnits} unit(s) from that collection are ready.`);
        c.readyUnits -= d.units;
        if (type === LogType.released) c.releasedUnits += d.units;
        touched.add(d.offerId);
      }
      if (pickup) pickup.fromStock -= fromStock;
      // The requester did not show up: the backend tells them the blood is
      // no longer ready (only then; other corrections are not notified).
      if (type === LogType.unready) {
        entry.reason = reasonOf(action.reason, "the reason the blood is no longer ready");
        if (action.noShow === true) entry.noShow = true;
      }
      if (type === LogType.released) {
        fulfillment.releasedFromStock += fromStock;
        fulfillment.releasedFromDonors += donors.reduce((s, d) => s + d.units, 0);
        reservedUnits -= fromStock; // released stock leaves the reservation
        if (action.note) entry.note = String(action.note).trim().slice(0, 500);
      }
      entry.fromStock = fromStock;
      entry.donorUnits = donors;
      break;
    }
    case LogType.markedUnusable: {
      const c = record(action.offerId);
      const n = positive(action.units, "Units");
      entry.reason = reasonOf(action.reason);
      const from = action.from || "unallocated";
      const limit =
        from === "unallocated"
          ? c.usableUnits - c.allocatedUnits
          : from === "allocated"
            ? c.allocatedUnits - c.readyUnits - c.releasedUnits
            : from === "ready"
              ? c.readyUnits
              : fail("Choose where the unusable units come from.");
      if (n < 1 || n > limit) fail(`Only ${limit} ${from} unit(s) can be marked unusable.`);
      c.usableUnits -= n;
      c.unusableUnits += n;
      if (from !== "unallocated") c.allocatedUnits -= n;
      if (from === "ready") c.readyUnits -= n;
      entry.from = from;
      entry.units = n;
      touched.add(action.offerId);
      break;
    }
    case LogType.reassessed: {
      const c = record(action.offerId);
      entry.reason = reasonOf(action.reason);
      const usable = positive(action.usableUnits, "Usable units");
      const unusable = positive(action.unusableUnits ?? c.unusableUnits, "Unusable units");
      if (usable < c.readyUnits + c.releasedUnits) {
        fail(`${c.readyUnits + c.releasedUnits} unit(s) are ready or released: usable cannot be lower.`);
      }
      c.usableUnits = usable;
      c.unusableUnits = unusable;
      c.allocatedUnits = Math.min(c.allocatedUnits, usable); // logged in this entry
      touched.add(action.offerId);
      break;
    }
    case LogType.returnedToStock: {
      const n = positive(action.units, "Units");
      entry.reason = reasonOf(action.reason);
      if (n < 1 || n > q.S) fail(`Only ${q.S} PRC unit(s) are reserved.`);
      // Units that are not ready go back first, then ready ones.
      const fromReady = Math.max(0, n - (q.S - q.readyStock));
      if (pickup) pickup.fromStock -= fromReady;
      reservedUnits -= n;
      entry.fromStock = n;
      entry.fromReadyStock = fromReady;
      break;
    }
    case LogType.extended: {
      if (!before) fail("Nothing is ready for pickup.");
      entry.reason = reasonOf(action.reason, "the reason for extending the pickup time");
      pickup.windowHours = before.windowHours + PICKUP_EXTENSION_HOURS;
      const deadline = pickupDeadlineMs(pickup);
      if (deadline == null) fail("The pickup start time is not recorded yet. Try again in a moment.");
      entry.windowHours = pickup.windowHours;
      entry.deadlineMs = deadline;
      break;
    }
    case LogType.clearedByCancellation:
    case LogType.clearedOnCompletion: {
      // Ready units go back to not-ready, allocated-unreleased donor units go
      // back to PRC; released units and assessments are kept.
      for (const [offerId, c] of Object.entries(collections)) {
        if (c.readyUnits || c.allocatedUnits !== c.releasedUnits) {
          c.readyUnits = 0;
          c.allocatedUnits = c.releasedUnits;
          touched.add(offerId);
        }
      }
      entry.fromReadyStock = before ? before.fromStock : 0;
      pickup = null;
      if (action.returnStock && q.S > 0) {
        entry.stockReturned = q.S;
        reservedUnits = 0;
      }
      break;
    }
    default:
      fail("Unknown fulfillment action.");
  }

  entry.collections = [...touched].map((offerId) => ({ offerId, after: { ...collections[offerId] } }));
  if (pickup && pickup.fromStock === 0 && Object.values(collections).every((c) => c.readyUnits === 0)) {
    pickup = null;
  }
  const next = { ...request, donorCollections: collections, fulfillment, pickup, prcStock: { ...(request.prcStock || {}), reservedUnits } };
  const nextQ = quantities(next, offers);
  const clearing = type === LogType.clearedByCancellation || type === LogType.clearedOnCompletion;
  const nextStatus = clearing ? status : nextStatusFor(status, nextQ);
  if (type === LogType.released) entry.completes = nextStatus === "fulfilled";
  return {
    donorCollections: collections,
    fulfillment,
    pickup,
    pickupChanged: JSON.stringify(before) !== JSON.stringify(pickup),
    reservedUnits,
    reservedChanged: reservedUnits !== q.S,
    status: nextStatus,
    quantities: nextQ,
    entry,
  };
}

// ---------------------------------------------------------------------------
// Replay: fulfillmentLog must reproduce the stored accounting exactly.
// ---------------------------------------------------------------------------

/** What fulfillmentLog implies for donorCollections, fulfillment and ready stock. */
export function replayLog(log) {
  const collections = {};
  const fulfillment = { releasedFromStock: 0, releasedFromDonors: 0 };
  let readyStock = 0;
  for (const e of Array.isArray(log) ? log : []) {
    for (const c of e.collections || []) collections[c.offerId] = c.after;
    const donorTotal = (e.donorUnits || []).reduce((s, d) => s + count(d.units), 0);
    switch (e.type) {
      case LogType.ready:
        readyStock += count(e.fromStock);
        break;
      case LogType.unready:
        readyStock -= count(e.fromStock);
        break;
      case LogType.released:
        readyStock -= count(e.fromStock);
        fulfillment.releasedFromStock += count(e.fromStock);
        fulfillment.releasedFromDonors += donorTotal;
        break;
      case LogType.returnedToStock:
        readyStock -= count(e.fromReadyStock);
        break;
      case LogType.clearedByCancellation:
      case LogType.clearedOnCompletion:
        readyStock = 0;
        break;
      default:
        break;
    }
  }
  return { donorCollections: collections, fulfillment, readyStock };
}

const sameCounts = (a = {}, b = {}) =>
  ["usableUnits", "unusableUnits", "allocatedUnits", "readyUnits", "releasedUnits"].every(
    (k) => count(a[k]) === count(b[k])
  );

/** Differences between the stored accounting and its log (empty = consistent). */
export function verifyLedger(request) {
  const problems = [];
  const replay = replayLog(request?.fulfillmentLog);
  const stored = collectionsOf(request);
  const ids = new Set([...Object.keys(stored), ...Object.keys(replay.donorCollections)]);
  for (const id of ids) {
    if (!sameCounts(stored[id], replay.donorCollections[id])) problems.push(`Collection ${id} does not match its history.`);
  }
  const f = fulfillmentOf(request);
  if (f.releasedFromStock !== replay.fulfillment.releasedFromStock) problems.push("Units released from PRC stock do not match the history.");
  if (f.releasedFromDonors !== replay.fulfillment.releasedFromDonors) problems.push("Units released from donors do not match the history.");
  const sumReleased = Object.values(stored).reduce((s, c) => s + c.releasedUnits, 0);
  if (sumReleased !== f.releasedFromDonors) problems.push("Released donor units do not add up to the request total.");
  const pickup = pickupOf(request);
  if ((pickup ? pickup.fromStock : 0) !== replay.readyStock) problems.push("Ready PRC stock does not match the history.");
  return problems;
}
