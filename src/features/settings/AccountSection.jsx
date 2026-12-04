// Account & security: who is signed in, change password, sign out.
// Uses Firebase Auth only (no Firestore writes besides the audit entry).
import { useState } from "react";
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from "firebase/auth";
import { LuCircleAlert, LuCircleCheck, LuEye, LuEyeOff, LuKeyRound, LuLogOut, LuShieldCheck, LuUserRound } from "react-icons/lu";

import { useAuth } from "../../context/useAuth";
import { logAdminAction } from "../../services/auditService";
import { STRENGTH_LABELS, authErrorMessage, passwordProblems, passwordStrength } from "./settingsView";

const when = (value) => (value ? new Date(value).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }) : "—");

const STRENGTH_COLORS = ["bg-gray-200", "bg-rose-500", "bg-amber-500", "bg-lime-500", "bg-emerald-600"];

function PasswordInput({ id, label, value, onChange, error, autoComplete }) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-gray-800">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          className={`w-full rounded-lg border px-3 py-2 pr-10 text-sm focus:outline-hidden focus:ring-2 focus:ring-[#D32F2F]/30 ${error ? "border-rose-400" : "border-gray-300 focus:border-[#D32F2F]"}`}
        />
        <button type="button" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide password" : "Show password"} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700">
          {shown ? <LuEyeOff size={16} /> : <LuEye size={16} />}
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-rose-700">{error}</p>}
    </div>
  );
}

function ChangePassword() {
  const { currentUser } = useAuth();
  const [values, setValues] = useState({ current: "", next: "", confirm: "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }
  const set = (key) => (v) => setValues((s) => ({ ...s, [key]: v }));
  const strength = passwordStrength(values.next);
  const passwordSignIn = currentUser?.providerData?.some((p) => p.providerId === "password");

  if (!passwordSignIn) {
    return <p className="text-sm text-gray-500">This account does not sign in with a password, so there is no password to change here.</p>;
  }

  const submit = async (e) => {
    e.preventDefault();
    setResult(null);
    const problems = passwordProblems(values);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setSaving(true);
    try {
      await reauthenticateWithCredential(currentUser, EmailAuthProvider.credential(currentUser.email, values.current));
      await updatePassword(currentUser, values.next);
      await logAdminAction(currentUser, "CHANGE_OWN_PASSWORD", currentUser.uid, "Admin changed their own password.");
      setValues({ current: "", next: "", confirm: "" });
      setResult({ ok: true, text: "Password changed. Use the new password next time you sign in." });
    } catch (error) {
      const text = authErrorMessage(error);
      if (/current password/.test(text)) setErrors({ current: text });
      else setResult({ ok: false, text });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="max-w-md space-y-3" noValidate>
      <PasswordInput id="pw-current" label="Current password" value={values.current} onChange={set("current")} error={errors.current} autoComplete="current-password" />
      <div>
        <PasswordInput id="pw-next" label="New password" value={values.next} onChange={set("next")} error={errors.next} autoComplete="new-password" />
        {values.next && (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="flex flex-1 gap-1" aria-hidden="true">
              {[1, 2, 3, 4].map((i) => (
                <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= strength ? STRENGTH_COLORS[strength] : "bg-gray-200"}`} />
              ))}
            </div>
            <span className="w-14 text-right text-xs font-semibold text-gray-600">{STRENGTH_LABELS[strength]}</span>
          </div>
        )}
        <p className="mt-1 text-xs text-gray-500">At least 8 characters with letters and a number. Longer with symbols is stronger.</p>
      </div>
      <PasswordInput id="pw-confirm" label="Confirm new password" value={values.confirm} onChange={set("confirm")} error={errors.confirm} autoComplete="new-password" />

      {result && (
        <p role={result.ok ? "status" : "alert"} className={`flex items-center gap-1.5 text-sm ${result.ok ? "text-emerald-700" : "text-rose-700"}`}>
          {result.ok ? <LuCircleCheck size={16} /> : <LuCircleAlert size={16} />} {result.text}
        </p>
      )}
      <button type="submit" disabled={saving || !values.current || !values.next} className="inline-flex items-center gap-2 rounded-lg bg-[#D32F2F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#B71C1C] disabled:cursor-not-allowed disabled:opacity-40">
        <LuKeyRound size={15} /> {saving ? "Changing..." : "Change password"}
      </button>
    </form>
  );
}

export default function AccountSection() {
  const { currentUser, adminProfile, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const name = adminProfile?.fullName || currentUser?.displayName || "PRC Admin";

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="grid h-14 w-14 place-items-center rounded-full bg-rose-50 text-[#B71C1C] ring-1 ring-rose-100">
            <LuUserRound size={26} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold text-gray-900">{name}</h2>
            <p className="truncate text-sm text-gray-500">{currentUser?.email || "No email"}</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
            <LuShieldCheck size={14} /> PRC administrator
          </span>
        </div>
        <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Last sign-in</dt>
            <dd className="mt-0.5 text-gray-900">{when(currentUser?.metadata?.lastSignInTime)}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Account created</dt>
            <dd className="mt-0.5 text-gray-900">{when(currentUser?.metadata?.creationTime)}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Admin access from</dt>
            <dd className="mt-0.5 text-gray-900">{adminProfile?.adminVia === "claim" ? "Firebase admin claim" : "Admin role on the user record"}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-bold text-gray-900">Change password</h2>
        <p className="mb-4 mt-1 text-sm text-gray-500">You need your current password. Other devices stay signed in until their session ends.</p>
        <ChangePassword />
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-base font-bold text-gray-900">Sign out</h2>
          <p className="mt-1 text-sm text-gray-500">Sign out on shared or public computers when you are done.</p>
        </div>
        <button
          type="button"
          disabled={signingOut}
          onClick={async () => {
            setSigningOut(true);
            try {
              await logout();
            } finally {
              setSigningOut(false);
            }
          }}
          className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50"
        >
          <LuLogOut size={15} /> {signingOut ? "Signing out..." : "Sign out"}
        </button>
      </section>
    </div>
  );
}
