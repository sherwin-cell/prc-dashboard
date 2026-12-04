import { describe, expect, it } from "vitest";
import { actionGroup, actionLabel, authErrorMessage, passwordProblems, passwordStrength, sortLogs, workerSummary } from "./settingsView";

describe("change password", () => {
  it("checks the current, new and confirmed password", () => {
    expect(passwordProblems({ current: "", next: "abc", confirm: "" })).toEqual({
      current: "Enter your current password.",
      next: "Use at least 8 characters.",
    });
    expect(passwordProblems({ current: "old12345", next: "abcdefgh", confirm: "abcdefgh" }).next).toBe("Use letters and at least one number.");
    expect(passwordProblems({ current: "same1234", next: "same1234", confirm: "same1234" }).next).toMatch(/different/);
    expect(passwordProblems({ current: "old12345", next: "newpass12", confirm: "newpass13" })).toEqual({ confirm: "The passwords do not match." });
    expect(passwordProblems({ current: "old12345", next: "newpass12", confirm: "newpass12" })).toEqual({});
  });

  it("strength 0-4", () => {
    expect(passwordStrength("")).toBe(0);
    expect(passwordStrength("abcdefg1")).toBe(1);
    expect(passwordStrength("Abcdefghijk1")).toBe(3);
    expect(passwordStrength("Abcdefghijk1!")).toBe(4);
  });

  it("Firebase errors in plain words", () => {
    expect(authErrorMessage({ code: "auth/invalid-credential" })).toBe("The current password is wrong.");
    expect(authErrorMessage({ code: "auth/requires-recent-login" })).toMatch(/sign in again/);
    expect(authErrorMessage({ message: "boom" })).toBe("boom");
  });
});

describe("system status", () => {
  it("summarises the notification worker from /health", () => {
    expect(workerSummary({ notificationWorker: "disabled" })).toMatchObject({ state: "disabled" });
    expect(workerSummary(null)).toMatchObject({ state: "disabled" });
    const ok = workerSummary({ notificationWorker: { listeners: { a: true, b: true }, pendingChanges: 1, pendingPushes: 2, lastHeartbeat: "2026-12-05T01:00:00+00:00" } });
    expect(ok).toMatchObject({ state: "running", label: "Running · 2 listeners", pending: 3 });
    expect(ok.lastHeartbeat.toISOString()).toBe("2026-12-05T01:00:00.000Z");
    expect(workerSummary({ notificationWorker: { listeners: { a: true, b: false } } })).toMatchObject({ state: "degraded", label: "1 of 2 listeners stopped" });
  });
});

describe("activity log", () => {
  it("labels and groups actions", () => {
    expect(actionLabel("UPDATE_DONATION_INTERVAL")).toBe("Update donation interval");
    expect(actionLabel("PUBLISH_ANNOUNCEMENT")).toBe("Publish announcement");
    expect(actionLabel("")).toBe("Admin action");
    expect(actionGroup("DELETE_ANNOUNCEMENT")).toBe("removal");
    expect(actionGroup("APPROVE_DONOR")).toBe("approval");
    expect(actionGroup("UPDATE_DONATION_INTERVAL")).toBe("change");
  });

  it("newest first, pending on top", () => {
    const at = (ms) => ({ toMillis: () => ms });
    const logs = [{ id: "a", timestamp: at(1) }, { id: "b", timestamp: null }, { id: "c", timestamp: at(5) }];
    expect(sortLogs(logs).map((l) => l.id)).toEqual(["b", "c", "a"]);
  });
});
