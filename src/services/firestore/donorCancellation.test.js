import { beforeEach, describe, expect, it, vi } from "vitest";

// Donor application cancellation (Official Workflow §3.2, W12): PRC
// confirms (Cancelled, reapplication decided) or declines (previous status).

const fake = vi.hoisted(() => ({ store: null }));

vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { approveDonorCancellation, declineDonorCancellation, pendingDonorCancellationOf, statusBeforeDonorCancellationOf } =
  await import("./donorCancellation");

const ADMIN = { uid: "prc-admin" };
const DONOR = "donors/d1";
const request = { reason: "I moved outside Sorsogon.", requestedBy: "d1", status: "pending", previousStatus: "approved" };

beforeEach(() => {
  fake.store.reset();
  fake.store.seed(DONOR, {
    applicationStatus: "cancellation_requested",
    donorStatus: "cancellation_requested",
    status: "cancellation_requested",
    isAvailableForDonation: true,
    cancellationRequest: request,
  });
});

describe("donor application cancellation", () => {
  it("knows the pending request and the status to restore", () => {
    const donor = fake.store.read(DONOR);
    expect(pendingDonorCancellationOf(donor)).toMatchObject({ reason: request.reason });
    expect(statusBeforeDonorCancellationOf(donor)).toBe("approved");
    expect(pendingDonorCancellationOf({ applicationStatus: "approved", cancellationRequest: request })).toBeNull();
  });

  it("PRC confirms: cancelled, not available, reapplication recorded, history kept", async () => {
    const result = await approveDonorCancellation("d1", ADMIN, { note: "Thank you.", reapplicationAllowed: true });
    expect(result).toMatchObject({ success: true, status: "cancelled" });
    const donor = fake.store.read(DONOR);
    expect(donor).toMatchObject({
      applicationStatus: "cancelled",
      donorStatus: "cancelled",
      status: "cancelled",
      reapplicationAllowed: true,
      isAvailableForDonation: false,
    });
    expect(donor.cancellationRequest).toMatchObject({ status: "approved", decidedBy: "prc-admin", decisionNote: "Thank you." });
    expect(donor.cancellationHistory).toHaveLength(1);
  });

  it("PRC must say whether the applicant may apply again", async () => {
    const result = await approveDonorCancellation("d1", ADMIN, { note: "" });
    expect(result.success).toBe(false);
    expect(fake.store.read(DONOR).applicationStatus).toBe("cancellation_requested");
  });

  it("PRC declines with a reason: the previous status comes back", async () => {
    expect((await declineDonorCancellation("d1", ADMIN, "  ")).success).toBe(false);
    const result = await declineDonorCancellation("d1", ADMIN, "Please talk to PRC first.");
    expect(result).toMatchObject({ success: true, status: "approved" });
    const donor = fake.store.read(DONOR);
    expect(donor.applicationStatus).toBe("approved");
    expect(donor.isAvailableForDonation).toBe(true);
    expect(donor.cancellationRequest).toMatchObject({ status: "declined", decisionNote: "Please talk to PRC first." });
  });

  it("refuses to confirm once the donor became active", async () => {
    fake.store.seed(DONOR, { ...fake.store.read(DONOR), isDonor: true, donorActivationStatus: "active" });
    expect((await approveDonorCancellation("d1", ADMIN, { reapplicationAllowed: false })).success).toBe(false);
    expect(fake.store.read(DONOR).applicationStatus).toBe("cancellation_requested");
  });

  it("refuses when nothing is waiting for PRC", async () => {
    fake.store.seed(DONOR, { applicationStatus: "approved" });
    expect((await declineDonorCancellation("d1", ADMIN, "x")).success).toBe(false);
  });
});
