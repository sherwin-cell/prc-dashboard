import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { db } from "../../firebase/config";
import { doc, serverTimestamp, writeBatch } from "firebase/firestore";
import {
  LuArchive,
  LuArrowLeft,
  LuBan,
  LuBellRing,
  LuCheck,
  LuCircleCheck,
  LuClipboardCheck,
  LuClock,
  LuPackageCheck,
  LuRotateCcw,
  LuShieldCheck,
  LuTrash2,
  LuX,
} from "react-icons/lu";
import { useAuth } from "../../context/useAuth";
import RequestOffersList from "../../components/admin/RequestOffersList";
import DocumentViewer from "../../components/common/DocumentViewer";
import {
  archiveRequest,
  deleteRequest,
  markRequestFulfilled,
  reconcileMatchedStatus,
  restoreRequest,
  saveReviewChecklistItem,
  BLOOD_COMPONENTS,
  MAX_REQUEST_UNITS,
  hasPrcUnits,
  saveRequestedUnits,
  subscribeToRequestOffers,
  authorizeDonorMatching,
  summaryFieldsOf,
} from "../../services/firestore/requestService";
import {
  CancellationRequestStatus,
  RequestStatus,
  canArchiveRequest,
  isRequestArchived,
  isRequestCancellable,
  isRequestOpen,
  NO_UNITS_RELEASED_LABEL,
  PARTIALLY_FULFILLED_LABEL,
  pendingCancellationOf,
  requestStateLabel,
  requestStatusClasses,
  outstandingUnitsOf,
  requestStatusLabel,
  unitsNeededOf,
} from "../../constants/statuses";
import {
  DonorMatchingStatus,
  PICKUP_WINDOW_HOURS,
  authorizedUnitsOf,
  isPickupOverdue,
  matchingAuthorized,
  matchingDecisionPending,
  pickupDeadlineMs,
  pickupOf,
  quantities,
} from "../../services/firestore/fulfillment";
import CancellationReview from "./CancellationReview";
import FulfillmentPanel from "./FulfillmentPanel";
import PrcStockModal from "./PrcStockModal";
import RequestStepper from "./RequestStepper";
import {
  formatDate,
  formatPhTime,
  needsOverdueReview,
  neededByOf,
  nextStepOf,
  prcStockNoticesOf,
  queueTabOf,
  remainingUnitsOf,
  remainingUnitsText,
  requestNumberOf,
  requirementLabel,
  reservedUnitsOf,
  showsUrgency,
  urgencyOf,
  userNameOf,
  personNameOf,
  patientNameOf,
} from "./requestQueue";
import { groupTimeline, requestTimeline } from "./requestTimeline";
import { useUserProfiles } from "../../hooks/useDocsById";

const CONFIRM_COPY = {
  approve: { title: "Approve request", verb: "approve", button: "Approve request", color: "bg-emerald-600 hover:bg-emerald-700" },
  reject: { title: "Reject request", verb: "reject", button: "Reject request", color: "bg-rose-600 hover:bg-rose-700" },
  fulfill: { title: "Mark request fulfilled", verb: "mark as fulfilled", button: "Mark fulfilled", color: "bg-blue-600 hover:bg-blue-700" },
  archive: { title: "Archive request", verb: "archive", button: "Archive request", color: "bg-amber-600 hover:bg-amber-700" },
  restore: { title: "Restore request", verb: "restore", button: "Restore request", color: "bg-gray-900 hover:bg-black" },
  delete: { title: "Delete request", verb: "permanently delete", button: "Delete request", color: "bg-rose-600 hover:bg-rose-700" },
};

// reviewChecklist.{id} on the request (admin-only; see firestore.rules).
const CHECKLIST = [
  { id: "brfMatches", label: "BRF matches patient & hospital", hint: "Name, hospital and blood need on the form agree with the typed fields." },
  { id: "physicianVerified", label: "Physician & license verified", hint: "The requesting physician's name and PRC license number are on the BRF." },
  { id: "idMatches", label: "ID matches requester", hint: "The ID photos show the account holder who submitted the request." },
];

const TONES = {
  gray: "bg-gray-400",
  emerald: "bg-emerald-500",
  rose: "bg-rose-500",
  violet: "bg-violet-500",
  amber: "bg-amber-500",
  blue: "bg-blue-500",
};

// Left edge and heading colour of the "Next step" panel.
const STEP_TONES = {
  amber: "border-l-amber-500 bg-amber-50/60",
  sky: "border-l-sky-500 bg-sky-50/60",
  teal: "border-l-teal-500 bg-teal-50/60",
  rose: "border-l-rose-600 bg-rose-50/70",
  gray: "border-l-gray-400 bg-gray-50",
};

const SECTIONS = [
  { id: "review", label: "Request & documents" },
  { id: "blood", label: "Blood & donors" },
  { id: "history", label: "History" },
];

const hemoglobinLabel = (value) => {
  const text = String(value ?? "").trim();
  if (!text) return "Not given";
  // A bare number is hemoglobin in g/dL; anything else is shown as typed.
  return /^\d+(\.\d+)?$/.test(text) ? `${text} g/dL` : text;
};

const Field = ({ label, children }) => (
  <div className="min-w-0">
    <dt className="text-[11px] font-medium text-gray-500">{label}</dt>
    <dd className="mt-0.5 break-words text-sm font-medium text-gray-900">{children || <span className="text-gray-400">Not given</span>}</dd>
  </div>
);

const Card = ({ title, icon, children, className = "" }) => (
  <section className={`rounded-2xl border border-gray-200 bg-white p-4 ${className}`}>
    <h3 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-gray-900">
      {icon}
      {title}
    </h3>
    {children}
  </section>
);

/** Re-renders every `ms` so countdowns stay current. */
function useNow(ms) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

const timeLeft = (ms) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
};

/** "pdf" for older PDF forms (secure://raw/... or a public .pdf link), otherwise "image". */
const brfType = (value) => (typeof value === "string" && /\.pdf(\?|#|$)/i.test(value) ? "pdf" : "image");

/** The section that holds PRC's current work on this request. */
const defaultSection = (request) => {
  const tab = queueTabOf(request);
  if (tab === "pending") return "review";
  if (tab === "approved" || tab === "readyForPickup") return "blood";
  return "history";
};

/**
 * One blood request, laid out along the Official Workflow: where it is
 * (progress bar), what PRC does next (with only the actions for that step),
 * then the request, the blood and donors, and the history in sections.
 */
const BloodRequestDetail = ({ request: reqData, requester, onBack, backTo = "/blood-requests" }) => {
  const { currentUser } = useAuth();
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [rejectionReason, setRejectionReason] = useState(""); // shown to the requester in the app
  const [confirm, setConfirm] = useState(null); // CONFIRM_COPY key
  const [busy, setBusy] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  // Authorize donor matching dialog: { units, note } while open.
  const [matchingDraft, setMatchingDraft] = useState(null);
  const [savingItem, setSavingItem] = useState("");
  const [returnStock, setReturnStock] = useState(false); // closing short: also return reserved PRC stock
  const [section, setSection] = useState(() => defaultSection(reqData));
  // Units and component, read by PRC from the BRF (requesters no longer enter them).
  const [unitsDraft, setUnitsDraft] = useState(reqData.unitsRequired ?? reqData.unitsNeeded ?? "");
  const [componentDraft, setComponentDraft] = useState(
    BLOOD_COMPONENTS.includes(reqData.component) ? reqData.component : ""
  );
  const [savingUnits, setSavingUnits] = useState(false);
  const now = useNow(30_000);
  // Donor offers: confirmed donors count toward covering the units.
  const [offers, setOffers] = useState([]);
  useEffect(() => subscribeToRequestOffers(reqData.id, setOffers, () => setOffers([])), [reqData.id]);

  const status = reqData.status || RequestStatus.pending;
  const isPending = status === RequestStatus.pending;
  const archived = isRequestArchived(reqData);
  const open = isRequestOpen(status) && !archived;
  const units = unitsNeededOf(reqData);
  const reserved = reservedUnitsOf(reqData);
  const urgency = urgencyOf(reqData);
  // Step 4 accounting: N needed, S PRC stock, donor coverage, released.
  const q = quantities(reqData, offers);
  const pickup = pickupOf(reqData);
  const deadline = pickupDeadlineMs(pickup);
  const pickupOverdue = isPickupOverdue(reqData, now);
  const overdueReview = needsOverdueReview(reqData, new Date(now));
  const cancellationPending = Boolean(pendingCancellationOf(reqData));
  const next = nextStepOf(reqData, new Date(now));
  const id = reqData.idVerification || {};
  const hasIdPhotos = Boolean(id.frontIdImageUrl || id.backIdImageUrl);
  const requesterName = userNameOf(requester) || "Unknown requester";
  const requesterId = reqData.requesterId || reqData.userId;
  // cancelledBy is the admin when PRC approved a cancellation request (W8).
  const approvedByPrc =
    status === RequestStatus.cancelled &&
    reqData.cancellationRequest?.status === CancellationRequestStatus.approved &&
    reqData.cancelledBy !== requesterId;
  const lastDeclined =
    isRequestCancellable(status) && reqData.cancellationRequest?.status === CancellationRequestStatus.declined
      ? reqData.cancellationRequest
      : null;
  const hasBloodSection = !isPending && status !== RequestStatus.rejected;

  const checklist = reqData.reviewChecklist || {};
  const requiredItems = CHECKLIST.filter((item) => item.id !== "idMatches" || hasIdPhotos);
  const checkedCount = requiredItems.filter((item) => checklist[item.id] === true).length;
  const checklistDone = checkedCount === requiredItems.length;
  const unitsSet = hasPrcUnits(reqData);
  const needsUnits = isPending && !unitsSet;
  const needsChecklist = isPending && !checklistDone;

  const flash = (message) => {
    setNotice(message);
    setTimeout(() => setNotice(""), 5000);
  };

  const saveUnits = async () => {
    setSavingUnits(true);
    setActionError("");
    try {
      await saveRequestedUnits(reqData.id, { units: unitsDraft, component: componentDraft }, currentUser);
      flash("Units and component saved from the BRF.");
    } catch (error) {
      setActionError(error.message || "Could not save the units.");
    } finally {
      setSavingUnits(false);
    }
  };

  const timeline = useMemo(() => requestTimeline(reqData), [reqData]);
  const groups = useMemo(() => groupTimeline(timeline), [timeline]);
  const actorIds = useMemo(() => timeline.map((e) => e.actorId), [timeline]);
  const actors = useUserProfiles(actorIds);
  const actorName = (uid) => {
    if (!uid) return "";
    if (uid === currentUser?.uid) return "you";
    return userNameOf(actors[uid]) || (uid === requesterId ? "the requester" : "PRC admin");
  };

  const toggleChecklist = async (item, checked) => {
    setSavingItem(item);
    setActionError("");
    try {
      await saveReviewChecklistItem(reqData.id, item, checked, currentUser);
    } catch (error) {
      setActionError(error.message || "Could not save the checklist.");
    } finally {
      setSavingItem("");
    }
  };

  const review = async (actionType) => {
    if (reqData.status !== RequestStatus.pending) {
      throw new Error(`This request is "${requestStatusLabel(reqData.status)}" and can no longer be reviewed.`);
    }
    const reason = rejectionReason.trim();
    if (actionType === "reject" && !reason) throw new Error("Enter a reason for the requester before rejecting.");
    if (actionType === "approve" && !checklistDone) throw new Error("Complete the review checklist before approving.");
    if (actionType === "approve" && !hasPrcUnits(reqData)) {
      throw new Error("Set the units and blood component from the BRF before approving.");
    }

    // Official Workflow status names: approved / rejected.
    const newStatus = actionType === "approve" ? RequestStatus.approved : RequestStatus.rejected;
    const batch = writeBatch(db);
    batch.update(doc(db, "blood_requests", reqData.id), {
      status: newStatus,
      // The backend times the approval/rejection notice from reviewedAt.
      reviewedAt: serverTimestamp(),
      reviewedBy: currentUser?.uid || "admin",
      ...(actionType === "reject" ? { rejectionReason: reason } : {}),
      // Official Workflow §2.2 B: approval does not open the request to
      // donors; PRC checks its stock, then may authorize donor matching.
      ...(actionType === "approve" ? { donorMatching: { status: DonorMatchingStatus.notAuthorized } } : {}),
      // PRC's check of the attached ID belongs to this request (Official
      // Workflow §9: PRC never approves identity verification, which the
      // backend does automatically, so id_verifications is not touched).
      ...(reqData.idVerification
        ? {
            "idVerification.prcReview": {
              result: checklist.idMatches === true ? "matches" : "not_confirmed",
              reviewedBy: currentUser?.uid || "admin",
              reviewedAt: serverTimestamp(),
            },
          }
        : {}),
      updatedAt: serverTimestamp(),
    });

    // Anonymized summary shown to donors (no patient identity, requester
    // contact details or Blood Request Form). Only for published requests.
    if (actionType === "approve") {
      batch.set(doc(db, "request_summaries", reqData.id), {
        ...summaryFieldsOf(reqData),
        // Donors are asked only for units PRC's stock does not cover, and
        // only after PRC authorizes donor matching.
        outstandingUnits: outstandingUnitsOf(reqData),
        acceptingOffers: false,
        status: RequestStatus.approved,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    setRejectionReason("");
    return actionType === "approve"
      ? "Request approved. Next, cover the units with PRC stock or authorize donor matching."
      : "Request rejected. The requester sees your reason in the app.";
  };

  const runConfirmed = async () => {
    const action = confirm;
    if (!action) return;
    setBusy(true);
    setActionError("");
    try {
      let message;
      if (action === "approve" || action === "reject") {
        message = await review(action);
        if (action === "approve") setSection("blood");
      } else {
        const run = { archive: archiveRequest, restore: restoreRequest, delete: deleteRequest }[action];
        const result =
          action === "fulfill"
            ? await markRequestFulfilled(reqData.id, currentUser, {
                returnStock,
                expectedRevision: reqData.fulfillmentRevision ?? 0,
              })
            : await run(reqData.id, currentUser);
        if (!result.success) throw new Error(result.error || `Could not ${CONFIRM_COPY[action].verb} the request.`);
        message = {
          fulfill: `${
            q.remaining === 0
              ? "Marked fulfilled"
              : q.released > 0
                ? `Completed as partially fulfilled (${q.released} of ${q.N} released)`
                : `Closed with no units released (0 of ${q.N})`
          }${result.declined ? `; ${result.declined} waiting offer(s) declined` : ""}.`,
          archive: "Request archived. Find it under the Archived tab.",
          restore: "Request restored.",
          delete: "Request deleted.",
        }[action];
        if (action === "delete") {
          setConfirm(null);
          onBack();
          return;
        }
      }
      flash(message);
      setConfirm(null);
      setReturnStock(false);
    } catch (error) {
      console.error(`Error (${action}) on request:`, error);
      setActionError(error.message || "Something went wrong.");
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const documents = [
    // BRFs are uploaded as photos; requests filed before that hold a PDF.
    { id: "brf", label: "BRF", type: brfType(reqData.brfFileUrl), value: reqData.brfFileUrl, primary: true },
    { id: "front", label: "Front ID", type: "image", value: id.frontIdImageUrl },
    { id: "back", label: "Back ID", type: "image", value: id.backIdImageUrl },
  ];

  const btn = "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  const quietBtn = `${btn} border border-gray-200 bg-white text-gray-700 hover:bg-gray-50`;
  // One PRC stock notice per request: once the requester was told, the
  // button goes away so PRC does not send a second notice by mistake. A
  // correction is made from the "Blood reserved at PRC" card.
  const stockButton = reqData.prcStock ? null : (
    <button
      className={`${btn} border border-violet-200 bg-white text-violet-800 hover:bg-violet-50`}
      disabled={needsChecklist || needsUnits}
      title={needsUnits ? "Set the units and component from the BRF first" : needsChecklist ? "Complete the review checklist first" : undefined}
      onClick={() => setStockOpen(true)}
    >
      <LuPackageCheck size={15} /> Blood is available at PRC
    </button>
  );
  // Official Workflow §2.3 / §5: Fulfilled only after PRC released blood.
  // Releasing every unit fulfils the request by itself, so this button is
  // only for closing after a partial release.
  const fulfillButton =
    q.released > 0 && q.remaining > 0 ? (
      <button className={`${btn} border border-blue-200 bg-white text-blue-800 hover:bg-blue-50`} onClick={() => setConfirm("fulfill")}>
        <LuCircleCheck size={15} /> Close as partially fulfilled
      </button>
    ) : null;
  const goTo = (target) => (
    <button className={`${btn} bg-gray-900 text-white hover:bg-gray-800`} onClick={() => setSection(target)}>
      {target === "blood" ? "Open Blood & donors" : target === "review" ? "Open the request & documents" : "Open history"}
    </button>
  );

  // Partial ready / release: the box the app shows as "Remaining N units".
  const rest = remainingUnitsOf(reqData);
  const remainingBox =
    rest.units > 0 ? (
      <div className="rounded-xl border border-sky-200 bg-white p-3 text-sm text-gray-800" data-testid="remaining-units">
        <p className="font-semibold text-sky-900">
          Remaining {rest.units} unit{rest.units === 1 ? "" : "s"}
        </p>
        <p className="mt-1 text-gray-700">
          {rest.readyNow > 0
            ? `The requester can pick up ${rest.readyNow} unit${rest.readyNow === 1 ? "" : "s"} now. `
            : `${rest.released} of ${q.N} unit${q.N === 1 ? "" : "s"} released. `}
          {remainingUnitsText(rest)}
        </p>
        <p className="mt-1 text-xs text-gray-500">The requester sees the same in their Request Progress and is notified when the rest is ready.</p>
      </div>
    ) : null;

  /** The body of the "Next step" panel: what to check and the actions for this step. */
  const nextStepBody = () => {
    if (archived) {
      return (
        <div className="flex flex-wrap gap-2">
          <button className={`${btn} bg-gray-900 text-white hover:bg-black`} onClick={() => setConfirm("restore")}>
            <LuRotateCcw size={15} /> Restore request
          </button>
        </div>
      );
    }
    if (cancellationPending) {
      return <CancellationReview request={reqData} onDone={flash} />;
    }
    if (isPending) {
      const todo = [
        { done: unitsSet, text: unitsSet ? `Units and component confirmed: ${requirementLabel(reqData)}` : "Confirm the units and blood component from the BRF" },
        { done: checklistDone, text: `Review checklist: ${checkedCount} of ${requiredItems.length} checked` },
      ];
      return (
        <div className="space-y-4">
          <ul className="space-y-1.5">
            {todo.map((item) => (
              <li key={item.text} className="flex items-center gap-2 text-sm text-gray-800">
                <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${item.done ? "bg-emerald-600 text-white" : "border-2 border-amber-400 bg-white"}`}>
                  {item.done && <LuCheck size={12} />}
                </span>
                {item.text}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              className={`${btn} bg-emerald-600 text-white hover:bg-emerald-700`}
              disabled={needsChecklist || needsUnits}
              title={needsUnits ? "Set the units and component from the BRF first" : needsChecklist ? "Complete the review checklist first" : undefined}
              onClick={() => setConfirm("approve")}
            >
              <LuCheck size={15} /> Approve
            </button>
            <button className={`${btn} border border-rose-200 bg-white text-rose-700 hover:bg-rose-50`} onClick={() => setConfirm("reject")}>
              <LuX size={15} /> Reject
            </button>
            {stockButton}
            {section !== "review" && goTo("review")}
          </div>
          <p className="text-xs text-gray-600">
            Use “Blood is available at PRC” when PRC stock covers some or all units: it approves the request and tells the requester.
          </p>
        </div>
      );
    }
    if (status === RequestStatus.readyForPickup) {
      return (
        <div className="space-y-4">
          {deadline && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <p className={`flex items-center gap-2 text-2xl font-black tabular-nums ${pickupOverdue ? "text-rose-700" : "text-teal-800"}`}>
                <LuClock size={22} />
                {pickupOverdue ? "Pickup time passed" : `${timeLeft(deadline - now)} left`}
              </p>
              <p className="text-sm text-gray-700">
                Pick up by <span className="font-semibold">{formatPhTime(deadline)}</span>
                {pickup?.windowHours > PICKUP_WINDOW_HOURS ? " (extended by PRC)" : ""}
              </p>
            </div>
          )}
          {pickup?.instructions && (
            <p className="rounded-xl border border-teal-200 bg-white p-3 text-sm text-gray-800">
              <span className="font-semibold">Instructions sent to the requester:</span> {pickup.instructions}
            </p>
          )}
          {remainingBox}
          <div className="flex flex-wrap gap-2">
            {rest.source === "prc" && matchingDecisionPending(reqData) && q.outstanding > 0 && (
              <button
                className={`${btn} bg-[#D91E2A] text-white hover:bg-[#B71C1C]`}
                onClick={() => setMatchingDraft({ units: q.outstanding, note: "" })}
              >
                Authorize donor matching
              </button>
            )}
            {section !== "blood" && goTo("blood")}
            {fulfillButton}
          </div>
          <p className="text-xs text-gray-600">Record the release, or extend the pickup time, in Blood & donors.</p>
        </div>
      );
    }
    if (open) {
      const deciding = matchingDecisionPending(reqData) && q.outstanding > 0;
      const authorizedUnits = authorizedUnitsOf(reqData);
      const matching = reqData.donorMatching;
      return (
        <div className="space-y-4">
          {deciding && (
            <div className="rounded-xl border border-amber-300 bg-white p-3 text-sm text-gray-800">
              <p className="font-semibold">{q.outstanding} unit{q.outstanding === 1 ? " is" : "s are"} not covered by PRC stock.</p>
              <p className="mt-1 text-gray-600">
                Check PRC's inventory first. If the blood is there, use “Blood is available at PRC”. If not, authorize donor matching:
                donors see this request and are alerted only after that.
              </p>
            </div>
          )}
          {remainingBox}
          {authorizedUnits != null && (
            <p className="text-sm text-gray-700">
              Donor matching authorized for <span className="font-semibold">{authorizedUnits} unit{authorizedUnits === 1 ? "" : "s"}</span>
              {matching?.authorizedAt ? ` on ${formatDate(matching.authorizedAt, true)}` : ""}
              {matching?.note ? `: “${matching.note}”` : ""}.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ["Units needed", q.N, "From the BRF, confirmed by PRC"],
              ["From PRC stock", q.S, "Reserved at PRC, not yet released"],
              ["From donors", q.coverage, "Confirmed donor offers and donated blood"],
              ["Released", q.released, "Handed over to the requester"],
              ["Not yet covered", q.stillNeeded, "Units with no PRC stock or donor yet"],
            ].map(([label, value, hint]) => (
              <div key={label} className="rounded-xl border border-gray-200 bg-white px-3 py-2" title={hint}>
                <dt className="text-[11px] font-medium text-gray-500">{label}</dt>
                <dd className={`text-xl font-black tabular-nums ${label === "Not yet covered" && value > 0 ? "text-[#B71C1C]" : "text-gray-900"}`}>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            {deciding && (
              <button
                className={`${btn} bg-[#D91E2A] text-white hover:bg-[#B71C1C]`}
                onClick={() => setMatchingDraft({ units: q.outstanding, note: "" })}
              >
                Authorize donor matching
              </button>
            )}
            {authorizedUnits != null && q.outstanding > 0 && (
              <button className={quietBtn} onClick={() => setMatchingDraft({ units: Math.min(authorizedUnits, q.outstanding), note: matching?.note || "" })}>
                Change authorized units
              </button>
            )}
            {stockButton}
            {!deciding && section !== "blood" && goTo("blood")}
            {fulfillButton}
          </div>
          <p className="text-xs text-gray-600">
            "Not yet covered" is what PRC still has to find. Confirm donor offers and mark blood ready for pickup in Blood & donors.
            {overdueReview && " This request is past its needed-by date. It stays open until PRC fulfils it or the requester's cancellation is confirmed."}
          </p>
        </div>
      );
    }
    // Closed: fulfilled, cancelled, rejected or (legacy) expired.
    return (
      <div className="flex flex-wrap gap-2">
        {canArchiveRequest(status) && (
          <button className={quietBtn} onClick={() => setConfirm("archive")}>
            <LuArchive size={15} /> Archive request
          </button>
        )}
        {section !== "history" && goTo("history")}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Who and what, with the quiet record-keeping actions. */}
      <header className="space-y-3">
        <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-600 hover:text-[#D91E2A]">
          <LuArrowLeft size={16} /> All blood requests
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-2xl font-extrabold text-gray-900">{patientNameOf(reqData) || "Unnamed patient"}</h1>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${requestStatusClasses(status)}`}>{requestStateLabel(reqData)}</span>
              {archived && <span className="rounded-full bg-gray-200 px-2.5 py-0.5 text-xs font-semibold text-gray-700">Archived</span>}
              {pickupOverdue && <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-xs font-semibold text-white">Pickup overdue</span>}
              {overdueReview && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">Past needed-by date</span>}
            </div>
            <p className="mt-1 text-sm text-gray-600">
              <span className="font-mono font-semibold text-gray-800">{requestNumberOf(reqData)}</span>
              {" · "}requested by <span className="font-semibold text-gray-800">{requesterName}</span>
              {requester?.email ? ` (${requester.email})` : ""}
              {" · "}submitted {formatDate(reqData.createdAt, true)}
            </p>
            <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-red-100 bg-red-50 px-3 py-1 text-sm font-bold text-[#B71C1C]">
              {requirementLabel(reqData)}
              {neededByOf(reqData) && <span className="font-medium text-gray-700">needed by {formatDate(neededByOf(reqData))}</span>}
            </p>
          </div>
          {(archived || canArchiveRequest(status)) && (
            <button className={`${btn} text-gray-500 hover:bg-rose-50 hover:text-rose-700`} onClick={() => setConfirm("delete")} title="Delete request permanently">
              <LuTrash2 size={15} /> Delete
            </button>
          )}
        </div>
      </header>

      <RequestStepper request={reqData} />

      {notice && (
        <div role="status" className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          <LuCheck size={16} className="shrink-0 text-emerald-600" /> {notice}
        </div>
      )}
      {actionError && (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">
          <span>{actionError}</span>
          <button onClick={() => setActionError("")} className="font-bold text-rose-500 hover:text-rose-700">Dismiss</button>
        </div>
      )}

      {/* What PRC does now: the one place with this step's actions. */}
      <section aria-labelledby="next-step" className={`rounded-2xl border border-gray-200 border-l-[6px] p-5 ${STEP_TONES[next.tone] || STEP_TONES.gray}`}>
        <p className="text-xs font-semibold text-gray-500">Next step for PRC</p>
        <h2 id="next-step" className="mt-1 text-lg font-bold text-gray-900">{next.text}</h2>
        <div className="mt-4">{nextStepBody()}</div>
      </section>

      {status === RequestStatus.cancelled && (
        <div role="status" className="flex items-start gap-2.5 rounded-2xl border border-gray-300 bg-gray-100 p-4 text-sm text-gray-800">
          <LuBan size={17} className="mt-0.5 shrink-0" />
          {approvedByPrc ? (
            <div>
              <p className="font-bold">PRC confirmed the requester's cancellation.</p>
              <p className="text-gray-600">
                Reason: {reqData.cancellationReason || "not given"}. Open donor offers were closed when it was confirmed.
                {reserved > 0 && ` ${reserved} PRC stock unit(s) were reserved: make sure they were released.`}
                {q.released > 0 && ` ${q.released} of ${q.N} unit(s) had already been released to the requester; that record is kept.`}
              </p>
            </div>
          ) : (
            <div>
              <p className="font-bold">The requester cancelled this request before cancellations needed PRC review.</p>
              <p className="text-gray-600">
                {reqData.cancellationReason ? `Reason: ${reqData.cancellationReason}. ` : ""}No further PRC action is needed.
                Waiting donor offers can still be declined to close them out.
              </p>
            </div>
          )}
        </div>
      )}
      {lastDeclined && (
        <div className="rounded-2xl border border-gray-200 bg-white p-3 text-sm text-gray-700" data-testid="cancellation-declined">
          <span className="font-bold">Cancellation request declined</span> {formatDate(lastDeclined.decidedAt, true)}: “
          {lastDeclined.decisionNote}”. The requester may ask again.
        </div>
      )}

      {/* The request's details, in three sections. */}
      <div>
        <div role="tablist" aria-label="Request sections" className="flex gap-1 border-b border-gray-200">
          {SECTIONS.filter((s) => s.id !== "blood" || hasBloodSection).map((s) => {
            const active = section === s.id;
            return (
              <button
                key={s.id}
                role="tab"
                aria-selected={active}
                onClick={() => setSection(s.id)}
                className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${
                  active ? "border-[#D91E2A] text-[#D91E2A]" : "border-transparent text-gray-500 hover:text-gray-900"
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        <div className="pt-5">
          {section === "review" && (
            <div className="grid gap-5 xl:grid-cols-2">
              <div className="space-y-4">
                <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-gray-200 bg-gray-200 sm:grid-cols-4">
                  {[
                    ["Blood type", <span className="text-xl font-black text-[#B71C1C]">{reqData.bloodType || "?"}</span>],
                    [
                      "Units required",
                      needsUnits ? <span className="text-sm font-bold text-amber-700">Not set</span> : <span className="text-xl font-black tabular-nums text-gray-900">{units}</span>,
                    ],
                    [
                      "Component",
                      needsUnits ? <span className="text-sm font-bold text-amber-700">Not set</span> : <span className="text-sm font-bold text-gray-900">{reqData.component || "Whole Blood"}</span>,
                    ],
                    [
                      "Needed by",
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold text-gray-900">
                          {neededByOf(reqData) ? formatDate(neededByOf(reqData)) : "Not set"}
                          {reqData.neededByTime ? `, ${reqData.neededByTime}` : ""}
                        </span>
                        {showsUrgency(reqData) && (
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${urgency.classes}`}>{urgency.label}</span>
                        )}
                      </span>,
                    ],
                  ].map(([label, value]) => (
                    <div key={label} className="bg-white px-4 py-3">
                      <dt className="text-[11px] font-medium text-gray-500">{label}</dt>
                      <dd className="mt-1">{value}</dd>
                    </div>
                  ))}
                </dl>

                {isPending && !archived && (
                  <Card title="Units and component from the BRF" className={needsUnits ? "border-amber-300" : ""}>
                    <p className="mb-3 text-xs text-gray-600">
                      {unitsSet
                        ? "Confirmed against the Blood Request Form. PRC stock and donors use them once the request is approved."
                        : reqData.unitsRequired != null || reqData.component
                          ? "Entered by the requester. Check them against the Blood Request Form, correct them if needed, then confirm."
                          : "Not entered by the requester. Read them from the Blood Request Form, then save."}
                    </p>
                    <div className="flex flex-wrap items-end gap-3">
                      <label className="text-xs font-semibold text-gray-700">
                        Units
                        <input
                          type="number"
                          min={1}
                          max={MAX_REQUEST_UNITS}
                          value={unitsDraft}
                          onChange={(e) => setUnitsDraft(e.target.value)}
                          className="mt-1 block w-24 rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
                          aria-label="Units required"
                        />
                      </label>
                      <label className="text-xs font-semibold text-gray-700">
                        Blood component
                        <select
                          value={componentDraft}
                          onChange={(e) => setComponentDraft(e.target.value)}
                          className="mt-1 block rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
                          aria-label="Blood component"
                        >
                          <option value="">Select component</option>
                          {BLOOD_COMPONENTS.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={savingUnits || !unitsDraft || !componentDraft}
                        onClick={saveUnits}
                        className={`${btn} bg-gray-900 text-white hover:bg-gray-800`}
                      >
                        {savingUnits
                          ? "Saving..."
                          : unitsSet
                            ? "Update units"
                            : reqData.unitsRequired != null || reqData.component
                              ? "Confirm units"
                              : "Save units"}
                      </button>
                    </div>
                    {unitsSet ? (
                      <p className="mt-2 text-xs text-emerald-700">Confirmed by PRC: {unitsNeededOf(reqData)} unit(s) of {reqData.component}.</p>
                    ) : (
                      <p className="mt-2 text-xs text-amber-700">Required before approving.</p>
                    )}
                  </Card>
                )}

                <Card title="Review checklist" icon={<LuClipboardCheck size={15} />}>
                  <ul className="space-y-2">
                    {CHECKLIST.map((item) => {
                      const notApplicable = item.id === "idMatches" && !hasIdPhotos;
                      const checked = checklist[item.id] === true;
                      return (
                        <li key={item.id}>
                          <label className={`flex items-start gap-2.5 rounded-xl border p-2.5 ${checked ? "border-emerald-200 bg-emerald-50/60" : "border-gray-200"} ${isPending && !notApplicable ? "cursor-pointer" : ""}`}>
                            <input
                              type="checkbox"
                              className="mt-0.5 accent-emerald-600"
                              checked={checked}
                              disabled={!isPending || notApplicable || archived || savingItem === item.id}
                              onChange={(e) => toggleChecklist(item.id, e.target.checked)}
                            />
                            <span>
                              <span className="block text-sm font-semibold text-gray-900">{item.label}</span>
                              <span className="block text-xs text-gray-500">
                                {notApplicable ? "No ID photos are attached to this request, so this is not required." : item.hint}
                              </span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                  {checklist.updatedAt && (
                    <p className="mt-2 text-[11px] text-gray-500">
                      Last updated {formatDate(checklist.updatedAt, true)}
                      {checklist.updatedBy ? ` by ${actorName(checklist.updatedBy) || "PRC admin"}` : ""}
                    </p>
                  )}
                  {!isPending && <p className="mt-2 text-[11px] text-gray-500">Read-only: this request has already been reviewed.</p>}
                </Card>

                <Card title="Patient">
                  <dl className="grid grid-cols-2 gap-3">
                    <div className="col-span-2">
                      <Field label="Full name">{personNameOf(reqData, "patient", reqData.patientName)}</Field>
                    </div>
                    <Field label="Age / sex">{[reqData.patientAge && `${reqData.patientAge} yrs`, reqData.patientSex].filter(Boolean).join(" / ")}</Field>
                    <Field label="Birthday">{reqData.patientBirthday}</Field>
                    <Field label="Representative">
                      {reqData.relationship === "Self"
                        ? `${personNameOf(reqData, "relative", reqData.relativeName) || personNameOf(reqData, "patient", reqData.patientName)} (the patient)`
                        : personNameOf(reqData, "relative", reqData.relativeName)}
                    </Field>
                    <Field label="Who is the patient">
                      {reqData.relationship === "Self" ? "The requester" : reqData.relationship ? `The requester's ${reqData.relationship.toLowerCase()}` : null}
                    </Field>
                    <Field label="Representative contact number">{reqData.contactNumber}</Field>
                    {reqData.bloodPickup?.name && (
                      <Field label="Picks up the blood">
                        {reqData.bloodPickup.by === "someone_else"
                          ? `${reqData.bloodPickup.name}${reqData.bloodPickup.contactNumber ? ` (${reqData.bloodPickup.contactNumber})` : ""}`
                          : `${reqData.bloodPickup.name} (the representative)`}
                      </Field>
                    )}
                  </dl>
                </Card>

                <Card title="Hospital and physician">
                  <dl className="grid grid-cols-2 gap-3">
                    <Field label="Hospital">{reqData.hospitalName || reqData.hospital}</Field>
                    {reqData.hospitalMunicipality && (
                      <Field label="Hospital location">{`${reqData.hospitalMunicipality}, ${reqData.hospitalProvince || "Sorsogon"}`}</Field>
                    )}
                    <Field label="Clinical diagnosis">{reqData.clinicalDiagnosis}</Field>
                    <Field label="Attending physician">{personNameOf(reqData, "attendingPhysician", reqData.attendingPhysician)}</Field>
                    {reqData.requestingPhysicianLicense ? (
                      <>
                        <Field label="Requesting physician">{personNameOf(reqData, "requestingPhysician", reqData.requestingPhysician)}</Field>
                        <Field label="PRC license number">{reqData.requestingPhysicianLicense}</Field>
                      </>
                    ) : (
                      // Older requests typed the name and license together.
                      <Field label="Requesting physician & license">{reqData.requestingPhysician}</Field>
                    )}
                    <Field label="BRF date">{reqData.brfDate ? formatDate(reqData.brfDate) : null}</Field>
                    {reqData.hemoglobin && <Field label="Hgb / Hct (older requests)">{hemoglobinLabel(reqData.hemoglobin)}</Field>}
                  </dl>
                </Card>

                {hasIdPhotos || reqData.idVerification ? (
                  <div className="flex items-center justify-between gap-2 rounded-2xl border border-blue-100 bg-blue-50/50 px-4 py-3 text-sm">
                    <span className="flex items-center gap-1.5 font-semibold text-blue-900">
                      <LuShieldCheck size={16} className="text-blue-600" />
                      Verified ID: {id.idType || "Government ID"}
                      {id.idNumber ? ` (${id.idNumber})` : ""}
                    </span>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">{id.validationStatus || "submitted"}</span>
                  </div>
                ) : (
                  <p className="rounded-2xl border border-gray-200 bg-gray-50 p-3 text-sm italic text-gray-500">No identity verification is attached to this request.</p>
                )}

                {reqData.notes && (
                  <div className="rounded-2xl border border-amber-200/60 bg-amber-50/70 p-3.5 text-sm">
                    <strong className="block text-xs font-semibold text-amber-900">Special notes</strong>
                    <p className="mt-1 italic text-amber-950">“{reqData.notes}”</p>
                  </div>
                )}
                {reqData.otherInfo && (
                  <div className="rounded-2xl border border-gray-200 bg-white p-3.5 text-sm">
                    <strong className="block text-xs font-semibold text-gray-600">Other information</strong>
                    <p className="mt-1 text-gray-900">{reqData.otherInfo}</p>
                  </div>
                )}
                {status === RequestStatus.rejected && (reqData.rejectionReason || reqData.adminNotes) && (
                  <div className="rounded-2xl border border-rose-100 bg-rose-50/60 p-3.5 text-sm text-rose-900">
                    <span className="font-bold">Reason shown to the requester:</span> {reqData.rejectionReason || reqData.adminNotes}
                  </div>
                )}
              </div>

              {/* The BRF and ID beside the fields they are checked against. */}
              <div className="xl:sticky xl:top-24 xl:self-start">
                <DocumentViewer documents={documents} />
              </div>
            </div>
          )}

          {section === "blood" && hasBloodSection && (
            <div className="space-y-4">
              {reqData.prcStock && (
                <Card title="Blood reserved at PRC" icon={<LuPackageCheck size={15} className="text-violet-600" />} className="border-violet-200">
                  <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm text-gray-700">
                    <span>
                      <span className="text-2xl font-black tabular-nums text-violet-700">{reserved}</span> of {units} unit{units === 1 ? "" : "s"} reserved
                    </span>
                    <span>Requester notified {formatDate(reqData.prcStock.notifiedAt, true)}</span>
                    <span>{reqData.prcStock.chatMessageSent ? "Support chat message sent" : "No support chat message"}</span>
                  </div>
                  <p className="mt-2 rounded-xl bg-violet-50 p-3 text-sm text-violet-950">{reqData.prcStock.pickupInstructions}</p>
                  {open && (
                    <button
                      type="button"
                      onClick={() => setStockOpen(true)}
                      className="mt-3 text-xs font-semibold text-violet-700 hover:underline"
                      title="Change the reserved units or instructions; the requester is notified again"
                    >
                      Correct the reserved units…
                    </button>
                  )}
                </Card>
              )}

              {/* Donors alerted on approval: matchingDonorsNotified, written by
                  blood_connect_backend (notification worker); only a count. */}
              <div className="flex items-start gap-2.5 rounded-2xl border border-blue-100 bg-blue-50/60 p-3.5 text-sm text-blue-900">
                <LuBellRing size={17} className="mt-0.5 shrink-0 text-blue-600" />
                {prcStockNoticesOf(reqData)[0]?.approvedRequest && reserved >= units ? (
                  <p>PRC covered every unit from its own stock when approving, so no donors were alerted.</p>
                ) : !matchingAuthorized(reqData) ? (
                  <p>Donors are not alerted and cannot see this request until PRC authorizes donor matching.</p>
                ) : typeof reqData.matchingDonorsNotified === "number" ? (
                  reqData.matchingDonorsNotified > 0 ? (
                    <p>
                      <span className="font-black tabular-nums">{reqData.matchingDonorsNotified}</span> matching donor
                      {reqData.matchingDonorsNotified === 1 ? "" : "s"} alerted when donor matching was authorized.
                    </p>
                  ) : (
                    <p>
                      <span className="font-bold">No matching donors were alerted.</span> Either the requester has no municipality or province on
                      their profile, or no available {reqData.bloodType || ""} donors live nearby. The request is still listed for donors in the app.
                    </p>
                  )
                ) : (
                  <p>Donor alerts are not recorded yet. The backend records the count shortly after donor matching is authorized; if this stays empty, check that the backend is running.</p>
                )}
              </div>

              <FulfillmentPanel request={reqData} onNotice={flash} />

              <section className="rounded-2xl border border-gray-200 bg-white p-4">
                <RequestOffersList request={reqData} />
              </section>
            </div>
          )}

          {section === "history" && (
            <div className="rounded-2xl border border-gray-200 bg-white p-5">
              {groups.length === 0 ? (
                <p className="text-sm text-gray-500">No recorded activity yet.</p>
              ) : (
                <div className="space-y-6">
                  {groups.map((group) => (
                    <section key={group.id} aria-label={group.title}>
                      <h3 className="mb-3 text-sm font-bold text-gray-900">{group.title}</h3>
                      <ol className="relative space-y-4 border-l border-gray-200 pl-5">
                        {group.events.map((event) => (
                          <li key={event.key} className="relative">
                            <span className={`absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${TONES[event.tone]}`} />
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                              <p className="text-sm font-semibold text-gray-900">
                                {event.title}
                                {event.legacy && (
                                  <span
                                    className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600"
                                    title="Recorded under an older system rule that the Official Workflow does not have"
                                  >
                                    Legacy
                                  </span>
                                )}
                              </p>
                              <time className="text-xs tabular-nums text-gray-500" dateTime={event.at.toISOString()}>
                                {formatDate(event.at, true)}
                              </time>
                            </div>
                            {event.actorId && <p className="text-xs text-gray-500">by {actorName(event.actorId)}</p>}
                            {event.detail && <p className="mt-1 text-xs text-gray-700">{event.detail}</p>}
                          </li>
                        ))}
                      </ol>
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {stockOpen && (
        <PrcStockModal
          request={reqData}
          adminUser={currentUser}
          onClose={() => setStockOpen(false)}
          onDone={(result) => {
            setStockOpen(false);
            setSection("blood");
            const parts = ["Requester notified that blood is available at PRC."];
            if (result.approved) {
              parts.push(
                result.matchingNeedsAuthorization
                  ? "Request approved. Authorize donor matching if donors should cover the remaining units."
                  : "Request approved."
              );
            }
            if (!result.notificationCreated) parts.push("(They had already been notified of this exact notice.)");
            if (result.chatMessageSent) parts.push("Support chat message sent.");
            if (result.readyMarked) parts.push("The blood is marked Ready for pickup and the 12-hour pickup time has started.");
            if (result.readyError) setActionError(`The requester was notified, but the blood could not be marked ready (${result.readyError}). Mark it ready in Blood & donors.`);
            flash(parts.join(" "));
            // The new reservation changes the outstanding units, which can
            // complete (or reopen) donor matching.
            reconcileMatchedStatus(reqData.id, currentUser).then((match) => {
              if (match.success && match.changed) {
                flash(
                  match.status === RequestStatus.matched
                    ? "PRC stock and confirmed donors now cover every unit."
                    : "The outstanding units were opened to donors again."
                );
              }
            });
          }}
        />
      )}

      {matchingDraft && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="matching-title">
          <form
            className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setActionError("");
              const result = await authorizeDonorMatching(reqData.id, matchingDraft, currentUser);
              setBusy(false);
              if (!result.success) {
                setActionError(result.error || "Could not authorize donor matching.");
                return;
              }
              setMatchingDraft(null);
              setSection("blood");
              flash(
                result.first
                  ? `Donor matching authorized for ${matchingDraft.units} unit(s). Matching donors are being alerted.`
                  : `Donors are now asked for ${matchingDraft.units} unit(s).`
              );
            }}
          >
            <h3 id="matching-title" className="text-lg font-bold text-gray-900">Authorize donor matching</h3>
            <p className="text-sm text-gray-600">
              PRC's stock does not cover {q.outstanding} unit{q.outstanding === 1 ? "" : "s"} of {reqData.bloodType || "this blood type"}. Donors with
              the same blood type will see this request and can respond for the units you authorize.
            </p>
            <label className="block text-sm font-semibold text-gray-700">
              Units donors may cover
              <input
                type="number"
                min={1}
                max={q.outstanding}
                required
                value={matchingDraft.units}
                onChange={(e) => setMatchingDraft((d) => ({ ...d, units: e.target.value === "" ? "" : Number(e.target.value) }))}
                className="mt-1 block w-28 rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
              />
              <span className="mt-1 block text-xs font-normal text-gray-500">1 to {q.outstanding} (the outstanding units).</span>
            </label>
            <label className="block text-sm font-semibold text-gray-700">
              Note for PRC records (optional)
              <textarea
                rows={2}
                maxLength={300}
                value={matchingDraft.note}
                onChange={(e) => setMatchingDraft((d) => ({ ...d, note: e.target.value }))}
                placeholder="e.g. Inventory checked: no O+ packed RBC available."
                className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-sm font-normal"
              />
            </label>
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setMatchingDraft(null)} className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !Number.isInteger(matchingDraft.units) || matchingDraft.units < 1 || matchingDraft.units > q.outstanding}
                className="flex-1 rounded-xl bg-[#D91E2A] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#B71C1C] disabled:opacity-50"
              >
                {busy ? "Saving..." : "Authorize donor matching"}
              </button>
            </div>
          </form>
        </div>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <h3 id="confirm-title" className="text-lg font-bold text-gray-900">{CONFIRM_COPY[confirm].title}</h3>
            <p className="text-sm text-gray-600">
              Do you want to <span className="font-semibold">{CONFIRM_COPY[confirm].verb}</span> the blood request for{" "}
              <span className="font-semibold text-gray-900">{patientNameOf(reqData) || "this patient"}</span>?
            </p>
            {confirm === "reject" && (
              <label className="block text-xs font-semibold text-gray-700">
                Reason shown to the requester
                <textarea
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  rows={3}
                  maxLength={500}
                  placeholder="e.g. The Blood Request Form is unreadable. Please submit a new request with a clear photo."
                  className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-sm font-normal text-gray-800 focus:border-rose-500 focus:outline-none"
                />
              </label>
            )}
            {confirm === "approve" && (
              <p className="text-sm text-gray-500">
                The requester is told it was approved. Donors are not alerted yet: next, cover the units with PRC stock or authorize donor matching.
              </p>
            )}
            {confirm === "fulfill" && (
              <div className="space-y-2 text-sm" data-testid="closing-short">
                {q.remaining > 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
                    <p className="font-bold">{q.released > 0 ? PARTIALLY_FULFILLED_LABEL : NO_UNITS_RELEASED_LABEL}</p>
                    <dl className="mt-1 grid grid-cols-3 gap-2 text-center">
                      {[["Requested", q.N], ["Released", q.released], ["Remaining", q.remaining]].map(([label, n]) => (
                        <div key={label} className="rounded-lg bg-white py-1.5">
                          <dt className="text-[11px] font-semibold text-amber-700">{label}</dt>
                          <dd className="text-lg font-black tabular-nums">{n}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-2">
                      Only {q.released} of {q.N} unit(s) were recorded as released. The request closes as fulfilled and shows these numbers to the
                      requester. If more blood was handed over, record the release first.
                    </p>
                  </div>
                ) : (
                  <p className="text-gray-500">All {q.N} requested unit(s) are recorded as released.</p>
                )}
                <ul className="list-disc space-y-1 pl-5 text-gray-600">
                  {q.readyTotal > 0 && <li>{q.readyTotal} unit(s) ready for pickup will be marked no longer ready.</li>}
                  {q.allocatedOpen > 0 && <li>{q.allocatedOpen} assigned donor unit(s) not released will be returned to PRC.</li>}
                  <li>Offers still waiting for PRC are declined and those donors are told they were not needed.</li>
                  <li>Released units and the fulfilment history are kept.</li>
                </ul>
                {q.S > 0 && (
                  <label className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 p-2.5 font-semibold text-violet-950">
                    <input type="checkbox" className="mt-0.5 accent-violet-600" checked={returnStock} onChange={(e) => setReturnStock(e.target.checked)} />
                    <span>
                      Return the {q.S} reserved PRC unit(s) to stock
                      <span className="block font-normal text-violet-800">Recorded in the history. Leave unticked if PRC handles it separately.</span>
                    </span>
                  </label>
                )}
              </div>
            )}
            {confirm === "archive" && <p className="text-sm text-gray-500">The requester keeps seeing its final status in the app. You can restore it from the Archived tab.</p>}
            {confirm === "delete" && <p className="text-sm text-gray-500">This permanently removes the request, its donor offers and its donor-facing summary. It cannot be undone.</p>}
            <div className="flex gap-3 pt-2">
              <button
                onClick={() => {
                  setConfirm(null);
                  setReturnStock(false);
                }}
                className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={runConfirmed}
                disabled={busy || (confirm === "reject" && !rejectionReason.trim())}
                className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${CONFIRM_COPY[confirm].color}`}
              >
                {busy
                  ? "Working..."
                  : confirm === "fulfill" && q.remaining > 0
                    ? q.released > 0
                      ? "Complete as partially fulfilled"
                      : "Close with no units released"
                    : CONFIRM_COPY[confirm].button}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BloodRequestDetail;
