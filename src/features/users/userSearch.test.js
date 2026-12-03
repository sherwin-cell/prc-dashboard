import { describe, expect, it } from "vitest";
import { memberIdLabel, userMatchesSearch } from "./userSearch";

const juan = {
  uid: "abc123",
  fullName: "Juan Dela Cruz",
  email: "juan@example.test",
  phoneNumber: "09171234567",
  memberId: "BC-2026-000042",
};

describe("userMatchesSearch", () => {
  it("finds a user by Member ID, full or partial, any case", () => {
    expect(userMatchesSearch(juan, "BC-2026-000042")).toBe(true);
    expect(userMatchesSearch(juan, "bc-2026-000042")).toBe(true);
    expect(userMatchesSearch(juan, "000042")).toBe(true);
    expect(userMatchesSearch(juan, "BC-2025-000042")).toBe(false);
  });

  it("keeps the existing name, email, phone and UID search", () => {
    for (const term of ["dela cruz", "JUAN@", "0917", "abc123"]) {
      expect(userMatchesSearch(juan, term)).toBe(true);
    }
    expect(userMatchesSearch(juan, "maria")).toBe(false);
    expect(userMatchesSearch(juan, "  ")).toBe(true);
  });

  it("handles users without a Member ID", () => {
    const old = { ...juan, memberId: undefined };
    expect(userMatchesSearch(old, "BC-")).toBe(false);
    expect(userMatchesSearch(old, "juan")).toBe(true);
  });
});

describe("memberIdLabel", () => {
  it("shows the ID or that it is not assigned yet", () => {
    expect(memberIdLabel(juan)).toBe("BC-2026-000042");
    expect(memberIdLabel({})).toBe("Not assigned yet");
    expect(memberIdLabel({ memberId: " " })).toBe("Not assigned yet");
  });
});
