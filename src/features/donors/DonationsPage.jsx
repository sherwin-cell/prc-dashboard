import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Droplets, Search } from "lucide-react";
import { collection, onSnapshot } from "firebase/firestore";

import { db } from "../../firebase/config";
import { useAuth } from "../../context/useAuth";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { Availability, DONATIONS, setDonationAvailability } from "../../services/firestore/donations";
import { donorNameOf } from "./donorJourney";

const dayLabel = (date) => (date ? new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "—");

const AVAILABILITY = {
  pending_lab: ["Waiting for lab", "bg-amber-100 text-amber-900"],
  available: ["Available for matching", "bg-emerald-100 text-emerald-800"],
  assigned: ["Assigned to a request", "bg-sky-100 text-sky-800"],
  released: ["Released", "bg-blue-100 text-blue-800"],
  prc_stock: ["Moved to PRC stock", "bg-violet-100 text-violet-800"],
  not_usable: ["Not usable", "bg-gray-200 text-gray-700"],
};
const TABS = [
  { id: "pending_lab", label: "Waiting for lab", match: [Availability.pendingLab] },
  { id: "available", label: "Available", match: [Availability.available] },
  { id: "assigned", label: "Assigned", match: [Availability.assigned] },
  { id: "done", label: "Released & PRC stock", match: [Availability.released, Availability.prcStock] },
  { id: "not_usable", label: "Not usable", match: [Availability.notUsable] },
  { id: "all", label: "All", match: null },
];

/** A short reason PRC keeps (Not usable, Move to PRC stock). */
function NoteDialog({ title, help, button, busy, onCancel, onConfirm }) {
  const [note, setNote] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="text-lg font-bold text-gray-900">{title}</h3>
        <p className="text-sm text-gray-600">{help}</p>
        <textarea rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (kept by PRC)" className="w-full rounded-xl border border-gray-300 p-2.5 text-sm" />
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold">
            Back
          </button>
          <button onClick={() => onConfirm(note)} disabled={busy || !note.trim()} className="flex-1 rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "Saving..." : button}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Donations (Official Workflow §3.5-§3.6, §6.2 #6): every recorded
 * donation and its availability. After the lab, PRC marks a donation
 * Available for matching (the donor can then choose a request) or Not
 * usable; an available donation nobody chose can move to PRC stock.
 */
export default function DonationsPage() {
  const { currentUser } = useAuth();
  const [donations, setDonations] = useState(null);
  const [names, setNames] = useState({});
  const [tab, setTab] = useState("pending_lab");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [dialog, setDialog] = useState(null);

  useEffect(() => {
    const stopDonations = onSnapshot(
      collection(db, DONATIONS),
      (snap) => setDonations(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {
        setDonations([]);
        setError("Unable to load donations. Deploy the latest Firestore rules (firebase deploy --only firestore:rules).");
      }
    );
    const stopDonors = onSnapshot(
      collection(db, "donors"),
      (snap) => setNames(Object.fromEntries(snap.docs.map((d) => [d.id, donorNameOf({ id: d.id, ...d.data() })]))),
      () => {}
    );
    return () => {
      stopDonations();
      stopDonors();
    };
  }, []);

  const counts = useMemo(
    () => Object.fromEntries(TABS.map((t) => [t.id, (donations || []).filter((d) => !t.match || t.match.includes(d.availabilityStatus)).length])),
    [donations]
  );
  const rows = useMemo(() => {
    const current = TABS.find((t) => t.id === tab);
    const text = search.trim().toLowerCase();
    return (donations || [])
      .filter((d) => !current.match || current.match.includes(d.availabilityStatus))
      .filter((d) => !text || [names[d.donorId], d.confirmedBloodType, d.collectionDate, d.id].some((v) => String(v || "").toLowerCase().includes(text)))
      .sort((a, b) => String(b.collectionDate).localeCompare(String(a.collectionDate)));
  }, [donations, names, tab, search]);

  const setAvailability = async (donation, status, note = "") => {
    setBusyId(donation.id);
    const result = await setDonationAvailability(donation.id, status, currentUser, note);
    setBusyId("");
    if (!result.success) return setError(result.error);
    setError("");
    setDialog(null);
    setNotice(
      {
        available: `${names[donation.donorId] || "Donor"}: donation marked available. They can now choose a matching request.`,
        not_usable: "Donation marked not usable.",
        prc_stock: "Donation moved to PRC stock.",
      }[status]
    );
  };

  if (donations === null) return <LoadingSpinner />;

  return (
    <section className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="flex items-center gap-3">
        <div className="rounded-xl bg-red-50 p-3 text-[#B71C1C]">
          <Droplets size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">Donations</h1>
          <p className="text-sm text-gray-600">
            Every donation PRC recorded on <Link to="/donors/screening" className="font-semibold text-[#2E7D32] hover:underline">Screening & Collection</Link>. After the lab test, mark it available so the donor can choose a matching request.
          </p>
        </div>
      </header>

      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle size={18} /> {error}
        </div>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-gray-200">
        <div role="tablist" className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold ${tab === t.id ? "border-[#2E7D32] text-[#2E7D32]" : "border-transparent text-gray-500 hover:text-gray-900"}`}>
              {t.label}
              <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${t.id === "pending_lab" && counts[t.id] ? "bg-amber-500 text-white" : "bg-gray-100 text-gray-600"}`}>{counts[t.id]}</span>
            </button>
          ))}
        </div>
        <label className="mb-2 flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
          <Search size={14} className="text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Donor, type or date" className="w-44 outline-none" aria-label="Search donations" />
        </label>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-600">
          {donations.length === 0 ? (
            <>
              No donations recorded yet. Record a visit on <Link to="/donors/screening" className="font-semibold text-[#2E7D32] hover:underline">Screening & Collection</Link>.
            </>
          ) : (
            "Nothing here."
          )}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-500">
              <tr>
                <th className="px-4 py-2">Donor</th>
                <th className="px-4 py-2">Collected</th>
                <th className="px-4 py-2">Confirmed type</th>
                <th className="px-4 py-2">Units</th>
                <th className="px-4 py-2">Next eligible</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((d) => {
                const [label, style] = AVAILABILITY[d.availabilityStatus] || [d.availabilityStatus || "—", "bg-gray-100 text-gray-700"];
                return (
                  <tr key={d.id}>
                    <td className="px-4 py-2">
                      <Link to={`/donors/applications/${d.donorId}`} className="font-semibold text-gray-900 hover:text-[#2E7D32] hover:underline">
                        {names[d.donorId] || d.donorId}
                      </Link>
                      {d.firstDonation && <span className="ml-2 rounded-full bg-emerald-50 px-2 text-[10px] font-semibold text-emerald-800">First donation</span>}
                    </td>
                    <td className="px-4 py-2">{dayLabel(d.collectionDate)}</td>
                    <td className="px-4 py-2 font-bold text-[#B71C1C]">{d.confirmedBloodType}</td>
                    <td className="px-4 py-2 tabular-nums">{d.units}</td>
                    <td className="px-4 py-2">{dayLabel(d.nextEligibleDonationDate)}</td>
                    <td className="px-4 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${style}`}>{label}</span>
                      {d.availabilityNote && <p className="mt-0.5 max-w-[16rem] truncate text-[11px] text-gray-500" title={d.availabilityNote}>{d.availabilityNote}</p>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <div className="flex gap-1">
                        {d.availabilityStatus === Availability.pendingLab && (
                          <button disabled={!!busyId} onClick={() => setAvailability(d, Availability.available)} className="rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">
                            Lab OK: available
                          </button>
                        )}
                        {d.availabilityStatus === Availability.available && (
                          <button
                            disabled={!!busyId}
                            onClick={() => setDialog({ donation: d, status: Availability.prcStock, title: "Move to PRC stock", help: "For a donation no donor selection came for. PRC uses it from its own stock.", button: "Move to PRC stock" })}
                            className="rounded-lg border border-violet-200 px-2.5 py-1 text-xs font-semibold text-violet-800 disabled:opacity-50"
                          >
                            Move to PRC stock
                          </button>
                        )}
                        {[Availability.pendingLab, Availability.available].includes(d.availabilityStatus) && (
                          <button
                            disabled={!!busyId}
                            onClick={() => setDialog({ donation: d, status: Availability.notUsable, title: "Mark not usable", help: "The donor is not told the reason. The donation will not be offered to any request.", button: "Mark not usable" })}
                            className="rounded-lg border border-gray-300 px-2.5 py-1 text-xs font-semibold text-gray-700 disabled:opacity-50"
                          >
                            Not usable
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {dialog && (
        <NoteDialog
          title={dialog.title}
          help={dialog.help}
          button={dialog.button}
          busy={busyId === dialog.donation.id}
          onCancel={() => setDialog(null)}
          onConfirm={(note) => setAvailability(dialog.donation, dialog.status, note)}
        />
      )}
    </section>
  );
}
