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

const {
  formatDonorCode,
  nextDonorCode,
  nextMatchStatus,
  reconcileMatchedStatus,
  updateOfferStatus,
} = await import("./requestService");

const ADMIN = { uid: "prc-admin" };
const REQ = "blood_requests/r1";
const offerPath = (id) => `${REQ}/offers/${id}`;

function seedRequest(extra = {}) {
  fake.store.seed(REQ, { status: "active", unitsRequired: 2, ...extra });
  fake.store.seed("request_summaries/r1", { status: "active" });
}

// Fresh data for every test.
beforeEach(() => fake.store.reset());

describe("donor codes", () => {
  it("formats sequential DNR codes", () => {
    expect(formatDonorCode(1)).toBe("DNR-0001");
    expect(formatDonorCode(10000)).toBe("DNR-10000");
    expect(nextDonorCode(null)).toEqual({ number: 1, code: "DNR-0001" });
    expect(nextDonorCode({ last: 22 })).toEqual({ number: 23, code: "DNR-0023" });
  });
});

describe("nextMatchStatus (outstanding units after PRC stock)", () => {
  it("matches when confirmed donors cover the outstanding units", () => {
    expect(nextMatchStatus("active", 1, 1)).toBe("matched");
    expect(nextMatchStatus("approved", 2, 2)).toBe("matched");
  });

  it("stays open while donors are still needed", () => {
    expect(nextMatchStatus("active", 1, 2)).toBeNull();
  });

  it("is not matched by donors when PRC stock covers everything", () => {
    expect(nextMatchStatus("active", 0, 0)).toBeNull();
  });

  it("reopens a matched request when a confirmed donor drops out", () => {
    expect(nextMatchStatus("matched", 0, 1)).toBe("active");
    expect(nextMatchStatus("matched", 1, 1)).toBeNull();
  });

  it("ignores closed requests", () => {
    expect(nextMatchStatus("fulfilled", 5, 1)).toBeNull();
    expect(nextMatchStatus("pending", 5, 1)).toBeNull();
  });
});

describe("Confirm Match / Decline / Mark Donated", () => {
  it("Confirm Match assigns the next donor code everywhere it is needed", async () => {
    seedRequest();
    fake.store.seed("counters/donorCodes", { last: 41 });
    fake.store.seed(offerPath("o1"), { donorId: "d1", status: "pending" });

    const result = await updateOfferStatus("r1", "o1", "approved", ADMIN);

    expect(result.success).toBe(true);
    const offer = fake.store.read(offerPath("o1"));
    expect(offer).toMatchObject({ status: "approved", donorCode: "DNR-0042", approvedBy: "prc-admin" });
    expect(fake.store.read("counters/donorCodes").last).toBe(42);
    expect(fake.store.read(REQ).matchedDonorCodes).toEqual(["DNR-0042"]);
    // The offer never carries the donor's identity.
    expect(offer).not.toHaveProperty("donorName");
  });

  it("Confirm Match keeps an existing code", async () => {
    seedRequest();
    fake.store.seed("counters/donorCodes", { last: 5 });
    fake.store.seed(offerPath("o1"), { donorId: "d1", status: "pending", donorCode: "DNR-0003" });

    await updateOfferStatus("r1", "o1", "approved", ADMIN);

    expect(fake.store.read(offerPath("o1")).donorCode).toBe("DNR-0003");
    expect(fake.store.read("counters/donorCodes").last).toBe(5);
  });

  it("Decline rejects a pending offer without a code", async () => {
    seedRequest();
    fake.store.seed(offerPath("o1"), { donorId: "d1", status: "pending" });

    const result = await updateOfferStatus("r1", "o1", "rejected", ADMIN);

    expect(result.success).toBe(true);
    const offer = fake.store.read(offerPath("o1"));
    expect(offer.status).toBe("rejected");
    expect(offer).not.toHaveProperty("donorCode");
  });

  it("refuses to confirm on a cancelled request or a withdrawn offer", async () => {
    seedRequest({ status: "cancelled" });
    fake.store.seed(offerPath("o1"), { donorId: "d1", status: "pending" });
    expect((await updateOfferStatus("r1", "o1", "approved", ADMIN)).success).toBe(false);

    seedRequest();
    fake.store.seed(offerPath("o2"), { donorId: "d1", status: "withdrawn" });
    expect((await updateOfferStatus("r1", "o2", "approved", ADMIN)).success).toBe(false);
    expect(fake.store.read(offerPath("o2")).status).toBe("withdrawn");
  });

  it("Mark Donated puts the donor on interval with PRC's next eligible date", async () => {
    seedRequest();
    fake.store.seed(offerPath("o1"), { donorId: "d1", status: "approved", donorCode: "DNR-0001" });
    fake.store.seed("donors/d1", { userId: "d1", isDonor: true, isAvailableForDonation: true });
    fake.store.seed("users/d1", { uid: "d1" });

    const result = await updateOfferStatus("r1", "o1", "donated", ADMIN);

    expect(result.success).toBe(true);
    const donor = fake.store.read("donors/d1");
    expect(donor.isAvailableForDonation).toBe(false);
    expect(donor.donationAvailabilityStatus).toBe("on_interval");
    expect(donor.nextEligibleDonationDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(donor.lastDonationRequestId).toBe("r1");
  });
});

describe("reconcileMatchedStatus uses outstanding units", () => {
  it("one confirmed donor completes a 3-unit request with 2 PRC units reserved", async () => {
    seedRequest({ unitsRequired: 3, prcStock: { reservedUnits: 2 } });
    fake.store.seed(offerPath("o1"), { status: "approved" });

    const result = await reconcileMatchedStatus("r1", ADMIN);

    expect(result).toMatchObject({ success: true, changed: true, status: "matched" });
    expect(fake.store.read(REQ).status).toBe("matched");
    expect(fake.store.read("request_summaries/r1").status).toBe("matched");
  });

  it("without the reservation the same donor does not complete it", async () => {
    seedRequest({ unitsRequired: 3 });
    fake.store.seed(offerPath("o1"), { status: "approved" });

    const result = await reconcileMatchedStatus("r1", ADMIN);

    expect(result.changed).toBe(false);
    expect(fake.store.read(REQ).status).toBe("active");
  });
});
