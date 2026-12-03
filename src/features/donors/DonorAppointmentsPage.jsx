import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Bell, BellOff, CalendarClock, Check, ChevronLeft, ChevronRight, Lock, Trash2, Unlock, X } from "lucide-react";
import { useAuth } from "../../context/useAuth";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import { updateDonorAppointmentStatus } from "../../services/firestore/donorService";
import {
  BookingStatus,
  addDays,
  approveBooking,
  cancelBooking,
  cancelDay,
  cancelSlot,
  declineBooking,
  deleteSlot,
  phToday,
  reminderStatusOf,
  setDayLimits,
  setSlotOpen,
  subscribeToBookings,
  subscribeToSlots,
  timeLabel,
  isOpenBooking,
  moveBooking,
  moveTargets,
  visitDayFor,
  walkInPlacesOf,
} from "../../services/firestore/appointmentSlots";
import { donorNameOf } from "./donorJourney";
import { donorBloodTypeLabel } from "../../services/firestore/donations";
import OpeningDays from "./OpeningDays";
import WalkInRecorder from "./WalkInRecorder";

const VIEWS = [
  { id: "schedule", label: "Schedule" },
  { id: "confirm", label: "To confirm" },
  { id: "slots", label: "Opening days" },
  { id: "history", label: "History" },
];
const STATUS_STYLE = {
  requested: "bg-amber-100 text-amber-900",
  scheduled: "bg-emerald-100 text-emerald-800",
  completed: "bg-blue-100 text-blue-800",
  no_show: "bg-rose-100 text-rose-800",
  declined: "bg-gray-200 text-gray-700",
  cancelled: "bg-gray-200 text-gray-700",
};
const STATUS_LABEL = { requested: "To confirm", scheduled: "Confirmed", completed: "Completed", no_show: "No-show", declined: "Declined", cancelled: "Cancelled" };

const dayLabel = (date, opts = { weekday: "short", month: "short", day: "numeric" }) => new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", opts);
const statusOf = (donor) => String(donor.appointment?.status || "").toLowerCase();
/** Monday of the week that contains `date` ("YYYY-MM-DD"). */
const mondayOf = (date) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

/** A reason prompt for decline / cancel / emergency / change of day.
 * With `choices` ([{ id, label }]) PRC also picks one (the new day). */
function ReasonDialog({ title, help, button, choices, onCancel, onConfirm, busy }) {
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState(choices?.[0]?.id || "");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="text-lg font-bold text-gray-900">{title}</h3>
        <p className="text-sm text-gray-600">{help}</p>
        {choices && (
          choices.length === 0 ? (
            <p className="rounded-xl bg-amber-50 p-2.5 text-sm text-amber-800">No open day with a free booking place. Open a day or change a day's places first.</p>
          ) : (
            <label className="block text-xs font-semibold text-gray-700">
              New day
              <select value={choice} onChange={(e) => setChoice(e.target.value)} className="mt-1 block w-full rounded-xl border border-gray-300 p-2.5 text-sm">
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </label>
          )
        )}
        <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason the donor will see" className="w-full rounded-xl border border-gray-300 p-2.5 text-sm" />
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold">
            Back
          </button>
          <button onClick={() => onConfirm(reason, choice)} disabled={busy || !reason.trim() || (choices && !choice)} className="flex-1 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "Saving..." : button}
          </button>
        </div>
      </div>
    </div>
  );
}

/** "App bookings 3 / 5" with a small fill bar. */
function PlacesHeader({ label, used, limit, tone }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  const full = used >= limit;
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-bold text-gray-900">{label}</span>
        <span className={`tabular-nums font-semibold ${full ? "text-rose-700" : "text-gray-700"}`}>
          {used} / {limit}
          {full ? " · full" : ""}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100">
        <div className={`h-full ${full ? "bg-rose-500" : tone === "sky" ? "bg-sky-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Change one day's booking and walk-in places. */
function LimitsEditor({ slot, busy, onCancel, onSave }) {
  const [capacity, setCapacity] = useState(slot.capacity || 0);
  const [walkInCapacity, setWalkInCapacity] = useState(walkInPlacesOf(slot).limit);
  const field = "mt-1 block w-24 rounded-lg border border-gray-300 px-2 py-1.5 text-sm";
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3 rounded-xl bg-gray-50 p-3">
      <label className="text-xs font-semibold text-gray-700">
        Booking places
        <input type="number" min={slot.booked || 0} max={100} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} className={field} />
      </label>
      <label className="text-xs font-semibold text-gray-700">
        Walk-in places
        <input type="number" min={slot.walkIns || 0} max={100} value={walkInCapacity} onChange={(e) => setWalkInCapacity(Number(e.target.value))} className={field} />
      </label>
      <button disabled={busy} onClick={() => onSave({ capacity, walkInCapacity })} className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
        {busy ? "Saving..." : "Save places"}
      </button>
      <button onClick={onCancel} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-600">
        Back
      </button>
    </div>
  );
}

/** The day-before reminder state of a confirmed booking. */
function ReminderTag({ appointment, today }) {
  const r = reminderStatusOf(appointment, today);
  if (!r) return null;
  const Icon = r.state === "none" ? BellOff : Bell;
  const style = r.state === "sent" ? "text-emerald-700" : r.state === "none" ? "text-gray-500" : "text-sky-700";
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${style}`} title="The donor's day-before notification">
      <Icon size={12} /> {r.text}
    </span>
  );
}

/**
 * Appointment Management (Official Workflow §6.2 #4), laid out as PRC works:
 * pick a day, see each slot with its donors, confirm bookings, record the
 * outcome. Confirmed donors get the day-before reminder automatically.
 */
export default function DonorAppointmentsPage() {
  const { currentUser } = useAuth();
  const today = phToday();
  const [view, setView] = useState("schedule");
  // Philippine time "HH:mm" when the page opened (for Came in / No-show).
  const [nowTime] = useState(() => new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16));
  const [day, setDay] = useState(today);
  const [weekStart, setWeekStart] = useState(() => mondayOf(today));
  const [onlyToConfirm, setOnlyToConfirm] = useState(false);
  const [donors, setDonors] = useState(null);
  const [slots, setSlots] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [prompt, setPrompt] = useState(null);
  const [limitsFor, setLimitsFor] = useState("");
  const [extraDate, setExtraDate] = useState("");

  useEffect(() => {
    const stopBookings = subscribeToBookings(setDonors, () => setError("Unable to load appointments. Check Firestore permissions and refresh."));
    const stopSlots = subscribeToSlots(today, setSlots, () => setError("Unable to load slots."));
    return () => {
      stopBookings();
      stopSlots();
    };
  }, [today]);

  const flash = (message) => {
    setNotice(message);
    setError("");
    setTimeout(() => setNotice(""), 6000);
  };
  const run = async (id, action, success) => {
    setBusyId(id);
    const result = await action();
    setBusyId("");
    if (!result?.success) setError(result?.error || "Something went wrong.");
    else flash(typeof success === "function" ? success(result) : success);
    return result;
  };

  // One day's times and bookings.
  const statsFor = useMemo(
    () => (date) => {
      const daySlots = slots.filter((s) => s.date === date);
      const bookings = (donors || []).filter((d) => d.appointment?.date === date && d.appointment?.type !== "walk_in");
      return {
        date,
        slots: daySlots,
        toConfirm: bookings.filter((d) => statusOf(d) === BookingStatus.requested).length,
        confirmed: bookings.filter((d) => statusOf(d) === BookingStatus.scheduled).length,
        open: daySlots.filter((s) => s.status === "open").reduce((n, s) => n + Math.max(0, (s.capacity || 0) - (s.booked || 0)), 0),
        cancelled: daySlots.length > 0 && daySlots.every((s) => s.status === "cancelled"),
        booked: daySlots.filter((s) => s.status !== "cancelled").reduce((n, s) => n + (s.booked || 0), 0),
        capacity: daySlots.filter((s) => s.status !== "cancelled").reduce((n, s) => n + (s.capacity || 0), 0),
        walkIns: daySlots.filter((s) => s.status !== "cancelled").reduce((n, s) => n + walkInPlacesOf(s).used, 0),
        walkInCapacity: daySlots.filter((s) => s.status !== "cancelled").reduce((n, s) => n + walkInPlacesOf(s).limit, 0),
      };
    },
    [slots, donors]
  );
  // The next 7 days (top summary boxes) and the week on screen.
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => statsFor(addDays(today, i))), [statsFor, today]);
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => statsFor(addDays(weekStart, i))), [statsFor, weekStart]);
  const pickDay = (date) => {
    setDay(date);
    setWeekStart(mondayOf(date));
  };

  const toConfirm = useMemo(
    () => (donors || []).filter((d) => statusOf(d) === BookingStatus.requested && isOpenBooking(d.appointment, today)).sort((a, b) => `${a.appointment.date || ""}${a.appointment.startTime || ""}`.localeCompare(`${b.appointment.date || ""}${b.appointment.startTime || ""}`)),
    [donors, today]
  );
  const history = useMemo(
    () =>
      (donors || [])
        .filter((d) => !isOpenBooking(d.appointment, today))
        .sort((a, b) => `${b.appointment?.date}${b.appointment?.startTime}`.localeCompare(`${a.appointment?.date}${a.appointment?.startTime}`)),
    [donors, today]
  );

  if (donors === null) return <LoadingSpinner />;

  const selected = statsFor(day);
  const weekConfirmed = days.reduce((n, d) => n + d.confirmed, 0);
  const weekOpen = days.reduce((n, d) => n + d.open, 0);
  // The day a confirmation sets right now: the next open day with a place.
  const visitDay = visitDayFor(slots, today);
  const btn = "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50";

  const confirmPrompt = async (reason, choice) => {
    const { kind, id } = prompt;
    const actions = {
      move: () => moveBooking(id, currentUser, choice, reason),
      decline: () => declineBooking(id, currentUser, reason),
      cancel: () => cancelBooking(id, currentUser, reason),
      cancelSlot: () => cancelSlot(id, currentUser, reason),
      cancelDay: () => cancelDay(id, currentUser, reason),
    };
    const messages = {
      move: (r) => `Visit moved to ${dayLabel(r.visitDate, { weekday: "long", month: "long", day: "numeric" })}. The donor is notified.`,
      decline: "Booking declined. The donor is notified.",
      cancel: "Appointment cancelled. The donor is notified.",
      cancelSlot: (r) => `Slot cancelled. ${r.donorsCancelled} donor(s) notified.`,
      cancelDay: (r) => `${r.slotsCancelled} slot(s) cancelled. ${r.donorsCancelled} donor(s) notified.`,
    };
    const result = await run(id, actions[kind], messages[kind]);
    if (result?.success) setPrompt(null);
  };

  /** One donor in a slot, with the actions for their booking. */
  const DonorLine = ({ donor }) => {
    const a = donor.appointment || {};
    const status = statusOf(donor);
    const past = a.date < today || (a.date === today && (a.startTime || "") <= nowTime);
    return (
      <li className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <Link to={`/donors/applications/${donor.id}`} className="font-semibold text-gray-900 hover:text-[#2E7D32] hover:underline">
            {donorNameOf(donor)}
          </Link>
          <span className="ml-2 text-xs font-bold text-[#B71C1C]">{donorBloodTypeLabel(donor)}</span>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status] || "bg-gray-100"}`}>{STATUS_LABEL[status] || status}</span>
            <ReminderTag appointment={a} today={today} />
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {status === BookingStatus.requested && (
            <>
              <button
                disabled={!!busyId || (!a.slotId && !visitDay)}
                onClick={() =>
                  run(donor.id, () => approveBooking(donor.id, currentUser, a.slotId ? "" : visitDay?.id), (r) =>
                    r.visitDate ? `Confirmed. ${donorNameOf(donor)} is told to come on ${dayLabel(r.visitDate, { weekday: "long", month: "long", day: "numeric" })}.` : "Booking confirmed. The donor is notified."
                  )
                }
                className={`${btn} bg-emerald-700 text-white`}
              >
                <Check size={13} /> Confirm
              </button>
              <button disabled={!!busyId} onClick={() => setPrompt({ kind: "decline", id: donor.id, title: "Decline booking", help: "The place is freed. The donor can book another time or walk in.", button: "Decline booking" })} className={`${btn} border border-rose-200 text-rose-700`}>
                <X size={13} /> Decline
              </button>
            </>
          )}
          {status === BookingStatus.scheduled && past && (
            <>
              <button disabled={!!busyId} onClick={() => run(donor.id, () => updateDonorAppointmentStatus(donor.id, "completed", currentUser), "Visit recorded. Continue on Screening & Collection.")} className={`${btn} bg-blue-700 text-white`}>
                Came in
              </button>
              <button disabled={!!busyId} onClick={() => run(donor.id, () => updateDonorAppointmentStatus(donor.id, "no_show", currentUser), "Marked as no-show.")} className={`${btn} border border-amber-200 text-amber-800`}>
                No-show
              </button>
            </>
          )}
          {status === BookingStatus.scheduled && !past && (
            <span className="self-center text-[11px] text-gray-500">
              Came in / No-show from {a.date === today ? timeLabel(a.startTime) : `${dayLabel(a.date)}, ${timeLabel(a.startTime)}`}
            </span>
          )}
          {status === BookingStatus.scheduled && !past && (
            <button
              disabled={!!busyId}
              onClick={() =>
                setPrompt({
                  kind: "move",
                  id: donor.id,
                  title: "Change visit day",
                  help: "The visit stays confirmed. The old place is freed and the donor is notified of the new day with your reason.",
                  button: "Change day",
                  choices: moveTargets(slots, a, today).map((s) => ({
                    id: s.id,
                    label: `${dayLabel(s.date, { weekday: "short", month: "short", day: "numeric" })}, ${timeLabel(s.startTime, s.endTime)} (${(s.capacity || 0) - (s.booked || 0)} free)`,
                  })),
                })
              }
              className={`${btn} border border-sky-200 text-sky-800`}
            >
              <CalendarClock size={13} /> Change day
            </button>
          )}
          {status === BookingStatus.scheduled && !past && (
            <button disabled={!!busyId} onClick={() => setPrompt({ kind: "cancel", id: donor.id, title: "Cancel appointment", help: "The donor is notified with your reason and can book again.", button: "Cancel appointment" })} className={`${btn} border border-gray-300 text-gray-700`}>
              Cancel
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <section className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-1 items-center gap-3">
          <div className="rounded-xl bg-emerald-50 p-3 text-[#2E7D32]">
            <CalendarClock size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-extrabold text-gray-900">Appointments</h1>
            <p className="text-sm text-gray-600">PRC is open Monday to Friday, 8 AM to 3 PM. Each day has 5 places for app bookings and 5 for walk-ins. PRC confirms every booking; confirmed donors get a reminder the day before.</p>
          </div>
        </div>
        {/* Walk-ins are recorded here, where PRC handles every visit. */}
        <WalkInRecorder onDone={flash} />
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["To confirm", toConfirm.length, toConfirm.length ? "text-amber-700" : "text-gray-900", () => setView("confirm")],
          ["Today", days[0].confirmed + days[0].toConfirm, "text-gray-900", () => { setView("schedule"); pickDay(today); }],
          ["Confirmed next 7 days", weekConfirmed, "text-gray-900", () => setView("schedule")],
          ["Booking places left, next 7 days", weekOpen, weekOpen ? "text-gray-900" : "text-rose-700", () => setView(weekOpen ? "schedule" : "slots")],
        ].map(([label, value, tone, onClick]) => (
          <button key={label} onClick={onClick} className="rounded-2xl border border-gray-200 bg-white px-4 py-3 text-left hover:border-emerald-300">
            <dt className="text-xs font-medium text-gray-500">{label}</dt>
            <dd className={`text-2xl font-black tabular-nums ${tone}`}>{value}</dd>
          </button>
        ))}
      </dl>

      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle size={18} /> {error}
        </div>
      )}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{notice}</p>}

      <div role="tablist" className="flex gap-1 border-b border-gray-200">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} onClick={() => setView(v.id)} className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold ${view === v.id ? "border-[#2E7D32] text-[#2E7D32]" : "border-transparent text-gray-500 hover:text-gray-900"}`}>
            {v.label}
            {v.id === "confirm" && toConfirm.length > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[11px] text-white">{toConfirm.length}</span>}
          </button>
        ))}
      </div>

      {view === "schedule" && (
        <div className="space-y-4">
          {/* Week bar: move week by week, jump to today / tomorrow. */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-gray-200 bg-white px-4 py-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setWeekStart(addDays(weekStart, -7))}
                disabled={weekStart <= mondayOf(today)}
                aria-label="Previous week"
                className="grid h-8 w-8 place-items-center rounded-full border border-gray-200 text-gray-700 disabled:opacity-30"
              >
                <ChevronLeft size={16} />
              </button>
              <p className="min-w-[180px] text-center text-sm font-bold text-gray-900">
                {dayLabel(weekStart, { month: "short", day: "numeric" })} – {dayLabel(addDays(weekStart, 6), { month: "short", day: "numeric", year: "numeric" })}
              </p>
              <button onClick={() => setWeekStart(addDays(weekStart, 7))} aria-label="Next week" className="grid h-8 w-8 place-items-center rounded-full border border-gray-200 text-gray-700">
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {[
                ["Today", today],
                ["Tomorrow", addDays(today, 1)],
              ].map(([label, date]) => (
                <button key={label} onClick={() => pickDay(date)} className={`rounded-full px-3 py-1 text-xs font-semibold ${day === date ? "bg-[#2E7D32] text-white" : "border border-gray-200 text-gray-700 hover:bg-gray-50"}`}>
                  {label}
                </button>
              ))}
              <label className="ml-2 inline-flex items-center gap-1.5 text-xs font-semibold text-gray-700">
                <input type="checkbox" checked={onlyToConfirm} onChange={(e) => setOnlyToConfirm(e.target.checked)} className="accent-amber-600" />
                Only bookings to confirm
              </label>
            </div>
          </div>

          {/* The 7 days of the week. */}
          <ol className="grid grid-cols-7 gap-2" aria-label="Days of the week">
            {week.map((d) => {
              const past = d.date < today;
              const active = d.date === day;
              return (
                <li key={d.date}>
                  <button
                    onClick={() => setDay(d.date)}
                    disabled={past}
                    aria-current={active ? "date" : undefined}
                    className={`h-full w-full rounded-xl border p-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      active ? "border-[#2E7D32] bg-emerald-50 ring-1 ring-[#2E7D32]" : "border-gray-200 bg-white hover:border-emerald-300"
                    }`}
                  >
                    <p className="text-[11px] font-semibold text-gray-500">{dayLabel(d.date, { weekday: "short" })}</p>
                    <p className="text-xl font-black tabular-nums text-gray-900">{Number(d.date.slice(8))}</p>
                    {d.toConfirm > 0 && <p className="mt-1 text-[11px] font-bold text-amber-700">{d.toConfirm} to confirm</p>}
                    {d.cancelled ? (
                      <p className="text-[11px] font-semibold text-rose-700">Cancelled</p>
                    ) : d.slots.length === 0 ? (
                      <p className="text-[11px] text-gray-500">Closed</p>
                    ) : (
                      <>
                        <p className={`text-[11px] ${d.booked >= d.capacity ? "font-semibold text-rose-700" : "text-gray-700"}`}>Booked {d.booked}/{d.capacity}</p>
                        <p className={`text-[11px] ${d.walkIns >= d.walkInCapacity ? "font-semibold text-rose-700" : "text-gray-700"}`}>Walk-in {d.walkIns}/{d.walkInCapacity}</p>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>

          {/* The chosen day. */}
          <section className="rounded-2xl border border-gray-200 bg-white">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-5 py-4">
              <div>
                <h2 className="text-lg font-bold text-gray-900">{dayLabel(selected.date, { weekday: "long", month: "long", day: "numeric" })}</h2>
                <p className="text-sm text-gray-600">
                  {selected.cancelled
                    ? "PRC is closed this day."
                    : selected.slots.length === 0
                      ? "PRC is not open this day."
                      : `${selected.toConfirm} to confirm, ${selected.confirmed} confirmed, ${selected.walkIns} walk-in${selected.walkIns === 1 ? "" : "s"}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {selected.slots.some((s) => s.status !== "cancelled") && (
                  <button
                    onClick={() =>
                      setPrompt({ kind: "cancelDay", id: selected.date, title: `Cancel ${dayLabel(selected.date)}`, help: "For a PRC emergency meeting, event or holiday: every booked donor is notified with your reason and asked to book another day. Nobody can book this day.", button: "Cancel this day" })
                    }
                    className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700"
                  >
                    Cancel this day
                  </button>
                )}
              </div>
            </header>

            {selected.slots.length === 0 ? (
              <div className="p-10 text-center text-sm text-gray-600">
                {selected.date < today ? "This day has passed." : "PRC is not open this day, so donors cannot book it."}{" "}
                {selected.date >= today && (
                  <button
                    onClick={() => {
                      setExtraDate(selected.date);
                      setView("slots");
                    }}
                    className="font-semibold text-[#2E7D32] hover:underline"
                  >
                    Open it as an extra day
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-gray-100">
                {selected.slots.map((s) => {
                  const bookings = (donors || []).filter(
                    (d) =>
                      d.appointment?.type !== "walk_in" &&
                      d.appointment?.slotId === s.id &&
                      (onlyToConfirm
                        ? statusOf(d) === BookingStatus.requested
                        : [BookingStatus.requested, BookingStatus.scheduled, BookingStatus.completed, BookingStatus.noShow].includes(statusOf(d)))
                  );
                  if (onlyToConfirm && bookings.length === 0) return null;
                  const walkIns = onlyToConfirm ? [] : (donors || []).filter((d) => d.appointment?.type === "walk_in" && (d.appointment?.slotId === s.id || (!d.appointment?.slotId && d.appointment?.date === s.date)));
                  const walk = walkInPlacesOf(s);
                  const cancelled = s.status === "cancelled";
                  return (
                    <li key={s.id} className={`px-5 py-4 ${cancelled ? "bg-rose-50/40" : ""}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-bold text-gray-900">
                          Open {timeLabel(s.startTime, s.endTime)}
                          {s.status === "closed" && <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-[11px] text-gray-700">Not taking new bookings</span>}
                        </p>
                        {!cancelled && (
                          <div className="flex items-center gap-2">
                            <button onClick={() => setLimitsFor(limitsFor === s.id ? "" : s.id)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                              Change places
                            </button>
                            <details className="relative">
                              <summary className="cursor-pointer list-none rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">More ▾</summary>
                              <div className="absolute right-0 z-10 mt-1 w-48 space-y-1 rounded-xl border border-gray-200 bg-white p-2 shadow-lg">
                                <button
                                  disabled={!!busyId}
                                  onClick={() => run(s.id, () => setSlotOpen(s.id, s.status !== "open", currentUser), s.status === "open" ? "New bookings stopped for this day." : "Bookings allowed again.")}
                                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-gray-50"
                                >
                                  {s.status === "open" ? <Lock size={12} /> : <Unlock size={12} />} {s.status === "open" ? "Stop new bookings" : "Allow bookings again"}
                                </button>
                                {!s.booked && !walk.used && (
                                  <button disabled={!!busyId} onClick={() => run(s.id, () => deleteSlot(s.id, currentUser), "Opening removed.")} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-gray-600 hover:bg-gray-50">
                                    <Trash2 size={12} /> Remove (nobody booked)
                                  </button>
                                )}
                              </div>
                            </details>
                          </div>
                        )}
                      </div>
                      {s.cancelReason && <p className="mt-1 text-xs font-semibold text-rose-700">Cancelled: {s.cancelReason}</p>}
                      {limitsFor === s.id && <LimitsEditor slot={s} busy={busyId === s.id} onCancel={() => setLimitsFor("")} onSave={(limits) => run(s.id, () => setDayLimits(s.id, limits, currentUser), "Places updated.").then((r) => r?.success && setLimitsFor(""))} />}

                      <div className="mt-3 grid gap-4 md:grid-cols-2">
                        {/* App bookings */}
                        <div>
                          <PlacesHeader label="App bookings" used={s.booked || 0} limit={s.capacity || 0} tone="emerald" />
                          {bookings.length > 0 ? (
                            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-100 px-3">
                              {bookings.map((d) => (
                                <DonorLine key={d.id} donor={d} />
                              ))}
                            </ul>
                          ) : (
                            !cancelled && <p className="mt-2 rounded-xl border border-dashed border-gray-200 px-3 py-3 text-xs text-gray-500">No bookings yet.</p>
                          )}
                        </div>
                        {/* Walk-ins */}
                        {!onlyToConfirm && (
                          <div>
                            <PlacesHeader label="Walk-ins" used={walk.used} limit={walk.limit} tone="sky" />
                            {walkIns.length > 0 ? (
                              <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-100 px-3">
                                {walkIns.map((d) => (
                                  <li key={d.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                                    <span>
                                      <Link to={`/donors/applications/${d.id}`} className="font-semibold text-gray-900 hover:text-[#2E7D32] hover:underline">
                                        {donorNameOf(d)}
                                      </Link>
                                      <span className="ml-2 text-xs font-bold text-[#B71C1C]">{donorBloodTypeLabel(d)}</span>
                                    </span>
                                    <span className="text-xs text-gray-500">came {d.appointment?.time || ""}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              !cancelled && <p className="mt-2 rounded-xl border border-dashed border-gray-200 px-3 py-3 text-xs text-gray-500">No walk-ins yet. When a donor walks in, open their application and click Record walk-in visit.</p>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {view === "confirm" && (
        <div className="space-y-2">
          {toConfirm.length === 0 ? (
            <p className="rounded-2xl border bg-white p-10 text-center text-sm text-gray-500">No bookings waiting for PRC.</p>
          ) : (
            <ul className="divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white px-4">
              {toConfirm.map((d) => (
                <div key={d.id} className="py-1">
                  <p className="pt-2 text-xs font-semibold text-gray-500">
                    {d.appointment.date
                      ? `${dayLabel(d.appointment.date)} · ${d.appointment.time || timeLabel(d.appointment.startTime, d.appointment.endTime)}`
                      : visitDay
                        ? `If you confirm now: visit on ${dayLabel(visitDay.date)}, ${timeLabel(visitDay.startTime, visitDay.endTime)} (${visitDay.booked || 0}/${visitDay.capacity} booked)`
                        : "No open day with a free booking place. Open a day or change a day's places first."}
                  </p>
                  <DonorLine donor={d} />
                </div>
              ))}
            </ul>
          )}
          <p className="text-xs text-gray-500">
            Donors book a visit without choosing a day. Confirming sets their visit to the next day PRC is open with a free place, and tells them right away. If that day is later than tomorrow, they also get a reminder the day before.
          </p>
        </div>
      )}

      {view === "slots" && (
        <OpeningDays
          key={extraDate}
          adminUser={currentUser}
          presetDate={extraDate}
          onDone={(m, date) => {
            flash(m);
            setExtraDate("");
            pickDay(date);
            setView("schedule");
          }}
        />
      )}

      {view === "history" &&
        (history.length === 0 ? (
          <p className="rounded-2xl border bg-white p-10 text-center text-sm text-gray-500">No past appointments.</p>
        ) : (
          <ul className="divide-y divide-gray-100 rounded-2xl border border-gray-200 bg-white">
            {history.map((d) => {
              const a = d.appointment || {};
              const status = statusOf(d);
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span>
                    <Link to={`/donors/applications/${d.id}`} className="font-semibold text-gray-900 hover:underline">
                      {donorNameOf(d)}
                    </Link>{" "}
                    · {a.date ? dayLabel(a.date) : "—"} · {a.type === "walk_in" ? "Walk-in" : a.time || timeLabel(a.startTime, a.endTime)}
                    {a.reason && <span className="text-gray-500"> · {a.reason}</span>}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status] || "bg-gray-100"}`}>{STATUS_LABEL[status] || status}</span>
                </li>
              );
            })}
          </ul>
        ))}

      {prompt && <ReasonDialog {...prompt} busy={busyId === prompt.id} onCancel={() => setPrompt(null)} onConfirm={confirmPrompt} />}
    </section>
  );
}
