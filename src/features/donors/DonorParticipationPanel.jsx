import { useState } from "react";
import { useAuth } from "../../context/useAuth";
import {
  approveDonorWithdrawal,
  declineDonorWithdrawal,
  donorPauseOf,
  pendingWithdrawalOf,
} from "../../services/firestore/donorParticipation";

const dateText = (date) =>
  date ? date.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "";

/**
 * On an active donor: the donor's own pause (shown only), and their request
 * to stop being a donor for PRC to confirm or decline.
 */
export default function DonorParticipationPanel({ donor, onDone }) {
  const { currentUser } = useAuth();
  const pause = donorPauseOf(donor);
  const pending = pendingWithdrawalOf(donor);
  const [mode, setMode] = useState(null); // "approve" | "decline"
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!pause && !pending) return null;

  const submit = async () => {
    setBusy(true);
    setError("");
    const result =
      mode === "approve"
        ? await approveDonorWithdrawal(donor.id, currentUser, note)
        : await declineDonorWithdrawal(donor.id, currentUser, note);
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setMode(null);
    setNote("");
    onDone?.(mode === "approve" ? "The donor is no longer active. They are notified." : "The donor stays active. They are notified.");
  };

  return (
    <div className="mt-3 space-y-2">
      {pause && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="donor-paused">
          <span className="font-bold">Paused by the donor</span>
          {pause.until ? ` until ${dateText(pause.until)}` : " until they resume"}. They are not alerted to blood requests and
          cannot respond. No PRC action needed.
        </p>
      )}
      {pending && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-gray-800" data-testid="donor-withdrawal-review">
          <p className="font-bold text-amber-900">The donor asked to stop being a donor</p>
          <p className="mt-1">
            <span className="font-semibold">Reason:</span> {pending.reason}
          </p>
          {!mode ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <button onClick={() => setMode("approve")} className="rounded-lg bg-gray-900 px-2.5 py-1.5 text-[11px] font-semibold text-white">
                Confirm…
              </button>
              <button onClick={() => setMode("decline")} className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold">
                Keep as donor…
              </button>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <p>
                {mode === "approve"
                  ? "The donor becomes inactive: no alerts, no responses. Their donation history is kept."
                  : "The donor stays active. They see your reason."}
              </p>
              <textarea
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={mode === "approve" ? "Note for the donor (optional)" : "Reason shown to the donor"}
                className="w-full rounded-lg border border-gray-300 p-2 text-xs"
              />
              {error && <p role="alert" className="font-semibold text-rose-700">{error}</p>}
              <div className="flex gap-2">
                <button onClick={() => setMode(null)} className="rounded-lg border border-gray-300 px-2.5 py-1.5 text-[11px] font-semibold">
                  Back
                </button>
                <button
                  onClick={submit}
                  disabled={busy || (mode === "decline" && !note.trim())}
                  className="rounded-lg bg-gray-900 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  {busy ? "Saving..." : mode === "approve" ? "Confirm" : "Keep as donor"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
