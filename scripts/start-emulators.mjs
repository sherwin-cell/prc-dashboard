#!/usr/bin/env node
// Starts the LOCAL Auth + Firestore emulators for the admin portal
// (`npm run emulators`), enforcing the mobile app's real security rules.
//
// The Firebase CLI only loads rules from inside this project, so the current
// ../blood_connect/firestore.rules is copied to .emulator/ (git-ignored) on
// every start. The project is demo-*, so nothing can reach real Firebase.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rules = resolve(root, "..", "blood_connect", "firestore.rules");
const PROJECT = "demo-blood-connect";

if (!existsSync(rules)) {
  console.error(`Could not find ${rules}. The blood_connect repo must sit next to this one.`);
  process.exit(1);
}
mkdirSync(join(root, ".emulator"), { recursive: true });
copyFileSync(rules, join(root, ".emulator", "firestore.rules"));
console.log(`Using security rules from ${rules}`);

const child = spawn(
  "firebase",
  ["emulators:start", "--only", "auth,firestore", "--project", PROJECT, "--config", "firebase.emulator.json"],
  { cwd: root, stdio: "inherit", shell: process.platform === "win32" }
);
child.on("exit", (code) => process.exit(code ?? 1));
