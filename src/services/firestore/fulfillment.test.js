import { describe, expect, it } from "vitest";

import table from "./fulfillment_cases.json";
import {
  LogType,
  acceptingOffersFor,
  planAction,
  quantities,
  replayLog,
  reservationLimits,
  verifyLedger,
} from "./fulfillment";

describe("shared accounting table (same cases as the backend and the app)", () => {
  for (const c of table.cases) {
    it(c.name, () => {
      const q = quantities(c.request, c.offers);
      const limits = reservationLimits(c.request, c.offers);
      const got = {
        ...Object.fromEntries(Object.keys(c.expect).filter((k) => k in q).map((k) => [k, q[k]])),
        acceptingOffers: acceptingOffersFor(c.request.status, q),
        maxReservation: limits.max,
        minReservation: limits.min,
      };
      expect(got).toEqual(c.expect);
    });
  }
});

// Apply a plan the way the service does (without Firestore) to chain steps.
function apply(request, plan) {
  return {
    ...request,
    status: plan.status,
    donorCollections: plan.donorCollections,
    fulfillment: plan.fulfillment,
    pickup: plan.pickup ? { ...plan.pickup, readyAt: plan.pickup.readyAt || { toMillis: () => 0 } } : undefined,
    prcStock: { ...(request.prcStock || {}), reservedUnits: plan.reservedUnits },
    fulfillmentLog: [...(request.fulfillmentLog || []), plan.entry],
  };
}

describe("pickup instructions", () => {
  const stock = { status: "active", unitsRequired: 2, prcStock: { reservedUnits: 1, pickupInstructions: "Claim the reserved blood at PRC" } };
  const offers = [{ id: "o", status: "donated" }];
  const assessed = { ...stock, donorCollections: { o: { usableUnits: 1, allocatedUnits: 1, readyUnits: 0, releasedUnits: 0 } } };

  it("stock-only pickup may reuse the PRC stock notice's instructions", () => {
    expect(planAction(stock, [], { type: LogType.ready, fromStock: 1 }).pickup.instructions).toBe("Claim the reserved blood at PRC");
  });

  it("donor-collected units need instructions given for this pickup", () => {
    expect(() => planAction(assessed, offers, { type: LogType.ready, donorUnits: [{ offerId: "o", units: 1 }] })).toThrow(
      /not reused for donor blood/
    );
    expect(() =>
      planAction(assessed, offers, { type: LogType.ready, fromStock: 1, donorUnits: [{ offerId: "o", units: 1 }] })
    ).toThrow(/not reused for donor blood/);
    const plan = planAction(assessed, offers, {
      type: LogType.ready,
      donorUnits: [{ offerId: "o", units: 1 }],
      instructions: "Donor unit at the PRC lab window",
    });
    expect(plan.pickup.instructions).toBe("Donor unit at the PRC lab window");
  });
});

describe("closing labels", () => {
  it("partial only when some but not all units were released; none released is its own label", async () => {
    const { requestStateLabel } = await import("../../constants/statuses");
    const closed = (stock) => ({ status: "fulfilled", unitsRequired: 3, fulfillment: { releasedFromStock: stock, releasedFromDonors: 0 } });
    expect(requestStateLabel(closed(2))).toBe("Completed — Partially Fulfilled");
    expect(requestStateLabel(closed(0))).toBe("Closed — No Units Released");
    expect(requestStateLabel(closed(3))).toBe("Fulfilled");
    expect(requestStateLabel({ status: "fulfilled", unitsRequired: 3 })).toBe("Fulfilled"); // before Step 4
  });
});

describe("Step 4 accounting", () => {
  it("collection with 2 usable units, request needs 1: only 1 allocated, extra stays with PRC", () => {
    const offers = [{ id: "o", status: "donated" }];
    let r = { status: "matched", unitsRequired: 1 };
    r = apply(r, planAction(r, offers, { type: LogType.assessed, offerId: "o", usableUnits: 2, allocatedUnits: 1 }));
    expect(quantities(r, offers)).toMatchObject({ coverage: 1, stillNeeded: 0, outstanding: 1 });
    expect(() => planAction(r, offers, { type: LogType.allocated, offerId: "o", units: 1 })).toThrow(/more than the 1 unit requested/);
    r = apply(r, planAction(r, offers, { type: LogType.ready, donorUnits: [{ offerId: "o", units: 1 }], instructions: "PRC desk" }));
    const done = planAction(r, offers, { type: LogType.released, donorUnits: [{ offerId: "o", units: 1 }] });
    expect(done.status).toBe("fulfilled");
    r = apply(r, done);
    expect(r.donorCollections.o).toMatchObject({ usableUnits: 2, allocatedUnits: 1, releasedUnits: 1 });
    expect(verifyLedger(r)).toEqual([]);
  });

  it("2 units ready from one collection, release 1: the other stays ready for a later release", () => {
    const offers = [{ id: "o", status: "donated" }];
    let r = { status: "active", unitsRequired: 3 };
    r = apply(r, planAction(r, offers, { type: LogType.assessed, offerId: "o", usableUnits: 2, allocatedUnits: 2 }));
    r = apply(r, planAction(r, offers, { type: LogType.ready, donorUnits: [{ offerId: "o", units: 2 }], instructions: "PRC desk" }));
    r = apply(r, planAction(r, offers, { type: LogType.released, donorUnits: [{ offerId: "o", units: 1 }] }));
    expect(r.donorCollections.o).toMatchObject({ readyUnits: 1, releasedUnits: 1 });
    expect(r.status).toBe("ready_for_pickup");
    r = apply(r, planAction(r, offers, { type: LogType.released, donorUnits: [{ offerId: "o", units: 1 }] }));
    expect(() => planAction(r, offers, { type: LogType.released, donorUnits: [{ offerId: "o", units: 1 }] })).toThrow();
    const q = quantities(r, offers);
    expect(q).toMatchObject({ released: 2, remaining: 1, outstanding: 1 });
    expect(replayLog(r.fulfillmentLog).fulfillment.releasedFromDonors).toBe(2);
    expect(verifyLedger(r)).toEqual([]);
  });

  it("stock release moves units from reserved to released; outstanding counts both release kinds", () => {
    let r = { status: "active", unitsRequired: 3, prcStock: { reservedUnits: 1 } };
    r = apply(r, planAction(r, [], { type: LogType.ready, fromStock: 1, instructions: "PRC desk" }));
    r = apply(r, planAction(r, [], { type: LogType.released, fromStock: 1 }));
    expect(quantities(r, [])).toMatchObject({ S: 0, Rs: 1, remaining: 2, outstanding: 2 });
  });
});
