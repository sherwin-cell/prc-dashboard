// Activity log: the newest entries in audit_logs (every admin action is
// written there by logAdminAction). Read-only: firestore.rules forbid edits.
import { useEffect, useMemo, useState } from "react";
import { LuHistory, LuSearch } from "react-icons/lu";

import LoadingSpinner from "../../components/common/LoadingSpinner";
import { subscribeToRecentAuditLogs } from "../../services/auditService";
import { actionGroup, actionLabel, sortLogs } from "./settingsView";

const PAGE = 50;

const GROUPS = [
  { id: "all", label: "All" },
  { id: "approval", label: "Approvals" },
  { id: "change", label: "Changes" },
  { id: "removal", label: "Removals" },
];

const DOT = { approval: "bg-emerald-500", change: "bg-sky-500", removal: "bg-rose-500" };

const stamp = (ts) => {
  const d = ts?.toDate?.();
  return d ? d.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" }) : "Just now";
};

export default function ActivitySection() {
  const [max, setMax] = useState(PAGE);
  const [state, setState] = useState({ logs: null, error: "" });
  const [group, setGroup] = useState("all");
  const [term, setTerm] = useState("");

  useEffect(
    () =>
      subscribeToRecentAuditLogs(
        max,
        (logs) => setState({ logs: sortLogs(logs), error: "" }),
        () => setState((s) => ({ logs: s.logs || [], error: "Could not load the activity log." }))
      ),
    [max]
  );

  const shown = useMemo(() => {
    const q = term.trim().toLowerCase();
    return (state.logs || []).filter(
      (l) =>
        (group === "all" || actionGroup(l.action) === group) &&
        (!q || [l.action, actionLabel(l.action), l.adminName, l.adminEmail, l.details, l.affectedUser].some((v) => String(v || "").toLowerCase().includes(q)))
    );
  }, [state.logs, group, term]);

  if (!state.logs) return <LoadingSpinner message="Loading activity..." />;

  return (
    <section className="rounded-2xl border border-gray-200 bg-white shadow-xs">
      <div className="space-y-3 border-b border-gray-100 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-gray-900">
            <LuHistory size={18} /> Admin activity
          </h2>
          <p className="mt-1 text-sm text-gray-500">Every change made in this portal, newest first. Entries can't be edited or deleted.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[14rem] flex-1">
            <LuSearch size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Search action, admin or details"
              aria-label="Search activity"
              className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-[#D32F2F] focus:outline-hidden focus:ring-2 focus:ring-[#D32F2F]/30"
            />
          </div>
          <div className="flex gap-1.5" role="group" aria-label="Filter">
            {GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setGroup(g.id)}
                aria-pressed={group === g.id}
                className={`rounded-full px-3 py-1.5 text-xs font-bold ${group === g.id ? "bg-red-50 text-[#B71C1C] ring-1 ring-red-200" : "text-gray-600 hover:bg-gray-100"}`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>
        {state.error && (
          <p role="alert" className="text-sm text-rose-700">
            {state.error}
          </p>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="p-10 text-center text-sm text-gray-500">{state.logs.length ? "Nothing matches this search or filter." : "No admin activity yet."}</p>
      ) : (
        <ol className="divide-y divide-gray-100">
          {shown.map((l) => {
            const g = actionGroup(l.action);
            return (
              <li key={l.id} className="flex gap-3 px-5 py-3">
                <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[g]}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                    <span className="font-semibold text-gray-900">{actionLabel(l.action)}</span>
                    <span className="text-xs text-gray-400">{stamp(l.timestamp)}</span>
                  </p>
                  {l.details && <p className="break-words text-xs text-gray-600">{l.details}</p>}
                  <p className="text-[11px] text-gray-400">
                    by {l.adminName || l.adminEmail || "Admin"}
                    {l.affectedUser && l.affectedUser !== "N/A" ? ` · ${l.affectedUser}` : ""}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {state.logs.length >= max && (
        <div className="border-t border-gray-100 p-3 text-center">
          <button type="button" onClick={() => setMax((m) => m + PAGE)} className="text-sm font-semibold text-[#B71C1C] hover:underline">
            Load older activity
          </button>
        </div>
      )}
    </section>
  );
}
