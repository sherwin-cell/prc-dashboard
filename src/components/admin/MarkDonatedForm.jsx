import { useState } from "react";

import {
  describeInterval,
  eligibilityAfterDonation,
  phDateOf,
  todayPhilippines,
  validateDonationDate,
} from "../../services/firestore/donationInterval";

const formatDate = (ymd) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

/**
 * Record a donor's donation for a request offer: the actual donation date
 * (default today) and a preview of the next eligible date, computed with the
 * same rules the save uses (eligibilityAfterDonation). Recording a donation
 * does not release blood to the requester.
 */
export default function MarkDonatedForm({ offer, donor, settings, busy, onCancel, onConfirm }) {
  const today = todayPhilippines();
  const notBefore = phDateOf(offer.createdAt);
  const [date, setDate] = useState(today);
  const dateError = validateDonationDate(date, { today, notBefore });
  const laterRecorded =
    !dateError && donor?.lastDonationDate && donor.lastDonationDate > date ? donor.lastDonationDate : null;
  const preview = dateError || laterRecorded ? null : eligibilityAfterDonation({ settings, donor: donor || {}, donationDate: date, today });

  return (
    <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3" data-testid="mark-donated-form">
      <label className="block text-xs font-semibold text-gray-800" htmlFor={`donated-on-${offer.id}`}>
        Donation date
      </label>
      <input
        id={`donated-on-${offer.id}`}
        type="date"
        value={date}
        min={notBefore || undefined}
        max={today}
        onChange={(e) => setDate(e.target.value)}
        className="w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm tabular-nums"
      />
      {dateError && <p role="alert" className="text-[11px] text-rose-700">{dateError}</p>}
      {laterRecorded && (
        <p role="alert" className="text-[11px] text-rose-700">
          This donor already has a later donation recorded ({laterRecorded}). Check the date.
        </p>
      )}
      {preview && (
        <p className={`text-[11px] ${preview.interval.confirmed ? "text-gray-700" : "text-amber-800"}`}>
          Next eligible: <span className="font-semibold">{formatDate(preview.nextEligibleDonationDate)}</span>
          {" "}({describeInterval(preview.interval)})
        </p>
      )}
      <p className="text-[11px] text-gray-500">Records the donor's donation only. It does not release blood to the requester.</p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !preview}
          onClick={() => onConfirm(date)}
          className="flex-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "Saving..." : "Record donation"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
