// System status: is the backend (blood_connect_backend) answering, is the
// notification worker running, and which Firebase project the portal uses.
import { useCallback, useEffect, useState } from "react";
import { LuBellRing, LuCircleCheck, LuCircleX, LuDatabase, LuRefreshCw, LuServer, LuTriangleAlert, LuWifi, LuWifiOff } from "react-icons/lu";

import { isEmulatorMode, EMULATOR } from "../../firebase/emulator";
import { API_BASE_URL, isApiConfigured } from "../../services/apiClient";
import { workerSummary } from "./settingsView";

const TONES = {
  good: { icon: LuCircleCheck, classes: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  warn: { icon: LuTriangleAlert, classes: "border-amber-200 bg-amber-50 text-amber-800" },
  bad: { icon: LuCircleX, classes: "border-rose-200 bg-rose-50 text-rose-800" },
  idle: { icon: LuRefreshCw, classes: "border-gray-200 bg-gray-50 text-gray-600" },
};

function StatusCard({ icon: Icon, title, tone, status, children }) {
  const t = TONES[tone];
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-gray-100 text-gray-700">
            <Icon size={20} />
          </span>
          <h2 className="text-base font-bold text-gray-900">{title}</h2>
        </div>
        <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold ${t.classes}`}>
          <t.icon size={14} /> {status}
        </span>
      </div>
      <div className="mt-3 space-y-1.5 text-sm text-gray-600">{children}</div>
    </section>
  );
}

const ago = (date, now) => {
  if (!date) return "never";
  const s = Math.max(0, Math.round((now - date) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return date.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" });
};

export default function SystemSection() {
  const emulator = isEmulatorMode();
  const [health, setHealth] = useState({ state: emulator ? "emulator" : isApiConfigured() ? "checking" : "unconfigured", data: null, checkedAt: null });
  const [online, setOnline] = useState(() => navigator.onLine);

  // Only sets state when the answer arrives (safe to call from an effect).
  const check = useCallback(() => {
    if (emulator || !isApiConfigured()) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    fetch(`${API_BASE_URL}/health`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => setHealth({ state: res.ok ? "online" : "offline", data: res.ok ? await res.json().catch(() => null) : null, checkedAt: new Date() }))
      .catch(() => setHealth({ state: "offline", data: null, checkedAt: new Date() }))
      .finally(() => clearTimeout(timeout));
  }, [emulator]);

  useEffect(() => {
    check();
    const id = setInterval(check, 30000);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      clearInterval(id);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, [check]);

  const now = new Date();
  const worker = workerSummary(health.data);
  const backendTone = { online: "good", offline: "bad", checking: "idle", unconfigured: "warn", emulator: "warn" }[health.state];
  const backendLabel = { online: "Online", offline: "Not responding", checking: "Checking…", unconfigured: "Not configured", emulator: "Off in emulator mode" }[health.state];
  const projectId = emulator ? EMULATOR?.projectId : import.meta.env.VITE_FIREBASE_PROJECT_ID;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-gray-500">Checked every 30 seconds{health.checkedAt ? ` · last check ${ago(health.checkedAt, now)}` : ""}.</p>
        <button type="button" onClick={() => {
            setHealth((h) => ({ ...h, state: "checking" }));
            check();
          }}
          disabled={health.state === "checking" || emulator || !isApiConfigured()} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40">
          <LuRefreshCw size={13} className={health.state === "checking" ? "animate-spin" : ""} /> Check now
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <StatusCard icon={LuServer} title="Backend server" tone={backendTone} status={backendLabel}>
          <p>Runs notifications, request expiry and face matching.</p>
          <p className="break-all font-mono text-xs text-gray-500">{API_BASE_URL || "No VITE_API_BASE_URL set"}</p>
          {health.state === "offline" && <p className="text-rose-700">Start or restart it (uvicorn main:app). Until then, pushes and face checks wait.</p>}
        </StatusCard>

        <StatusCard
          icon={LuBellRing}
          title="Notification worker"
          tone={health.state !== "online" ? "idle" : worker.state === "running" ? "good" : worker.state === "degraded" ? "bad" : "warn"}
          status={health.state !== "online" ? "Unknown" : worker.label}
        >
          {health.state !== "online" ? (
            <p>Shown when the backend answers.</p>
          ) : worker.state === "disabled" ? (
            <p>The backend is running without the worker, so no push notifications are sent.</p>
          ) : (
            <>
              <p>
                Waiting to send: <span className="font-semibold tabular-nums text-gray-900">{worker.pending}</span> · Last heartbeat: {ago(worker.lastHeartbeat, now)}
              </p>
              <ul className="flex flex-wrap gap-1.5 pt-1">
                {worker.listeners.map((l) => (
                  <li key={l.name} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${l.active ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                    {l.name}
                  </li>
                ))}
              </ul>
            </>
          )}
        </StatusCard>

        <StatusCard icon={LuDatabase} title="Database" tone={emulator ? "warn" : "good"} status={emulator ? "Emulator (test data)" : "Live Firebase"}>
          <p>
            Project: <span className="font-mono text-xs">{projectId || "—"}</span>
          </p>
          <p>{emulator ? "Changes here stay on this computer and never reach real users." : "Changes here are seen by real app users."}</p>
        </StatusCard>

        <StatusCard icon={online ? LuWifi : LuWifiOff} title="This computer" tone={online ? "good" : "bad"} status={online ? "Connected" : "Offline"}>
          <p>{online ? "The browser is online." : "No internet. Changes can't be saved until the connection is back."}</p>
          <p className="text-xs text-gray-500">Portal build: {import.meta.env.MODE}</p>
        </StatusCard>
      </div>
    </div>
  );
}
