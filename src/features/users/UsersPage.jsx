// User Management (Official Workflow §6.2 #8): registered accounts with a
// side panel for one user. Identity verification is done automatically by
// Blood-Connect (§1.2), so this page shows it read-only: PRC approves nothing.
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, Check, CheckCircle2, Circle, Inbox, RefreshCw, Search, ShieldCheck, Trash2, Users, X, XCircle } from "lucide-react";
import { SecureFileLink, SecureImage } from "../../components/common/SecureFile";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { getUsersOverviewData, getUserIdSubmission, getFaceVerificationAttempts, deleteUserAccount } from "../../services/firestore/userService";
import { useAuth } from "../../context/useAuth";
import { faceAttemptLabel, requestStatusClasses, requestStatusLabel } from "../../constants/statuses";
import { memberIdLabel } from "./userSearch";
import { buildUserRows, countUsers, filterUserRows, initialsOf, verificationSteps } from "./usersOverview";

const toDate = (value) => {
  if (!value) return null;
  const d = typeof value?.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};
const shortDate = (value) => toDate(value)?.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) || "—";
const dateTime = (value) => toDate(value)?.toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) || "—";
const nameOf = (u) => u?.fullName || u?.name || u?.email || "Unnamed user";

const CARDS = [
  { id: "all", label: "Registered users", icon: Users, tone: "text-gray-900" },
  { id: "verified", label: "Verified", icon: ShieldCheck, tone: "text-emerald-700" },
  { id: "not_verified", label: "Not verified", icon: Circle, tone: "text-gray-600" },
  { id: "face_failed", label: "Face check failed", icon: AlertCircle, tone: "text-amber-700" },
];
const ROLES = [
  { id: "all", label: "All" },
  { id: "requesters", label: "Requesters" },
  { id: "donors", label: "Donors" },
];

function Avatar({ user, size = "h-9 w-9 text-xs" }) {
  return <span className={`grid shrink-0 place-items-center rounded-full bg-rose-50 font-bold text-[#B71C1C] ring-1 ring-rose-100 ${size}`}>{initialsOf(user)}</span>;
}

function VerificationBadge({ verification }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${verification.classes}`}>{verification.label}</span>;
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-gray-900">{value || "—"}</dd>
    </div>
  );
}

function PanelSection({ title, children, right }) {
  return (
    <section className="space-y-3 border-t border-gray-100 px-5 py-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

/** ID check → face check → verified, as Blood-Connect ran them. */
function Steps({ steps }) {
  const icon = { done: <CheckCircle2 size={18} className="text-emerald-600" />, failed: <XCircle size={18} className="text-amber-600" />, waiting: <Circle size={18} className="text-gray-300" /> };
  return (
    <ol className="space-y-2.5">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-start gap-2.5">
          <span className="mt-0.5">{icon[s.status]}</span>
          <div>
            <p className="text-sm font-semibold text-gray-900">{i + 1}. {s.label}</p>
            <p className="text-xs text-gray-500">{s.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The selfie next to the ID's front photo; the ID photo only when asked. */
function Photos({ selfieUrl, selfieLabel, idUrl }) {
  const [showId, setShowId] = useState(false);
  if (!selfieUrl && !idUrl) return <p className="text-sm text-gray-500">No selfie or ID photo yet.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        <figure>
          {selfieUrl ? (
            <a href={selfieUrl} target="_blank" rel="noreferrer noopener">
              <img src={selfieUrl} alt="Selfie" className="h-28 w-28 rounded-xl border object-cover" referrerPolicy="no-referrer" />
            </a>
          ) : (
            <div className="grid h-28 w-28 place-items-center rounded-xl border bg-gray-50 text-xs text-gray-400">No selfie</div>
          )}
          <figcaption className="mt-1 max-w-28 text-[11px] text-gray-500">{selfieLabel}</figcaption>
        </figure>
        {idUrl && showId && (
          <figure>
            <SecureFileLink value={idUrl}>
              <SecureImage value={idUrl} alt="ID front" className="h-28 w-28 rounded-xl border bg-gray-50 object-contain" />
            </SecureFileLink>
            <figcaption className="mt-1 text-[11px] text-gray-500">ID front photo</figcaption>
          </figure>
        )}
      </div>
      {idUrl && (
        <button type="button" onClick={() => setShowId((v) => !v)} className="text-xs font-semibold text-[#B71C1C] hover:underline">
          {showId ? "Hide ID photo" : "Compare with ID photo"}
        </button>
      )}
    </div>
  );
}

function DeleteAccount({ user, onDeleted }) {
  const { currentUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // PRC types the email (or DELETE when there is none) to confirm.
  const expected = user.email || "DELETE";
  const close = () => {
    if (!busy) {
      setOpen(false);
      setTyped("");
      setError("");
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await deleteUserAccount(user.uid, currentUser);
      onDeleted(user, result);
    } catch (err) {
      setError(err.message || "Could not delete the account.");
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">
        <Trash2 size={13} /> Delete account
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-gray-900">Delete {nameOf(user)}'s account?</h3>
            <p className="text-sm text-gray-600">
              Same as Delete Account in the mobile app: in-progress blood requests are cancelled, active donor responses withdrawn, uploaded photos,
              personal records and chats deleted, and the sign-in removed. Fulfilled requests and donations stay as PRC records. This cannot be undone.
            </p>
            <label className="block text-sm text-gray-700">
              Type <span className="font-mono font-semibold">{expected}</span> to confirm
              <input value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy} autoFocus className="mt-1 w-full rounded-lg border px-3 py-2 text-sm focus:border-rose-500 focus:outline-none" />
            </label>
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
            <div className="flex gap-3">
              <button type="button" onClick={close} disabled={busy} className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                Cancel
              </button>
              <button type="button" onClick={confirm} disabled={busy || typed.trim() !== expected} className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                {busy ? "Deleting..." : "Delete account"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** One user, beside the list (Official Workflow §6.2 #8). */
function UserPanel({ row, requests, onClose, onDeleted }) {
  const [idSubmission, setIdSubmission] = useState(null);
  const [attempts, setAttempts] = useState(null);
  const [error, setError] = useState("");

  // Keyed by user in the parent, so this starts fresh per user.
  useEffect(() => {
    let active = true;
    Promise.all([getUserIdSubmission(row.uid), getFaceVerificationAttempts(row.uid, 10)])
      .then(([id, list]) => {
        if (!active) return;
        setIdSubmission(id);
        setAttempts(list);
      })
      .catch((err) => active && setError(err.message || "Could not load verification details."));
    return () => {
      active = false;
    };
  }, [row.uid]);

  const face = row.faceVerification || {};
  const latestSelfie = (attempts || []).find((a) => a.selfieImageUrl);
  const address = [row.purok, row.barangay, row.municipality, row.province].filter(Boolean).join(", ");
  const ownRequests = requests
    .filter((r) => (r.requesterId || r.userId) === row.uid)
    .sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));

  return (
    <aside className="overflow-hidden rounded-2xl border border-gray-200 bg-white lg:sticky lg:top-4" aria-label="User details">
      <div className="flex items-start gap-3 p-5">
        <Avatar user={row} size="h-12 w-12 text-sm" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-bold text-gray-900">{nameOf(row)}</h2>
          <p className="font-mono text-xs text-gray-500">{memberIdLabel(row)}</p>
          <div className="mt-1.5">
            <VerificationBadge verification={row.verification} />
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
          <X size={18} />
        </button>
      </div>

      <PanelSection title="Identity verification" right={<span className="text-[11px] text-gray-400">Automatic · read-only</span>}>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        {idSubmission === null && !error ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : (
          <>
            <Steps steps={verificationSteps(row, idSubmission)} />
            {face.verifiedAt && <p className="text-xs text-gray-500">Verified on {dateTime(face.verifiedAt)}.</p>}
            <Photos
              selfieUrl={face.selfieImageUrl || latestSelfie?.selfieImageUrl}
              selfieLabel={face.selfieImageUrl ? "Verified selfie" : latestSelfie ? `Latest selfie (${shortDate(latestSelfie.createdAt)})` : "Selfie"}
              idUrl={idSubmission?.data?.frontIdImageUrl}
            />
            {attempts?.length > 0 && (
              <details className="rounded-xl border border-gray-100">
                <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-gray-700">Face check attempts ({attempts.length})</summary>
                <ul className="divide-y divide-gray-100">
                  {attempts.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                      <span className="text-gray-700">{faceAttemptLabel(a.outcome)}</span>
                      <span className="shrink-0 text-gray-400">
                        {dateTime(a.createdAt)}
                        {a.counted ? " · counted" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <p className="text-[11px] text-gray-400">
              Blood-Connect checks the ID against the Complete Profile, then the live face against the ID photo. 3 failed face checks lock verification
              for 24 hours. PRC does not approve or reject verification.
            </p>
          </>
        )}
      </PanelSection>

      <PanelSection title="Related records">
        <div className="space-y-2">
          <p className="text-xs font-semibold text-gray-700">Blood requests ({ownRequests.length})</p>
          {ownRequests.length === 0 ? (
            <p className="text-sm text-gray-500">No blood requests.</p>
          ) : (
            <ul className="space-y-1.5">
              {ownRequests.slice(0, 5).map((r) => (
                <li key={r.id}>
                  <Link to={`/blood-requests/${r.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-gray-100 px-3 py-2 text-sm hover:bg-gray-50">
                    <span className="truncate">
                      <span className="font-semibold">{r.requestNumber || r.id.slice(0, 8)}</span>
                      <span className="text-gray-500"> · {r.bloodType || "—"} · {shortDate(r.createdAt)}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${requestStatusClasses(r.status)}`}>{requestStatusLabel(r.status)}</span>
                  </Link>
                </li>
              ))}
              {ownRequests.length > 5 && <li className="text-xs text-gray-500">and {ownRequests.length - 5} more</li>}
            </ul>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold text-gray-700">Donor</p>
          {row.donor ? (
            <Link to={`/donors/applications/${row.donor.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-gray-100 px-3 py-2 text-sm hover:bg-gray-50">
              <span>{row.donorLabel}</span>
              <span className="text-xs font-semibold text-[#B71C1C]">Open →</span>
            </Link>
          ) : (
            <p className="text-sm text-gray-500">Has not applied as a donor.</p>
          )}
        </div>
      </PanelSection>

      <PanelSection title="Personal information">
        <dl className="grid grid-cols-2 gap-3">
          <Field label="Email" value={row.email} />
          <Field label="Mobile" value={row.phoneNumber} />
          <Field label="Birth date" value={shortDate(row.birthDate || row.birthday)} />
          <Field label="Blood type" value={row.bloodType ? `${row.bloodType}${row.donor?.confirmedBloodType ? " (PRC-confirmed)" : ""}` : "Not known"} />
          <div className="col-span-2">
            <Field label="Address" value={address} />
          </div>
          <Field label="Complete Profile" value={row.profileCompleted ? "Completed" : "Not completed"} />
        </dl>
      </PanelSection>

      <PanelSection title="Account">
        <dl className="grid grid-cols-2 gap-3">
          <Field label="Registered" value={dateTime(row.createdAt)} />
          <Field label="Last updated" value={dateTime(row.updatedAt)} />
          <div className="col-span-2">
            <Field label="User ID" value={<span className="font-mono text-xs">{row.uid}</span>} />
          </div>
        </dl>
        <DeleteAccount key={`delete-${row.uid}`} user={row} onDeleted={onDeleted} />
      </PanelSection>
    </aside>
  );
}

export default function UsersPage() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const state = params.get("state") || "all";
  const role = params.get("role") || "all";
  const term = params.get("q") || "";
  const selectedId = params.get("user") || "";
  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (!v || v === "all") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const load = () => {
    setLoading(true);
    setError("");
    return getUsersOverviewData()
      .then(setData)
      .catch((err) => setError(err.message || "Could not load users."))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    let active = true;
    getUsersOverviewData()
      .then((d) => active && setData(d))
      .catch((err) => active && setError(err.message || "Could not load users."))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const rows = useMemo(() => (data ? buildUserRows(data.users, data.donors, data.requests) : []), [data]);
  const counts = useMemo(() => countUsers(filterUserRows(rows, { role })), [rows, role]);
  const shown = useMemo(
    () => filterUserRows(rows, { state, role, term }).sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0)),
    [rows, state, role, term]
  );
  const selected = rows.find((r) => r.uid === selectedId) || null;

  const handleDeleted = (user, result) => {
    setData((d) => ({ ...d, users: d.users.filter((u) => u.uid !== user.uid) }));
    update({ user: "" });
    const s = result?.summary || {};
    setNotice(`Deleted ${nameOf(user)}. ${s.requestsCancelled || 0} request(s) cancelled, ${s.offersWithdrawn || 0} donor response(s) withdrawn.`);
  };

  if (loading && !data) return <LoadingSpinner />;

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">Users</h1>
          <p className="mt-1 text-sm text-gray-600">Registered accounts, their identity verification (done automatically by Blood-Connect) and related records.</p>
        </div>
        <button type="button" onClick={load} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </header>

      {notice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <span className="flex items-center gap-2">
            <Check size={15} /> {notice}
          </span>
          <button type="button" onClick={() => setNotice("")} className="font-semibold text-emerald-700">
            Dismiss
          </button>
        </div>
      )}
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {CARDS.map(({ id, label, icon: Icon, tone }) => (
          <button
            key={id}
            type="button"
            onClick={() => update({ state: id })}
            aria-pressed={state === id}
            className={`rounded-2xl border bg-white p-4 text-left transition ${state === id ? "border-[#B71C1C] ring-1 ring-[#B71C1C]" : "border-gray-200 hover:border-rose-200"}`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-gray-500">{label}</span>
              <Icon size={16} className={tone} />
            </div>
            <p className={`mt-2 text-2xl font-extrabold tabular-nums ${tone}`}>{counts[id] || 0}</p>
          </button>
        ))}
      </div>

      <div className={`grid gap-5 ${selected ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}>
        <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 bg-gray-50/60 px-4 py-3">
            <div className="flex gap-1" role="group" aria-label="Role">
              {ROLES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => update({ role: r.id })}
                  aria-pressed={role === r.id}
                  className={`rounded-full px-3 py-1 text-xs font-bold ${role === r.id ? "bg-[#B71C1C] text-white" : "border border-gray-200 bg-white text-gray-600 hover:border-rose-200"}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <div className="relative min-w-[220px] flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={term}
                onChange={(e) => update({ q: e.target.value })}
                placeholder="Search name, member ID, email or mobile"
                aria-label="Search users"
                className="w-full rounded-xl border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm focus:border-[#B71C1C] focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="text-xs font-semibold text-gray-500">
                <tr className="border-b border-gray-100">
                  <th className="px-4 py-3">User</th>
                  <th className="px-3 py-3">Verification</th>
                  {!selected && <th className="px-3 py-3">Uses Blood-Connect as</th>}
                  {!selected && <th className="px-3 py-3">Registered</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-14 text-center text-gray-400">
                      <Inbox size={26} className="mx-auto mb-2" />
                      No users match these filters.
                    </td>
                  </tr>
                ) : (
                  shown.map((r) => (
                    <tr
                      key={r.uid}
                      onClick={() => update({ user: r.uid })}
                      aria-selected={r.uid === selectedId}
                      className={`cursor-pointer ${r.uid === selectedId ? "bg-rose-50/70" : "hover:bg-gray-50"}`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <Avatar user={r} />
                          <div className="min-w-0">
                            <button type="button" className="truncate text-left font-semibold text-gray-900 focus:outline-none focus-visible:underline">
                              {nameOf(r)}
                            </button>
                            <p className="truncate text-xs text-gray-500">
                              <span className="font-mono">{memberIdLabel(r)}</span> · {r.email || r.phoneNumber || "No contact"}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <VerificationBadge verification={r.verification} />
                      </td>
                      {!selected && (
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            {r.requestCount > 0 && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700">Requester · {r.requestCount}</span>}
                            {r.donor && <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-[#B71C1C]">{r.donorLabel === "Active donor" ? "Active donor" : "Donor applicant"}</span>}
                            {r.requestCount === 0 && !r.donor && <span className="text-xs text-gray-400">Not yet</span>}
                          </div>
                        </td>
                      )}
                      {!selected && <td className="whitespace-nowrap px-3 py-3 text-gray-600">{shortDate(r.createdAt)}</td>}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="border-t border-gray-100 px-4 py-2.5 text-xs text-gray-500">
            Showing {shown.length} of {rows.length} users
          </p>
        </section>

        {selected && <UserPanel key={selected.uid} row={selected} requests={data?.requests || []} onClose={() => update({ user: "" })} onDeleted={handleDeleted} />}
      </div>
    </div>
  );
}
