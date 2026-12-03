import { beforeEach, describe, expect, it, vi } from "vitest";

// Donation records (Official Workflow §3.4-§3.6): every screened visit is
// recorded; a passed screening with blood collected creates a donation.

const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { recordVisit, visitProblem, needsVisitRecord, startingBloodType, donorBloodTypeLabel } = await import("./donations");

const ADMIN = { uid: "prc-admin" };
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const visited = (extra = {}) => ({
  applicationStatus: "approved",
  userId: "u1",
  bloodType: "Unknown",
  appointment: { type: "walk_in", date: today, status: "completed" },
  appointmentStatus: "completed",
  ...extra,
});
const passed = { confirmedBloodType: "O+", screeningResult: "eligible", collectionDate: today, units: 1 };

beforeEach(() => {
  fake.store.reset();
  fake.store.seed("donors/u1", visited());
  fake.store.seed("users/u1", { firstName: "Pedro" });
});

describe("the visit form", () => {
  it("needs a confirmed type, a result, a reason when not passed, and the collection when passed", () => {
    expect(visitProblem({ ...passed, confirmedBloodType: "Unknown" }, today)).toContain("blood type");
    expect(visitProblem({ confirmedBloodType: "O+", screeningResult: "deferred" }, today)).toContain("reason");
    expect(visitProblem({ ...passed, collectionDate: "" }, today)).toContain("collection date");
    expect(visitProblem({ ...passed, units: 4 }, today)).toContain("1 to 3");
    expect(visitProblem(passed, today)).toBe("");
  });

  it("starts from the PRC-confirmed type, never 'Unknown'", () => {
    expect(startingBloodType({ bloodType: "Unknown" })).toBe("");
    expect(startingBloodType({ bloodType: "A+", confirmedBloodType: "A-" })).toBe("A-");
  });
});

describe("recording a visit", () => {
  it("first donation: creates the donation, confirms the type, sets the next date, activates", async () => {
    const result = await recordVisit("u1", passed, ADMIN);
    expect(result.success).toBe(true);
    expect(result.donationId).toBe(`u1_${today}`);
    const donation = fake.store.read(`donations/u1_${today}`);
    expect(donation).toMatchObject({ donorId: "u1", confirmedBloodType: "O+", units: 1, outcome: "completed", availabilityStatus: "pending_lab", firstDonation: true });
    expect(donation.nextEligibleDonationDate > today).toBe(true);
    const donor = fake.store.read("donors/u1");
    expect(donor).toMatchObject({ confirmedBloodType: "O+", donorActivationStatus: "active", isDonor: true, lastDonationId: `u1_${today}`, donationCount: 1 });
    expect(donor.appointment.donationId).toBe(`u1_${today}`);
    expect(needsVisitRecord(donor)).toBe(false);
    expect(fake.store.read("users/u1")).toMatchObject({ isDonor: true, confirmedBloodType: "O+" });
  });

  it("a visit is recorded once", async () => {
    await recordVisit("u1", passed, ADMIN);
    expect((await recordVisit("u1", passed, ADMIN)).success).toBe(false);
  });

  it("a later donation by an active donor adds a record without re-activating", async () => {
    fake.store.seed("donors/u1", visited({ donorActivationStatus: "active", isDonor: true, donationCount: 1, activatedBy: "earlier" }));
    expect((await recordVisit("u1", passed, ADMIN)).success).toBe(true);
    const donor = fake.store.read("donors/u1");
    expect(donor).toMatchObject({ donationCount: 2, activatedBy: "earlier" });
    expect(fake.store.read(`donations/u1_${today}`).firstDonation).toBe(false);
  });

  it("deferred: no donation, the come-back date blocks donating until then", async () => {
    const until = new Date(Date.now() + 8 * 3600000 + 7 * 86400000).toISOString().slice(0, 10);
    const result = await recordVisit("u1", { confirmedBloodType: "O+", screeningResult: "deferred", screeningNotes: "Drank alcohol last night", deferredUntil: until }, ADMIN);
    expect(result).toMatchObject({ success: true, donationId: "" });
    expect(fake.store.read(`donations/u1_${today}`)).toBeUndefined();
    const donor = fake.store.read("donors/u1");
    expect(donor).toMatchObject({ nextEligibleDonationDate: until, lastScreening: { result: "deferred", deferredUntil: until } });
    expect(donor.donorActivationStatus).toBeUndefined();
  });

  it("only after the donor came in", async () => {
    fake.store.seed("donors/u1", visited({ appointment: { status: "scheduled", date: today } }));
    expect((await recordVisit("u1", passed, ADMIN)).success).toBe(false);
  });
});

describe("availability after the lab (§3.6)", async () => {
  const { setDonationAvailability } = await import("./donations");
  const id = "u1_2026-12-08";
  beforeEach(() => fake.store.seed(`donations/${id}`, { donorId: "u1", availabilityStatus: "pending_lab" }));

  it("waiting for lab -> available for matching", async () => {
    expect((await setDonationAvailability(id, "available", ADMIN)).success).toBe(true);
    expect(fake.store.read(`donations/${id}`).availabilityStatus).toBe("available");
  });

  it("not usable needs a reason", async () => {
    expect((await setDonationAvailability(id, "not_usable", ADMIN)).success).toBe(false);
    expect((await setDonationAvailability(id, "not_usable", ADMIN, "Lab result")).success).toBe(true);
  });

  it("only an available donation moves to PRC stock", async () => {
    expect((await setDonationAvailability(id, "prc_stock", ADMIN, "No selection")).success).toBe(false);
    await setDonationAvailability(id, "available", ADMIN);
    expect((await setDonationAvailability(id, "prc_stock", ADMIN, "No selection after 7 days")).success).toBe(true);
  });
});

describe("not used for this request", async () => {
  const { returnDonation } = await import("./donations");
  beforeEach(() => {
    fake.store.seed("blood_requests/r1", { status: "approved", bloodType: "O+", matchedDonorCodes: ["DNR-0007"] });
    fake.store.seed("blood_requests/r1/offers/u1_2026-12-08", { donationId: "u1_2026-12-08", donorId: "u1", status: "donated", source: "donation", donorCode: "DNR-0007" });
    fake.store.seed("donations/u1_2026-12-08", { donorId: "u1", availabilityStatus: "assigned", allocatedRequestId: "r1" });
  });

  it("needs a reason, then the donation is available again", async () => {
    expect((await returnDonation("r1", "u1_2026-12-08", ADMIN, "")).success).toBe(false);
    expect((await returnDonation("r1", "u1_2026-12-08", ADMIN, "The request was cancelled")).success).toBe(true);
    expect(fake.store.read("blood_requests/r1/offers/u1_2026-12-08")).toMatchObject({ status: "not_used", notUsedReason: "The request was cancelled" });
    expect(fake.store.read("donations/u1_2026-12-08")).toMatchObject({ availabilityStatus: "available", allocatedRequestId: null });
    expect(fake.store.read("blood_requests/r1").matchedDonorCodes).toEqual([]);
  });

  it("not after PRC assessed the collection", async () => {
    fake.store.seed("blood_requests/r1", { status: "approved", donorCollections: { "u1_2026-12-08": { usableUnits: 1 } } });
    expect((await returnDonation("r1", "u1_2026-12-08", ADMIN, "x")).success).toBe(false);
  });
});

describe("donorBloodTypeLabel", () => {
  it("prefers the PRC-confirmed type over the form's 'Unknown'", () => {
    expect(donorBloodTypeLabel({ bloodType: "Unknown", confirmedBloodType: "O+" })).toBe("O+");
  });
  it("uses the form type when nothing is confirmed", () => {
    expect(donorBloodTypeLabel({ bloodType: "A-" })).toBe("A-");
  });
  it("never shows the raw word 'Unknown'", () => {
    expect(donorBloodTypeLabel({ bloodType: "Unknown" })).toBe("Type not known yet");
  });
});
