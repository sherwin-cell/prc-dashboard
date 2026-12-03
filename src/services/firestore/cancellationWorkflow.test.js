import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ store: null }));

vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { approveCancellation, declineCancellation, MAX_OFFERS_CLOSED_PER_CANCELLATION, closesOnCancellation } =
  await import("./requestService");
const {
  cancellationReviewReasons,
  needsCancellationReview,
  offerStatusLabel,
  pendingCancellationOf,
  requestStatusLabel,
  statusBeforeCancellationOf,
} = await import("../../constants/statuses");
const { queueTabOf, requestKpis } = await import("../../features/requests/requestQueue");

const ADMIN = { uid: "prc-admin" };
const REQ = "blood_requests/r1";
const offer = (id) => `${REQ}/offers/${id}`;
const pendingRequest = {
  reason: "Patient transferred to another hospital.",
  requestedAt: "2026-11-25T01:00:00Z",
  requestedBy: "req-1",
  status: "pending",
};

function seed(extra = {}) {
  fake.store.seed(REQ, {
    status: "matched",
    requesterId: "req-1",
    unitsRequired: 3,
    matchedDonorCodes: ["DNR-0001"],
    prcStock: { reservedUnits: 1 },
    cancellationRequest: pendingRequest,
    ...extra,
  });
  fake.store.seed("request_summaries/r1", { status: "matched" });
  fake.store.seed(offer("pending"), { status: "pending", donorId: "d1" });
  fake.store.seed(offer("confirmed"), { status: "approved", donorId: "d2", approvedAt: "T1", approvedBy: "prc", donorCode: "DNR-0001" });
  fake.store.seed(offer("legacy"), { status: "accepted", donorId: "d3", donorCode: "DNR-0002" });
  fake.store.seed(offer("donated"), { status: "donated", donorId: "d4", donatedOn: "2026-11-20", intervalAppliedMonths: 3 });
  fake.store.seed(offer("withdrawn"), { status: "withdrawn", donorId: "d5" });
  fake.store.seed(offer("declined"), { status: "rejected", donorId: "d6", rejectionReason: "not_needed" });
}

beforeEach(() => fake.store.reset());

describe("When cancelling needs PRC review (same as firestore.rules bloodCommitted)", () => {
  const cases = [
    ["nothing committed", { status: "active" }, []],
    ["notice log only, no current reservation", { status: "active", prcStockNotices: [{ reservedUnits: 2 }] }, []],
    ["reservation of 0", { status: "active", prcStock: { reservedUnits: 0 } }, []],
    ["reservation missing", { status: "active", prcStock: { pickupInstructions: "x" } }, []],
    ["reservation as text", { status: "active", prcStock: { reservedUnits: "2" } }, []],
    ["current reservation", { status: "active", prcStock: { reservedUnits: 2 } }, ["prc_stock"]],
    ["confirmed donor code", { status: "active", matchedDonorCodes: ["DNR-0001"] }, ["confirmed_donor"]],
    ["matched status", { status: "matched" }, ["confirmed_donor"]],
    ["ready for pickup", { status: "ready_for_pickup" }, ["ready_for_pickup"]],
  ];
  it.each(cases)("%s", (_label, request, reasons) => {
    expect(cancellationReviewReasons(request)).toEqual(reasons);
    expect(needsCancellationReview(request)).toBe(reasons.length > 0);
  });
});

describe("Queue", () => {
  it("a pending cancellation request goes to its own tab while the request is in progress", () => {
    expect(queueTabOf({ status: "matched", cancellationRequest: { status: "pending" } })).toBe("cancellation");
    expect(queueTabOf({ status: "active", cancellationRequest: { status: "declined" } })).toBe("approved");
    expect(queueTabOf({ status: "fulfilled", cancellationRequest: { status: "pending" } })).toBe("fulfilled");
    expect(pendingCancellationOf({ status: "expired", cancellationRequest: { status: "pending" } })).toBeNull();
    expect(requestKpis([{ status: "active", cancellationRequest: { status: "pending" } }]).cancellation).toBe(1);
  });
});

describe("approveCancellation (one transaction)", () => {
  it("cancels the request, closes pending and confirmed offers, keeps history", async () => {
    seed();
    const result = await approveCancellation("r1", ADMIN, "Approved after calling the requester.");
    expect(result).toMatchObject({ success: true, closed: { pending: 1, confirmed: 2 }, reservedUnits: 1 });

    const request = fake.store.read(REQ);
    expect(request).toMatchObject({
      status: "cancelled",
      cancelledBy: "prc-admin",
      cancellationReason: pendingRequest.reason,
      matchedDonorCodes: ["DNR-0001"], // history kept
    });
    expect(request.cancellationRequest).toMatchObject({
      ...pendingRequest,
      status: "approved",
      decidedBy: "prc-admin",
      decisionNote: "Approved after calling the requester.",
    });
    expect(request.cancellationHistory).toHaveLength(1);
    expect(request.cancellationHistory[0]).toMatchObject({ reason: pendingRequest.reason, status: "approved" });
    expect(fake.store.read("request_summaries/r1").status).toBe("cancelled");

    for (const id of ["pending", "confirmed", "legacy"]) {
      expect(fake.store.read(offer(id))).toMatchObject({
        status: "rejected",
        rejectionReason: "request_cancelled",
        rejectedBy: "prc-admin",
      });
    }
    // Confirmation history stays on the closed offer.
    expect(fake.store.read(offer("confirmed"))).toMatchObject({ approvedAt: "T1", approvedBy: "prc", donorCode: "DNR-0001" });
    // Donated, withdrawn and already declined offers are untouched.
    expect(fake.store.read(offer("donated"))).toEqual({ status: "donated", donorId: "d4", donatedOn: "2026-11-20", intervalAppliedMonths: 3 });
    expect(fake.store.read(offer("withdrawn"))).toEqual({ status: "withdrawn", donorId: "d5" });
    expect(fake.store.read(offer("declined"))).toEqual({ status: "rejected", donorId: "d6", rejectionReason: "not_needed" });
  });

  it("refuses without a pending cancellation request, changing nothing", async () => {
    seed({ cancellationRequest: { ...pendingRequest, status: "declined" } });
    const before = fake.store.read(REQ);
    const result = await approveCancellation("r1", ADMIN);
    expect(result.success).toBe(false);
    expect(fake.store.read(REQ)).toEqual(before);
    expect(fake.store.read(offer("confirmed")).status).toBe("approved");
  });

  it("refuses a request that already closed (e.g. fulfilled meanwhile)", async () => {
    seed({ status: "fulfilled" });
    expect((await approveCancellation("r1", ADMIN)).error).toMatch(/can no longer be cancelled/);
  });

  it("skips an offer that changed after it was listed (re-read in the transaction)", async () => {
    seed();
    // The donor withdraws between the listing and the transaction.
    fake.store.hooks.beforeTransaction = () =>
      fake.store.seed(offer("pending"), { status: "withdrawn", donorId: "d1" });
    const result = await approveCancellation("r1", ADMIN);
    expect(result.closed).toEqual({ pending: 0, confirmed: 2 });
    expect(fake.store.read(offer("pending")).status).toBe("withdrawn");
  });

  it(`refuses above ${MAX_OFFERS_CLOSED_PER_CANCELLATION} offers to close, writing nothing (no truncation)`, async () => {
    seed();
    for (let i = 0; i < MAX_OFFERS_CLOSED_PER_CANCELLATION; i++) {
      fake.store.seed(offer(`bulk-${i}`), { status: "pending", donorId: `b${i}` });
    }
    const before = fake.store.read(REQ);
    const result = await approveCancellation("r1", ADMIN);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/more than can be closed safely in one step/);
    expect(result.error).toMatch(/Nothing was changed/);
    expect(fake.store.read(REQ)).toEqual(before);
    expect(fake.store.read(offer("bulk-0")).status).toBe("pending");
    expect(fake.store.read(offer("confirmed")).status).toBe("approved");
  });

  it("closes exactly the limit in one step", async () => {
    seed();
    // 3 seeded offers close (pending, confirmed, legacy) + these.
    for (let i = 0; i < MAX_OFFERS_CLOSED_PER_CANCELLATION - 3; i++) {
      fake.store.seed(offer(`bulk-${i}`), { status: "pending", donorId: `b${i}` });
    }
    const result = await approveCancellation("r1", ADMIN);
    expect(result.success).toBe(true);
    expect(result.closed.pending + result.closed.confirmed).toBe(MAX_OFFERS_CLOSED_PER_CANCELLATION);
  });

  it("requires an admin", async () => {
    seed();
    expect((await approveCancellation("r1", null)).success).toBe(false);
  });
});

describe("declineCancellation", () => {
  it("keeps the request as it is and records PRC's note", async () => {
    seed();
    const result = await declineCancellation("r1", "Blood is already processed. Please call PRC.", ADMIN);
    expect(result.success).toBe(true);
    const request = fake.store.read(REQ);
    expect(request.status).toBe("matched");
    expect(request.cancellationRequest).toMatchObject({
      status: "declined",
      decisionNote: "Blood is already processed. Please call PRC.",
      decidedBy: "prc-admin",
    });
    expect(request.cancellationHistory).toHaveLength(1);
    expect(fake.store.read(offer("confirmed")).status).toBe("approved");
    expect(fake.store.read("request_summaries/r1").status).toBe("matched");
  });

  it("needs a note", async () => {
    seed();
    expect((await declineCancellation("r1", "  ", ADMIN)).error).toMatch(/note/);
    expect(fake.store.read(REQ).cancellationRequest.status).toBe("pending");
  });

  it("a later request after a decline keeps the earlier decision in history", async () => {
    seed();
    await declineCancellation("r1", "Not yet.", ADMIN);
    const afterDecline = fake.store.read(REQ);
    fake.store.seed(REQ, { ...afterDecline, cancellationRequest: { ...pendingRequest, reason: "Asked again." } });
    await approveCancellation("r1", ADMIN);
    const history = fake.store.read(REQ).cancellationHistory;
    expect(history.map((e) => e.status)).toEqual(["declined", "approved"]);
    expect(history[1].reason).toBe("Asked again.");
  });
});

// W8 (Official Workflow §2.3): the request shows cancellation_requested while
// PRC reviews, with the status (and summary status) to restore on decline.
describe("cancellation_requested status (W8)", () => {
  const underReview = (previousStatus, extra = {}) => ({
    status: "cancellation_requested",
    cancellationRequest: { ...pendingRequest, previousStatus, previousSummaryStatus: previousStatus },
    ...extra,
  });

  function seedUnderReview(previousStatus = "matched") {
    seed(underReview(previousStatus));
    fake.store.seed("request_summaries/r1", { status: "cancellation_requested" });
  }

  it("is pending, goes to the cancellation tab, has its own label, and is not open", () => {
    expect(pendingCancellationOf(underReview("active"))).toMatchObject({ previousStatus: "active" });
    expect(queueTabOf(underReview("active"))).toBe("cancellation");
    expect(requestKpis([underReview("active")]).cancellation).toBe(1);
    expect(requestStatusLabel("cancellation_requested")).toBe("Cancellation requested");
  });

  it("knows the status to restore; never a closed one", () => {
    expect(statusBeforeCancellationOf(underReview("ready_for_pickup"))).toBe("ready_for_pickup");
    expect(statusBeforeCancellationOf(underReview("fulfilled"))).toBe("active");
    expect(statusBeforeCancellationOf(underReview(undefined))).toBe("active");
    // Asked before W8: the status never changed, nothing to restore.
    expect(statusBeforeCancellationOf({ status: "matched", cancellationRequest: pendingRequest })).toBeNull();
  });

  it("approve: cancelled, summary closed, offers closed", async () => {
    seedUnderReview("matched");
    const result = await approveCancellation("r1", ADMIN);
    expect(result).toMatchObject({ success: true, closed: { pending: 1, confirmed: 2 } });
    expect(fake.store.read(REQ).status).toBe("cancelled");
    expect(fake.store.read(REQ).cancellationRequest.status).toBe("approved");
    expect(fake.store.read("request_summaries/r1").status).toBe("cancelled");
  });

  it("decline: request and donor summary go back to their previous status", async () => {
    seedUnderReview("matched");
    const result = await declineCancellation("r1", "Blood is already processed.", ADMIN);
    expect(result.success).toBe(true);
    const request = fake.store.read(REQ);
    expect(request.status).toBe("matched");
    expect(request.cancellationRequest).toMatchObject({ status: "declined", previousStatus: "matched" });
    expect(fake.store.read("request_summaries/r1").status).toBe("matched");
    // Offers are untouched by a decline.
    expect(fake.store.read(offer("confirmed")).status).toBe("approved");
  });

  it("decline restores a pending request that has no summary", async () => {
    seed({ ...underReview("pending"), cancellationRequest: { ...pendingRequest, previousStatus: "pending" } });
    fake.store.reset();
    fake.store.seed(REQ, {
      status: "cancellation_requested",
      requesterId: "req-1",
      cancellationRequest: { ...pendingRequest, previousStatus: "pending" },
    });
    expect((await declineCancellation("r1", "Please call PRC first.", ADMIN)).success).toBe(true);
    expect(fake.store.read(REQ).status).toBe("pending");
  });
});

describe("Labels", () => {
  it("an offer closed by a cancellation says so", () => {
    expect(offerStatusLabel("rejected", "request_cancelled")).toBe("Closed: request cancelled");
    expect(offerStatusLabel("rejected", "request_fulfilled")).toBe("Declined");
    expect(offerStatusLabel("rejected")).toBe("Declined");
    expect(closesOnCancellation("donated")).toBe(false);
    expect(closesOnCancellation("accepted")).toBe(true);
  });
});
