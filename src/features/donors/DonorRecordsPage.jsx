import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertCircle, ChevronRight, Search, Users } from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";

import { db } from "../../firebase/config";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { DONATIONS } from "../../services/firestore/donations";
import { donorNameOf } from "./donorJourney";

const phToday = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const dayLabel = (date) => (date ? new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "—");
const norm = (v) => String(v ?? "").trim().toLowerCase();

/** Where an approved donor stands (Official Workflow §3, §6.2 #6). */
function recordStateOf(donor, today) {
  if (norm(donor.donorActivationStatus) === "withdrawn") return { id: "withdrawn", label: "Stopped donating", tone: "bg-gray-200 text-gray-700" };
  if (norm(donor.withdrawalRequest?.status) === "pending") return { id: "stop", label: "Asked to stop", tone: "bg-amber-100 text-amber-900" };
  if (norm(donor.donorActivationStatus) !== "active") return { id: "new", label: "Not donated yet", tone: "bg-sky-100 text-sky-800" };
  const pause = donor.donorPause;
  if (pause?.paused === true) return { id: "paused", label: "Paused", tone: "bg-gray-100 text-gray-700" };
  if (donor.nextEligibleDonationDate && donor.nextEligibleDonationDate > today) return { id: "active", label: "Active · resting", tone: "bg-emerald-50 text-emerald-800" };
  return { id: "active", label: "Active · can donate", tone: "bg-emerald-100 text-emerald-800" };
}

const TABS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "new", label: "Not donated yet" },
  { id: "stop", label: "Asked to stop" },
  { id: "paused", label: "Paused" },
  { id: "withdrawn", label: "Stopped" },
];

/**
 * Donor Records (Official Workflow §6.2 #6): every approved donor with
 * their PRC-confirmed blood type, donations, next eligible date and status.
 * A row opens the donor page, where PRC decides stop requests and sets a
 * donation interval. Donation availability is per donation (Donations page).
 */
export default function DonorRecordsPage() {
  const navigate = useNavigate();
  const today = phToday();
  const [donors, setDonors] = useState(null);
  const [donations, setDonations] = useState([]);
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const stopDonors = onSnapshot(
      query(collection(db, "donors"), where("applicationStatus", "==", "approved")),
      (snap) => setDonors(snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => !d.isArchived && !d.archived)),
      () => {
        setDonors([]);
        setError("Unable to load donors.");
      }
    );
    const stopDonations = onSnapshot(collection(db, DONATIONS), (snap) => setDonations(snap.docs.map((d) => d.data())), () => setDonations([]));
    return () => {
      stopDonors();
      stopDonations();
    };
  }, []);

  const rows = useMemo(() => {
    const byDonor = {};
    for (const d of donations) {
      const r = (byDonor[d.donorId] ||= { count: 0, available: 0 });
      r.count += 1;
      if (d.availabilityStatus === "available") r.available += 1;
    }
    return (donors || []).map((donor) => ({ donor, state: recordStateOf(donor, today), stats: byDonor[donor.id] || { count: 0, available: 0 } }));
  }, [donors, donations, today]);

  const counts = useMemo(() => {
    const c = { all: rows.length };
    for (const r of rows) c[r.state.id] = (c[r.state.id] || 0) + 1;
    return c;
  }, [rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => tab === "all" || r.state.id === tab)
      .filter((r) => !q || [donorNameOf(r.donor), r.donor.confirmedBloodType, r.donor.bloodType, r.donor.mobileNo].some((v) => String(v || "").toLowerCase().includes(q)))
      .sort((a, b) => (a.state.id === "stop" ? -1 : 0) - (b.state.id === "stop" ? -1 : 0) || donorNameOf(a.donor).localeCompare(donorNameOf(b.donor)));
  }, [rows, tab, search]);

  if (donors === null) return <LoadingSpinner />;

  return (
    <section className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex items-center gap-3">
        <div className="rounded-xl bg-teal-50 p-3 text-teal-700">
          <Users size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">Donor Records</h1>
          <p className="text-sm text-gray-600">Every approved donor: PRC-confirmed blood type, donations, next eligible date and status. Open a donor to decide a stop request or set their donation interval.</p>
        </div>
      </header>

      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle size={18} /> {error}
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-gray-200">
        <div role="tablist" className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold ${tab === t.id ? "border-[#2E7D32] text-[#2E7D32]" : "border-transparent text-gray-500 hover:text-gray-900"}`}>
              {t.label}
              <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${t.id === "stop" && counts.stop ? "bg-amber-500 text-white" : "bg-gray-100 text-gray-600"}`}>{counts[t.id] || 0}</span>
            </button>
          ))}
        </div>
        <label className="mb-2 flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
          <Search size={14} className="text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, type or mobile" className="w-44 outline-none" aria-label="Search donors" />
        </label>
      </div>

      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-600">No donors here.</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-500">
              <tr>
                <th className="px-4 py-2">Donor</th>
                <th className="px-4 py-2">Blood type</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Donations</th>
                <th className="px-4 py-2">Last donation</th>
                <th className="px-4 py-2">Next eligible</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.map(({ donor, state, stats }) => (
                <tr
                  key={donor.id}
                  tabIndex={0}
                  onClick={() => navigate(`/donors/applications/${donor.id}`, { state: { back: "/donors/active" } })}
                  onKeyDown={(e) => e.key === "Enter" && navigate(`/donors/applications/${donor.id}`, { state: { back: "/donors/active" } })}
                  className="cursor-pointer hover:bg-gray-50 focus:bg-emerald-50 focus:outline-none"
                >
                  <td className="px-4 py-2.5">
                    <p className="font-semibold text-gray-900">{donorNameOf(donor)}</p>
                    <p className="text-xs text-gray-500">{donor.mobileNo || donor.email || ""}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="font-bold text-[#B71C1C]">{donor.confirmedBloodType || donor.bloodType || "?"}</span>
                    {donor.confirmedBloodType ? (
                      <span className="ml-1 text-[10px] font-semibold text-emerald-700">PRC-confirmed</span>
                    ) : (
                      <span className="ml-1 text-[10px] text-gray-400">not confirmed</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${state.tone}`}>{state.label}</span>
                  </td>
                  <td className="px-4 py-2.5 tabular-nums">
                    {stats.count}
                    {stats.available > 0 && <span className="ml-1 text-[11px] font-semibold text-emerald-700">({stats.available} available)</span>}
                  </td>
                  <td className="px-4 py-2.5">{dayLabel(donor.lastDonationDate)}</td>
                  <td className="px-4 py-2.5">{dayLabel(donor.nextEligibleDonationDate)}</td>
                  <td className="px-4 py-2.5 text-gray-400">
                    <ChevronRight size={16} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
