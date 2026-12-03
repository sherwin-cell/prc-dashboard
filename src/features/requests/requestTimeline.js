// Activity timeline for one request, built from the timestamps the app,
// the portal and the backend already write on blood_requests/{id}.
//
// Every event belongs to one Official Workflow stage (section 2) so the
// request page can group them: Submitted, PRC review, Blood availability,
// Cancellation, Ready for pickup and release, Closed. Events left over from
// rules the workflow does not have (automatic expiry, a requester cancelling
// directly, the "Donor matched" status) are marked `legacy`.

import { RequestStatus } from "../../constants/statuses";
import { prcStockNoticesOf, toDate } from "./requestQueue";

const norm = (value) => String(value ?? "").trim().toLowerCase();

const units = (n) => `${n} unit${n === 1 ? "" : "s"}`;

/** The stages, in workflow order, with the heading shown on the request page. */
export const TIMELINE_STAGES = [
  { id: "submitted", title: "Submitted" },
  { id: "review", title: "PRC review" },
  { id: "availability", title: "Blood availability" },
  { id: "cancellation", title: "Cancellation" },
  { id: "pickup", title: "Ready for pickup and release" },
  { id: "closed", title: "Closed" },
];

/** Title, tone, detail and stage for one fulfillmentLog entry. */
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
        stage: "availability",
        tone: "blue",
        title: "PRC checked a donor's collected blood",
        detail: after ? `${after.usableUnits} usable, ${after.unusableUnits} not usable, ${after.allocatedUnits} assigned to this request` : "",
      };
    case "allocated":
      return {
        stage: "availability",
        tone: "blue",
        title: "Donated blood assigned to this request",
        detail: after ? `${units(after.allocatedUnits)} assigned now` : "",
      };
    case "deallocated":
      return { stage: "availability", tone: "amber", title: "Donated blood taken off this request", detail: reason };
    case "ready":
      return { stage: "pickup", tone: "emerald", title: `Ready for pickup: ${what}`, detail: entry.instructions || "" };
    case "unready":
      return {
        stage: "pickup",
        tone: "amber",
        title: `No longer ready for pickup: ${what}${entry.noShow ? " (requester did not show up)" : ""}`,
        detail: reason,
      };
    case "released":
      return {
        stage: "pickup",
        tone: "emerald",
        title: `Released to the requester: ${what}`,
        detail: [entry.note, entry.completes ? "All requested units released." : ""].filter(Boolean).join(" "),
      };
    case "marked_unusable":
      return {
        stage: "availability",
        tone: "rose",
        title: `${units(Number(entry.units) || 0)} found not usable (${entry.from || "not yet assigned"})`,
        detail: reason,
      };
    case "reassessed":
      return {
        stage: "availability",
        tone: "amber",
        title: "PRC rechecked a donor's collected blood",
        detail: [after && `${after.usableUnits} usable now`, reason].filter(Boolean).join(". "),
      };
    case "returned_to_stock":
      return { stage: "availability", tone: "amber", title: `${units(stock)} returned to PRC stock`, detail: reason };
    case "extended":
      return { stage: "pickup", tone: "amber", title: "Pickup time extended by 12 hours", detail: reason };
    case "cleared_by_cancellation":
      return {
        stage: "cancellation",
        tone: "gray",
        title: "Pickup and assigned blood cleared (cancellation confirmed)",
        detail: "Units already released stay on the record.",
      };
    case "cleared_on_completion":
      return {
        stage: "closed",
        tone: "gray",
        title: "Pickup and assigned blood cleared (request closed)",
        detail: entry.stockReturned ? `${units(entry.stockReturned)} of reserved PRC stock returned.` : "Units already released stay on the record.",
      };
    default:
      return { stage: "pickup", tone: "gray", title: `Fulfilment record: ${entry?.type || "update"}`, detail: "" };
  }
}

/** [{ key, at: Date, stage, tone, title, detail, actorId, legacy }] oldest first. */
export function requestTimeline(request) {
  const events = [];
  const add = (key, value, stage, tone, title, detail = "", actorId = null, legacy = false) => {
    const at = toDate(value);
    if (at) events.push({ key, at, stage, tone, title, detail, actorId, legacy });
  };
  const notices = prcStockNoticesOf(request);
  const requesterId = request.requesterId || request.userId;

  add("submitted", request.createdAt, "submitted", "gray", "Request submitted with the BRF", "", requesterId);

  if (request.reviewedAt) {
    const rejected = norm(request.status) === RequestStatus.rejected || Boolean(request.rejectionReason);
    const withStock = notices.some((n) => n.approvedRequest);
    add(
      "reviewed",
      request.reviewedAt,
      "review",
      rejected ? "rose" : "emerald",
      rejected ? "Rejected by PRC" : withStock ? "Approved by PRC, with PRC stock" : "Approved by PRC",
      rejected ? request.rejectionReason || request.adminNotes || "" : "",
      request.reviewedBy
    );
  }

  notices.forEach((notice, index) => {
    const reserved = Number(notice.reservedUnits) || 0;
    add(
      `prc-${index}`,
      notice.notifiedAt,
      "availability",
      "violet",
      `PRC stock: ${units(reserved)} reserved, requester notified${notices.length > 1 ? ` (notice ${index + 1})` : ""}`,
      notice.pickupInstructions || "",
      notice.notifiedBy
    );
  });

  // Fulfilment history: one entry per PRC action, never edited.
  const log = Array.isArray(request.fulfillmentLog) ? request.fulfillmentLog : [];
  log.forEach((entry, index) => {
    const { stage, title, tone, detail } = fulfillmentEventText(entry);
    add(`ful-${entry.id || index}`, entry.at, stage, tone, title, detail, entry.by);
  });

  const matching = request.donorMatching;
  if (matching && String(matching.status ?? "").trim().toLowerCase() === "authorized") {
    add(
      "matching",
      matching.authorizedAt,
      "availability",
      "blue",
      `Donor matching authorized for ${units(Number(matching.units) || 0)}`,
      matching.note || "",
      matching.authorizedBy
    );
  }

  // "Donor matched" is not a workflow status (decision register F9).
  add("matched", request.matchedAt, "availability", "emerald", "Confirmed donors covered all outstanding units", "", null, true);
  add("reopened", request.reopenedAt, "availability", "amber", "Outstanding units opened to donors again", "", null, true);

  // Cancellation requests (W8): every decided one, and the one waiting now.
  const history = Array.isArray(request.cancellationHistory) ? request.cancellationHistory : [];
  history.forEach((entry, index) => {
    add(`cancel-req-${index}`, entry.requestedAt, "cancellation", "amber", "Requester asked to cancel", entry.reason || "", entry.requestedBy);
    if (norm(entry.status) === "declined") {
      add(`cancel-dec-${index}`, entry.decidedAt, "cancellation", "amber", "PRC kept the request open", entry.decisionNote || "", entry.decidedBy);
    }
  });
  const current = request.cancellationRequest;
  if (norm(current?.status) === "pending") {
    add("cancel-req-current", current.requestedAt, "cancellation", "amber", "Requester asked to cancel (waiting for PRC)", current.reason || "", current.requestedBy);
  }
  const byPrc = request.cancelledBy && request.cancelledBy !== requesterId;
  add(
    "cancelled",
    request.cancelledAt,
    "cancellation",
    "gray",
    byPrc ? "PRC confirmed the cancellation" : "Cancelled by the requester without PRC review",
    request.cancellationReason || "",
    request.cancelledBy,
    !byPrc
  );

  add("fulfilled", request.fulfilledAt, "closed", "blue", "PRC marked the request fulfilled", "", request.fulfilledBy);
  add("expired", request.expiredAt, "closed", "gray", "Expired automatically (rule no longer used)", "", null, true);
  add("archived", request.archivedAt, "closed", "gray", "Archived", "", request.archivedBy);
  add("restored", request.restoredAt, "closed", "gray", "Restored from the archive", "", request.restoredBy);

  return events.sort((a, b) => a.at - b.at);
}

/** Events grouped under TIMELINE_STAGES, keeping only stages with events. */
export function groupTimeline(events) {
  return TIMELINE_STAGES.map((stage) => ({ ...stage, events: events.filter((e) => e.stage === stage.id) })).filter(
    (group) => group.events.length > 0
  );
}
