import { describe, expect, it } from "vitest";
import { donorNextStepOf, donorStageOf, donorTabOf } from "./donorJourney";

const approved = { applicationStatus: "approved" };

describe("donor journey (Official Workflow §3)", () => {
  it("puts each donor in one tab", () => {
    expect(donorTabOf({ applicationStatus: "pending" })).toBe("review");
    expect(donorTabOf({ applicationStatus: "cancellation_requested" })).toBe("cancellation");
    expect(donorTabOf(approved)).toBe("appointment");
    expect(donorTabOf({ ...approved, appointment: { status: "completed", type: "walk_in" } })).toBe("screening");
    expect(donorTabOf({ ...approved, screeningStatus: "completed" })).toBe("screening");
    expect(donorTabOf({ ...approved, isDonor: true, donorActivationStatus: "active" })).toBe("active");
    expect(donorTabOf({ ...approved, donorActivationStatus: "withdrawn" })).toBe("closed");
    expect(donorTabOf({ applicationStatus: "rejected" })).toBe("closed");
    expect(donorTabOf({ ...approved, archived: true })).toBe("archived");
  });

  it("progress bar follows the stages and shows where it stopped", () => {
    expect(donorStageOf({ applicationStatus: "pending" })).toMatchObject({ current: 1 });
    expect(donorStageOf({ ...approved, appointment: { status: "requested" } })).toMatchObject({ current: 2, flag: "Booking to confirm" });
    expect(donorStageOf({ ...approved, isDonor: true })).toMatchObject({ current: 4, done: true });
    expect(donorStageOf({ applicationStatus: "rejected" })).toMatchObject({ current: 1, ending: "Rejected" });
    expect(donorStageOf({ ...approved, donorActivationStatus: "withdrawn" })).toMatchObject({ ending: "Stopped donating" });
  });

  it("names one next step for PRC", () => {
    expect(donorNextStepOf({ applicationStatus: "pending" }).text).toMatch(/approve or reject/);
    expect(donorNextStepOf({ ...approved, appointment: { status: "requested", date: "2026-12-08", time: "9:00 AM - 10:00 AM" } }).text).toMatch(/Confirm or decline the booking/);
    expect(donorNextStepOf(approved).text).toMatch(/book an appointment or walk in/);
    expect(donorNextStepOf({ ...approved, appointment: { status: "completed" } }).text).toBe("Record the visit: blood type, screening and donation");
    expect(donorNextStepOf({ ...approved, screeningStatus: "completed" }).text).toBe("Record the blood collection");
    expect(donorNextStepOf({ ...approved, screeningStatus: "completed", collectionStatus: "completed" }).text).toBe("Activate the donor");
    expect(donorNextStepOf({ ...approved, isDonor: true, withdrawalRequest: { status: "pending" } }).text).toMatch(/stop donating/);
  });
});

describe("sidebar counts (work waiting for PRC)", async () => {
  const { donorSectionCounts } = await import("./donorJourney");
  it("counts each page's waiting items", () => {
    const donors = [
      { applicationStatus: "pending" },
      { applicationStatus: "cancellation_requested" },
      { applicationStatus: "approved", appointment: { status: "requested", date: "2026-12-08" } },
      { applicationStatus: "approved", appointment: { status: "requested", date: "2026-11-01" } }, // past: not counted
      { applicationStatus: "approved", appointment: { status: "completed" } }, // screening to record
      { applicationStatus: "approved", screeningStatus: "deferred" }, // not actionable
      { applicationStatus: "approved", isDonor: true, withdrawalRequest: { status: "pending" } },
      { applicationStatus: "approved", isDonor: true },
    ];
    expect(donorSectionCounts(donors, "2026-12-02")).toEqual({ applications: 2, appointments: 1, screening: 1, active: 1, total: 5 });
  });
});
