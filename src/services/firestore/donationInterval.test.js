import { describe, expect, it } from "vitest";

import {
  FALLBACK_INTERVAL_MONTHS,
  IntervalSource,
  IntervalStatus,
  addCalendarMonths,
  defaultInterval,
  describeInterval,
  eligibilityAfterDonation,
  recalculationPreview,
  resolveDonationInterval,
  validateDonationDate,
  validateIntervalInput,
  validateOverrideInput,
} from "./donationInterval";

const confirmed = (months, note = "PRC memo 2026-11") => ({
  intervals: { whole_blood: { months, status: IntervalStatus.confirmed, confirmationNote: note } },
});
const awaiting = (months) => ({
  intervals: { whole_blood: { months, status: IntervalStatus.awaiting, confirmationNote: "" } },
});

describe("X6 interval selection", () => {
  it("no setting: 3-month fallback, awaiting PRC confirmation", () => {
    const d = defaultInterval(null);
    expect(d).toMatchObject({ months: 3, confirmed: false, fromFallback: true, status: IntervalStatus.awaiting });
    expect(FALLBACK_INTERVAL_MONTHS).toBe(3);
    const r = resolveDonationInterval({ settings: null, donor: {} });
    expect(r).toMatchObject({ months: 3, source: IntervalSource.unconfirmed, confirmed: false });
    expect(describeInterval(r)).toBe("3 months · whole-blood default, awaiting PRC confirmation");
  });

  it("a saved but unconfirmed setting is used and still labelled unconfirmed", () => {
    const r = resolveDonationInterval({ settings: awaiting(4), donor: {} });
    expect(r).toMatchObject({ months: 4, source: IntervalSource.unconfirmed, confirmed: false });
  });

  it("a PRC-confirmed setting is used", () => {
    const r = resolveDonationInterval({ settings: confirmed(4), donor: {} });
    expect(r).toMatchObject({ months: 4, source: IntervalSource.confirmed, confirmed: true });
    expect(describeInterval(r)).toBe("4 months · whole-blood default confirmed by PRC");
  });

  it("'confirmed' without a note is not treated as confirmed", () => {
    expect(defaultInterval(confirmed(4, "  ")).confirmed).toBe(false);
  });

  it("invalid settings fall back to the unconfirmed 3 months", () => {
    for (const months of [0, 13, 2.5, "4", null, -1]) {
      const d = defaultInterval({ intervals: { whole_blood: { months, status: IntervalStatus.confirmed, confirmationNote: "x" } } });
      expect(d).toMatchObject({ months: 3, fromFallback: true, confirmed: false });
    }
  });

  it("other donation types are not assumed to share the whole-blood interval", () => {
    const d = defaultInterval(confirmed(4), "apheresis_platelets");
    expect(d).toMatchObject({ months: 3, fromFallback: true, confirmed: false });
  });

  it("a donor override wins over the default", () => {
    const donor = { donationIntervalOverrideMonths: 6, donationIntervalOverrideReason: "Physician advice" };
    const r = resolveDonationInterval({ settings: confirmed(4), donor });
    expect(r).toMatchObject({ months: 6, source: IntervalSource.override, reason: "Physician advice" });
  });

  it("the old stored donationIntervalMonths is a record, never an override", () => {
    const donor = { donationIntervalMonths: 3 };
    expect(resolveDonationInterval({ settings: confirmed(4), donor }).months).toBe(4);
  });
});

describe("dates", () => {
  it("adds calendar months, clamping to the month's last day", () => {
    expect(addCalendarMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addCalendarMonths("2027-11-30", 3)).toBe("2028-02-29");
    expect(addCalendarMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addCalendarMonths("2026-10-15", 3)).toBe("2027-01-15");
  });

  it("validates donation dates", () => {
    const today = "2026-11-25";
    expect(validateDonationDate("2026-11-25", { today })).toBeNull();
    expect(validateDonationDate("2026-11-26", { today })).toMatch(/future/);
    expect(validateDonationDate("2026-02-30", { today })).toMatch(/valid/);
    expect(validateDonationDate("2026-11-01", { today, notBefore: "2026-11-10" })).toMatch(/before 2026-11-10/);
  });
});

describe("eligibilityAfterDonation (used by Mark Donated AND activation)", () => {
  it("counts from the actual donation date and records what was applied", () => {
    const out = eligibilityAfterDonation({ settings: null, donor: {}, donationDate: "2026-11-20", today: "2026-11-25" });
    expect(out.nextEligibleDonationDate).toBe("2027-02-20");
    expect(out.donorFields).toEqual({
      lastDonationDate: "2026-11-20",
      nextEligibleDonationDate: "2027-02-20",
      donationIntervalMonths: 3,
      donationIntervalSource: IntervalSource.unconfirmed,
      donationAvailabilityStatus: "on_interval",
      isAvailableForDonation: false,
    });
    expect(out.record).toEqual({
      donationType: "whole_blood",
      donationDate: "2026-11-20",
      intervalAppliedMonths: 3,
      intervalSource: IntervalSource.unconfirmed,
      nextEligibleDonationDate: "2027-02-20",
    });
  });

  it("a donation old enough that the date passed needs PRC review", () => {
    const out = eligibilityAfterDonation({ settings: null, donor: {}, donationDate: "2026-01-10", today: "2026-11-25" });
    expect(out.donorFields.donationAvailabilityStatus).toBe("medical_hold");
  });
});

describe("recalculation preview (explicit admin action)", () => {
  it("previews the current date against the interval that applies now", () => {
    const donor = {
      lastDonationDate: "2026-10-01",
      nextEligibleDonationDate: "2027-01-01",
      donationIntervalOverrideMonths: 4,
      donationIntervalOverrideReason: "x",
    };
    expect(recalculationPreview({ settings: null, donor })).toMatchObject({ from: "2027-01-01", to: "2027-02-01", changes: true });
    expect(recalculationPreview({ settings: null, donor: { lastDonationDate: "2026-10-01", nextEligibleDonationDate: "2027-01-01" } }).changes).toBe(false);
    expect(recalculationPreview({ settings: null, donor: {} })).toBeNull();
  });
});

describe("input validation (technical bounds, not PRC policy)", () => {
  it("settings", () => {
    expect(validateIntervalInput({ months: 3, confirmed: false, confirmationNote: "" })).toBeNull();
    expect(validateIntervalInput({ months: 0, confirmed: false })).toMatch(/1 to 12/);
    expect(validateIntervalInput({ months: 13, confirmed: false })).toMatch(/1 to 12/);
    expect(validateIntervalInput({ months: 2.5, confirmed: false })).toMatch(/1 to 12/);
    expect(validateIntervalInput({ months: 4, confirmed: true, confirmationNote: " " })).toMatch(/PRC confirmed/);
  });

  it("donor override", () => {
    expect(validateOverrideInput({ months: 6, reason: "Physician advice" })).toBeNull();
    expect(validateOverrideInput({ months: 6, reason: "" })).toMatch(/reason/);
    expect(validateOverrideInput({ months: 13, reason: "x" })).toMatch(/1 to 12/);
  });
});
