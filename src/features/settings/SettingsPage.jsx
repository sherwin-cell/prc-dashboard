import { useState } from "react";
import { LuCircleAlert, LuCircleCheck, LuHourglass, LuSettings, LuTriangleAlert } from "react-icons/lu";

import LoadingSpinner from "../../components/common/LoadingSpinner";
import { useAuth } from "../../context/useAuth";
import { useDonationSettings } from "../../hooks/useDonationSettings";
import {
  DonationType,
  INTERVAL_MONTHS_MAX,
  INTERVAL_MONTHS_MIN,
  addCalendarMonths,
  defaultInterval,
  todayPhilippines,
  validateIntervalInput,
} from "../../services/firestore/donationInterval";
import { saveDonationInterval } from "../../services/firestore/donationIntervalService";

const formatDate = (ymd) => {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const formatTimestamp = (value) => {
  const date = typeof value?.toDate === "function" ? value.toDate() : null;
  return date
    ? date.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" })
    : null;
};

function StatusBadge({ current }) {
  if (current.confirmed) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
        <LuCircleCheck size={14} /> Confirmed by PRC
      </span>
    );
  }
  return (
    <span
      data-testid="interval-awaiting-badge"
      className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800"
    >
      <LuHourglass size={14} /> Awaiting PRC confirmation
    </span>
  );
}

function DonationIntervalCard({ settings }) {
  const { currentUser } = useAuth();
  const current = defaultInterval(settings, DonationType.wholeBlood);
  const [months, setMonths] = useState(String(current.months));
  const [confirmed, setConfirmed] = useState(current.confirmed);
  const [note, setNote] = useState(current.confirmationNote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  const value = Number(months);
  const inputError = validateIntervalInput({ months: value, confirmed, confirmationNote: note });
  const dirty =
    value !== current.months || confirmed !== current.confirmed || note.trim() !== current.confirmationNote;
  const today = todayPhilippines();
  const example = Number.isInteger(value) && value >= INTERVAL_MONTHS_MIN && value <= INTERVAL_MONTHS_MAX
    ? addCalendarMonths(today, value)
    : null;
  const updatedAt = formatTimestamp(current.updatedAt);

  async function save(event) {
    event.preventDefault();
    setError("");
    setSaved("");
    if (inputError) {
      setError(inputError);
      return;
    }
    setSaving(true);
    const result = await saveDonationInterval(
      { donationType: DonationType.wholeBlood, months: value, confirmed, confirmationNote: note },
      currentUser
    );
    setSaving(false);
    if (result.success) setSaved("Saved. Donations recorded from now on use this interval.");
    else setError(result.error || "Could not save the interval.");
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white shadow-xs">
      <div className="flex flex-col gap-3 border-b border-gray-100 p-5 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-bold text-gray-900">Donation interval · Whole blood</h2>
          <p className="mt-1 max-w-2xl text-sm text-gray-500">
            Sets the next eligible donation date when PRC records a whole-blood donation (Mark Donated on a
            request, or walk-in donor activation). A donor-specific interval set by PRC takes priority.
          </p>
        </div>
        <StatusBadge current={current} />
      </div>

      <div className="grid gap-6 p-5 lg:grid-cols-[1fr_1.2fr]">
        <div className="space-y-3">
          <div className="rounded-xl bg-gray-50 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Interval in use</p>
            <p className="mt-1 text-3xl font-black tabular-nums text-gray-900" data-testid="interval-in-use">
              {current.months} month{current.months === 1 ? "" : "s"}
            </p>
            <p className="mt-1 text-xs text-gray-500">
              {current.fromFallback
                ? "Temporary fallback: no interval has been saved yet."
                : updatedAt
                  ? `Last saved ${updatedAt}.`
                  : "Saved interval."}
            </p>
            {current.confirmed && (
              <p className="mt-2 text-xs text-emerald-800">
                <span className="font-semibold">PRC confirmation:</span> {current.confirmationNote}
              </p>
            )}
          </div>

          {!current.confirmed && (
            <div role="note" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <LuTriangleAlert size={16} className="mt-0.5 shrink-0" />
              <p>
                This interval is <strong>not an approved PRC policy</strong>. Next eligible dates recorded with it
                are marked "awaiting PRC confirmation" until an administrator records PRC's confirmation here.
              </p>
            </div>
          )}

          <ul className="space-y-1.5 text-xs text-gray-500">
            <li>• Saving applies to donations recorded from now on.</li>
            <li>• Existing donation records and next eligible dates are not changed.</li>
            <li>• Other donation types are not configured: PRC has not approved intervals for them.</li>
          </ul>
        </div>

        <form onSubmit={save} className="space-y-4" noValidate>
          <div>
            <label htmlFor="interval-months" className="block text-sm font-semibold text-gray-800">
              Interval (months)
            </label>
            <input
              id="interval-months"
              type="number"
              inputMode="numeric"
              min={INTERVAL_MONTHS_MIN}
              max={INTERVAL_MONTHS_MAX}
              step={1}
              value={months}
              onChange={(e) => setMonths(e.target.value)}
              className="mt-1 w-32 rounded-lg border border-gray-300 px-3 py-2 text-sm tabular-nums focus:border-[#D32F2F] focus:outline-hidden focus:ring-2 focus:ring-[#D32F2F]/30"
            />
            <p className="mt-1 text-xs text-gray-500">
              Whole months, {INTERVAL_MONTHS_MIN}–{INTERVAL_MONTHS_MAX} (input check only, not a PRC rule).
              {example && <> A donation today would give a next eligible date of {formatDate(example)}.</>}
            </p>
          </div>

          <label className="flex items-start gap-2 text-sm text-gray-800">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#D32F2F]"
            />
            <span>
              <span className="font-semibold">PRC has confirmed this interval</span>
              <span className="block text-xs text-gray-500">Tick only when PRC-Sorsogon has formally approved it.</span>
            </span>
          </label>

          {confirmed && (
            <div>
              <label htmlFor="interval-note" className="block text-sm font-semibold text-gray-800">
                How PRC confirmed it
              </label>
              <textarea
                id="interval-note"
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Memo no. / meeting date / approving officer"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-[#D32F2F] focus:outline-hidden focus:ring-2 focus:ring-[#D32F2F]/30"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="flex items-center gap-1.5 text-sm text-rose-700">
              <LuCircleAlert size={16} /> {error}
            </p>
          )}
          {saved && (
            <p role="status" className="flex items-center gap-1.5 text-sm text-emerald-700">
              <LuCircleCheck size={16} /> {saved}
            </p>
          )}

          <button
            type="submit"
            disabled={saving || !dirty}
            className="rounded-lg bg-[#D32F2F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#B71C1C] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? "Saving..." : "Save interval"}
          </button>
        </form>
      </div>
    </section>
  );
}

const settingsKey = (settings) => {
  const d = defaultInterval(settings, DonationType.wholeBlood);
  return `${d.months}|${d.status}|${d.confirmationNote}|${d.fromFallback}`;
};

export default function SettingsPage() {
  const { settings, loading, error } = useDonationSettings();

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <header className="flex items-center gap-3">
        <div className="rounded-xl bg-gray-100 p-3 text-gray-700">
          <LuSettings size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
          <p className="text-sm text-gray-500">PRC-controlled values used across Blood-Connect.</p>
        </div>
      </header>
      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}
      {loading ? (
        <LoadingSpinner message="Loading settings..." />
      ) : (
        // Remounts with fresh form values whenever the saved setting changes
        // (this admin saving, or another admin elsewhere).
        <DonationIntervalCard key={settingsKey(settings)} settings={settings} />
      )}
    </div>
  );
}
