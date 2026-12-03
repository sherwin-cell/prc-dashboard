import { beforeEach, describe, expect, it, vi } from "vitest";

// An active donor's pause (shown only) and request to stop being a donor
// (PRC confirms or declines).

const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { approveDonorWithdrawal, declineDonorWithdrawal, donorPauseOf, pendingWithdrawalOf } = await import("./donorParticipation");

const ADMIN = { uid: "prc-admin" };
const DONOR = "donors/d1";

beforeEach(() => {
  fake.store.reset();
  fake.store.seed(DONOR, {
    isDonor: true,
    donorActivationStatus: "active",
    isAvailableForDonation: true,
    withdrawalRequest: { reason: "I no longer want to donate blood.", status: "pending", requestedBy: "d1" },
  });
});

describe("donor pause", () => {
  const now = new Date("2026-12-02T00:00:00Z");
  it("is shown while it lasts", () => {
    expect(donorPauseOf({ donorPause: { paused: true, until: null } }, now)).toMatchObject({ until: null });
    expect(donorPauseOf({ donorPause: { paused: true, until: new Date("2027-01-01") } }, now)).not.toBeNull();
    expect(donorPauseOf({ donorPause: { paused: true, until: new Date("2026-11-01") } }, now)).toBeNull();
    expect(donorPauseOf({ donorPause: { paused: false } }, now)).toBeNull();
  });
});

describe("stop being a donor", () => {
  it("PRC confirms: the donor is no longer active", async () => {
    expect(pendingWithdrawalOf(fake.store.read(DONOR))).not.toBeNull();
    expect((await approveDonorWithdrawal("d1", ADMIN, "Thank you for donating.")).success).toBe(true);
    expect(fake.store.read(DONOR)).toMatchObject({
      donorActivationStatus: "withdrawn",
      isDonor: false,
      isAvailableForDonation: false,
      withdrawalRequest: { status: "approved", decisionNote: "Thank you for donating." },
    });
  });

  it("PRC declines with a reason: the donor stays active", async () => {
    expect((await declineDonorWithdrawal("d1", ADMIN, " ")).success).toBe(false);
    expect((await declineDonorWithdrawal("d1", ADMIN, "Please call PRC first.")).success).toBe(true);
    expect(fake.store.read(DONOR)).toMatchObject({ isDonor: true, donorActivationStatus: "active", withdrawalRequest: { status: "declined" } });
  });
});
