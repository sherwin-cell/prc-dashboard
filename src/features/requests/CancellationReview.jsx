import { useEffect, useState } from "react";
import { LuBan, LuCircleAlert, LuPackageCheck, LuUndo2 } from "react-icons/lu";

import { useAuth } from "../../context/useAuth";
import {
  cancellationReviewLabel,
  cancellationReviewReasons,
  isOfferConfirmed,
  pendingCancellationOf,
  releasedUnitsOf,
  requestStatusLabel,
  reservedUnitsOf,
  statusBeforeCancellationOf,
} from "../../constants/statuses";
import {
  approveCancellation,
  cancellationDecisionNoteError,
  closesOnCancellation,
  declineCancellation,
  subscribeToRequestOffers,
} from "../../services/firestore/requestService";
import { formatDate } from "./requestQueue";

/**
 * PRC's review of a requester's cancellation request (X2). Shown while one is
 * pending. Approving shows exactly what will happen first (offers closed,
 * PRC stock to release); declining needs a note for the requester.
 */
export default function CancellationReview({ request, onDone }) {
  const { currentUser } = useAuth();
  const pending = pendingCancellationOf(request);
  const [offers, setOffers] = useState([]);
  const [mode, setMode] = useState(null); // "approve" | "decline"
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(
    () => (pending ? subscribeToRequestOffers(request.id, setOffers, () => setOffers([])) : undefined),
    [request.id, pending]
  );
  if (!pending) return null;

  const reasons = cancellationReviewReasons(request);
  const confirmed = offers.filter((o) => isOfferConfirmed(o.status)).length;
  const waiting = offers.filter((o) => closesOnCancellation(o.status)).length - confirmed;
  const reserved = reservedUnitsOf(request);

  async function submit() {
    setError("");
    const noteError = cancellationDecisionNoteError(note, { required: mode === "decline" });
    if (noteError) {
      setError(noteError);
      return;
    }
    setBusy(true);
    const result =
      mode === "approve"
        ? await approveCancellation(request.id, currentUser, note)
        : await declineCancellation(request.id, note, currentUser);
    setBusy(false);
    if (!result.success) {
      setError(result.error || "Could not save PRC's decision.");
      return;
    }
    if (mode === "approve") {
      const { closed, reservedUnits } = result;
      onDone(
        `Cancellation approved. Closed ${closed.confirmed} confirmed and ${closed.pending} waiting offer(s); those donors are notified.` +
          (reservedUnits ? ` Release the ${reservedUnits} reserved PRC unit(s).` : "")
      );
    } else {
      onDone("Cancellation declined. The request stays open and the requester sees your note.");
    }
  }

  return (
    <section
      data-testid="cancellation-review"
      className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
    >
      <h3 className="flex items-center gap-1.5 text-sm font-bold">
        <LuBan size={16} /> The requester asked to cancel this request
      </h3>
      <p className="mt-1 text-amber-900">
        Requested {formatDate(pending.requestedAt, true)}. Every cancellation needs PRC's review.
        {reasons.length > 0 ? " PRC has already committed:" : " Nothing is committed to this request yet."}
      </p>
      {reasons.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {reasons.map((r) => (
            <li key={r}>{cancellationReviewLabel(r)}</li>
          ))}
        </ul>
      )}
      <blockquote className="mt-2 rounded-xl bg-white/70 p-3 text-gray-800">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-500">Requester's reason</span>
        {pending.reason}
      </blockquote>
      <p className="mt-2 text-amber-900">
        While PRC reviews, the request shows "Cancellation requested": donors cannot see or respond to it, and
        offer approvals, PRC stock and fulfillment wait for your decision. You can still decline waiting offers.
      </p>

      {!mode && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={() => setMode("approve")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gray-900 px-3 py-2 font-semibold text-white hover:bg-black"
          >
            <LuBan size={14} /> Approve cancellation…
          </button>
          <button
            onClick={() => setMode("decline")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 py-2 font-semibold text-amber-900 hover:bg-amber-100"
          >
            <LuUndo2 size={14} /> Keep request open…
          </button>
        </div>
      )}

      {mode && (
        <div className="mt-3 space-y-2 rounded-xl border border-amber-200 bg-white p-3" role="group" aria-label="PRC decision">
          {mode === "approve" ? (
            <div data-testid="cancellation-impact">
              <p className="font-bold text-gray-900">Approving will:</p>
              <ul className="mt-1 list-disc pl-5 text-gray-700">
                <li>Cancel the request and close it for donors.</li>
                <li>
                  Close {confirmed} confirmed and {waiting} waiting donor offer(s); each of those donors is notified.
                  Donated offers and their records stay as they are.
                </li>
                <li>Tell the requester PRC approved the cancellation.</li>
                {(request.pickup || Object.keys(request.donorCollections || {}).length > 0) && (
                  <li>
                    Mark units ready for pickup as no longer ready and return allocated, unreleased donor units to PRC.
                  </li>
                )}
                {releasedUnitsOf(request) > 0 && (
                  <li>Keep the record of the {releasedUnitsOf(request)} unit(s) already released to the requester.</li>
                )}
              </ul>
              {reserved > 0 && (
                <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-violet-50 p-2 text-violet-900">
                  <LuPackageCheck size={14} /> {reserved} PRC stock unit(s) are reserved: release them in the blood bank.
                </p>
              )}
            </div>
          ) : (
            <p className="font-bold text-gray-900">
              Keep the request open: it returns to "{requestStatusLabel(statusBeforeCancellationOf(request) || request.status)}",
              donors see it again, and the requester is told why.
            </p>
          )}
          <label className="block font-semibold text-gray-800" htmlFor="cancellation-note">
            {mode === "approve" ? "Note (optional)" : "Note for the requester"}
          </label>
          <textarea
            id="cancellation-note"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={mode === "decline" ? "e.g. The blood is already processed for the patient. Please contact PRC." : ""}
            className="w-full rounded-lg border border-gray-300 px-2 py-1.5 text-xs text-gray-900"
          />
          {error && (
            <p role="alert" className="flex items-center gap-1.5 text-rose-700">
              <LuCircleAlert size={14} /> {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              onClick={submit}
              disabled={busy}
              className={`rounded-xl px-3 py-2 font-semibold text-white disabled:opacity-50 ${
                mode === "approve" ? "bg-gray-900 hover:bg-black" : "bg-amber-600 hover:bg-amber-700"
              }`}
            >
              {busy ? "Saving..." : mode === "approve" ? "Yes, cancel the request" : "Keep request open"}
            </button>
            <button
              onClick={() => {
                setMode(null);
                setNote("");
                setError("");
              }}
              disabled={busy}
              className="rounded-xl border border-gray-300 px-3 py-2 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Back
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
