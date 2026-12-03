import { beforeEach, describe, expect, it, vi } from "vitest";

// Official Workflow §3.2: previous (rejected or cancelled) donor applications
// remain available in History. donors/{uid} holds only the latest
// application, so PRC keeps a copy of each one it closes.

const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { applicationKeyOf, historyIdOf } = await import("./donorApplicationHistory");
const { updateDonorStatus } = await import("./donorService");
const { approveDonorCancellation, declineDonorCancellation } = await import("./donorCancellation");

const ADMIN = { uid: "prc-admin" };
const appliedAt = new Date(1764720000000);

beforeEach(() => fake.store.reset());

describe("history keys", () => {
  it("uses the time the application was submitted", () => {
    expect(applicationKeyOf({ appliedForDonorAt: appliedAt })).toBe("1764720000000");
    expect(applicationKeyOf({ createdAt: { toMillis: () => 1764720000000 } })).toBe("1764720000000");
    expect(applicationKeyOf({})).toBe("0");
    expect(historyIdOf("d1", { appliedForDonorAt: appliedAt })).toBe("d1_1764720000000");
  });
});

describe("closing an application keeps a copy", () => {
  it("rejection", async () => {
    fake.store.seed("donors/d1", { userId: "d1", applicationStatus: "pending", donorStatus: "pending", bloodType: "Unknown", appliedForDonorAt: appliedAt });
    const r = await updateDonorStatus("d1", "rejected", ADMIN, "Low hemoglobin.", true);
    expect(r.success).toBe(true);
    expect(fake.store.read("donors/d1").applicationStatus).toBe("rejected");
    expect(fake.store.read("donor_application_history/d1_1764720000000")).toMatchObject({
      userId: "d1",
      outcome: "rejected",
      reason: "Low hemoglobin.",
      reapplicationAllowed: true,
      bloodType: "Unknown",
      applicationKey: "1764720000000",
      decidedBy: "prc-admin",
    });
  });

  it("approval keeps no copy (the application stays open)", async () => {
    fake.store.seed("donors/d1", { userId: "d1", applicationStatus: "pending", appliedForDonorAt: appliedAt });
    await updateDonorStatus("d1", "approved", ADMIN);
    expect(fake.store.read("donor_application_history/d1_1764720000000")).toBeUndefined();
  });

  it("confirmed cancellation", async () => {
    fake.store.seed("donors/d1", {
      userId: "d1",
      applicationStatus: "cancellation_requested",
      bloodType: "Unknown",
      confirmedBloodType: "B+",
      appliedForDonorAt: appliedAt,
      cancellationRequest: { reason: "Moved away.", status: "pending", previousStatus: "approved" },
    });
    const r = await approveDonorCancellation("d1", ADMIN, { note: "Confirmed by phone.", reapplicationAllowed: false });
    expect(r.success).toBe(true);
    expect(fake.store.read("donor_application_history/d1_1764720000000")).toMatchObject({
      outcome: "cancelled",
      reason: "Moved away.",
      prcNote: "Confirmed by phone.",
      reapplicationAllowed: false,
      bloodType: "Unknown",
      confirmedBloodType: "B+",
    });
  });

  it("declined cancellation keeps no copy", async () => {
    fake.store.seed("donors/d1", {
      userId: "d1",
      applicationStatus: "cancellation_requested",
      appliedForDonorAt: appliedAt,
      cancellationRequest: { reason: "Moved away.", status: "pending", previousStatus: "approved" },
    });
    await declineDonorCancellation("d1", ADMIN, "Still needed.");
    expect(fake.store.read("donor_application_history/d1_1764720000000")).toBeUndefined();
  });
});
