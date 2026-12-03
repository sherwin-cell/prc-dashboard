import { describe, expect, it } from "vitest";

import { outstandingUnitsOf, reservedUnitsOf, unitsNeededOf } from "../../constants/statuses";
import { matchesSearch, needsOverdueReview, nextStepOf, queueTabOf, requestKpis, requestNumberOf, workflowStageOf } from "./requestQueue";
import { groupTimeline, requestTimeline } from "./requestTimeline";

describe("units after PRC stock (BR-05 / PB-12)", () => {
  it("outstanding = needed - reserved, never below zero", () => {
    expect(outstandingUnitsOf({ unitsRequired: 3, prcStock: { reservedUnits: 2 } })).toBe(1);
    expect(outstandingUnitsOf({ unitsRequired: 3 })).toBe(3);
    expect(outstandingUnitsOf({ unitsRequired: 2, prcStock: { reservedUnits: 5 } })).toBe(0);
  });

  it("reads units safely", () => {
    expect(unitsNeededOf({})).toBe(1);
    expect(unitsNeededOf({ unitsRequired: "4" })).toBe(4);
    expect(reservedUnitsOf({ prcStock: { reservedUnits: "x" } })).toBe(0);
    expect(reservedUnitsOf({ prcStock: { reservedUnits: -2 } })).toBe(0);
  });
});

describe("Blood Requests queue", () => {
  it("puts each request in one tab", () => {
    expect(queueTabOf({ status: "pending" })).toBe("pending");
    expect(queueTabOf({ status: "active" })).toBe("approved");
    // PRC stock is not a workflow status: the request stays Approved.
    expect(queueTabOf({ status: "active", prcStock: { reservedUnits: 1 } })).toBe("approved");
    expect(queueTabOf({ status: "fulfilled" })).toBe("fulfilled");
    expect(queueTabOf({ status: "fulfilled", archived: true })).toBe("archived");
    expect(queueTabOf({ status: "rejected" })).toBe("closed");
    expect(queueTabOf({ status: "cancelled" })).toBe("closed");
  });

  it("finds a request by its anonymised donor code", () => {
    const request = { id: "abc123", patientName: "Juan", matchedDonorCodes: ["DNR-0023"] };
    expect(matchesSearch(request, "dnr-0023")).toBe(true);
    expect(matchesSearch(request, "DNR-9999")).toBe(false);
  });

  it("counts KPIs without throwing on mixed data", () => {
    const kpis = requestKpis([
      { status: "pending" },
      { status: "matched" },
      { status: "active", prcStock: { reservedUnits: 1 } },
    ]);
    expect(kpis).toBeTypeOf("object");
    expect(kpis.matched).toBe(1);
    expect(kpis.prcStock).toBe(1);
  });
});

describe("request number (BR-YYYY-NNNNNN)", () => {
  it("shows the stored number, else the short id", () => {
    expect(requestNumberOf({ id: "9zkabc12", requestNumber: "BR-2026-000123" })).toBe("BR-2026-000123");
    expect(requestNumberOf({ id: "9zkabc12" })).toBe("#9ZKABC");
    expect(requestNumberOf({ id: "9zkabc12", requestNumber: "BC-2026-000001" })).toBe("#9ZKABC");
  });

  it("PRC can search by the number the requester reads out", () => {
    expect(matchesSearch({ id: "x", requestNumber: "BR-2026-000123" }, "br-2026-000123")).toBe(true);
    expect(matchesSearch({ id: "x", requestNumber: "BR-2026-000123" }, "000123")).toBe(true);
    expect(matchesSearch({ id: "x", requestNumber: "BR-2026-000123" }, "000999")).toBe(false);
  });
});

describe("needsOverdueReview (no automatic expiry, Official Workflow 2.3)", () => {
  const now = new Date("2026-12-02T04:00:00Z"); // Dec 2, 12:00 PH time
  const req = (extra) => ({ status: "approved", neededByDate: new Date("2026-12-01T04:00:00Z"), ...extra });

  it("flags an open request past its needed-by date, committed blood or not", () => {
    expect(needsOverdueReview(req(), now)).toBe(true);
    expect(needsOverdueReview(req({ status: "ready_for_pickup" }), now)).toBe(true);
  });

  it("does not flag on the needed-by day itself, or old requests that are not yet due", () => {
    expect(needsOverdueReview(req({ neededByDate: new Date("2026-12-02T01:00:00Z") }), now)).toBe(false);
    expect(needsOverdueReview(req({ neededByDate: new Date("2026-12-09T04:00:00Z"), createdAt: new Date("2026-11-01T00:00:00Z") }), now)).toBe(false);
  });

  it("does not flag closed or undated requests", () => {
    for (const status of ["fulfilled", "cancelled", "expired", "rejected"]) {
      expect(needsOverdueReview(req({ status }), now)).toBe(false);
    }
    expect(needsOverdueReview(req({ neededByDate: null }), now)).toBe(false);
  });
});

describe("workflowStageOf (request page progress bar)", () => {
  it("follows Submitted, PRC review, Blood availability, Ready for pickup, Fulfilled", () => {
    expect(workflowStageOf({ status: "pending" })).toMatchObject({ current: 1, ending: null });
    expect(workflowStageOf({ status: "active" })).toMatchObject({ current: 2, ending: null });
    expect(workflowStageOf({ status: "ready_for_pickup" })).toMatchObject({ current: 3 });
    expect(workflowStageOf({ status: "fulfilled" })).toMatchObject({ current: 4, done: true });
  });

  it("shows where a request stopped", () => {
    expect(workflowStageOf({ status: "rejected" })).toMatchObject({ current: 1, ending: "Rejected" });
    expect(workflowStageOf({ status: "cancelled", reviewedAt: new Date() })).toMatchObject({ current: 2, ending: "Cancelled" });
    expect(workflowStageOf({ status: "cancelled", reviewedAt: new Date(), fulfillmentLog: [{ type: "ready" }] })).toMatchObject({ current: 3 });
    expect(workflowStageOf({ status: "expired", reviewedAt: new Date() })).toMatchObject({ ending: "Expired (legacy)" });
  });

  it("keeps the stage it was at while a cancellation is reviewed", () => {
    const req = { status: "cancellation_requested", cancellationRequest: { status: "pending", previousStatus: "ready_for_pickup" } };
    expect(workflowStageOf(req)).toMatchObject({ current: 3, cancellation: true });
  });
});

describe("nextStepOf (what PRC does next)", () => {
  const now = new Date("2026-12-02T04:00:00Z");
  it("names one next step per workflow status", () => {
    expect(nextStepOf({ status: "pending" }, now).text).toMatch(/approve or reject/);
    expect(nextStepOf({ status: "cancellation_requested", cancellationRequest: { status: "pending" } }, now).text).toMatch(/cancellation/);
    expect(nextStepOf({ status: "active" }, now).text).toMatch(/donor offers or reserve PRC stock/);
    expect(nextStepOf({ status: "active", prcStock: { reservedUnits: 1 } }, now).text).toMatch(/reserved PRC stock/);
    expect(nextStepOf({ status: "fulfilled" }, now).tone).toBe("gray");
    expect(nextStepOf({ status: "rejected" }, now).text).toMatch(/Rejected/);
  });

  it("gives the pickup deadline, and flags it once it passed", () => {
    const readyAt = new Date("2026-12-02T00:00:00Z"); // 8:00 AM PH
    const ready = { status: "ready_for_pickup", pickup: { readyAt, windowHours: 12 } };
    expect(nextStepOf(ready, now).text).toMatch(/by Dec 2, 8:00/);
    expect(nextStepOf(ready, new Date("2026-12-02T13:00:00Z")).tone).toBe("rose");
  });

  it("flags an approved request past its needed-by date", () => {
    expect(nextStepOf({ status: "active", neededByDate: new Date("2026-11-30T04:00:00Z") }, now).text).toMatch(/Past the needed-by date/);
  });
});

describe("request timeline grouped by workflow stage", () => {
  it("groups events in workflow order and marks legacy ones", () => {
    const events = requestTimeline({
      requesterId: "u1",
      createdAt: new Date("2026-12-01T00:00:00Z"),
      reviewedAt: new Date("2026-12-01T01:00:00Z"),
      matchedAt: new Date("2026-12-01T02:00:00Z"),
      expiredAt: new Date("2026-12-01T03:00:00Z"),
      cancelledAt: new Date("2026-12-01T04:00:00Z"),
      cancelledBy: "u1",
      fulfillmentLog: [{ id: "f1", type: "allocated", at: new Date("2026-12-01T01:30:00Z") }],
    });
    const groups = groupTimeline(events);
    expect(groups.map((g) => g.id)).toEqual(["submitted", "review", "availability", "cancellation", "closed"]);
    expect(events.find((e) => e.key === "matched").legacy).toBe(true);
    expect(events.find((e) => e.key === "expired").legacy).toBe(true);
    expect(events.find((e) => e.key === "cancelled").legacy).toBe(true); // requester cancelled without PRC
    expect(events.find((e) => e.key === "ful-f1").title).toBe("Donated blood assigned to this request");
  });
});

describe("donor matching authorization (Official Workflow 2.2 B)", async () => {
  const { acceptingOffersFor, donorUnitsWanted, donorFacingUnits, matchingAuthorized, matchingDecisionPending } = await import(
    "../../services/firestore/fulfillment"
  );
  const q = { outstanding: 3, coverage: 1, stillNeeded: 2 };
  const notYet = { donorMatching: { status: "not_authorized" } };
  const authorized = (units) => ({ donorMatching: { status: "authorized", units } });

  it("keeps donors out until PRC authorizes matching", () => {
    expect(matchingAuthorized(notYet)).toBe(false);
    expect(matchingDecisionPending(notYet)).toBe(true);
    expect(donorUnitsWanted(notYet, q)).toBe(0);
    expect(acceptingOffersFor("active", q, notYet)).toBe(false);
  });

  it("asks donors for at most the authorized units", () => {
    expect(donorFacingUnits(authorized(2), q)).toBe(2);
    expect(donorUnitsWanted(authorized(2), q)).toBe(1);
    expect(donorUnitsWanted(authorized(1), q)).toBe(0);
    expect(acceptingOffersFor("active", q, authorized(5))).toBe(true);
    expect(donorFacingUnits(authorized(5), q)).toBe(3); // never more than outstanding
  });

  it("leaves requests approved before authorization existed open as they were", () => {
    expect(matchingAuthorized({})).toBe(true);
    expect(matchingDecisionPending({})).toBe(false);
    expect(acceptingOffersFor("active", q, {})).toBe(true);
    expect(acceptingOffersFor("active", q)).toBe(true); // shared table: quantities only
  });

  it("asks PRC to decide while units are outstanding", () => {
    const req = { status: "active", unitsRequired: 2, ...notYet };
    expect(nextStepOf(req).text).toMatch(/authorize donor matching/);
    expect(nextStepOf({ ...req, ...authorized(2) }).text).toMatch(/Waiting for blood/);
  });
});

describe("remaining units on a partial ready (same as the app's Request Progress)", async () => {
  const { remainingUnitsOf, remainingUnitsText } = await import("./requestQueue");
  const readyAt = new Date("2026-12-02T01:00:00Z");
  const now = new Date("2026-12-02T02:00:00Z");

  it("1 of 2 ready, donor matching authorized: 1 still to come from a donor", () => {
    const req = {
      status: "ready_for_pickup",
      unitsRequired: 2,
      prcStock: { reservedUnits: 1 },
      donorMatching: { status: "authorized", units: 1 },
      pickup: { fromStock: 1, readyAt, windowHours: 12 },
    };
    const rest = remainingUnitsOf(req);
    expect(rest).toMatchObject({ units: 1, readyNow: 1, source: "waitingForDonor" });
    expect(remainingUnitsText(rest)).toMatch(/will come from a donor/);
    expect(nextStepOf(req, now).text).toMatch(/\(1 unit still to come\)$/);
  });

  it("after the first release with a confirmed donor", () => {
    const rest = remainingUnitsOf({
      status: "active",
      unitsRequired: 2,
      fulfillment: { releasedFromStock: 1, releasedFromDonors: 0 },
      matchedDonors: [{ code: "DNR-0001" }],
    });
    expect(rest).toMatchObject({ units: 1, released: 1, source: "donorConfirmed" });
  });

  it("nothing to show when all units are ready, nothing is ready yet, or the request is closed", () => {
    expect(remainingUnitsOf({ status: "ready_for_pickup", unitsRequired: 2, prcStock: { reservedUnits: 2 }, pickup: { fromStock: 2, readyAt } }).units).toBe(0);
    expect(remainingUnitsOf({ status: "active", unitsRequired: 2 }).units).toBe(0);
    expect(remainingUnitsOf({ status: "fulfilled", unitsRequired: 2, fulfillment: { releasedFromStock: 1 } }).units).toBe(0);
  });
});

describe("urgency uses the workflow's words (Urgent / Normal, never Critical)", async () => {
  const { urgencyOf, isDueNow, matchesUrgencyFilter, URGENCY } = await import("./requestQueue");
  const now = new Date("2026-12-02T04:00:00Z");

  it("reads the requester's urgency level", () => {
    expect(urgencyOf({ urgency: "Urgent" }).label).toBe("Urgent");
    expect(urgencyOf({ urgency: "Normal" }).label).toBe("Normal");
    expect(urgencyOf({}).label).toBe("Normal");
    expect(Object.values(URGENCY).map((u) => u.label)).not.toContain("Critical");
  });

  it("needed today or overdue is a separate date filter", () => {
    const today = { urgency: "Normal", neededByDate: new Date("2026-12-02T01:00:00Z") };
    const later = { urgency: "Urgent", neededByDate: new Date("2026-12-09T01:00:00Z") };
    expect(isDueNow(today, now)).toBe(true);
    expect(isDueNow(later, now)).toBe(false);
    expect(matchesUrgencyFilter(later, "urgent", now)).toBe(true);
    expect(matchesUrgencyFilter(today, "due", now)).toBe(true);
    expect(matchesUrgencyFilter(later, "due", now)).toBe(false);
  });
});

describe("full names: First Middle Last", async () => {
  const { personNameOf, userNameOf } = await import("./requestQueue");
  it("joins the split fields in order, skipping a missing middle name", () => {
    const request = { patientFirstName: "Juan", patientMiddleName: "Santos", patientLastName: "Dela Cruz", patientName: "old" };
    expect(personNameOf(request, "patient")).toBe("Juan Santos Dela Cruz");
    expect(personNameOf({ patientFirstName: "Ana", patientLastName: "Reyes" }, "patient")).toBe("Ana Reyes");
    expect(personNameOf({}, "patient", "Maria Lopez")).toBe("Maria Lopez");
  });
  it("requester profile includes the middle name", () => {
    expect(userNameOf({ firstName: "Pedro", middleName: "Garcia", lastName: "Cruz", fullName: "Cruz, Pedro" })).toBe("Pedro Garcia Cruz");
    expect(userNameOf({ fullName: "Pedro Cruz" })).toBe("Pedro Cruz");
  });
});
