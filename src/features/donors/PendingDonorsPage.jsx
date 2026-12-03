import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ChevronRight, Inbox, Search } from "lucide-react";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { subscribeToPendingDonors } from "../../services/firestore/donorService";
import { applicationStatusOf, donorNameOf, donorNextStepOf, donorTabOf } from "./donorJourney";

const BLOOD_TYPES = ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"];
const NEXT_TONES = { amber: "text-amber-800", sky: "text-sky-800", teal: "text-teal-800", gray: "text-gray-500" };
const STATUS_PILL = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  rejected: "bg-rose-100 text-rose-800",
  cancellation_requested: "bg-amber-200 text-amber-900",
  cancelled: "bg-gray-200 text-gray-700",
};

const toDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};
const shortDate = (value) => toDate(value)?.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) || "—";

// Tabs where PRC has something to do, oldest first; the rest newest first.
const ACTION_TABS = ["review", "cancellation", "appointment", "screening"];

/**
 * Donor Applications: every applicant and donor, grouped by where they are
 * in the Official Workflow donor journey (§3). Each row says what PRC does
 * next; opening it goes to the application page. Filters live in the URL.
 */
// Applications holds only the review work (one home per step): later
// stages have their own pages (Appointments, Screening & Collection,
// Donations, Donor Records).
const APPLICATION_TABS = [
  { id: "review", label: "Needs review" },
  { id: "cancellation", label: "Cancellation requests" },
  { id: "closed", label: "Rejected / cancelled" },
];

export default function PendingDonorsPage() {
  const [donors, setDonors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const tab = APPLICATION_TABS.some((t) => t.id === params.get("tab")) ? params.get("tab") : "review";
  const search = params.get("q") || "";
  const bloodType = params.get("type") || "";

  useEffect(
    () =>
      subscribeToPendingDonors(
        (items) => {
          setDonors(items);
          setLoading(false);
          setError("");
        },
        () => {
          setError("Could not load donor applications. Refresh and try again.");
          setLoading(false);
        }
      ),
    []
  );

  const update = (changes) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true }
    );

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase();
    return donors.filter(
      (d) =>
        (!bloodType || d.bloodType === bloodType) &&
        (!words || [donorNameOf(d), d.email, d.mobileNo].some((v) => String(v || "").toLowerCase().includes(words)))
    );
  }, [donors, search, bloodType]);

  const counts = useMemo(() => {
    const c = {};
    for (const d of filtered) c[donorTabOf(d)] = (c[donorTabOf(d)] || 0) + 1;
    return c;
  }, [filtered]);

  const rows = useMemo(() => {
    const applied = (d) => toDate(d.appliedForDonorAt || d.createdAt)?.getTime() || 0;
    const list = filtered.filter((d) => donorTabOf(d) === tab);
    return list.sort((x, y) => {
      const ax = ACTION_TABS.includes(donorTabOf(x));
      const ay = ACTION_TABS.includes(donorTabOf(y));
      if (ax !== ay) return ax ? -1 : 1;
      return ax ? applied(x) - applied(y) : applied(y) - applied(x);
    });
  }, [filtered, tab]);

  if (loading) return <LoadingSpinner />;

  const open = (id) => navigate(`/donors/applications/${id}`, { state: { from: location.search } });

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">Donor Applications</h1>
          <p className="mt-1 text-sm text-gray-600">
            Review new applications and cancellation requests. Approved applicants continue on{" "}
            <Link to="/donors/appointments" className="font-semibold text-[#2E7D32] hover:underline">Appointments</Link>, then{" "}
            <Link to="/donors/screening" className="font-semibold text-[#2E7D32] hover:underline">Screening & Collection</Link>; every approved donor is on{" "}
            <Link to="/donors/active" className="font-semibold text-[#2E7D32] hover:underline">Donor Records</Link>.
          </p>
        </div>
        <Link to="/donors/archive" className="text-sm font-semibold text-gray-600 hover:text-[#2E7D32] hover:underline">
          Archived donors →
        </Link>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

      <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
        <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-gray-100 px-4 pt-3">
          {APPLICATION_TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => update({ tab: t.id === "all" ? "" : t.id })}
              className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-sm font-semibold ${
                tab === t.id ? "border-[#2E7D32] text-[#2E7D32]" : "border-transparent text-gray-500 hover:text-gray-900"
              }`}
            >
              {t.label}
              <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${tab === t.id ? "bg-emerald-50 text-[#2E7D32]" : "bg-gray-100 text-gray-500"}`}>{counts[t.id] || 0}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 bg-gray-50/60 px-4 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={search}
              onChange={(e) => update({ q: e.target.value })}
              placeholder="Search name, email or mobile"
              aria-label="Search donors"
              className="w-full rounded-xl border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm focus:border-[#2E7D32] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Blood type">
            {["", ...BLOOD_TYPES].map((type) => (
              <button
                key={type || "all"}
                onClick={() => update({ type })}
                aria-pressed={bloodType === type}
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${bloodType === type ? "bg-[#2E7D32] text-white" : "border border-gray-200 bg-white text-gray-600 hover:border-emerald-200"}`}
              >
                {type || "All"}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="text-xs font-semibold text-gray-500">
              <tr className="border-b border-gray-100">
                <th className="px-4 py-3">Applicant</th>
                <th className="px-3 py-3">Blood type</th>
                <th className="px-3 py-3">Applied</th>
                <th className="px-3 py-3">Status and next step</th>
                <th className="w-8 px-2 py-3">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center text-gray-400">
                    <Inbox size={26} className="mx-auto mb-2" />
                    No applicants match these filters.
                  </td>
                </tr>
              ) : (
                rows.map((d) => {
                  const status = applicationStatusOf(d);
                  const next = donorNextStepOf(d);
                  return (
                    <tr key={d.id} onClick={() => open(d.id)} className="group cursor-pointer hover:bg-emerald-50/40">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            open(d.id);
                          }}
                          className="text-left font-semibold text-gray-900 hover:text-[#2E7D32] focus:outline-none focus-visible:underline"
                        >
                          {donorNameOf(d)}
                        </button>
                        <p className="text-xs text-gray-500">{d.email || d.mobileNo || "No contact on file"}</p>
                      </td>
                      <td className="px-3 py-3">
                        <span className="inline-block min-w-9 rounded-full border border-red-100 bg-red-50 px-2 py-0.5 text-center text-xs font-extrabold text-[#B71C1C]">{d.bloodType || "?"}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-gray-700">{shortDate(d.appliedForDonorAt || d.createdAt)}</td>
                      <td className="px-3 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_PILL[status] || "bg-gray-100 text-gray-700"}`}>
                          {donorTabOf(d) === "active" ? "active donor" : status.replace(/_/g, " ")}
                        </span>
                        <p className={`mt-1 max-w-[360px] text-xs leading-snug ${NEXT_TONES[next.tone] || NEXT_TONES.gray}`}>{next.text}</p>
                      </td>
                      <td className="px-2 py-3 text-gray-300 group-hover:text-[#2E7D32]">
                        <ChevronRight size={16} />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
