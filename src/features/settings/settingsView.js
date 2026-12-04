// Settings page helpers: password checks, Firebase Auth error wording and
// audit-log labels. Display only; nothing here writes to Firestore.

export const PASSWORD_MIN = 8;

/** Problems with a new password, in the order the admin should fix them. */
export function passwordProblems({ current = "", next = "", confirm = "" }) {
  const problems = {};
  if (!current) problems.current = "Enter your current password.";
  if (next.length < PASSWORD_MIN) problems.next = `Use at least ${PASSWORD_MIN} characters.`;
  else if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) problems.next = "Use letters and at least one number.";
  else if (next === current) problems.next = "Choose a password different from the current one.";
  if (!problems.next && confirm !== next) problems.confirm = "The passwords do not match.";
  return problems;
}

/** 0–4 for the strength bar: length, mixed case, number, symbol. */
export function passwordStrength(pw = "") {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= PASSWORD_MIN) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score += 1;
  return Math.min(4, score);
}

export const STRENGTH_LABELS = ["", "Weak", "Fair", "Good", "Strong"];

/** Firebase Auth error code → a sentence an admin can act on. */
export function authErrorMessage(error) {
  switch (error?.code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
      return "The current password is wrong.";
    case "auth/weak-password":
      return "That password is too weak. Use a longer one with letters and numbers.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    case "auth/requires-recent-login":
      return "For your security, sign out, sign in again, then change the password.";
    case "auth/network-request-failed":
      return "No connection. Check the internet and try again.";
    default:
      return error?.message || "Could not change the password.";
  }
}

const SPECIAL = { BR: "blood request", FCM: "FCM", PRC: "PRC", ID: "ID" };

/** "UPDATE_DONATION_INTERVAL" → "Update donation interval". */
export function actionLabel(action) {
  const words = String(action || "")
    .trim()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => SPECIAL[w.toUpperCase()] ?? w.toLowerCase());
  if (!words.length) return "Admin action";
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Groups for the activity filter, by the action's first word. */
export function actionGroup(action) {
  const a = String(action || "").toUpperCase();
  if (/DELETE|REMOVE|REJECT|CANCEL|DISABLE|ARCHIVE/.test(a)) return "removal";
  if (/APPROVE|VERIFY|CONFIRM|PUBLISH|RESTORE|ENABLE/.test(a)) return "approval";
  return "change";
}

/**
 * The notification worker part of GET /health (blood_connect_backend main.py):
 * "disabled", or { listeners: {name: bool}, pendingChanges, pendingPushes, lastHeartbeat }.
 */
export function workerSummary(health) {
  const w = health?.notificationWorker;
  if (!w || w === "disabled" || typeof w !== "object") return { state: "disabled", label: "Turned off", listeners: [] };
  const listeners = Object.entries(w.listeners || {}).map(([name, active]) => ({ name, active: Boolean(active) }));
  const down = listeners.filter((l) => !l.active).length;
  const pending = Number(w.pendingChanges || 0) + Number(w.pendingPushes || 0);
  return {
    state: down ? "degraded" : "running",
    label: down ? `${down} of ${listeners.length} listeners stopped` : `Running · ${listeners.length} listeners`,
    listeners,
    pending,
    lastHeartbeat: w.lastHeartbeat ? new Date(w.lastHeartbeat) : null,
  };
}

/** Newest first; entries still waiting for the server time go on top. */
export function sortLogs(logs) {
  const ms = (l) => (typeof l.timestamp?.toMillis === "function" ? l.timestamp.toMillis() : Number.POSITIVE_INFINITY);
  return [...(logs || [])].sort((a, b) => ms(b) - ms(a));
}
