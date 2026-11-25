// Local Firebase emulator mode, for safe testing and screenshots.
//
// Opt-in only: it is on when Vite runs in the "emulator" mode
// (`npm run dev:emulator`). It never uses the real Firebase config from .env:
// the app gets a demo-* project, which the Firebase SDK and emulators treat as
// offline-only, so nothing can reach the production project. It refuses to
// start in a production build, with a non-demo project, or with emulator
// hosts that are not on this computer.

export const EMULATOR_MODE = "emulator";
export const DEFAULT_DEMO_PROJECT = "demo-blood-connect";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const fail = (message) => {
  throw new Error(`Emulator mode refused: ${message}`);
};

/** "host:port" -> { host, port }, only for hosts on this computer. */
export function parseLocalHost(value, fallback, label) {
  const text = String(value || fallback).trim();
  const match = text.match(/^(\[[^\]]+\]|[^:]+):(\d{1,5})$/);
  if (!match) fail(`${label} must look like 127.0.0.1:8080 (got "${text}").`);
  const [, host, port] = match;
  if (!LOCAL_HOSTS.has(host.toLowerCase())) {
    fail(`${label} must be on this computer (127.0.0.1 or localhost), not "${host}".`);
  }
  return { host: host.replace(/^\[|\]$/g, ""), port: Number(port) };
}

/**
 * The emulator settings for this Vite environment, or null when emulator mode
 * is off. Throws instead of returning anything unsafe.
 */
export function emulatorSettings(env) {
  if (env.MODE !== EMULATOR_MODE) return null;
  if (env.PROD || !env.DEV) fail("it only runs with `npm run dev:emulator`, never in a production build.");

  const projectId = String(env.VITE_EMULATOR_PROJECT_ID || DEFAULT_DEMO_PROJECT).trim();
  if (!/^demo-[a-z0-9-]+$/.test(projectId)) {
    fail(`the project ID must start with "demo-" (got "${projectId}").`);
  }

  const auth = parseLocalHost(env.VITE_EMULATOR_AUTH_HOST, "127.0.0.1:9099", "VITE_EMULATOR_AUTH_HOST");
  const firestore = parseLocalHost(
    env.VITE_EMULATOR_FIRESTORE_HOST,
    "127.0.0.1:8080",
    "VITE_EMULATOR_FIRESTORE_HOST"
  );

  return {
    projectId,
    auth,
    firestore,
    // Placeholder web config: none of the real .env values are used.
    firebaseConfig: {
      apiKey: "demo-api-key",
      authDomain: `${projectId}.firebaseapp.com`,
      projectId,
      storageBucket: `${projectId}.appspot.com`,
      messagingSenderId: "000000000000",
      appId: "1:000000000000:web:emulator",
    },
  };
}

/** Settings for the running app (null outside emulator mode). */
export const EMULATOR = emulatorSettings(import.meta.env);
export const isEmulatorMode = () => EMULATOR !== null;
