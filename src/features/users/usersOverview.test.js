import { describe, expect, it } from "vitest";
import { buildUserRows, countUsers, filterUserRows, initialsOf, verificationOf, verificationSteps } from "./usersOverview";

// User Management (Official Workflow §6.2 #8): PRC sees accounts, their
// automatic verification status and related records; it approves nothing.

const verified = { uid: "u1", fullName: "Juan Dela Cruz", memberId: "BC-2026-000012", faceVerified: true, faceVerification: { result: "verified" } };
const failed = { uid: "u2", fullName: "Ana Reyes", faceVerification: { result: "failed" } };
const fresh = { uid: "u3", name: "Mark Lim", email: "mark@example.com" };

describe("verification", () => {
  it("three states, all decided by the system", () => {
    expect(verificationOf(verified).state).toBe("verified");
    expect(verificationOf(failed)).toMatchObject({ state: "face_failed", label: "Face check failed" });
    expect(verificationOf(fresh)).toMatchObject({ state: "not_verified", label: "Not verified" });
    // A legacy PRC rejection is just "not verified" now.
    expect(verificationOf({ faceVerification: { result: "rejected_by_admin" } }).state).toBe("not_verified");
  });

  it("steps: ID check, face check, verified", () => {
    const steps = (user, id) => verificationSteps(user, id).map((s) => s.status);
    const idOk = { submitted: true, data: { identityCheck: { passed: true, result: "match" } } };
    expect(steps(verified, idOk)).toEqual(["done", "done", "done"]);
    expect(steps(failed, idOk)).toEqual(["done", "failed", "waiting"]);
    expect(steps(fresh, { submitted: false })).toEqual(["waiting", "waiting", "waiting"]);
    const idBad = { submitted: true, data: { identityCheck: { passed: false, result: "name_mismatch" } } };
    const s = verificationSteps(fresh, idBad);
    expect(s[0]).toMatchObject({ status: "failed", detail: "Name does not match profile" });
  });
});

describe("rows", () => {
  const donors = [
    { id: "u1", applicationStatus: "approved", isDonor: true, confirmedBloodType: "O+" },
    { id: "u3", applicationStatus: "pending" },
  ];
  const requests = [
    { id: "r1", requesterId: "u1" },
    { id: "r2", userId: "u1" },
    { id: "r3", requesterId: "u2" },
  ];
  const rows = buildUserRows([verified, failed, fresh, { uid: "a", role: "admin" }], donors, requests);

  it("leaves admins out and joins requests and donor records", () => {
    expect(rows.map((r) => r.uid)).toEqual(["u1", "u2", "u3"]);
    expect(rows[0]).toMatchObject({ requestCount: 2, donorLabel: "Active donor", bloodType: "O+" });
    expect(rows[1]).toMatchObject({ requestCount: 1, donorLabel: null });
    expect(rows[2]).toMatchObject({ requestCount: 0, donorLabel: "Donor application under review" });
  });

  it("counts and filters by card, role and search", () => {
    expect(countUsers(rows)).toEqual({ all: 3, verified: 1, not_verified: 1, face_failed: 1 });
    const ids = (f) => filterUserRows(rows, f).map((r) => r.uid);
    expect(ids({ state: "verified" })).toEqual(["u1"]);
    expect(ids({ role: "requesters" })).toEqual(["u1", "u2"]);
    expect(ids({ role: "donors" })).toEqual(["u1", "u3"]);
    expect(ids({ term: "bc-2026-000012" })).toEqual(["u1"]);
    expect(ids({ term: "mark@" })).toEqual(["u3"]);
  });

  it("initials", () => {
    expect(initialsOf({ fullName: "Juan Dela Cruz" })).toBe("JC");
    expect(initialsOf({ email: "mark@example.com" })).toBe("M");
    expect(initialsOf({})).toBe("?");
  });
});
