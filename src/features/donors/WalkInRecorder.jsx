import { useEffect, useMemo, useState } from "react";
import { Search, UserCheck, X } from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../../firebase/config";
import { useAuth } from "../../context/useAuth";
import { recordWalkIn } from "../../services/firestore/appointmentSlots";
import { donorNameOf } from "./donorJourney";

/**
 * The walk-in desk on Appointments (Official Workflow §3.3, §7): an approved
 * donor came to PRC today without booking. PRC finds them by name and
 * records the visit (it uses one of today's walk-in places; a booking they
 * did not use is released). Then Screening & Collection records the visit.
 */
export default function WalkInRecorder({ onDone }) {
  const { currentUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [donors, setDonors] = useState([]);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return undefined;
    return onSnapshot(
      query(collection(db, "donors"), where("applicationStatus", "==", "approved")),
      (snap) => setDonors(snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.donorActivationStatus !== "withdrawn")),
      () => setError("Could not load donors.")
    );
  }, [open]);

  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (q.length < 2) return [];
    return donors.filter((d) => [donorNameOf(d), d.mobileNo, d.email].some((v) => String(v || "").toLowerCase().includes(q))).slice(0, 8);
  }, [donors, text]);

  const close = () => {
    setOpen(false);
    setPicked(null);
    setText("");
    setNote("");
    setError("");
  };
  const save = async () => {
    setBusy(true);
    setError("");
    const result = await recordWalkIn(picked.id, currentUser, note);
    setBusy(false);
    if (!result.success) return setError(result.error);
    onDone?.(`${donorNameOf(picked)}: walk-in recorded for today. Continue on Screening & Collection.`);
    close();
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800">
        <UserCheck size={16} /> Record a walk-in
      </button>
    );
  }

  return (
    <section className="w-full rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-gray-900">Walk-in today</h3>
        <button onClick={close} aria-label="Close" className="rounded-lg p-1 text-gray-500 hover:bg-gray-100">
          <X size={16} />
        </button>
      </div>
      {!picked ? (
        <>
          <label className="mt-2 flex items-center gap-2 rounded-lg border border-gray-300 px-2 py-1.5 text-sm">
            <Search size={14} className="text-gray-400" />
            <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Approved donor's name or mobile" className="w-full outline-none" aria-label="Find the donor" />
          </label>
          <ul className="mt-2 divide-y divide-gray-100">
            {matches.map((d) => (
              <li key={d.id}>
                <button onClick={() => setPicked(d)} className="flex w-full items-center justify-between px-2 py-2 text-left text-sm hover:bg-gray-50">
                  <span className="font-semibold text-gray-900">{donorNameOf(d)}</span>
                  <span className="text-xs text-gray-500">{d.confirmedBloodType || d.bloodType || "?"} · {d.mobileNo || "no mobile"}</span>
                </button>
              </li>
            ))}
            {text.trim().length >= 2 && matches.length === 0 && <li className="px-2 py-2 text-xs text-gray-500">No approved donor matches. Only approved applicants can be recorded.</li>}
          </ul>
        </>
      ) : (
        <div className="mt-2 space-y-2">
          <p className="text-sm">
            <span className="font-semibold">{donorNameOf(picked)}</span> came to PRC today.{" "}
            <button onClick={() => setPicked(null)} className="text-xs font-semibold text-[#2E7D32] hover:underline">
              Change
            </button>
          </p>
          <textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="w-full rounded-xl border border-gray-300 p-2.5 text-sm" />
          {error && (
            <p role="alert" className="text-sm font-semibold text-rose-700">
              {error}
            </p>
          )}
          <button onClick={save} disabled={busy} className="rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "Saving..." : "Record walk-in"}
          </button>
        </div>
      )}
    </section>
  );
}
