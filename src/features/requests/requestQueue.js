// Tabs, urgency, filters, KPIs, next steps and CSV export for the Blood
// Requests page. The tabs follow the Official Workflow (section 2): Pending
// Review, Cancellation Requested, Approved, Ready for Pickup, Fulfilled,
// then the closed and archived requests. PRC stock is not a status: an
// approved request with a PRC stock notice stays under Approved.

import {
  RequestStatus,
  isRequestArchived,
  isRequestOpen,
  outstandingUnitsOf,
  pendingCancellationOf,
  releasedUnitsOf,
  requestStateLabel,
  reservedUnitsOf,
  unitsNeededOf,
} from "../../constants/statuses";
import {
  isPickupOverdue,
  matchingAuthorized,
  matchingDecisionPending,
  pickupDeadlineMs,
  quantities,
} from "../../services/firestore/fulfillment";

const norm = (value) => String(value ?? "").trim().toLowerCase();

export const QUEUE_TABS = [
  { id: "all", label: "All" },
  { id: "pending", label: "Pending review" },
  // The requester asked to cancel; PRC confirms or keeps it open (W8).
  { id: "cancellation", label: "Cancellation requested" },
  // Approved by PRC: PRC stock and/or donors cover the units.
  { id: "approved", label: "Approved" },
  // Blood ready for release, within (or past) the 12-hour pickup window.
  { id: "readyForPickup", label: "Ready for pickup" },
  { id: "fulfilled", label: "Fulfilled" },
  // Rejected, cancelled and (legacy) expired: no PRC action left.
  { id: "closed", label: "Rejected / cancelled" },
  { id: "archived", label: "Archived" },
];

export const BLOOD_TYPES = ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"];

// Spelled as in the app (blood_connect sorsogon_locations.dart), which writes
// users/{uid}.municipality.
export const SORSOGON_MUNICIPALITIES = [
  "Barcelona", "Bulan", "Bulusan", "Casiguran", "Castilla", "Donsol", "Gubat", "Irosin",
  "Juban", "Magallanes", "Matnog", "Pilar", "Prieto Diaz", "Santa Magdalena", "Sorsogon City",
];

/** The requester's municipality (older profiles used `city`). */
export const municipalityOf = (profile) => String(profile?.municipality || profile?.city || "").trim();

export const prcStockNoticesOf = (request) =>
  Array.isArray(request?.prcStockNotices) ? request.prcStockNotices : [];

export const hasPrcStock = (request) =>
  prcStockNoticesOf(request).length > 0 || Boolean(request?.prcStock);

// Defined with unitsNeededOf / outstandingUnitsOf; re-exported for callers.
export { reservedUnitsOf };

/** The single tab a request belongs to (besides "All"). */
export function queueTabOf(request) {
  if (isRequestArchived(request)) return "archived";
  const status = norm(request?.status) || RequestStatus.pending;
  // A pending cancellation request is PRC's next action, whatever the status.
  if (pendingCancellationOf(request)) return "cancellation";
  if (status === RequestStatus.pending) return "pending";
  if (status === RequestStatus.readyForPickup) return "readyForPickup";
  if (isRequestOpen(status)) return "approved";
  if (status === RequestStatus.fulfilled) return "fulfilled";
  return "closed";
}

/** Firestore Timestamp, {seconds}, Date, ISO string or millis -> Date (or null). */
export function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The app writes neededByDate (and requiredDate as a copy); older records use neededBy. */
export const neededByOf = (request) =>
  toDate(request?.neededByDate ?? request?.neededBy ?? request?.requiredDate);

// Calendar days in the Philippines (UTC+8), where PRC and requesters are.
const PH_OFFSET_MS = 8 * 60 * 60 * 1000;
const phDay = (date) => Math.floor((date.getTime() + PH_OFFSET_MS) / 86_400_000);

// The request's Urgency Level as the requester chose it (Official Workflow
// §2.1 "urgency level", §4.3): Urgent or Normal. Never "Critical".
export const URGENCY = {
  urgent: { label: "Urgent", dot: "bg-rose-600", classes: "bg-rose-100 text-rose-800 ring-rose-200" },
  normal: { label: "Normal", dot: "bg-sky-500", classes: "bg-sky-50 text-sky-800 ring-sky-200" },
  none: { label: "Normal", dot: "bg-gray-300", classes: "bg-gray-100 text-gray-600 ring-gray-200" },
};

/** Urgent or Normal, from the request's urgency field. */
export function urgencyOf(request) {
  const level = norm(request?.urgency) === "urgent" ? "urgent" : "normal";
  return { level, ...URGENCY[level] };
}

/** Needed today or already past its needed-by date (Philippine date). */
export function isDueNow(request, now = new Date()) {
  const due = neededByOf(request);
  return Boolean(due) && phDay(due) <= phDay(now);
}

/** Urgency filter values: urgent, normal, or "due" (needed today or overdue). */
export const matchesUrgencyFilter = (request, filter, now = new Date()) =>
  !filter || (filter === "due" ? isDueNow(request, now) : urgencyOf(request).level === filter);

/** Urgency matters only while PRC still has something to do. */
export const showsUrgency = (request) =>
  ["pending", "cancellation", "approved", "readyForPickup"].includes(queueTabOf(request));

/**
 * Official Workflow section 2.3: a request ends only as Cancelled or
 * Fulfilled, each confirmed by PRC. Nothing expires it automatically, so an
 * open request past its needed-by date (Philippine date) is flagged for PRC
 * review instead.
 */
export function needsOverdueReview(request, now = new Date()) {
  if (isRequestArchived(request) || !isRequestOpen(request?.status)) return false;
  const due = neededByOf(request);
  return !!due && phDay(due) < phDay(now);
}

/**
 * The Official Workflow stages (section 2) for the progress bar on the
 * request page. workflowStageOf gives the stage PRC works on now (0-based),
 * and `ending` for a request that stopped early.
 */
export const WORKFLOW_STAGES = ["Submitted", "PRC review", "Blood availability", "Ready for pickup", "Fulfilled"];

export function workflowStageOf(request) {
  const status = norm(request?.status) || RequestStatus.pending;
  const log = Array.isArray(request?.fulfillmentLog) ? request.fulfillmentLog : [];
  const reachedPickup = log.some((e) => e?.type === "ready" || e?.type === "released") || releasedUnitsOf(request) > 0;
  const stageOfOpen = (s) => (s === RequestStatus.readyForPickup ? 3 : s === RequestStatus.pending ? 1 : 2);
  if (status === RequestStatus.pending) return { current: 1, ending: null };
  if (status === RequestStatus.rejected) return { current: 1, ending: "Rejected" };
  if (status === RequestStatus.fulfilled) return { current: 4, ending: null, done: true };
  if (status === RequestStatus.cancellationRequested) {
    return { current: stageOfOpen(norm(request?.cancellationRequest?.previousStatus)), ending: null, cancellation: true };
  }
  if (status === RequestStatus.cancelled || status === RequestStatus.expired) {
    return {
      current: reachedPickup ? 3 : request?.reviewedAt ? 2 : 1,
      ending: status === RequestStatus.cancelled ? "Cancelled" : "Expired (legacy)",
    };
  }
  return { current: stageOfOpen(status), ending: null, cancellation: Boolean(pendingCancellationOf(request)) };
}

const unitsText = (n) => `${n} unit${n === 1 ? "" : "s"}`;

/**
 * Partial ready / release (same rule as the app's Request Progress
 * "Remaining" step): units neither released nor ready now, once some blood
 * was readied or released on a request that is still open. 0 otherwise.
 * `source` says where the rest is expected from.
 */
export function remainingUnitsOf(request) {
  const status = norm(request?.status);
  const none = { units: 0, readyNow: 0, released: 0, source: null };
  if (isRequestArchived(request) || !isRequestOpen(status)) return none;
  const q = quantities(request, []);
  if (q.readyTotal === 0 && q.released === 0) return none;
  const units = Math.max(0, q.remaining - q.readyTotal);
  if (units === 0) return none;
  const confirmedDonors = Array.isArray(request?.matchedDonors) ? request.matchedDonors.length : 0;
  const source =
    confirmedDonors > 0 || status === RequestStatus.matched
      ? "donorConfirmed"
      : matchingAuthorized(request) && outstandingUnitsOf(request) > 0
        ? "waitingForDonor"
        : "prc";
  return { units, readyNow: q.readyTotal, released: q.released, source };
}

/** What the requester is told about the remaining units, for PRC to see. */
export const remainingUnitsText = (rest) =>
  ({
    donorConfirmed: `A donor is confirmed for the other ${unitsText(rest.units)}: make it ready when the blood is processed.`,
    waitingForDonor: `The other ${unitsText(rest.units)} will come from a donor: confirm a donor offer when one responds.`,
    prc: `The other ${unitsText(rest.units)} still need PRC stock or donor matching.`,
  })[rest.source] || "";

/** "Dec 3, 2:15 PM" in Philippine time. */
export const formatPhTime = (ms) =>
  new Date(ms).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });

/** The one thing PRC does next on this request, in plain words. */
export function nextStepOf(request, now = new Date()) {
  const tab = queueTabOf(request);
  const status = norm(request?.status);
  switch (tab) {
    case "pending":
      return { tone: "amber", text: "Review the BRF and ID, then approve or reject" };
    case "cancellation":
      return { tone: "amber", text: "Confirm the cancellation or keep the request open" };
    case "approved":
      if (needsOverdueReview(request, now)) return { tone: "amber", text: "Past the needed-by date: fulfil it or wait for the requester" };
      if (matchingDecisionPending(request) && outstandingUnitsOf(request) > 0) {
        return { tone: "amber", text: "Decide how to cover the units: PRC stock or authorize donor matching" };
      }
      if (hasPrcStock(request)) return { tone: "sky", text: "Prepare the reserved PRC stock, then mark it ready for pickup" };
      return { tone: "sky", text: "Waiting for blood: confirm donor offers or reserve PRC stock" };
    case "readyForPickup": {
      const deadline = pickupDeadlineMs(request?.pickup);
      const rest = remainingUnitsOf(request);
      const more = rest.units > 0 ? ` (${unitsText(rest.units)} still to come)` : "";
      if (isPickupOverdue(request, now.getTime())) return { tone: "rose", text: `Pickup time passed: contact the requester or extend${more}` };
      return {
        tone: "teal",
        text: deadline
          ? `Waiting for pickup by ${formatPhTime(deadline)}, then record the release${more}`
          : `Waiting for pickup, then record the release${more}`,
      };
    }
    case "fulfilled":
      return { tone: "gray", text: "Done. Archive it when it no longer needs to be in the list" };
    case "archived":
      return { tone: "gray", text: "Archived. Restore it to bring it back to the active list" };
    default:
      return {
        tone: "gray",
        text: status === RequestStatus.rejected ? "Rejected. The requester can submit a new request" : "Closed. No PRC action needed",
      };
  }
}

export const requirementLabel = (request) => {
  const units = unitsNeededOf(request);
  return [
    request?.bloodType || "Blood type ?",
    `${units} unit${units === 1 ? "" : "s"}`,
    request?.component || "Whole Blood",
  ].join(" · ");
};

export const shortId = (id) => `#${String(id || "").slice(0, 6).toUpperCase()}`;

const REQUEST_NUMBER = /^BR-\d{4}-\d{6}$/;

/**
 * The request's ID as the requester and donors see it: its request number
 * BR-YYYY-NNNNNN (assigned once by blood_connect_backend), or the short
 * document id until it is assigned.
 */
export const requestNumberOf = (request) => {
  const number = String(request?.requestNumber ?? "").trim();
  return REQUEST_NUMBER.test(number) ? number : shortId(request?.id);
};

export function matchesSearch(request, text, requesterName = "") {
  const wanted = norm(text).replace(/^#/, "");
  if (!wanted) return true;
  // matchedDonorCodes: anonymised codes of confirmed donors (DNR-0023).
  const donorCodes = Array.isArray(request?.matchedDonorCodes) ? request.matchedDonorCodes : [];
  return [
    patientNameOf(request),
    requesterName,
    request?.hospitalName,
    request?.hospital,
    request?.id,
    // BR-2026-000123: the number the requester reads out to PRC.
    request?.requestNumber,
    ...donorCodes,
  ]
    .some((value) => norm(value).includes(wanted));
}

const ACTIVE_TABS = ["pending", "cancellation", "approved", "readyForPickup"];

/** Requests PRC still acts on first, most urgent first; the rest newest first. */
export function sortRequests(requests) {
  const created = (r) => toDate(r.createdAt)?.getTime() || 0;
  const due = (r) => neededByOf(r)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const active = (r) => ACTIVE_TABS.includes(queueTabOf(r));
  return [...requests].sort((a, b) => {
    if (active(a) !== active(b)) return active(a) ? -1 : 1;
    if (active(a)) return due(a) - due(b) || created(a) - created(b);
    return created(b) - created(a);
  });
}

const phMonth = (date) => {
  const shifted = new Date(date.getTime() + PH_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${shifted.getUTCMonth()}`;
};

/** The four KPI cards, from the live request list. */
export function requestKpis(requests, now = new Date()) {
  const kpis = {
    pending: 0, cancellation: 0, dueNow: 0, dueNowPending: 0, approved: 0, matched: 0, prcStock: 0,
    readyForPickup: 0, pickupOverdue: 0, partialThisMonth: 0, noneReleasedThisMonth: 0, fulfilledThisMonth: 0,
  };
  const month = phMonth(now);
  for (const request of requests) {
    const tab = queueTabOf(request);
    if (tab === "pending") kpis.pending += 1;
    if (tab === "cancellation") kpis.cancellation += 1;
    if (tab === "approved") {
      kpis.approved += 1;
      if (norm(request.status) === RequestStatus.matched) kpis.matched += 1;
      if (hasPrcStock(request)) kpis.prcStock += 1;
    }
    if (tab === "readyForPickup") {
      kpis.readyForPickup += 1;
      if (isPickupOverdue(request, now.getTime())) kpis.pickupOverdue += 1;
    }
    if (ACTIVE_TABS.includes(tab) && isDueNow(request, now)) {
      kpis.dueNow += 1;
      if (tab === "pending") kpis.dueNowPending += 1;
    }
    if (tab === "fulfilled" || (tab === "archived" && norm(request.status) === RequestStatus.fulfilled)) {
      const at = toDate(request.fulfilledAt ?? request.updatedAt);
      if (at && phMonth(at) === month) {
        kpis.fulfilledThisMonth += 1;
        const released = releasedUnitsOf(request);
        if (request.fulfillment && released < unitsNeededOf(request)) {
          if (released > 0) kpis.partialThisMonth += 1;
          else kpis.noneReleasedThisMonth += 1;
        }
      }
    }
  }
  return kpis;
}

export const formatDate = (value, withTime = false) => {
  const date = toDate(value);
  if (!date) return "Not specified";
  return date.toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
};

/**
 * A full name as "First Middle Last" (the same order as the donor pages).
 * `prefix` reads the split fields the app saves on a request, e.g.
 * personNameOf(request, "patient") reads patientFirstName / patientMiddleName
 * / patientLastName; `fallback` is used for older records without them.
 */
export const personNameOf = (record, prefix = "", fallback = "") => {
  const key = (part) => (prefix ? `${prefix}${part[0].toUpperCase()}${part.slice(1)}` : part);
  const full = ["firstName", "middleName", "lastName"]
    .map((part) => String(record?.[key(part)] ?? "").trim())
    .filter(Boolean)
    .join(" ");
  return full || String(fallback || "").trim();
};

/** users/{uid} display name: "First Middle Last" from the profile. */
export const userNameOf = (profile) => {
  if (!profile) return "";
  return personNameOf(profile, "", profile.fullName || profile.displayName || profile.name || profile.email || "");
};

// Spreadsheet apps run cells that start with these as formulas.
const csvCell = (value) => {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV of the given rows ({ request, requesterName, municipality }). */
export function requestsCsv(rows) {
  const header = [
    "Request ID", "Patient", "Requester", "Blood type", "Units", "Component", "Hospital",
    "Municipality", "Needed by", "Urgency", "Status", "Archived", "PRC reserved units", "Units released", "Submitted",
  ];
  const lines = rows.map(({ request, requesterName, municipality }) => {
    const urgency = showsUrgency(request) ? urgencyOf(request).label : "";
    const due = neededByOf(request);
    const created = toDate(request.createdAt);
    return [
      request.id, patientNameOf(request), requesterName, request.bloodType, unitsNeededOf(request),
      request.component || "Whole Blood", request.hospitalName || request.hospital, municipality,
      due ? due.toISOString().slice(0, 10) : "", urgency, requestStateLabel(request),
      isRequestArchived(request) ? "yes" : "", reservedUnitsOf(request) || "",
      request.fulfillment ? releasedUnitsOf(request) : "",
      created ? created.toISOString() : "",
    ].map(csvCell).join(",");
  });
  return [header.map(csvCell).join(","), ...lines].join("\r\n");
}

/** The patient's full name, "First Middle Last". */
export const patientNameOf = (request) => personNameOf(request, "patient", request?.patientName);
