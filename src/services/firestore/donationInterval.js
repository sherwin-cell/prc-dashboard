// Donation interval selection, shared by every place that records a donation
// (Mark Donated on a request offer, walk-in donor activation) and by the
// screens that preview or recalculate a next eligible date. Pure functions:
// no Firebase, so the same rules are unit-tested and applied everywhere.
//
// Policy status (Chapter 1, "Next Eligible Donation Date": the date PRC
// records or confirms):
// - PRC has NOT confirmed an interval yet. Until an admin records PRC's
//   confirmation in Settings, the 3-month fallback is used and labelled
//   "awaiting PRC confirmation" wherever it appears.
// - The 1-12 month range is technical input validation only, not policy.
// - Blood-Connect records whole-blood donations only. Intervals are stored
//   per donation type so PRC-approved intervals for other types can be added
//   later; no other type is assumed to share the whole-blood interval.

export const DonationType = { wholeBlood: "whole_blood" };

export const DONATION_TYPES = {
  [DonationType.wholeBlood]: { label: "Whole blood", adjective: "whole-blood" },
};

/** Used until PRC confirms an interval. NOT an approved PRC policy. */
export const FALLBACK_INTERVAL_MONTHS = 3;

/** Technical validation bounds for entered values (not PRC policy). */
export const INTERVAL_MONTHS_MIN = 1;
export const INTERVAL_MONTHS_MAX = 12;

export const IntervalStatus = {
  awaiting: "awaiting_prc_confirmation",
  confirmed: "prc_confirmed",
};

/** Where the interval applied to a donation came from. */
export const IntervalSource = {
  override: "donor_override",
  confirmed: "default_confirmed",
  unconfirmed: "default_unconfirmed",
};

export const SETTINGS_PATH = ["settings", "donation"];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** YYYY-MM-DD + whole calendar months, clamped to the month's last day. */
export function addCalendarMonths(dateString, months) {
  if (!isValidDate(dateString)) throw new Error("Invalid donation date.");
  const [year, month, day] = dateString.split("-").map(Number);
  const targetIndex = year * 12 + month - 1 + months;
  const targetYear = Math.floor(targetIndex / 12);
  const targetMonth = targetIndex % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay)))
    .toISOString()
    .slice(0, 10);
}

/** Today in the Philippines as YYYY-MM-DD (dates are stored in PH time). */
export function todayPhilippines(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export const isValidIntervalMonths = (value) =>
  Number.isInteger(value) && value >= INTERVAL_MONTHS_MIN && value <= INTERVAL_MONTHS_MAX;

/**
 * The default interval for a donation type from settings/donation, or the
 * unconfirmed fallback when it is missing or invalid.
 */
export function defaultInterval(settings, donationType = DonationType.wholeBlood) {
  const entry = settings?.intervals?.[donationType];
  // Stored values must be real whole numbers (firestore.rules enforces int).
  const months = entry?.months;
  if (entry && isValidIntervalMonths(months)) {
    const confirmed =
      entry.status === IntervalStatus.confirmed && String(entry.confirmationNote || "").trim() !== "";
    return {
      months,
      confirmed,
      fromFallback: false,
      status: confirmed ? IntervalStatus.confirmed : IntervalStatus.awaiting,
      confirmationNote: confirmed ? String(entry.confirmationNote).trim() : "",
      updatedAt: entry.updatedAt ?? null,
      updatedBy: entry.updatedBy ?? null,
    };
  }
  return {
    months: FALLBACK_INTERVAL_MONTHS,
    confirmed: false,
    fromFallback: true,
    status: IntervalStatus.awaiting,
    confirmationNote: "",
    updatedAt: null,
    updatedBy: null,
  };
}

/** A donor's own PRC-set interval, or null. */
export function donorOverride(donor) {
  const months = donor?.donationIntervalOverrideMonths;
  return isValidIntervalMonths(months)
    ? { months, reason: String(donor.donationIntervalOverrideReason || "").trim() }
    : null;
}

/**
 * The interval to apply to a donor's next donation: their PRC override, else
 * the donation type's default, else the unconfirmed fallback.
 *
 * donors/{id}.donationIntervalMonths is the interval APPLIED at the last
 * donation (a record), never an override: older code wrote 3 there for every
 * donor, so reading it as an override would block the global setting.
 */
export function resolveDonationInterval({ settings, donor, donationType = DonationType.wholeBlood }) {
  const override = donorOverride(donor);
  if (override) {
    return { months: override.months, source: IntervalSource.override, confirmed: true, donationType, reason: override.reason };
  }
  const base = defaultInterval(settings, donationType);
  return {
    months: base.months,
    source: base.confirmed ? IntervalSource.confirmed : IntervalSource.unconfirmed,
    confirmed: base.confirmed,
    donationType,
    reason: "",
  };
}

const monthsText = (months) => `${months} month${months === 1 ? "" : "s"}`;

/** "3 months · whole-blood default, awaiting PRC confirmation". */
export function describeInterval(interval) {
  const type = DONATION_TYPES[interval.donationType]?.adjective || "whole-blood";
  switch (interval.source) {
    case IntervalSource.override:
      return `${monthsText(interval.months)} · donor override set by PRC`;
    case IntervalSource.confirmed:
      return `${monthsText(interval.months)} · ${type} default confirmed by PRC`;
    default:
      return `${monthsText(interval.months)} · ${type} default, awaiting PRC confirmation`;
  }
}

/** Short label for a stored source value (history records, donor panel). */
export function sourceLabel(source) {
  switch (source) {
    case IntervalSource.override:
      return "Donor override";
    case IntervalSource.confirmed:
      return "Default (confirmed by PRC)";
    case IntervalSource.unconfirmed:
      return "Default (awaiting PRC confirmation)";
    default:
      return "Not recorded";
  }
}

/** Error text for a donation date, or null. Dates are YYYY-MM-DD. */
export function validateDonationDate(date, { today = todayPhilippines(), notBefore = null } = {}) {
  if (!isValidDate(date)) return "Enter a valid donation date.";
  if (date > today) return "The donation date cannot be in the future.";
  if (notBefore && isValidDate(notBefore) && date < notBefore) {
    return `The donation date cannot be before ${notBefore}.`;
  }
  return null;
}

/**
 * Everything that follows from recording a donation on `donationDate`.
 *
 * Mark Donated and walk-in activation both call this, so they always pick
 * the interval and availability the same way:
 * - donorFields: the donor's current state (also copied to users/{uid});
 * - record: what was applied to THIS donation, stored on the donation's own
 *   record (offer or collection) and never rewritten by later setting
 *   changes.
 * Reaching the next eligible date is not medical clearance: a donation old
 * enough that the date has passed still needs PRC review ("medical_hold").
 */
export function eligibilityAfterDonation({
  settings,
  donor,
  donationDate,
  today = todayPhilippines(),
  donationType = DonationType.wholeBlood,
}) {
  if (!isValidDate(donationDate)) throw new Error("A valid donation date is required.");
  const interval = resolveDonationInterval({ settings, donor, donationType });
  const nextEligibleDonationDate = addCalendarMonths(donationDate, interval.months);
  return {
    interval,
    nextEligibleDonationDate,
    donorFields: {
      lastDonationDate: donationDate,
      nextEligibleDonationDate,
      donationIntervalMonths: interval.months,
      donationIntervalSource: interval.source,
      donationAvailabilityStatus: today < nextEligibleDonationDate ? "on_interval" : "medical_hold",
      // Read by the mobile app, backend matching and firestore.rules.
      isAvailableForDonation: false,
    },
    record: {
      donationType,
      donationDate,
      intervalAppliedMonths: interval.months,
      intervalSource: interval.source,
      nextEligibleDonationDate,
    },
  };
}

/**
 * Preview of recalculating a donor's CURRENT next eligible date from their
 * last donation with the interval that applies now. Null when there is no
 * valid last donation date. Never applied automatically.
 */
export function recalculationPreview({ settings, donor }) {
  const last = donor?.lastDonationDate;
  if (!isValidDate(last)) return null;
  const interval = resolveDonationInterval({ settings, donor });
  const to = addCalendarMonths(last, interval.months);
  const from = isValidDate(donor?.nextEligibleDonationDate) ? donor.nextEligibleDonationDate : null;
  return { lastDonationDate: last, from, to, interval, changes: from !== to };
}

/** Error text for a settings form, or null. */
export function validateIntervalInput({ months, confirmed, confirmationNote }) {
  if (!isValidIntervalMonths(months)) {
    return `Enter a whole number of months from ${INTERVAL_MONTHS_MIN} to ${INTERVAL_MONTHS_MAX}.`;
  }
  if (confirmed && String(confirmationNote || "").trim() === "") {
    return "Record how PRC confirmed this interval (e.g. memo or meeting reference).";
  }
  if (String(confirmationNote || "").length > 500) return "Keep the note under 500 characters.";
  return null;
}

/** Error text for a donor override form, or null. */
export function validateOverrideInput({ months, reason }) {
  if (!isValidIntervalMonths(months)) {
    return `Enter a whole number of months from ${INTERVAL_MONTHS_MIN} to ${INTERVAL_MONTHS_MAX}.`;
  }
  const text = String(reason || "").trim();
  if (!text) return "Give PRC's reason for this donor's interval.";
  if (text.length > 500) return "Keep the reason under 500 characters.";
  return null;
}

/** A Firestore Timestamp / Date / ISO string as a PH YYYY-MM-DD, or null. */
export function phDateOf(value) {
  if (!value) return null;
  if (typeof value === "string" && isValidDate(value)) return value;
  const date = typeof value?.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? null : todayPhilippines(date);
}
