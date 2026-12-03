import { beforeEach, describe, expect, it, vi } from "vitest";

// Step 4 transactions on an in-memory Firestore (see src/test/fakeFirestore.js).
const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const { runFulfillmentAction } = await import("./fulfillmentService");
const { approveCancellation, markRequestFulfilled, reconcileMatchedStatus } = await import("./requestService");
const { LogType, MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION, quantities, verifyLedger } = await import("./fulfillment");

const ADMIN = { uid: "prc-admin" };
const REQ = "blood_requests/r1";
const SUM = "request_summaries/r1";
const read = () => fake.store.read(REQ);
const offersOf = () =>
  ["a", "b", "c", "d"].map((id) => ({ id, ...fake.store.read(`${REQ}/offers/${id}`) })).filter((o) => o.status);

function seed(extra = {}, offers = {}) {
  fake.store.seed(REQ, { status: "active", unitsRequired: 3, requesterId: "u1", ...extra });
  fake.store.seed(SUM, { status: extra.status || "active", outstandingUnits: 3 });
  for (const [id, status] of Object.entries(offers)) fake.store.seed(`${REQ}/offers/${id}`, { status, donorCode: `DNR-${id}` });
}

// Run an action against the revision currently stored (what the screen shows).
const act = (action) => runFulfillmentAction("r1", action, ADMIN, read().fulfillmentRevision ?? 0);

beforeEach(() => fake.store.reset());

describe("worked example end to end (N = 3: 1 PRC stock unit, 2 donors, one unusable)", () => {
  it("keeps every unit in exactly one place, summary in step, log replayable", async () => {
    seed({ status: "matched", prcStock: { reservedUnits: 1, pickupInstructions: "Blood bank desk, bring ID" } }, { a: "donated", b: "donated" });

    expect((await act({ type: LogType.ready, fromStock: 1 })).success).toBe(true);
    let r = read();
    expect(r.status).toBe("ready_for_pickup");
    expect(r.pickup).toMatchObject({ fromStock: 1, windowHours: 12, instructions: "Blood bank desk, bring ID", readyBy: "prc-admin" });
    expect(fake.store.read(SUM)).toMatchObject({ status: "ready_for_pickup", outstandingUnits: 2, acceptingOffers: false });

    expect((await act({ type: LogType.released, fromStock: 1, note: "Relative claimed it" })).success).toBe(true);
    r = read();
    expect(r.fulfillment).toEqual({ releasedFromStock: 1, releasedFromDonors: 0 });
    expect(r.prcStock.reservedUnits).toBe(0);
    expect(r.pickup).toBe(undefined); // nothing ready any more
    expect(r.status).toBe("approved"); // 2 collected offers cover the rest (progress, not a status)

    await act({ type: LogType.assessed, offerId: "a", usableUnits: 1, unusableUnits: 0, allocatedUnits: 1 });
    await act({ type: LogType.assessed, offerId: "b", usableUnits: 0, unusableUnits: 1, allocatedUnits: 0 });
    expect(read().status).toBe("approved"); // B not usable: open to donors again
    expect(fake.store.read(SUM)).toMatchObject({ status: "approved", outstandingUnits: 2, acceptingOffers: true });

    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 1 }], instructions: "Blood bank desk" });
    await act({ type: LogType.released, donorUnits: [{ offerId: "a", units: 1 }] });
    r = read();
    expect(quantities(r, offersOf())).toMatchObject({ released: 2, remaining: 1, outstanding: 1, stillNeeded: 1 });
    expect(r.status).toBe("approved");
    expect(r.fulfillmentRevision).toBe(6);
    expect(r.fulfillmentLog.map((e) => e.type)).toEqual(["ready", "released", "assessed", "assessed", "ready", "released"]);
    expect(new Set(r.fulfillmentLog.map((e) => e.id)).size).toBe(6);
    expect(verifyLedger(r)).toEqual([]);
  });
});

describe("double submits and concurrent admins", () => {
  it("the same release sent twice applies once", async () => {
    seed({ status: "ready_for_pickup", prcStock: { reservedUnits: 2 } });
    await act({ type: LogType.ready, fromStock: 2, instructions: "Desk" });
    const revision = read().fulfillmentRevision;
    const first = await runFulfillmentAction("r1", { type: LogType.released, fromStock: 1 }, ADMIN, revision);
    const second = await runFulfillmentAction("r1", { type: LogType.released, fromStock: 1 }, ADMIN, revision);
    expect(first.success).toBe(true);
    expect(second).toMatchObject({ success: false, error: expect.stringMatching(/changed since you opened them/) });
    expect(read().fulfillment.releasedFromStock).toBe(1);
    expect(read().pickup.fromStock).toBe(1); // the other unit stays ready
  });

  it("a PRC stock notice (backend +1 revision) between preparing and submitting refuses the form", async () => {
    seed({ prcStock: { reservedUnits: 1 }, fulfillmentRevision: 4 });
    const shown = read().fulfillmentRevision;
    fake.store.seed(REQ, { ...read(), prcStock: { reservedUnits: 2 }, fulfillmentRevision: 5 }); // backend notice
    const result = await runFulfillmentAction("r1", { type: LogType.ready, fromStock: 1, instructions: "Desk" }, ADMIN, shown);
    expect(result.success).toBe(false);
    expect(read().pickup).toBe(undefined);
  });

  it("refuses without an admin", async () => {
    seed({ prcStock: { reservedUnits: 1 } });
    expect((await runFulfillmentAction("r1", { type: LogType.ready, fromStock: 1, instructions: "x" }, null, 0)).success).toBe(false);
  });
});

describe("limits: nothing is released or readied twice", () => {
  it("cannot ready a confirmed-but-not-collected donor, or an unassessed collection", async () => {
    seed({}, { a: "approved", b: "donated" });
    expect((await act({ type: LogType.assessed, offerId: "a", usableUnits: 1, allocatedUnits: 1 })).error).toMatch(/collected/);
    expect((await act({ type: LogType.ready, donorUnits: [{ offerId: "b", units: 1 }], instructions: "x" })).error).toMatch(/Assess this collection/);
    expect(read().fulfillmentRevision).toBe(undefined); // nothing written
  });

  it("releasing more than is ready, or returning released stock, is refused", async () => {
    seed({ prcStock: { reservedUnits: 1 } });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    expect((await act({ type: LogType.released, fromStock: 2 })).error).toMatch(/Only 1 PRC stock unit/);
    await act({ type: LogType.released, fromStock: 1 });
    expect((await act({ type: LogType.returnedToStock, units: 1, reason: "x" })).error).toMatch(/Only 0 PRC unit/);
  });

  it("reassessing below ready + released is refused; above keeps the extra unallocated", async () => {
    seed({ unitsRequired: 1 }, { a: "donated" });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 1, allocatedUnits: 1 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 1 }], instructions: "Desk" });
    expect((await act({ type: LogType.reassessed, offerId: "a", usableUnits: 0, reason: "Retest" })).error).toMatch(/usable cannot be lower/);
    await act({ type: LogType.reassessed, offerId: "a", usableUnits: 2, reason: "Split into two units" });
    expect(read().donorCollections.a).toMatchObject({ usableUnits: 2, allocatedUnits: 1, readyUnits: 1 });
    expect((await act({ type: LogType.allocated, offerId: "a", units: 1 })).error).toMatch(/more than the 1 unit requested/);
  });

  it("marking ready units unusable lowers coverage and reopens to donors", async () => {
    seed({ status: "matched", unitsRequired: 1 }, { a: "donated" });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 1, allocatedUnits: 1 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 1 }], instructions: "Desk" });
    await act({ type: LogType.markedUnusable, offerId: "a", units: 1, from: "ready", reason: "Failed screening" });
    const r = read();
    expect(r.donorCollections.a).toMatchObject({ usableUnits: 0, unusableUnits: 1, allocatedUnits: 0, readyUnits: 0 });
    expect(r.status).toBe("approved");
    expect(fake.store.read(SUM).acceptingOffers).toBe(true);
  });

  it("extensions add exactly 12 hours each and record the new deadline", async () => {
    seed({ prcStock: { reservedUnits: 1 } });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    // The server sets readyAt; stand in for it.
    const readyAt = { seconds: Date.UTC(2026, 10, 26, 1, 30) / 1000, nanoseconds: 0 };
    fake.store.seed(REQ, { ...read(), pickup: { ...read().pickup, readyAt } });
    expect((await act({ type: LogType.extended, reason: "" })).error).toMatch(/reason/);
    await act({ type: LogType.extended, reason: "Requester stuck in traffic" });
    await act({ type: LogType.extended, reason: "Hospital transfer delayed" });
    const r = read();
    expect(r.pickup.windowHours).toBe(36);
    const extended = r.fulfillmentLog.filter((e) => e.type === "extended");
    expect(extended.map((e) => e.deadline.seconds * 1000 - Date.UTC(2026, 10, 26, 1, 30))).toEqual([24 * 3_600_000, 36 * 3_600_000]);
    expect(extended[0].reason).toBe("Requester stuck in traffic");
  });
});

describe("completing", () => {
  it("the last release fulfils the request and declines waiting offers", async () => {
    seed({ unitsRequired: 1, prcStock: { reservedUnits: 1 } }, { a: "pending", b: "withdrawn" });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    const result = await act({ type: LogType.released, fromStock: 1 });
    expect(result).toMatchObject({ success: true, status: "fulfilled", declined: 1 });
    expect(read()).toMatchObject({ status: "fulfilled", fulfilledBy: "prc-admin" });
    expect(read().fulfillmentLog.at(-1).completes).toBe(true);
    expect(fake.store.read(`${REQ}/offers/a`)).toMatchObject({ status: "rejected", rejectionReason: "request_fulfilled" });
    expect(fake.store.read(`${REQ}/offers/b`).status).toBe("withdrawn");
    expect(fake.store.read(SUM)).toMatchObject({ status: "fulfilled", acceptingOffers: false });
  });

  it(`refuses to complete above ${MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION} waiting offers, writing nothing`, async () => {
    seed({ unitsRequired: 1, prcStock: { reservedUnits: 1 } });
    for (let i = 0; i <= MAX_PENDING_OFFERS_DECLINED_ON_COMPLETION; i++) fake.store.seed(`${REQ}/offers/p${i}`, { status: "pending" });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    const before = read();
    const result = await act({ type: LogType.released, fromStock: 1 });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Nothing was changed/);
    expect(read()).toEqual(before);
  });

  it("closing short: fulfilled with a record, ready cleared, allocations returned, stock optionally returned", async () => {
    seed({ prcStock: { reservedUnits: 1 } }, { a: "donated" });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    await act({ type: LogType.released, fromStock: 1 });
    fake.store.seed(REQ, { ...read(), prcStock: { reservedUnits: 1 }, fulfillmentRevision: read().fulfillmentRevision + 1 });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 2, allocatedUnits: 1 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 1 }], fromStock: 1, instructions: "Desk" });

    const stale = await markRequestFulfilled("r1", ADMIN, { returnStock: true, expectedRevision: 0 });
    expect(stale.success).toBe(false);

    const result = await markRequestFulfilled("r1", ADMIN, { returnStock: true, expectedRevision: read().fulfillmentRevision });
    expect(result.success).toBe(true);
    const r = read();
    expect(r.status).toBe("fulfilled");
    expect(r.fulfillment).toEqual({ releasedFromStock: 1, releasedFromDonors: 0 });
    expect(r.pickup).toBe(undefined);
    expect(r.prcStock.reservedUnits).toBe(0);
    expect(r.donorCollections.a).toMatchObject({ usableUnits: 2, allocatedUnits: 0, readyUnits: 0, releasedUnits: 0 });
    expect(r.fulfillmentLog.at(-1)).toMatchObject({ type: "cleared_on_completion", stockReturned: 1, fromReadyStock: 1 });
    expect(verifyLedger(r)).toEqual([]);
  });

  it("refuses to mark fulfilled before any blood was released (Official Workflow 2.3)", async () => {
    seed({ status: "matched" });
    const result = await markRequestFulfilled("r1", ADMIN, { expectedRevision: 0 });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/No units have been released yet/);
    const r = read();
    expect(r.status).toBe("matched");
    expect(r.fulfillmentLog ?? []).toHaveLength(0);
  });

  it("closes as partially fulfilled after a partial release, recording the counts (one entry)", async () => {
    seed({ status: "active", prcStock: { reservedUnits: 1 } });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    await act({ type: LogType.released, fromStock: 1 });
    const before = read();
    const result = await markRequestFulfilled("r1", ADMIN, { expectedRevision: before.fulfillmentRevision });
    expect(result.success).toBe(true);
    const r = read();
    expect(r.status).toBe("fulfilled");
    expect(r.fulfillment).toEqual({ releasedFromStock: 1, releasedFromDonors: 0 });
    expect(r.fulfillmentLog).toHaveLength(before.fulfillmentLog.length + 1);
  });
});

describe("no longer ready", () => {
  it("records a no-show only when PRC ticks it (the backend notifies only then)", async () => {
    seed({ status: "active", prcStock: { reservedUnits: 2 } });
    await act({ type: LogType.ready, fromStock: 2, instructions: "Desk" });
    await act({ type: LogType.unready, fromStock: 1, noShow: true, reason: "Not picked up within 12 hours" });
    await act({ type: LogType.unready, fromStock: 1, reason: "Marked the wrong unit" });
    const log = read().fulfillmentLog.filter((e) => e.type === LogType.unready);
    expect(log.map((e) => e.noShow === true)).toEqual([true, false]);
    expect(log.map((e) => e.reason)).toEqual(["Not picked up within 12 hours", "Marked the wrong unit"]);
    expect(read().status).not.toBe("ready_for_pickup");
  });

  it("refuses to take back readiness without a reason", async () => {
    seed({ status: "active", prcStock: { reservedUnits: 1 } });
    await act({ type: LogType.ready, fromStock: 1, instructions: "Desk" });
    const result = await act({ type: LogType.unready, fromStock: 1, reason: "  " });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/reason the blood is no longer ready/);
    expect(read().status).toBe("ready_for_pickup");
  });
});

describe("cancellation approval (Step 3) keeps released units", () => {
  it("clears readiness and allocations in the same transaction, keeps releases and assessments", async () => {
    seed({ status: "active", prcStock: { reservedUnits: 1 } }, { a: "donated" });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 2, allocatedUnits: 2 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 2 }], fromStock: 1, instructions: "Desk" });
    await act({ type: LogType.released, donorUnits: [{ offerId: "a", units: 1 }] });
    fake.store.seed(REQ, { ...read(), cancellationRequest: { status: "pending", reason: "Transferred", requestedBy: "u1" } });

    const result = await approveCancellation("r1", ADMIN, "Called the requester");
    expect(result.success).toBe(true);
    const r = read();
    expect(r.status).toBe("cancelled");
    expect(r.fulfillment.releasedFromDonors).toBe(1);
    expect(r.donorCollections.a).toMatchObject({ usableUnits: 2, allocatedUnits: 1, readyUnits: 0, releasedUnits: 1 });
    expect(r.pickup).toBe(undefined);
    expect(r.prcStock.reservedUnits).toBe(1); // PRC returns stock separately (reminder shown)
    expect(r.fulfillmentLog.at(-1).type).toBe("cleared_by_cancellation");
    expect(verifyLedger(r)).toEqual([]);
  });

  it("W8: also works while the request shows cancellation_requested (ready for pickup before)", async () => {
    seed({ status: "active", prcStock: { reservedUnits: 1 } }, { a: "donated" });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 2, allocatedUnits: 2 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 2 }], fromStock: 1, instructions: "Desk" });
    const previousStatus = read().status;
    expect(previousStatus).toBe("ready_for_pickup");
    fake.store.seed(REQ, {
      ...read(),
      status: "cancellation_requested",
      cancellationRequest: { status: "pending", reason: "Transferred", requestedBy: "u1", previousStatus },
    });

    const result = await approveCancellation("r1", ADMIN, "");
    expect(result.success).toBe(true);
    const r = read();
    expect(r.status).toBe("cancelled");
    expect(r.pickup).toBe(undefined);
    expect(r.donorCollections.a).toMatchObject({ allocatedUnits: 0, readyUnits: 0 });
    expect(r.fulfillmentLog.at(-1).type).toBe("cleared_by_cancellation");
    expect(verifyLedger(r)).toEqual([]);
  });
});

describe("reconcile keeps the donor summary in step", () => {
  it("writes outstandingUnits and acceptingOffers even when the status stays", async () => {
    seed({ status: "active", unitsRequired: 2, fulfillment: { releasedFromStock: 1, releasedFromDonors: 0 } }, { a: "pending" });
    await reconcileMatchedStatus("r1", ADMIN);
    expect(fake.store.read(SUM)).toMatchObject({ outstandingUnits: 1, acceptingOffers: true });
    fake.store.seed(`${REQ}/offers/a`, { status: "approved" });
    await reconcileMatchedStatus("r1", ADMIN);
    // Covered by a confirmed donor: still "approved", but no new offers.
    expect(read().status).toBe("approved");
    expect(fake.store.read(SUM)).toMatchObject({ status: "approved", outstandingUnits: 1, acceptingOffers: false });
  });
});

describe("a donor's chosen donation is marked released", () => {
  it("releasing its units sets the donation to released", async () => {
    seed({ status: "approved" }, { a: "donated" });
    fake.store.seed(`${REQ}/offers/a`, { status: "donated", donorCode: "DNR-a", donationId: "d1_2026-12-08", source: "donation" });
    fake.store.seed("donations/d1_2026-12-08", { donorId: "d1", availabilityStatus: "assigned", allocatedRequestId: "r1" });
    await act({ type: LogType.assessed, offerId: "a", usableUnits: 1, unusableUnits: 0, allocatedUnits: 1 });
    await act({ type: LogType.ready, donorUnits: [{ offerId: "a", units: 1 }], instructions: "Blood bank desk" });
    expect(fake.store.read("donations/d1_2026-12-08").availabilityStatus).toBe("assigned");
    expect((await act({ type: LogType.released, donorUnits: [{ offerId: "a", units: 1 }] })).success).toBe(true);
    expect(fake.store.read("donations/d1_2026-12-08").availabilityStatus).toBe("released");
  });
});
