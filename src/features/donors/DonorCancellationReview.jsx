import { useState } from "react";
import { Ban, Undo2 } from "lucide-react";
import { useAuth } from "../../context/useAuth";
import {
  approveDonorCancellation,
  declineDonorCancellation,
  donorApplicationStatusOf,
  pendingDonorCancellationOf,
  statusBeforeDonorCancellationOf,
} from "../../services/firestore/donorCancellation";

const dateText = (value) => {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
};

/**
 * On a donor application: the applicant's cancellation request for PRC to
 * confirm or decline (Official Workflow §3.2), or the outcome of the last one.
 */
export default function DonorCancellationReview({ donor, onDone }) {
  const { currentUser } = useAuth();
  const pending = pendingDonorCancellationOf(donor);
  const [mode, setMode] = useState(null); // "approve" | "decline"
  const [note, setNote] = useState("");
  const [reapply, setReapply] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!pending) {
    if (donorApplicationStatusOf(donor) === "cancelled") {
      const r = donor.cancellationRequest || {};
      return (
        <section className="rounded-2xl border border-gray-300 bg-gray-50 p-4 text-sm text-gray-800">
          <p className="font-bold">Application cancelled at the applicant's request</p>
          <p className="mt-1 text-gray-600">
            Reason: {r.reason || "not given"}
            {r.decisionNote ? ` · PRC note: ${r.decisionNote}` : ""} · May apply again:{" "}
            {donor.reapplicationAllowed ? "Yes" : "No"}
          </p>
        </section>
      );
    }
    return null;
  }

  const restoreTo = statusBeforeDonorCancellationOf(donor);
  const submit = async () => {
    setBusy(true);
    setError("");
    const result =
      mode === "approve"
        ? await approveDonorCancellation(donor.id, currentUser, { note, reapplicationAllowed: reapply })
        : await declineDonorCancellation(donor.id, currentUser, note);
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMode(null);
    onDone?.(
      mode === "approve"
        ? "Cancellation confirmed. The applicant is notified."
        : `Cancellation declined. The application is back to ${restoreTo} and the applicant is notified.`
    );
  };

  return (
    <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5" data-testid="donor-cancellation-review">
      <p className="text-xs font-semibold text-amber-800">Next step for PRC</p>
      <h2 className="mt-1 text-lg font-bold text-gray-900">The applicant asked to cancel this application</h2>
      <p className="mt-2 text-sm text-gray-800">
        <span className="font-semibold">Reason:</span> {pending.reason}
      </p>
      <p className="text-xs text-gray-600">
        Requested {dateText(pending.requestedAt)} · was {pending.previousStatus || "pending"} before the request
      </p>

      {!mode && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setMode("approve")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-black"
          >
            <Ban size={15} /> Confirm cancellation…
          </button>
          <button
            type="button"
            onClick={() => setMode("decline")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50"
          >
            <Undo2 size={15} /> Keep the application…
          </button>
        </div>
      )}

      {mode && (
        <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-white p-4">
          {mode === "approve" ? (
            <>
              <p className="text-sm text-gray-700">
                The application becomes <strong>Cancelled</strong> and stays in the applicant's History. They can no longer respond
                to blood requests.
              </p>
              <fieldset className="text-sm">
                <legend className="font-semibold text-gray-800">May the applicant apply again?</legend>
                <div className="mt-1 flex gap-4">
                  {[
                    [true, "Yes"],
                    [false, "No"],
                  ].map(([value, label]) => (
                    <label key={label} className="inline-flex items-center gap-1.5">
                      <input type="radio" name="reapply" checked={reapply === value} onChange={() => setReapply(value)} /> {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          ) : (
            <p className="text-sm text-gray-700">
              The application goes back to <strong>{restoreTo}</strong>. The applicant sees your reason and may ask again.
            </p>
          )}
          <label className="block text-sm font-semibold text-gray-800">
            {mode === "approve" ? "Note for the applicant (optional)" : "Reason shown to the applicant"}
            <textarea
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-sm font-normal"
            />
          </label>
          {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setMode(null);
                setError("");
              }}
              className="rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700"
            >
              Back
            </button>
            <button
              type="button"
              disabled={busy || (mode === "approve" ? reapply === null : !note.trim())}
              onClick={submit}
              className="rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Saving..." : mode === "approve" ? "Confirm cancellation" : "Keep the application"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
