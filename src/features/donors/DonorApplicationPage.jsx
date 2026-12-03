import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, CheckCircle, MapPin, ShieldCheck, Timer, XCircle } from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../../firebase/config";
import { useDonationSettings } from "../../hooks/useDonationSettings";
import DonationIntervalModal from "./DonationIntervalModal";
import { useAuth } from "../../context/useAuth";
import { SecureFileLink } from "../../components/common/SecureFile";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { subscribeToDonorApplication, updateDonorStatus } from "../../services/firestore/donorService";
import { timeLabel } from "../../services/firestore/appointmentSlots";
import DonorCancellationReview from "./DonorCancellationReview";
import DonorParticipationPanel from "./DonorParticipationPanel";
import { DONOR_STAGES, applicationStatusOf, donorNameOf, donorNextStepOf, donorStageOf, donorTabOf } from "./donorJourney";

const QUESTIONS = [
  ["1", "Do you feel well and healthy today?"],
  ["2", "Have you ever been refused as a blood donor or told not to donate?"],
  ["3", "In the last 12 hours, have you consumed alcohol?"],
  ["4", "In the past 4 weeks, have you taken medications or vaccinations?"],
  ["5", "In the past 3 months, have you donated whole blood, platelets, or plasma?"],
  ["6", "In the past 12 months, have you had surgery, dental extraction, tattoo, or piercing?"],
  ["7", "Have you had sexual contact involving potential high-risk exposure?"],
  ["8", "Have you had jaundice, hepatitis, or contact with someone who had hepatitis?"],
  ["9", "Have you taken prohibited drugs orally, nasally, or by injection?"],
  ["10", "Have you tested positive for HIV, hepatitis, syphilis, or malaria?"],
  ["11", "For females: Are you currently pregnant, or have you ever been pregnant?"],
];

const STATUS_PILL = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  rejected: "bg-rose-100 text-rose-800",
  cancellation_requested: "bg-amber-200 text-amber-900",
  cancelled: "bg-gray-200 text-gray-700",
};
const STEP_TONES = {
  amber: "border-l-amber-500 bg-amber-50/60",
  sky: "border-l-sky-500 bg-sky-50/60",
  teal: "border-l-teal-500 bg-teal-50/60",
  gray: "border-l-gray-400 bg-gray-50",
};

const toDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};
const formatDate = (value, withTime = false) => {
  const d = toDate(value);
  return d
    ? d.toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) })
    : "Not given";
};
const yesNo = (v) => (v === true || String(v).toLowerCase() === "yes" ? "Yes" : v === false || String(v).toLowerCase() === "no" ? "No" : "Not answered");

function Stepper({ donor }) {
  const { current, ending, done, flag } = donorStageOf(donor);
  const stages = ending ? [...DONOR_STAGES.slice(0, current + 1), ending] : DONOR_STAGES;
  return (
    <nav aria-label="Donor journey" className="rounded-2xl border border-gray-200 bg-white px-5 py-4">
      <ol className="flex items-start">
        {stages.map((label, index) => {
          const isEnding = Boolean(ending) && index === stages.length - 1;
          const isDone = done ? true : index < current;
          const isCurrent = !done && !isEnding && index === current;
          const dot = isEnding
            ? "bg-gray-500 text-white"
            : isDone
              ? "bg-emerald-600 text-white"
              : isCurrent
                ? "bg-[#2E7D32] text-white ring-4 ring-emerald-100"
                : "border-2 border-gray-200 bg-white text-gray-400";
          return (
            <li key={label} className="relative flex flex-1 flex-col items-center text-center" aria-current={isCurrent ? "step" : undefined}>
              {index > 0 && <span aria-hidden="true" className={`absolute right-1/2 top-3.5 h-0.5 w-full ${isDone || isCurrent || isEnding ? "bg-emerald-500" : "bg-gray-200"}`} />}
              <span className={`relative z-10 grid h-7 w-7 place-items-center rounded-full text-xs font-bold ${dot}`}>{isDone ? <Check size={14} /> : index + 1}</span>
              <span className={`mt-2 text-xs ${isCurrent || isEnding ? "font-bold text-gray-900" : isDone ? "font-medium text-gray-700" : "text-gray-400"}`}>{label}</span>
              {(isCurrent || (done && index === stages.length - 1)) && flag && (
                <span className="mt-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">{flag}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const Card = ({ title, icon, children }) => (
  <section className="rounded-2xl border border-gray-200 bg-white p-4">
    <h3 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-gray-900">
      {icon}
      {title}
    </h3>
    {children}
  </section>
);
const Field = ({ label, children }) => (
  <div className="min-w-0">
    <dt className="text-[11px] font-medium text-gray-500">{label}</dt>
    <dd className="mt-0.5 break-words text-sm font-medium text-gray-900">{children || <span className="text-gray-400">Not given</span>}</dd>
  </div>
);

const AVAILABILITY = {
  pending_lab: ["Waiting for lab", "bg-amber-100 text-amber-900"],
  available: ["Available for matching", "bg-emerald-100 text-emerald-800"],
  assigned: ["Assigned to a request", "bg-sky-100 text-sky-800"],
  released: ["Released", "bg-blue-100 text-blue-800"],
  prc_stock: ["Moved to PRC stock", "bg-violet-100 text-violet-800"],
  not_usable: ["Not usable", "bg-gray-200 text-gray-700"],
};

/** "Go to" button for a step done on its own page (one home per step). */
const GoTo = ({ to, children }) => (
  <Link to={to} className="inline-flex w-fit items-center gap-1.5 rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800">
    {children} <ArrowRight size={15} />
  </Link>
);

/**
 * /donors/applications/:donorId — the one donor page (opened from every
 * Donors list): where they are on the Official Workflow journey (§3), the
 * next step for PRC (done here only for the application review,
 * cancellation and stop requests; every other step links to its own page),
 * then Application, Visits, Donations and History.
 */
export default function DonorApplicationPage() {
  const { donorId } = useParams();
  const location = useLocation();
  const { currentUser } = useAuth();
  // The loaded application for one donorId (undefined while loading, null when gone).
  const [loaded, setLoaded] = useState({ id: null, donor: undefined });
  const [section, setSection] = useState("application");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // "approve" | "reject"
  const [reason, setReason] = useState("");
  const [reapply, setReapply] = useState(null);
  const [donations, setDonations] = useState([]);
  const [intervalOpen, setIntervalOpen] = useState(false);
  const { settings } = useDonationSettings();

  // This donor's donation records (Official Workflow §3.5-§3.6).
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "donations"), where("donorId", "==", donorId)),
        (snap) => setDonations(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((x, y) => String(y.collectionDate).localeCompare(String(x.collectionDate)))),
        () => setDonations([])
      ),
    [donorId]
  );

  // Only this application, live (with its account's ID status). Loading
  // every donor here made the page slow (2 extra reads per donor).
  useEffect(
    () =>
      subscribeToDonorApplication(
        donorId,
        (data) => setLoaded({ id: donorId, donor: data }),
        () => setError("Could not load the application.")
      ),
    [donorId]
  );
  const donor = loaded.id === donorId ? loaded.donor : undefined;
  // Back to the list the donor was opened from (Applications by default).
  const backTo = location.state?.back || `/donors${location.state?.from || ""}`;

  if (donor === undefined) return <LoadingSpinner />;
  if (!donor) {
    return (
      <div className="mx-auto max-w-md space-y-3 py-16 text-center">
        <p className="text-lg font-bold text-gray-900">This application no longer exists</p>
        <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#2E7D32] hover:underline">
          <ArrowLeft size={16} /> All donor applications
        </Link>
      </div>
    );
  }

  const status = applicationStatusOf(donor);
  const tab = donorTabOf(donor);
  const next = donorNextStepOf(donor);
  const a = donor.appointment || {};
  const flash = (message) => {
    setNotice(message);
    setError("");
    setTimeout(() => setNotice(""), 6000);
  };
  const runAction = async (action, message) => {
    setBusy(true);
    setError("");
    const result = await action();
    setBusy(false);
    if (result?.success === false) {
      setError(result.error || "Something went wrong.");
      return false;
    }
    setDialog(null);
    setReason("");
    setReapply(null);
    flash(message);
    return true;
  };

  const btn = "inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50";
  const nextBody = () => {
    if (tab === "review")
      return (
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setDialog("approve")} className={`${btn} bg-emerald-700 text-white`}>
            <CheckCircle size={16} /> Approve application
          </button>
          <button onClick={() => setDialog("reject")} className={`${btn} border border-rose-200 bg-white text-rose-700`}>
            <XCircle size={16} /> Reject
          </button>
          <p className="w-full text-xs text-gray-600">Check the eligibility answers and the ID below. Approval does not make them a donor yet: appointment, screening and donation come next.</p>
        </div>
      );
    if (tab === "cancellation") return <DonorCancellationReview donor={donor} onDone={flash} />;
    if (tab === "appointment")
      return (
        <div className="space-y-3 text-sm">
          {a.status && ["requested", "scheduled"].includes(a.status) ? (
            <p className="text-gray-800">
              {a.status === "requested" ? "Booking waiting for PRC to confirm" : `Visit confirmed for ${formatDate(a.date)}, ${a.time || timeLabel(a.startTime, a.endTime)}`}.
            </p>
          ) : (
            <p className="text-gray-700">
              The donor can book a visit in the app, or walk in.{a.status && a.reason ? ` Last booking: ${a.status} (${a.reason}).` : ""}
            </p>
          )}
          <GoTo to="/donors/appointments">{a.status === "requested" ? "Confirm on Appointments" : "Appointments (bookings and walk-ins)"}</GoTo>
        </div>
      );
    if (tab === "screening")
      return (
        <div className="space-y-3 text-sm">
          <p className="text-gray-700">
            {donor.lastScreening?.result === "deferred"
              ? `Deferred${donor.lastScreening.deferredUntil ? ` until ${donor.lastScreening.deferredUntil}` : ""}. Waiting for the next visit.`
              : "Record the blood type, screening and donation for this visit."}
          </p>
          <GoTo to="/donors/screening">Screening & Collection</GoTo>
        </div>
      );
    if (tab === "active")
      return (
        <div className="space-y-3 text-sm">
          <p className="text-gray-700">
            Active since {formatDate(donor.activatedAt)} · {Number(donor.donationCount) || donations.length} donation(s) · next eligible donation {donor.nextEligibleDonationDate || "not set"}.
          </p>
          <DonorParticipationPanel donor={donor} onDone={flash} />
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setIntervalOpen(true)} className={`${btn} border border-gray-300 bg-white text-gray-800`}>
              <Timer size={16} /> Donation interval
            </button>
            {donations.some((d) => d.availabilityStatus === "pending_lab") && <GoTo to="/donors/donations">Lab result on Donations</GoTo>}
          </div>
        </div>
      );
    return (
      <div className="text-sm text-gray-700">
        {donor.rejectionReason && <p>Reason given: {donor.rejectionReason}</p>}
        {donor.cancellationRequest?.reason && <p>Applicant's reason: {donor.cancellationRequest.reason}</p>}
        {donor.withdrawalRequest?.reason && <p>Donor's reason for stopping: {donor.withdrawalRequest.reason}</p>}
      </div>
    );
  };

  const answers = donor.eligibilityAnswers || {};
  const id = donor.idVerification || {};
  const history = [
    ["Applied", donor.appliedForDonorAt || donor.createdAt],
    [status === "rejected" ? "Rejected by PRC" : "Approved by PRC", status !== "pending" && donor.reviewedAt ? donor.reviewedAt : null],
    ...(donor.cancellationHistory || []).map((c) => [`Cancellation request ${c.status}${c.decisionNote ? `: ${c.decisionNote}` : ""}`, c.decidedAt]),
    [a.type === "walk_in" ? "Walk-in visit" : `Appointment ${a.status || ""}`, a.status ? a.decidedAt || a.date : null],
    [`Screening: ${donor.screeningStatus || ""}`, donor.screening?.screenedAt],
    ["Blood collected", donor.collectionStatus === "completed" ? donor.collection?.date || donor.collection?.collectedAt : null],
    ["Activated as a donor", donor.activatedAt],
    ["Stopped being a donor", donor.withdrawnAt],
  ]
    .filter(([, when]) => when)
    .map(([label, when]) => ({ label, when, sort: toDate(when)?.getTime() || 0 }))
    .sort((x, y) => x.sort - y.sort);

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="space-y-3">
        <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-600 hover:text-[#2E7D32]">
          <ArrowLeft size={16} /> Back
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold text-gray-900">{donorNameOf(donor)}</h1>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_PILL[status] || "bg-gray-100 text-gray-700"}`}>{status.replace(/_/g, " ")}</span>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              Applied {formatDate(donor.appliedForDonorAt || donor.createdAt)} · {donor.email || "no email"} · {donor.mobileNo || "no mobile"}
            </p>
          </div>
          <span
            className="rounded-full border border-red-100 bg-red-50 px-3 py-1 text-sm font-extrabold text-[#B71C1C]"
            title={donor.confirmedBloodType ? "PRC-confirmed blood type" : "Blood type on the application (not confirmed by PRC yet)"}
          >
            {donor.confirmedBloodType || donor.bloodType || "Blood type ?"}
            {donor.confirmedBloodType ? " ✓" : ""}
          </span>
        </div>
      </header>

      <Stepper donor={donor} />

      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{notice}</p>}
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

      <section aria-labelledby="next-step" className={`rounded-2xl border border-gray-200 border-l-[6px] p-5 ${STEP_TONES[next.tone] || STEP_TONES.gray}`}>
        <p className="text-xs font-semibold text-gray-500">Next step for PRC</p>
        <h2 id="next-step" className="mt-1 text-lg font-bold text-gray-900">{next.text}</h2>
        <div className="mt-4">{nextBody()}</div>
      </section>

      <div>
        <div role="tablist" className="flex gap-1 border-b border-gray-200">
          {[
            ["application", "Application"],
            ["visits", "Visits"],
            ["donations", `Donations (${donations.length})`],
            ["history", "History"],
          ].map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={section === value}
              onClick={() => setSection(value)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold ${section === value ? "border-[#2E7D32] text-[#2E7D32]" : "border-transparent text-gray-500 hover:text-gray-900"}`}
            >
              {label}
            </button>
          ))}
        </div>

        {section === "application" && (
          <div className="grid gap-4 pt-5 lg:grid-cols-2">
            <div className="space-y-4">
              <Card title="Personal information">
                <dl className="grid grid-cols-2 gap-3">
                  <Field label="Birthday">{formatDate(donor.birthday)}</Field>
                  <Field label="Age">{donor.age}</Field>
                  <Field label="Sex">{donor.sex}</Field>
                  <Field label="Civil status">{donor.civilStatus}</Field>
                  <Field label="Nationality">{donor.nationality}</Field>
                  <Field label="Religion">{donor.religion}</Field>
                  <Field label="Education">{donor.education}</Field>
                  <Field label="Occupation">{donor.occupation}</Field>
                </dl>
              </Card>
              <Card title="Address and contact" icon={<MapPin size={15} />}>
                <dl className="grid grid-cols-2 gap-3">
                  <Field label="Permanent address">{donor.permanentAddress}</Field>
                  <Field label="Office address">{donor.officeAddress}</Field>
                  <Field label="Mobile">{donor.mobileNo}</Field>
                  <Field label="Telephone">{donor.telephone}</Field>
                </dl>
              </Card>
              <Card title="Donation history (applicant-reported)">
                <dl className="grid grid-cols-2 gap-3">
                  <Field label="Last donation">{formatDate(donor.lastDonationDate || donor.selfReportedLastDonationDate)}</Field>
                  <Field label="Blood type on the form">{donor.bloodType}</Field>
                </dl>
              </Card>
              <Card title="Verified ID" icon={<ShieldCheck size={15} />}>
                {id.frontIdImageUrl || id.backIdImageUrl ? (
                  <div className="flex flex-wrap gap-2">
                    {id.frontIdImageUrl && (
                      <SecureFileLink value={id.frontIdImageUrl} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700">
                        View front of ID
                      </SecureFileLink>
                    )}
                    {id.backIdImageUrl && (
                      <SecureFileLink value={id.backIdImageUrl} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700">
                        View back of ID
                      </SecureFileLink>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">No ID images on file.</p>
                )}
                <p className="mt-2 text-xs text-gray-500">Identity is verified automatically by the system (Official Workflow §9); PRC checks the ID belongs to this applicant.</p>
              </Card>
            </div>
            <Card title="Eligibility answers (self-reported)">
              <ul className="divide-y divide-gray-100 text-sm">
                {QUESTIONS.map(([key, question]) => {
                  const answer = yesNo(answers[key] ?? answers[Number(key)]);
                  const flagged = key === "1" ? answer === "No" : answer === "Yes";
                  return (
                    <li key={key} className="flex items-start justify-between gap-4 py-2">
                      <span>{question}</span>
                      <strong className={`shrink-0 ${flagged ? "text-rose-700" : "text-gray-900"}`}>{answer}</strong>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 text-xs text-gray-500">Answers in red need a closer look at screening. They do not replace PRC's medical screening.</p>
            </Card>
          </div>
        )}

        {section === "visits" && (
          <div className="grid gap-4 pt-5 md:grid-cols-2">
            <Card title="Current or last visit">
              {a.status ? (
                <dl className="grid grid-cols-2 gap-3">
                  <Field label="Type">{a.type === "walk_in" ? "Walk-in" : "Booked visit"}</Field>
                  <Field label="Status">{String(a.status).replace(/_/g, " ")}</Field>
                  <Field label="Day">{a.date ? formatDate(a.date) : "Set when PRC confirms"}</Field>
                  <Field label="Time">{a.time || (a.startTime ? timeLabel(a.startTime, a.endTime) : "")}</Field>
                  {a.reason && <Field label="Reason / note">{a.reason}</Field>}
                </dl>
              ) : (
                <p className="text-sm text-gray-500">No visit booked or recorded yet.</p>
              )}
            </Card>
            <Card title="Last screening">
              {donor.lastScreening || donor.screening ? (
                <dl className="grid grid-cols-2 gap-3">
                  <Field label="Result">{{ eligible: "Passed", deferred: "Deferred", ineligible: "Not eligible" }[(donor.lastScreening || donor.screening).result] || (donor.lastScreening || donor.screening).result}</Field>
                  <Field label="Date">{(donor.lastScreening || {}).date || formatDate((donor.screening || {}).screenedAt)}</Field>
                  <Field label="PRC-confirmed blood type">{donor.confirmedBloodType}</Field>
                  {donor.lastScreening?.deferredUntil && <Field label="Can come back from">{donor.lastScreening.deferredUntil}</Field>}
                  {(donor.lastScreening || donor.screening).notes && <Field label="PRC notes">{(donor.lastScreening || donor.screening).notes}</Field>}
                </dl>
              ) : (
                <p className="text-sm text-gray-500">Not screened yet.</p>
              )}
            </Card>
          </div>
        )}

        {section === "donations" && (
          <div className="pt-5">
            {donations.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">No donations recorded yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 text-left text-xs font-semibold text-gray-500">
                    <tr>
                      <th className="px-4 py-2">Collected</th>
                      <th className="px-4 py-2">Type</th>
                      <th className="px-4 py-2">Units</th>
                      <th className="px-4 py-2">Next eligible</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2">Request</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {donations.map((d) => {
                      const [label, style] = AVAILABILITY[d.availabilityStatus] || [d.availabilityStatus || "—", "bg-gray-100 text-gray-700"];
                      return (
                        <tr key={d.id}>
                          <td className="px-4 py-2">{formatDate(d.collectionDate)}</td>
                          <td className="px-4 py-2 font-bold text-[#B71C1C]">{d.confirmedBloodType}</td>
                          <td className="px-4 py-2 tabular-nums">{d.units}</td>
                          <td className="px-4 py-2">{formatDate(d.nextEligibleDonationDate)}</td>
                          <td className="px-4 py-2">
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${style}`}>{label}</span>
                          </td>
                          <td className="px-4 py-2">
                            {d.allocatedRequestId ? (
                              <Link to={`/blood-requests/${d.allocatedRequestId}`} className="font-semibold text-[#2E7D32] hover:underline">
                                Open request
                              </Link>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {section === "history" && (
          <div className="pt-5">
            <ol className="relative space-y-4 rounded-2xl border border-gray-200 bg-white p-5 pl-9">
              {history.length === 0 && <li className="text-sm text-gray-500">No recorded activity yet.</li>}
              {history.map((h) => (
                <li key={`${h.label}-${h.sort}`} className="relative">
                  <span className="absolute -left-[22px] top-1.5 h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  <p className="text-sm font-semibold text-gray-900">{h.label}</p>
                  <p className="text-xs text-gray-500">{formatDate(h.when, true)}</p>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      {intervalOpen && (
        <DonationIntervalModal
          donor={donor}
          settings={settings}
          onClose={() => setIntervalOpen(false)}
          onSaved={(message) => {
            setIntervalOpen(false);
            flash(message || "Donation interval saved.");
          }}
        />
      )}

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-gray-900">
              {dialog === "approve" ? "Approve this application?" : "Reject this application"}
            </h3>
            {dialog === "approve" ? (
              <p className="text-sm text-gray-600">The applicant is notified and can book an appointment or walk in for screening.</p>
            ) : (
              <textarea
                rows={3}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason the applicant will see"
                className="w-full rounded-xl border border-gray-300 p-2.5 text-sm"
              />
            )}
            {dialog === "reject" && (
              <fieldset className="text-sm">
                <legend className="font-semibold text-gray-800">May the applicant apply again?</legend>
                <div className="mt-1 flex gap-4">
                  {[
                    [true, "Yes"],
                    [false, "No"],
                  ].map(([value, label]) => (
                    <label key={label} className="inline-flex items-center gap-1.5">
                      <input type="radio" name="reapply" checked={reapply === value} onChange={() => setReapply(value)} /> {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}
            <div className="flex gap-2 pt-1">
              <button onClick={() => setDialog(null)} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold">
                Back
              </button>
              <button
                disabled={busy || (dialog === "reject" && (!reason.trim() || reapply === null))}
                onClick={() =>
                  dialog === "approve"
                    ? runAction(() => updateDonorStatus(donor.id, "approved", currentUser), "Application approved. The applicant is notified.")
                    : runAction(() => updateDonorStatus(donor.id, "rejected", currentUser, reason, reapply), "Application rejected. The applicant sees your reason.")
                }
                className={`flex-1 rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${dialog === "approve" ? "bg-emerald-700" : "bg-rose-600"}`}
              >
                {busy ? "Saving..." : dialog === "approve" ? "Approve" : "Reject application"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
