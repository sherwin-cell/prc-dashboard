import { useState } from "react";
import { CalendarCheck, CalendarPlus, Minus, Plus } from "lucide-react";
import { DEFAULT_DAY, DEFAULT_LOCATION, addDays, openExtraDay, phToday, timeLabel } from "../../services/firestore/appointmentSlots";

const dayLabel = (date) => new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { weekday: "long", month: "long", day: "numeric" });

function Stepper({ label, value, onChange }) {
  return (
    <div>
      <p className="text-sm font-semibold text-gray-700">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} onClick={() => onChange(Math.max(0, value - 1))} className="grid h-8 w-8 place-items-center rounded-full border border-gray-300">
          <Minus size={14} />
        </button>
        <span className="w-8 text-center text-xl font-black tabular-nums">{value}</span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={() => onChange(Math.min(100, value + 1))} className="grid h-8 w-8 place-items-center rounded-full border border-gray-300">
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}

/**
 * PRC's opening days: the default schedule (kept open automatically by the
 * backend) and a form to open an extra day, such as a Saturday blood drive.
 */
export default function OpeningDays({ adminUser, presetDate, onDone }) {
  const today = phToday();
  const [date, setDate] = useState(presetDate || addDays(today, 3));
  const [startTime, setStartTime] = useState(DEFAULT_DAY.startTime);
  const [endTime, setEndTime] = useState(DEFAULT_DAY.endTime);
  const [capacity, setCapacity] = useState(DEFAULT_DAY.capacity);
  const [walkInCapacity, setWalkInCapacity] = useState(DEFAULT_DAY.walkInCapacity);
  const [location, setLocation] = useState(DEFAULT_LOCATION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const result = await openExtraDay({ date, startTime, endTime, capacity, walkInCapacity, location }, adminUser);
    setBusy(false);
    if (!result.success) return setError(result.error);
    onDone(`PRC is open on ${dayLabel(date)}. Donors can book it in the app.`, date);
  };
  const input = "mt-1 block rounded-lg border border-gray-300 px-3 py-2 text-sm";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="h-fit rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5">
        <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
          <CalendarCheck size={18} /> Default schedule
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-gray-500">Days</dt>
            <dd className="font-bold text-gray-900">Monday to Friday</dd>
          </div>
          <div>
            <dt className="text-gray-500">Hours</dt>
            <dd className="font-bold text-gray-900">{timeLabel(DEFAULT_DAY.startTime, DEFAULT_DAY.endTime)}</dd>
          </div>
          <div>
            <dt className="text-gray-500">App bookings</dt>
            <dd className="font-bold text-gray-900">{DEFAULT_DAY.capacity} donors a day</dd>
          </div>
          <div>
            <dt className="text-gray-500">Walk-ins</dt>
            <dd className="font-bold text-gray-900">{DEFAULT_DAY.walkInCapacity} donors a day</dd>
          </div>
        </dl>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-gray-700">
          <li>These days open by themselves, {DEFAULT_DAY.weeksAhead} weeks ahead. You do not need to add them.</li>
          <li>Bookings and walk-ins have separate places, so one queue never fills the other.</li>
          <li>Donors book at least two days ahead, so PRC can confirm and the reminder goes out the day before.</li>
          <li>Holiday or emergency: open the day on the Schedule and click Cancel this day. Booked donors are told your reason and asked to book another day.</li>
          <li>Busier or quieter day: open it on the Schedule and click Change places.</li>
        </ul>
      </section>

      <form onSubmit={submit} className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
            <CalendarPlus size={18} /> Open an extra day
          </h2>
          <p className="text-sm text-gray-600">For a day outside the default schedule, such as a Saturday blood drive.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <label className="text-sm font-semibold text-gray-700">
            Date
            <input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} className={input} />
          </label>
          <label className="text-sm font-semibold text-gray-700">
            Opens
            <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={input} />
          </label>
          <label className="text-sm font-semibold text-gray-700">
            Closes
            <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={input} />
          </label>
        </div>
        <div className="flex flex-wrap gap-8">
          <Stepper label="Booking places" value={capacity} onChange={setCapacity} />
          <Stepper label="Walk-in places" value={walkInCapacity} onChange={setWalkInCapacity} />
        </div>
        <label className="block text-sm font-semibold text-gray-700">
          Location
          <input value={location} onChange={(e) => setLocation(e.target.value)} className={`${input} w-full`} />
        </label>
        {error && (
          <p role="alert" className="text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
        <button disabled={busy || !date} className="rounded-xl bg-[#2E7D32] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
          {busy ? "Opening..." : date ? `Open ${dayLabel(date)}` : "Choose a date"}
        </button>
      </form>
    </div>
  );
}
