import { beforeEach, describe, expect, it, vi } from "vitest";

// Shared in-memory Firestore; hoisted so the mocks below can use it.
const fake = vi.hoisted(() => ({ store: null }));

vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { updateOfferStatus } = await import("./requestService");
const { activateDonor } = await import("./donorService");
const { recalculateNextEligibleDate, saveDonationInterval, setDonorIntervalOverride } = await import(
  "./donationIntervalService"
);
const { IntervalSource, addCalendarMonths, todayPhilippines } = await import("./donationInterval");

const ADMIN = { uid: "prc-admin" };
const TODAY = todayPhilippines();
const daysBefore = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
};
const DONATED_ON = daysBefore(TODAY, 3);

const confirmedSettings = (months) => ({
  intervals: { whole_blood: { months, status: "prc_confirmed", confirmationNote: "PRC memo", updatedAt: "t", updatedBy: "a" } },
});

function seedOffer({ donor = {}, offerCreated = daysBefore(TODAY, 10) } = {}) {
  fake.store.seed("blood_requests/r1", { status: "matched", unitsRequired: 1 });
  fake.store.seed("request_summaries/r1", { status: "matched" });
  fake.store.seed("blood_requests/r1/offers/o1", { status: "approved", donorId: "d1", createdAt: offerCreated });
  fake.store.seed("donors/d1", { userId: "d1", bloodType: "O+", ...donor });
  fake.store.seed("users/d1", { role: "user" });
}

function seedWalkIn(id, extra = {}) {
  fake.store.seed(`donors/${id}`, {
    userId: id,
    applicationStatus: "approved",
    appointmentStatus: "completed",
    screeningStatus: "completed",
    screening: { result: "eligible" },
    collectionStatus: "completed",
    collection: { status: "completed", date: DONATED_ON, bagNumber: "B-1" },
    ...extra,
  });
  fake.store.seed(`users/${id}`, { role: "user" });
}

beforeEach(() => fake.store.reset());

describe("Mark Donated (request offer)", () => {
  it("uses the actual donation date and stores this donation's record", async () => {
    seedOffer();
    const result = await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: DONATED_ON });
    expect(result.success).toBe(true);

    const offer = fake.store.read("blood_requests/r1/offers/o1");
    const expected = addCalendarMonths(DONATED_ON, 3);
    expect(offer).toMatchObject({
      status: "donated",
      donatedOn: DONATED_ON,
      donationType: "whole_blood",
      intervalAppliedMonths: 3,
      intervalSource: IntervalSource.unconfirmed,
      nextEligibleDonationDate: expected,
    });
    expect(fake.store.read("donors/d1")).toMatchObject({
      lastDonationDate: DONATED_ON,
      nextEligibleDonationDate: expected,
      donationIntervalMonths: 3,
      donationIntervalSource: IntervalSource.unconfirmed,
      isAvailableForDonation: false,
      lastDonationRequestId: "r1",
    });
    expect(fake.store.read("users/d1")).toMatchObject({ nextEligibleDonationDate: expected });
  });

  it("refuses a future date, a date before the offer, and a date before a later recorded donation", async () => {
    seedOffer();
    const future = await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: "2999-01-01" });
    expect(future).toMatchObject({ success: false });
    expect(future.error).toMatch(/future/);

    const early = await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: daysBefore(TODAY, 30) });
    expect(early.error).toMatch(/cannot be before/);

    fake.store.reset();
    seedOffer({ donor: { lastDonationDate: daysBefore(TODAY, 1) } });
    const older = await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: DONATED_ON });
    expect(older.error).toMatch(/later donation recorded/);
    expect(fake.store.read("blood_requests/r1/offers/o1").status).toBe("approved");
  });
});

describe("Mark Donated and walk-in activation select the interval the same way", () => {
  const cases = [
    ["no setting (fallback)", null, {}, 3, IntervalSource.unconfirmed],
    ["confirmed setting", confirmedSettings(4), {}, 4, IntervalSource.confirmed],
    ["donor override", confirmedSettings(4), { donationIntervalOverrideMonths: 6, donationIntervalOverrideReason: "x" }, 6, IntervalSource.override],
    ["legacy stored months is not an override", confirmedSettings(4), { donationIntervalMonths: 3 }, 4, IntervalSource.confirmed],
  ];

  it.each(cases)("%s", async (_label, settings, donorExtra, months, source) => {
    if (settings) fake.store.seed("settings/donation", settings);
    seedOffer({ donor: donorExtra });
    seedWalkIn("w1", donorExtra);

    expect((await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: DONATED_ON })).success).toBe(true);
    expect((await activateDonor("w1", ADMIN)).success).toBe(true);

    const viaOffer = fake.store.read("donors/d1");
    const viaActivation = fake.store.read("donors/w1");
    const pick = (d) => ({
      lastDonationDate: d.lastDonationDate,
      nextEligibleDonationDate: d.nextEligibleDonationDate,
      donationIntervalMonths: d.donationIntervalMonths,
      donationIntervalSource: d.donationIntervalSource,
      donationAvailabilityStatus: d.donationAvailabilityStatus,
      isAvailableForDonation: d.isAvailableForDonation,
    });
    expect(pick(viaActivation)).toEqual(pick(viaOffer));
    expect(viaOffer.donationIntervalMonths).toBe(months);
    expect(viaOffer.donationIntervalSource).toBe(source);

    // Both donations keep their own record.
    expect(fake.store.read("blood_requests/r1/offers/o1")).toMatchObject({ intervalAppliedMonths: months, intervalSource: source });
    expect(viaActivation.collection).toMatchObject({
      date: DONATED_ON,
      bagNumber: "B-1",
      intervalAppliedMonths: months,
      intervalSource: source,
      donationType: "whole_blood",
    });
  });
});

describe("Settings changes never rewrite history", () => {
  it("saving a new interval leaves recorded donations and donor dates alone", async () => {
    seedOffer();
    await updateOfferStatus("r1", "o1", "donated", ADMIN, { donatedOn: DONATED_ON });
    const offerBefore = fake.store.read("blood_requests/r1/offers/o1");
    const donorBefore = fake.store.read("donors/d1");

    const saved = await saveDonationInterval({ months: 4, confirmed: true, confirmationNote: "PRC memo 12" }, ADMIN);
    expect(saved.success).toBe(true);
    expect(fake.store.read("settings/donation").intervals.whole_blood).toMatchObject({
      months: 4,
      status: "prc_confirmed",
      confirmationNote: "PRC memo 12",
      updatedBy: "prc-admin",
    });
    expect(fake.store.read("blood_requests/r1/offers/o1")).toEqual(offerBefore);
    expect(fake.store.read("donors/d1")).toEqual(donorBefore);
  });

  it("rejects invalid settings input", async () => {
    expect((await saveDonationInterval({ months: 13, confirmed: false }, ADMIN)).success).toBe(false);
    expect((await saveDonationInterval({ months: 4, confirmed: true, confirmationNote: "" }, ADMIN)).success).toBe(false);
    expect((await saveDonationInterval({ months: 4, confirmed: false }, null)).success).toBe(false);
    expect(fake.store.read("settings/donation")).toBeUndefined();
  });
});

describe("Donor override and explicit recalculation", () => {
  it("an override applies to future donations only", async () => {
    seedOffer({ donor: { lastDonationDate: daysBefore(TODAY, 100), nextEligibleDonationDate: "2026-01-01" } });
    const r = await setDonorIntervalOverride("d1", { months: 6, reason: "Physician advice" }, ADMIN);
    expect(r.success).toBe(true);
    const donor = fake.store.read("donors/d1");
    expect(donor).toMatchObject({ donationIntervalOverrideMonths: 6, donationIntervalOverrideReason: "Physician advice", donationIntervalOverrideBy: "prc-admin" });
    expect(donor.nextEligibleDonationDate).toBe("2026-01-01"); // unchanged

    const cleared = await setDonorIntervalOverride("d1", null, ADMIN);
    expect(cleared.success).toBe(true);
    expect(fake.store.read("donors/d1").donationIntervalOverrideMonths).toBeUndefined();
  });

  it("recalculation needs the previewed date and leaves donation records alone", async () => {
    const last = "2026-06-10";
    seedOffer({ donor: { lastDonationDate: last, nextEligibleDonationDate: "2026-09-10", donationIntervalOverrideMonths: 4, donationIntervalOverrideReason: "x" } });
    fake.store.seed("blood_requests/r2/offers/old", { status: "donated", donorId: "d1", intervalAppliedMonths: 3 });

    const stale = await recalculateNextEligibleDate("d1", "2099-01-01", ADMIN);
    expect(stale.success).toBe(false);
    expect(fake.store.read("donors/d1").nextEligibleDonationDate).toBe("2026-09-10");

    const ok = await recalculateNextEligibleDate("d1", "2026-10-10", ADMIN);
    expect(ok.success).toBe(true);
    expect(fake.store.read("donors/d1")).toMatchObject({
      nextEligibleDonationDate: "2026-10-10",
      donationIntervalMonths: 4,
      donationIntervalSource: IntervalSource.override,
      nextEligibleRecalculatedBy: "prc-admin",
      nextEligibleRecalculatedFrom: "2026-09-10",
    });
    expect(fake.store.read("users/d1").nextEligibleDonationDate).toBe("2026-10-10");
    expect(fake.store.read("blood_requests/r2/offers/old")).toEqual({ status: "donated", donorId: "d1", intervalAppliedMonths: 3 });
  });
});
