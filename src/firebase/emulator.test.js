import { describe, expect, it } from "vitest";

import { DEFAULT_DEMO_PROJECT, emulatorSettings, parseLocalHost } from "./emulator";

const DEV = { MODE: "emulator", DEV: true, PROD: false };

describe("emulator mode is opt-in and never reaches production", () => {
  it("is off in normal development and production", () => {
    expect(emulatorSettings({ MODE: "development", DEV: true, PROD: false })).toBeNull();
    expect(emulatorSettings({ MODE: "production", DEV: false, PROD: true })).toBeNull();
  });

  it("uses a demo project and local hosts by default", () => {
    const settings = emulatorSettings(DEV);
    expect(settings.projectId).toBe(DEFAULT_DEMO_PROJECT);
    expect(settings.auth).toEqual({ host: "127.0.0.1", port: 9099 });
    expect(settings.firestore).toEqual({ host: "127.0.0.1", port: 8080 });
  });

  it("ignores the real Firebase config from .env", () => {
    const settings = emulatorSettings({
      ...DEV,
      VITE_FIREBASE_PROJECT_ID: "blood-connect-12ac2",
      VITE_FIREBASE_API_KEY: "real-key",
    });
    expect(settings.firebaseConfig.projectId).toBe(DEFAULT_DEMO_PROJECT);
    expect(JSON.stringify(settings.firebaseConfig)).not.toContain("blood-connect-12ac2");
    expect(JSON.stringify(settings.firebaseConfig)).not.toContain("real-key");
  });

  it("refuses a production build", () => {
    expect(() => emulatorSettings({ MODE: "emulator", DEV: false, PROD: true })).toThrow(/refused/);
  });

  it("refuses a project that is not demo-*", () => {
    expect(() => emulatorSettings({ ...DEV, VITE_EMULATOR_PROJECT_ID: "blood-connect-12ac2" })).toThrow(
      /must start with "demo-"/
    );
  });

  it("refuses emulator hosts that are not on this computer", () => {
    expect(() => emulatorSettings({ ...DEV, VITE_EMULATOR_FIRESTORE_HOST: "firestore.googleapis.com:443" })).toThrow(
      /on this computer/
    );
    expect(() => emulatorSettings({ ...DEV, VITE_EMULATOR_AUTH_HOST: "10.0.0.5:9099" })).toThrow(/on this computer/);
    expect(() => parseLocalHost("not a host", "", "X")).toThrow(/must look like/);
  });

  it("accepts localhost and IPv6 loopback", () => {
    expect(parseLocalHost("localhost:9199", "", "X")).toEqual({ host: "localhost", port: 9199 });
    expect(parseLocalHost("[::1]:8080", "", "X")).toEqual({ host: "::1", port: 8080 });
  });
});
