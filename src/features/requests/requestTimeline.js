// Activity timeline for one request, built from the timestamps the app,
// the portal and the backend already write on blood_requests/{id}.

import { RequestStatus } from "../../constants/statuses";
import { prcStockNoticesOf, toDate } from "./requestQueue";

const norm = (value) => String(value ?? "").trim().toLowerCase();

const units = (n) => `${n} unit${n === 1 ? "" : "s"}`;

/** Title, tone and detail for one fulfillmentLog entry (Step 4). */
export function fulfillmentEventText(entry) {
  const stock = Number(entry?.fromStock) || 0;
  const donors = (entry?.donorUnits || []).reduce((sum, d) => sum + (Number(d.units) || 0), 0);
  const parts = [stock && `${units(stock)} from PRC stock`, donors && `${units(donors)} from donors`].filter(Boolean);
  const what = parts.join(" + ") || "units";
  const reason = entry?.reason ? `Reason: ${entry.reason}` : "";
  const after = entry?.collections?.[0]?.after;
  switch (entry?.type) {
    case "assessed":
      return {
        tone: "blue",
        title: "Donor collection assessed",
        detail: after ? `${after.usableUnits} usable, ${after.unusableUnits} unusable, ${after.allocatedUnits} allocated to this request` : "",
      };
    case "allocated":
      return { tone: "blue", title: "Donor units allocated to this request", detail: after ? `${after.allocatedUnits} allocated now` : "" };
    case "deallocated":
      return { tone: "amber", title: "Donor units returned to PRC", detail: reason };
    case "ready":
      return { tone: "emerald", title: `Ready for pickup: ${what}`, detail: entry.instructions || "" };
    case "unready":
      return { tone: "amber", title: `No longer ready: ${what}`, detail: "" };
    case "released":
      return {
        tone: "emerald",
        title: `Released to the requester: ${what}`,
        detail: [entry.note, entry.completes ? "All requested units released." : ""].filter(Boolean).join(" "),
      };
    case "marked_unusable":
      return { tone: "rose", title: `${units(Number(entry.units) || 0)} marked unusable (${entry.from || "unallocated"})`, detail: reason };
    case "reassessed":
      return { tone: "amber", title: "Donor collection reassessed", detail: [after && `${after.usableUnits} usable now`, reason].filter(Boolean).join(". ") };
    case "returned_to_stock":
      return { tone: "amber", title: `${units(stock)} returned to PRC stock`, detail: reason };
    case "extended":
      return { tone: "amber", title: "Pickup time extended by 12 hours", detail: reason };
    case "cleared_by_cancellation":
      return { tone: "gray", title: "Readiness and allocations cleared (cancellation approved)", detail: "Released units are kept." };
    case "cleared_on_completion":
      return {
        tone: "gray",
        title: "Readiness and allocations cleared (request completed)",
        detail: entry.stockReturned ? `${units(entry.stockReturned)} of reserved PRC stock returned.` : "Released units are kept.",
      };
    default:
      return { tone: "gray", title: `Fulfillment record: ${entry?.type || "update"}`, detail: "" };
  }
}

/** [{ key, at: Date, tone, title, detail, actorId }] oldest first. */
export function requestTimeline(request) {
  const events = [];
  const add = (key, value, tone, title, detail = "", actorId = null) => {
    const at = toDate(value);
    if (at) events.push({ key, at, tone, title, detail, actorId });
  };
  const notices = prcStockNoticesOf(request);

  add("submitted", request.createdAt, "gray", "Request submitted", "", request.requesterId || request.userId);

  if (request.reviewedAt) {
    const rejected = norm(request.status) === RequestStatus.rejected || Boolean(request.rejectionReason);
    const withStock = notices.some((n) => n.approvedRequest);
    add(
      "reviewed",
      request.reviewedAt,
      rejected ? "rose" : "emerald",
      rejected ? "Rejected by PRC" : withStock ? "Approved with PRC stock" : "Approved by PRC",
      rejected ? request.rejectionReason || request.adminNotes || "" : "",
      request.reviewedBy
    );
  }

  notices.forEach((notice, index) => {
    const units = Number(notice.reservedUnits) || 0;
    add(
      `prc-${index}`,
      notice.notifiedAt,
      "violet",
      `PRC stock notice${notices.length > 1 ? ` #${index + 1}` : ""}: ${units} unit${units === 1 ? "" : "s"} reserved`,
      notice.pickupInstructions || "",
      notice.notifiedBy
    );
  });

  // Step 4 fulfillment history: one entry per PRC action, never edited.
  const log = Array.isArray(request.fulfillmentLog) ? request.fulfillmentLog : [];
  log.forEach((entry, index) => {
    const { title, tone, detail } = fulfillmentEventText(entry);
    add(`ful-${entry.id || index}`, entry.at, tone, title, detail, entry.by);
  });

  add("matched", request.matchedAt, "emerald", "All units matched with confirmed donors");
  add("reopened", request.reopenedAt, "amber", "Reopened to donors");
  add("fulfilled", request.fulfilledAt, "blue", "Marked fulfilled", "", request.fulfilledBy);
  // Cancellation requests (X2): every decided one, and the one waiting now.
  const history = Array.isArray(request.cancellationHistory) ? request.cancellationHistory : [];
  history.forEach((entry, index) => {
    add(`cancel-req-${index}`, entry.requestedAt, "amber", "Requester asked to cancel", entry.reason || "", entry.requestedBy);
    if (norm(entry.status) === "declined") {
      add(`cancel-dec-${index}`, entry.decidedAt, "amber", "PRC kept the request open", entry.decisionNote || "", entry.decidedBy);
    }
  });
  const current = request.cancellationRequest;
  if (norm(current?.status) === "pending") {
    add("cancel-req-current", current.requestedAt, "amber", "Requester asked to cancel (waiting for PRC)", current.reason || "", current.requestedBy);
  }
  const requesterId = request.requesterId || request.userId;
  const byPrc = request.cancelledBy && request.cancelledBy !== requesterId;
  add(
    "cancelled",
    request.cancelledAt,
    "gray",
    byPrc ? "Cancellation approved by PRC" : "Cancelled by the requester",
    request.cancellationReason || "",
    request.cancelledBy
  );
  add("expired", request.expiredAt, "gray", "Expired (target date passed)");
  add("archived", request.archivedAt, "gray", "Archived", "", request.archivedBy);
  add("restored", request.restoredAt, "gray", "Restored from the archive", "", request.restoredBy);

  return events.sort((a, b) => a.at - b.at);
}
