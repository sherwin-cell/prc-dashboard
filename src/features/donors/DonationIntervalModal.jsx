import { useState } from "react";
import { LuArrowRight, LuCircleAlert, LuRefreshCw, LuX } from "react-icons/lu";

import { useAuth } from "../../context/useAuth";
import {
  INTERVAL_MONTHS_MAX,
  INTERVAL_MONTHS_MIN,
  describeInterval,
  donorOverride,
  recalculationPreview,
  resolveDonationInterval,
  sourceLabel,
  validateOverrideInput,
} from "../../services/firestore/donationInterval";
import {
  recalculateNextEligibleDate,
  setDonorIntervalOverride,
} from "../../services/firestore/donationIntervalService";
import { dateOf, nameOf } from "./donorAvailability";

/**
 * A donor's donation interval: what was applied at their last donation, the
 * interval their next donation will get, an optional PRC override (future
 * donations only) and, as a separate explicit step, recalculating their
 * current next eligible date with a preview and confirmation.
 */
export default function DonationIntervalModal({ donor, settings, onClose, onSaved }) {
  const { currentUser } = useAuth();
  const override = donorOverride(donor);
  const next = resolveDonationInterval({ settings, donor });
  const preview = recalculationPreview({ settings, donor });

  const [months, setMonths] = useState(String(override?.months ?? next.months));
  const [reason, setReason] = useState(override?.reason ?? "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirmRecalc, setConfirmRecalc] = useState(false);

  async function run(kind, task) {
    setBusy(kind);
    setError("");
    const result = await task();
    setBusy("");
    if (result.success) onSaved(result.message);
    else setError(result.error || "Could not save.");
  }

  const saveOverride = () => {
    const value = Number(months);
    const inputError = validateOverrideInput({ months: value, reason });
    if (inputError) {
      setError(inputError);
      return;
    }
    run("override", async () => {
      const r = await setDonorIntervalOverride(donor.id, { months: value, reason }, currentUser);
      return { ...r, message: `${nameOf(donor)}: interval override saved. It applies to future donations.` };
    });
  };

  const clearOverride = () =>
    run("clear", async () => {
      const r = await setDonorIntervalOverride(donor.id, null, currentUser);
      return { ...r, message: `${nameOf(donor)}: override removed. Future donations use the default.` };
    });

  const recalculate = () =>
    run("recalc", async () => {
      const r = await recalculateNextEligibleDate(donor.id, preview.to, currentUser);
      return { ...r, message: `${nameOf(donor)}: next eligible date recalculated to ${dateOf(preview.to)}.` };
    });

  const applied = donor.donationIntervalMonths
    ? `${donor.donationIntervalMonths} month(s) · ${sourceLabel(donor.donationIntervalSource)}`
    : "Not recorded";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="interval-modal-title"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="interval-modal-title" className="text-xl font-bold text-gray-900">Donation interval</h2>
            <p className="mt-1 text-sm text-gray-500">{nameOf(donor)}</p>
          </div>
          <button type="button" onClick={onClose} disabled={!!busy} aria-label="Close dialog" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 disabled:opacity-50">
            <LuX size={18} />
          </button>
        </div>

        <dl className="mt-4 grid gap-2 rounded-xl bg-gray-50 p-3 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-gray-500">Last donation</dt>
            <dd className="font-semibold tabular-nums text-gray-900">{dateOf(donor.lastDonationDate)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-gray-500">Interval applied then</dt>
            <dd className="text-right font-semibold text-gray-900">{applied}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-gray-500">Next eligible date</dt>
            <dd className="font-semibold tabular-nums text-gray-900">{dateOf(donor.nextEligibleDonationDate)}</dd>
          </div>
          <div className="flex justify-between gap-3 border-t border-gray-200 pt-2">
            <dt className="text-gray-500">Next donation will use</dt>
            <dd className="text-right font-semibold text-gray-900" data-testid="next-interval">{describeInterval(next)}</dd>
          </div>
        </dl>

        {/* 1. Override: future donations only */}
        <section className="mt-5 space-y-3">
          <h3 className="text-sm font-bold text-gray-900">Donor-specific interval</h3>
          <p className="text-xs text-gray-500">
            For a PRC decision about this donor. It applies to <strong>future donations only</strong>; the current
            next eligible date stays as it is unless you recalculate it below.
          </p>
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
            <div>
              <label htmlFor="override-months" className="block text-xs font-semibold text-gray-700">Months</label>
              <input
                id="override-months"
                type="number"
                min={INTERVAL_MONTHS_MIN}
                max={INTERVAL_MONTHS_MAX}
                step={1}
                value={months}
                onChange={(e) => setMonths(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="override-reason" className="block text-xs font-semibold text-gray-700">PRC's reason</label>
              <input
                id="override-reason"
                type="text"
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Physician advice after screening"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={saveOverride} disabled={!!busy} className="rounded-lg bg-[#D32F2F] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B71C1C] disabled:opacity-50">
              {busy === "override" ? "Saving..." : override ? "Update override" : "Set override"}
            </button>
            {override && (
              <button type="button" onClick={clearOverride} disabled={!!busy} className="rounded-lg border border-gray-300 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                {busy === "clear" ? "Removing..." : "Remove override"}
              </button>
            )}
          </div>
        </section>

        {/* 2. Explicit recalculation with preview + confirmation */}
        <section className="mt-6 space-y-3 rounded-xl border border-gray-200 p-4">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
            <LuRefreshCw size={15} /> Recalculate current next eligible date
          </h3>
          {!preview ? (
            <p className="text-xs text-gray-500">No valid last donation date is recorded, so there is nothing to recalculate.</p>
          ) : !preview.changes ? (
            <p className="text-xs text-gray-500">The current date already matches the interval that applies now ({describeInterval(preview.interval)}).</p>
          ) : (
            <>
              <p className="text-xs text-gray-500">
                From the last donation on {dateOf(preview.lastDonationDate)} with {describeInterval(preview.interval)}.
                Donation records are not changed.
              </p>
              <div className="flex items-center gap-2 text-sm font-semibold tabular-nums" data-testid="recalc-preview">
                <span className="rounded-lg bg-gray-100 px-2 py-1 text-gray-700">{dateOf(preview.from)}</span>
                <LuArrowRight size={16} className="text-gray-400" />
                <span className="rounded-lg bg-blue-50 px-2 py-1 text-blue-800">{dateOf(preview.to)}</span>
              </div>
              {!confirmRecalc ? (
                <button type="button" onClick={() => setConfirmRecalc(true)} disabled={!!busy} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50">
                  Recalculate…
                </button>
              ) : (
                <div role="alertdialog" aria-label="Confirm recalculation" className="space-y-2 rounded-lg bg-blue-50 p-3 text-xs text-blue-900">
                  <p>Change this donor's next eligible date to <strong>{dateOf(preview.to)}</strong>? Availability is not changed: PRC still clears the donor when the interval ends.</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={recalculate} disabled={!!busy} className="rounded-lg bg-blue-700 px-3 py-1.5 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
                      {busy === "recalc" ? "Saving..." : "Confirm change"}
                    </button>
                    <button type="button" onClick={() => setConfirmRecalc(false)} disabled={!!busy} className="rounded-lg border border-blue-200 px-3 py-1.5 font-semibold text-blue-800 hover:bg-white disabled:opacity-50">
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {error && (
          <p role="alert" className="mt-4 flex items-center gap-1.5 text-sm text-rose-700">
            <LuCircleAlert size={16} /> {error}
          </p>
        )}
      </div>
    </div>
  );
}
