import { describe, expect, it } from "vitest";

import { outstandingUnitsOf, reservedUnitsOf, unitsNeededOf } from "../../constants/statuses";
import { matchesSearch, queueTabOf, requestKpis } from "./requestQueue";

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
    expect(queueTabOf({ status: "active", prcStock: { reservedUnits: 1 } })).toBe("prcStock");
    expect(queueTabOf({ status: "fulfilled" })).toBe("fulfilled");
    expect(queueTabOf({ status: "fulfilled", archived: true })).toBe("closed");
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
