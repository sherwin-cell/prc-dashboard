import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, ClipboardCheck } from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";

import { db } from "../../firebase/config";
import { useAuth } from "../../context/useAuth";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { useDonationSettings } from "../../hooks/useDonationSettings";
import { describeInterval, eligibilityAfterDonation, isValidDate } from "../../services/firestore/donationInterval";
import {
  BLOOD_TYPES,
  ScreeningResult,
  needsVisitRecord,
  recordVisit,
  startingBloodType,
  visitProblem,
} from "../../services/firestore/donations";
import { donorNameOf } from "./donorJourney";

const phToday = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const dayLabel = (date) => (date ? new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "—");

const RESULTS = [
  { value: ScreeningResult.passed, label: "Passed", hint: "Blood was collected" },
  { value: ScreeningResult.deferred, label: "Deferred", hint: "Not today; can come back later" },
  { value: ScreeningResult.ineligible, label: "Not eligible", hint: "Cannot donate" },
];

/** One donor who came in: confirmed blood type, screening, collection. */
function VisitForm({ donor, settings, adminUser, onSaved }) {
  const today = phToday();
  const [visit, setVisit] = useState({
    confirmedBloodType: startingBloodType(donor),
    screeningResult: "",
    screeningNotes: "",
    deferredUntil: "",
    collectionDate: donor.appointment?.date && donor.appointment.date <= today ? donor.appointment.date : today,
    units: 1,
    collectionNotes: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch) => setVisit((v) => ({ ...v, ...patch }));
  const passed = visit.screeningResult === ScreeningResult.passed;
  const problem = visitProblem(visit, today);
  const preview = passed && isValidDate(visit.collectionDate) ? eligibilityAfterDonation({ settings, donor, donationDate: visit.collectionDate, today }) : null;
  const firstTime = String(donor.donorActivationStatus || "").toLowerCase() !== "active";
  const unknown = !BLOOD_TYPES.includes(donor.confirmedBloodType) && !BLOOD_TYPES.includes(donor.bloodType);

  const save = async () => {
    setBusy(true);
    setError("");
    const result = await recordVisit(donor.id, visit, adminUser);
    setBusy(false);
    if (!result.success) return setError(result.error);
    onSaved(
      passed
        ? `${donorNameOf(donor)}: donation recorded. Next eligible donation ${result.nextEligibleDonationDate}.${firstTime ? " They are now an active donor." : ""} Mark it available after the lab test.`
        : `${donorNameOf(donor)}: screening recorded (${visit.screeningResult === ScreeningResult.deferred ? "deferred" : "not eligible"}).`
    );
  };
  const input = "mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm";

  return (
    <article className="rounded-2xl border border-gray-200 bg-white p-5">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link to={`/donors/applications/${donor.id}`} className="text-lg font-bold text-gray-900 hover:text-[#2E7D32] hover:underline">
            {donorNameOf(donor)}
          </Link>
          <p className="text-sm text-gray-600">
            {donor.appointment?.type === "walk_in" ? "Walk-in" : "Appointment"} on {dayLabel(donor.appointment?.date)} ·{" "}
            {firstTime ? "First donation" : `Active donor, ${Number(donor.donationCount) || 0} donation(s) recorded`}
          </p>
        </div>
        <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-700">Applied as {donor.bloodType || "?"}</span>
      </header>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="text-sm font-semibold text-gray-700">
          PRC-confirmed blood type
          <select value={visit.confirmedBloodType} onChange={(e) => set({ confirmedBloodType: e.target.value })} className={input}>
            <option value="">Choose after blood typing</option>
            {BLOOD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {unknown && <span className="mt-1 block text-xs font-normal text-amber-700">The donor did not know their type. Use PRC's blood typing result.</span>}
        </label>

        <fieldset>
          <legend className="text-sm font-semibold text-gray-700">Screening result</legend>
          <div className="mt-1 grid grid-cols-3 gap-2">
            {RESULTS.map((r) => (
              <button
                type="button"
                key={r.value}
                aria-pressed={visit.screeningResult === r.value}
                onClick={() => set({ screeningResult: r.value })}
                className={`rounded-xl border px-2 py-2 text-left ${visit.screeningResult === r.value ? "border-[#2E7D32] bg-emerald-50 ring-1 ring-[#2E7D32]" : "border-gray-200 hover:border-emerald-300"}`}
              >
                <span className="block text-sm font-bold text-gray-900">{r.label}</span>
                <span className="block text-[11px] text-gray-500">{r.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      {visit.screeningResult && !passed && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <label className="text-sm font-semibold text-gray-700">
            Reason (kept by PRC)
            <textarea rows={2} value={visit.screeningNotes} onChange={(e) => set({ screeningNotes: e.target.value })} className={input} placeholder="e.g. Drank alcohol last night" />
          </label>
          {visit.screeningResult === ScreeningResult.deferred && (
            <label className="text-sm font-semibold text-gray-700">
              Can come back from (optional)
              <input type="date" min={today} value={visit.deferredUntil} onChange={(e) => set({ deferredUntil: e.target.value })} className={input} />
              <span className="mt-1 block text-xs font-normal text-gray-500">The donor cannot book or donate before this date.</span>
            </label>
          )}
        </div>
      )}

      {passed && (
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <label className="text-sm font-semibold text-gray-700">
            Collection date
            <input type="date" max={today} value={visit.collectionDate} onChange={(e) => set({ collectionDate: e.target.value })} className={input} />
          </label>
          <label className="text-sm font-semibold text-gray-700">
            Collected quantity (units)
            <input type="number" min={1} max={3} value={visit.units} onChange={(e) => set({ units: e.target.value })} className={input} />
          </label>
          <label className="text-sm font-semibold text-gray-700">
            Collection notes (optional)
            <input value={visit.collectionNotes} onChange={(e) => set({ collectionNotes: e.target.value })} className={input} />
          </label>
          {preview && (
            <p className={`rounded-xl px-3 py-2 text-xs md:col-span-3 ${preview.interval.confirmed ? "bg-gray-50 text-gray-700" : "bg-amber-50 text-amber-900"}`}>
              Next eligible donation: <strong>{preview.nextEligibleDonationDate}</strong> ({describeInterval(preview.interval)}). The donation starts as <strong>Waiting for lab</strong>; mark it available after the lab test.
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-rose-700">
          {error}
        </p>
      )}
      <div className="mt-4 flex items-center gap-3">
        <button onClick={save} disabled={busy || Boolean(problem)} className="rounded-xl bg-[#2E7D32] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          {busy ? "Saving..." : passed ? "Save donation" : "Save visit"}
        </button>
        {problem && visit.screeningResult && <span className="text-xs text-gray-500">{problem}</span>}
      </div>
    </article>
  );
}

/**
 * Screening & Collection (Official Workflow §3.4-§3.6, §6.2 #5): every visit
 * PRC screens is recorded; a passed screening creates a donation record.
 */
export default function DonorScreeningPage() {
  const { currentUser } = useAuth();
  const { settings } = useDonationSettings();
  const [donors, setDonors] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const stopDonors = onSnapshot(
      query(collection(db, "donors"), where("applicationStatus", "==", "approved")),
      (snap) => setDonors(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => setError("Unable to load donors.")
    );
    return stopDonors;
  }, []);

  const waiting = useMemo(() => (donors || []).filter(needsVisitRecord).sort((a, b) => String(a.appointment?.date).localeCompare(String(b.appointment?.date))), [donors]);

  if (donors === null) return <LoadingSpinner />;

  return (
    <section className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="flex items-center gap-3">
        <div className="rounded-xl bg-emerald-50 p-3 text-[#2E7D32]">
          <ClipboardCheck size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">Screening & Collection</h1>
          <p className="text-sm text-gray-600">Record each visit: PRC-confirmed blood type, screening result, and the collected blood. A first donation makes the applicant an active donor.</p>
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

      <h2 className="text-lg font-bold text-gray-900">
        Visits to record <span className="ml-1 rounded-full bg-amber-500 px-2 text-xs text-white">{waiting.length}</span>
      </h2>
      {waiting.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-600">
          No visits waiting. When a donor comes in, mark them <strong>Came in</strong> on Appointments, or record a walk-in on their application page.
        </p>
      ) : (
        waiting.map((d) => (
          <VisitForm
            key={d.id}
            donor={d}
            settings={settings}
            adminUser={currentUser}
            onSaved={(m) => {
              setNotice(m);
              setError("");
            }}
          />
        ))
      )}

      <p className="text-sm text-gray-600">
        Saved donations are on{" "}
        <Link to="/donors/donations" className="font-semibold text-[#2E7D32] hover:underline">
          Donations
        </Link>
        , where PRC marks each one available after the lab test.
      </p>
    </section>
  );
}
