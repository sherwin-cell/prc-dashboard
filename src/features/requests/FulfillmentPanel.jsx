// Step 4: Ready for Pickup and partial fulfillment for one request.
// Collection and release are separate: donors respond with blood PRC already
// collected and confirmed available (Official Workflow §4.4-§4.5; older
// offers were marked donated by PRC). PRC allocates units to this request, marks
// units ready (12-hour pickup window) and records what was released.
// Every button runs ONE transaction (fulfillmentService.runFulfillmentAction)
// against the revision this screen showed, so a double submit or a change by
// another admin is refused instead of applied twice.
import { useEffect, useMemo, useState } from "react";
import {
  LuClock,
  LuDroplet,
  LuPackageCheck,
  LuPackageOpen,
  LuSendHorizontal,
  LuTriangleAlert,
  LuUndo2,
} from "react-icons/lu";

import { useAuth } from "../../context/useAuth";
import { isRequestOpen } from "../../constants/statuses";
import {
  LogType,
  PICKUP_EXTENSION_HOURS,
  collectionsOf,
  isPickupOverdue,
  pickupDeadlineMs,
  pickupOf,
  planAction,
  quantities,
  verifyLedger,
} from "../../services/firestore/fulfillment";
import { runFulfillmentAction } from "../../services/firestore/fulfillmentService";
import { subscribeToRequestOffers } from "../../services/firestore/requestService";
import { formatDate } from "./requestQueue";

const unitsText = (n) => `${n} unit${n === 1 ? "" : "s"}`;
const STATUS_TEXT = {
  active: "Active (open to donors)",
  approved: "Active (open to donors)",
  matched: "Donor matched",
  ready_for_pickup: "Ready for pickup",
  fulfilled: "Fulfilled",
};

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const input =
  "w-20 rounded-lg border border-gray-300 px-2 py-1.5 text-sm tabular-nums text-gray-900 focus:border-teal-600 focus:outline-none";

// ---------------------------------------------------------------------------
// Bar: every requested unit in exactly one place.
// ---------------------------------------------------------------------------
function UnitBar({ q }) {
  const readyStock = Math.min(q.readyStock, q.S);
  const segments = [
    { key: "released", n: q.released, cls: "bg-emerald-500", label: "Released" },
    { key: "readyStock", n: readyStock + q.readyDonor, cls: "bg-teal-400", label: "Ready now" },
    { key: "stock", n: q.S - readyStock, cls: "bg-violet-400", label: "Reserved at PRC" },
    { key: "allocated", n: q.allocatedOpen - q.readyDonor, cls: "bg-sky-400", label: "Allocated from donors" },
    { key: "expected", n: q.Cc + q.unassessed, cls: "bg-sky-200", label: "Expected from donors" },
    { key: "needed", n: q.stillNeeded, cls: "bg-gray-200", label: "Still needed" },
  ];
  let left = q.N;
  const shown = segments.map((s) => {
    const n = Math.max(0, Math.min(s.n, left));
    left -= n;
    return { ...s, n };
  });
  return (
    <div>
      <div className="flex h-3 overflow-hidden rounded-full bg-gray-100" role="img" aria-label="Where each requested unit is">
        {shown.map((s) =>
          s.n > 0 ? <span key={s.key} className={s.cls} style={{ width: `${(s.n / q.N) * 100}%` }} title={`${s.label}: ${s.n}`} /> : null
        )}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gray-600">
        {shown
          .filter((s) => s.n > 0)
          .map((s) => (
            <li key={s.key} className="inline-flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${s.cls}`} />
              {s.label} <span className="font-bold tabular-nums text-gray-900">{s.n}</span>
            </li>
          ))}
      </ul>
    </div>
  );
}

const Stat = ({ label, value, note, tone = "text-gray-900" }) => (
  <div className="bg-white px-3 py-2.5">
    <dt className="text-[10px] font-bold uppercase tracking-wider text-gray-400">{label}</dt>
    <dd className={`mt-0.5 text-xl font-black tabular-nums ${tone}`}>{value}</dd>
    {note && <dd className="text-[10px] text-gray-500">{note}</dd>}
  </div>
);

// ---------------------------------------------------------------------------
// One dialog for every action: fields, a live preview, then one transaction.
// ---------------------------------------------------------------------------
const TITLES = {
  [LogType.assessed]: "Assess donor collection",
  [LogType.allocated]: "Allocate units to this request",
  [LogType.deallocated]: "Return allocated units to PRC",
  [LogType.ready]: "Mark ready for pickup",
  [LogType.released]: "Record release to the requester",
  [LogType.unready]: "Mark units no longer ready",
  [LogType.markedUnusable]: "Mark units unusable",
  [LogType.reassessed]: "Reassess donor collection",
  [LogType.returnedToStock]: "Return reserved units to PRC stock",
  [LogType.extended]: `Extend pickup by ${PICKUP_EXTENSION_HOURS} hours`,
};

const NEEDS_REASON = [LogType.deallocated, LogType.markedUnusable, LogType.reassessed, LogType.returnedToStock, LogType.extended, LogType.unready];

function Num({ label, value, onChange, max, hint }) {
  return (
    <label className="flex items-center justify-between gap-3 text-xs font-semibold text-gray-700">
      <span>
        {label}
        {hint && <span className="block text-[11px] font-normal text-gray-500">{hint}</span>}
      </span>
      <input
        type="number"
        min={0}
        max={max}
        value={Number.isNaN(value) ? "" : value}
        onChange={(e) => onChange(e.target.valueAsNumber)}
        className={input}
      />
    </label>
  );
}

function ActionDialog({ type, offerId, request, offers, codeOf, onClose, onDone }) {
  const { currentUser } = useAuth();
  const q = quantities(request, offers);
  const collections = collectionsOf(request);
  const pickup = pickupOf(request);
  const c = offerId ? collections[offerId] : null;
  const isPickupList = type === LogType.ready || type === LogType.released || type === LogType.unready;

  // Per-collection limits for ready / release / unready.
  const donorRows = useMemo(() => {
    if (!isPickupList) return [];
    return Object.entries(collections)
      .map(([id, rec]) => ({
        id,
        max: type === LogType.ready ? rec.allocatedUnits - rec.readyUnits - rec.releasedUnits : rec.readyUnits,
      }))
      .filter((r) => r.max > 0);
  }, [collections, isPickupList, type]);
  const stockMax = type === LogType.ready ? q.S - q.readyStock : isPickupList ? q.readyStock : 0;

  const room = Math.max(0, q.N - q.Rs - q.S - q.allocatedTotal);
  const [fields, setFields] = useState(() => ({
    usableUnits: type === LogType.reassessed ? c?.usableUnits ?? 0 : 1,
    unusableUnits: type === LogType.reassessed ? c?.unusableUnits ?? 0 : 0,
    allocatedUnits: 0,
    units: 1,
    from: "unallocated",
    fromStock: type === LogType.ready ? stockMax : isPickupList ? q.readyStock : 0,
    donor: Object.fromEntries(donorRows.map((r) => [r.id, r.max])),
    // Stock notice instructions are prefilled only for a stock-only pickup
    // (they were written for reserved PRC stock).
    instructions: pickup?.instructions || (donorRows.length === 0 ? request.prcStock?.pickupInstructions || "" : ""),
    reason: "",
    note: "",
    // Mark no longer ready: the requester did not show up (they are told).
    noShow: false,
  }));
  const set = (patch) => setFields((f) => ({ ...f, ...patch }));
  // Ready for pickup per unit: warn when some units are still to come.
  const markedNow = (Number(fields.fromStock) || 0) + Object.values(fields.donor).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const othersAfter = Math.max(0, q.remaining - q.readyTotal - markedNow);
  const partialReady = markedNow > 0 && othersAfter > 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const action = useMemo(() => {
    const donorUnits = Object.entries(fields.donor)
      .filter(([, n]) => n)
      .map(([id, units]) => ({ offerId: id, units }));
    switch (type) {
      case LogType.assessed:
        return { type, offerId, usableUnits: fields.usableUnits, unusableUnits: fields.unusableUnits, allocatedUnits: fields.allocatedUnits };
      case LogType.allocated:
        return { type, offerId, units: fields.units };
      case LogType.deallocated:
        return { type, offerId, units: fields.units, reason: fields.reason };
      case LogType.ready:
        return { type, fromStock: fields.fromStock || 0, donorUnits, instructions: fields.instructions };
      case LogType.released:
        return { type, fromStock: fields.fromStock || 0, donorUnits, note: fields.note };
      case LogType.unready:
        return { type, fromStock: fields.fromStock || 0, donorUnits, noShow: fields.noShow, reason: fields.reason };
      case LogType.markedUnusable:
        return { type, offerId, units: fields.units, from: fields.from, reason: fields.reason };
      case LogType.reassessed:
        return { type, offerId, usableUnits: fields.usableUnits, unusableUnits: fields.unusableUnits, reason: fields.reason };
      case LogType.returnedToStock:
        return { type, units: fields.units, reason: fields.reason };
      case LogType.extended:
        return { type, reason: fields.reason };
      default:
        return { type };
    }
  }, [fields, type, offerId]);

  // Live preview from the same calculation the transaction uses.
  let preview = null;
  let problem = "";
  try {
    preview = planAction(request, offers, action);
  } catch (e) {
    problem = e.message;
  }

  const submit = async (event) => {
    event.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    setError("");
    const result = await runFulfillmentAction(request.id, action, currentUser, request.fulfillmentRevision);
    if (!result.success) {
      setError(result.error);
      setBusy(false);
      return;
    }
    onDone(result);
  };

  const after = preview?.quantities;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="ful-title">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        <div>
          <h3 id="ful-title" className="text-base font-bold text-gray-900">{TITLES[type]}</h3>
          {offerId && (
            <p className="text-xs text-gray-500">
              Collection from <span className="font-mono font-semibold">{codeOf(offerId)}</span>
              {c && ` · ${c.usableUnits} usable, ${c.allocatedUnits} allocated, ${c.readyUnits} ready, ${c.releasedUnits} released`}
            </p>
          )}
        </div>

        {(type === LogType.assessed || type === LogType.reassessed) && (
          <div className="space-y-2">
            <Num label="Usable units" hint="After screening and processing" value={fields.usableUnits} onChange={(v) => set({ usableUnits: v })} />
            <Num label="Unusable units" value={fields.unusableUnits} onChange={(v) => set({ unusableUnits: v })} />
            {type === LogType.assessed && (
              <>
                <Num
                  label="Allocate to this request"
                  hint="Units left unallocated stay available to PRC"
                  value={fields.allocatedUnits}
                  max={fields.usableUnits}
                  onChange={(v) => set({ allocatedUnits: v })}
                />
                {Math.min(fields.usableUnits || 0, room) !== fields.allocatedUnits && (
                  <button
                    type="button"
                    className="text-[11px] font-semibold text-teal-700 hover:underline"
                    onClick={() => set({ allocatedUnits: Math.min(fields.usableUnits || 0, room) })}
                  >
                    Use suggested allocation: {Math.min(fields.usableUnits || 0, room)} (what this request still has room for)
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {[LogType.allocated, LogType.deallocated, LogType.returnedToStock].includes(type) && (
          <Num
            label="Units"
            hint={
              type === LogType.allocated
                ? `${c ? c.usableUnits - c.allocatedUnits : 0} unallocated; room in this request: ${room}`
                : type === LogType.deallocated
                  ? `${c ? c.allocatedUnits - c.readyUnits - c.releasedUnits : 0} allocated, not ready or released`
                  : `${q.S} reserved (${q.readyStock} of them ready)`
            }
            value={fields.units}
            onChange={(v) => set({ units: v })}
          />
        )}

        {type === LogType.markedUnusable && (
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-3 text-xs font-semibold text-gray-700">
              Taken from
              <select value={fields.from} onChange={(e) => set({ from: e.target.value })} className="rounded-lg border border-gray-300 px-2 py-1.5 text-xs">
                <option value="unallocated">Unallocated units ({c ? c.usableUnits - c.allocatedUnits : 0})</option>
                <option value="allocated">Allocated, not ready ({c ? c.allocatedUnits - c.readyUnits - c.releasedUnits : 0})</option>
                <option value="ready">Ready units ({c?.readyUnits ?? 0})</option>
              </select>
            </label>
            <Num label="Units" value={fields.units} onChange={(v) => set({ units: v })} />
          </div>
        )}

        {isPickupList && (
          <div className="space-y-2 rounded-xl border border-gray-200 p-3">
            {(stockMax > 0 || fields.fromStock > 0) && (
              <Num
                label="From reserved PRC stock"
                hint={type === LogType.ready ? `${stockMax} reserved, not ready yet` : `${q.readyStock} ready`}
                value={fields.fromStock}
                max={stockMax}
                onChange={(v) => set({ fromStock: v })}
              />
            )}
            {donorRows.map((r) => (
              <Num
                key={r.id}
                label={`From donor ${codeOf(r.id)}`}
                hint={type === LogType.ready ? `${r.max} allocated, not ready yet` : `${r.max} ready`}
                value={fields.donor[r.id] ?? 0}
                max={r.max}
                onChange={(v) => set({ donor: { ...fields.donor, [r.id]: v } })}
              />
            ))}
            {stockMax === 0 && donorRows.length === 0 && (
              <p className="text-xs text-gray-500">
                {type === LogType.ready
                  ? "Nothing can be marked ready: reserve PRC stock, or assess and allocate a donor collection first."
                  : "Nothing is ready for pickup."}
              </p>
            )}
          </div>
        )}

        {type === LogType.unready && (
          <label className="flex items-start gap-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-xs font-semibold text-gray-800" data-testid="unready-no-show">
            <input type="checkbox" checked={fields.noShow} onChange={(e) => set({ noShow: e.target.checked })} className="mt-0.5 accent-rose-600" />
            <span>
              The requester did not show up to pick it up
              <span className="block font-normal text-gray-600">
                They are notified that the blood is no longer ready and to wait for a new Ready for Pickup notice. Leave
                unticked for a correction PRC handles itself (no notification).
              </span>
            </span>
          </label>
        )}

        {type === LogType.ready && partialReady && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950" data-testid="partial-ready-warning">
            <p className="font-bold">
              Partial ready: {unitsText(markedNow)} now, {unitsText(othersAfter)} of {q.N} still to come
            </p>
            <p className="mt-1">
              The requester can pick up these units now and is told the other {unitsText(othersAfter)} {othersAfter === 1 ? "is" : "are"} still
              being arranged. If they should collect everything at once, cancel and wait until all units are ready.
            </p>
          </div>
        )}

        {type === LogType.ready && (
          <label className="block text-xs font-semibold text-gray-700">
            Pickup instructions for the requester
            <textarea
              rows={3}
              maxLength={500}
              value={fields.instructions}
              onChange={(e) => set({ instructions: e.target.value })}
              className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-xs font-normal text-gray-800 focus:border-teal-600 focus:outline-none"
            />
            <span className="block text-[11px] font-normal text-gray-500">
              The requester has {pickup ? "the current deadline" : "12 hours from now"} to pick up; you can extend it later.
            </span>
            {action.donorUnits?.length > 0 && (
              <span className="mt-1 block text-[11px] font-normal text-amber-800" data-testid="donor-instructions-note">
                Donor-collected blood is included: give the pickup arrangements for these units (the PRC stock notice's
                instructions are not reused automatically).
              </span>
            )}
            {!fields.instructions.trim() && request.prcStock?.pickupInstructions && (
              <button
                type="button"
                className="mt-1 block text-[11px] font-semibold text-teal-700 hover:underline"
                onClick={() => set({ instructions: request.prcStock.pickupInstructions })}
              >
                Start from the PRC stock notice's instructions (review them before confirming)
              </button>
            )}
          </label>
        )}

        {type === LogType.released && (
          <label className="block text-xs font-semibold text-gray-700">
            Note (optional)
            <input
              value={fields.note}
              maxLength={500}
              onChange={(e) => set({ note: e.target.value })}
              placeholder="e.g. Claimed by the patient's relative, ID checked"
              className="mt-1 w-full rounded-xl border border-gray-300 p-2 text-xs font-normal focus:border-teal-600 focus:outline-none"
            />
          </label>
        )}

        {NEEDS_REASON.includes(type) && (
          <label className="block text-xs font-semibold text-gray-700">
            Reason (kept in the history)
            <textarea
              rows={2}
              maxLength={500}
              value={fields.reason}
              onChange={(e) => set({ reason: e.target.value })}
              className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-xs font-normal text-gray-800 focus:border-teal-600 focus:outline-none"
            />
          </label>
        )}

        <div
          className={`rounded-xl p-3 text-xs ${problem ? "border border-amber-200 bg-amber-50 text-amber-900" : "border border-teal-100 bg-teal-50 text-teal-950"}`}
          data-testid="fulfillment-preview"
        >
          {problem ? (
            problem
          ) : (
            <>
              <p className="font-bold">After this:</p>
              <p>
                {after.released} of {unitsText(after.N)} released · {after.remaining} remaining · {after.readyTotal} ready now ·{" "}
                {after.stillNeeded} still needed from new donors
              </p>
              <p>
                Status: <span className="font-semibold">{STATUS_TEXT[preview.status] || preview.status}</span>
                {preview.status === "fulfilled" && " (all requested units released; waiting offers are declined)"}
                {type === LogType.extended && ` · new deadline ${formatDate(new Date(preview.entry.deadlineMs), true)}`}
              </p>
            </>
          )}
        </div>

        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800">{error}</p>}

        <div className="flex gap-3">
          <button type="button" onClick={onClose} className={`${btn} flex-1 border border-gray-300 text-gray-700 hover:bg-gray-50`}>
            Cancel
          </button>
          <button type="submit" disabled={Boolean(problem) || busy} className={`${btn} flex-1 bg-teal-700 text-white hover:bg-teal-800`}>
            {busy ? "Saving..." : "Confirm"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The panel.
// ---------------------------------------------------------------------------
export default function FulfillmentPanel({ request, onNotice }) {
  const [offers, setOffers] = useState([]);
  const [dialog, setDialog] = useState(null); // { type, offerId }
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => subscribeToRequestOffers(request.id, setOffers, () => setOffers([])), [request.id]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const q = quantities(request, offers);
  const collections = collectionsOf(request);
  const pickup = pickupOf(request);
  const deadline = pickupDeadlineMs(pickup);
  const overdue = isPickupOverdue(request, now);
  const problems = verifyLedger(request);
  const open = isRequestOpen(request.status) && request.archived !== true;
  const donated = offers.filter((o) => String(o.status).toLowerCase() === "donated");
  const awaiting = donated.filter((o) => !collections[o.id]);
  const codeOf = (offerId) => offers.find((o) => o.id === offerId)?.donorCode || offerId.slice(0, 6);
  const hasRecords = Boolean(request.fulfillment || request.fulfillmentLog?.length);

  // Nothing to show before PRC has anything to release (and nothing recorded).
  if (!open && !hasRecords) return null;

  const done = (result) => {
    setDialog(null);
    const e = result.entry;
    const total = (e.fromStock || 0) + (e.donorUnits || []).reduce((s, d) => s + d.units, 0);
    const text = {
      [LogType.assessed]: "Collection assessed.",
      [LogType.allocated]: "Units allocated to this request.",
      [LogType.deallocated]: "Units returned to PRC.",
      [LogType.ready]: `${unitsText(total)} marked ready. The requester is notified with the pickup deadline.`,
      [LogType.released]:
        result.status === "fulfilled"
          ? `Released ${unitsText(total)}. All ${result.quantities.N} requested units are released: the request is fulfilled${result.declined ? ` and ${result.declined} waiting offer(s) were declined` : ""}.`
          : `Released ${unitsText(total)}. ${result.quantities.released} of ${result.quantities.N} released, ${result.quantities.remaining} remaining.`,
      [LogType.unready]: `${unitsText(total)} no longer ready.`,
      [LogType.markedUnusable]: "Units marked unusable.",
      [LogType.reassessed]: "Collection reassessed.",
      [LogType.returnedToStock]: `${unitsText(e.fromStock)} returned to PRC stock.`,
      [LogType.extended]: `Pickup extended by ${PICKUP_EXTENSION_HOURS} hours. The requester is notified.`,
    }[e.type];
    onNotice?.(text);
  };

  const open_ = (type, offerId = null) => setDialog({ type, offerId });
  const canReady = open && (q.S - q.readyStock > 0 || Object.values(collections).some((c) => c.allocatedUnits - c.readyUnits - c.releasedUnits > 0));

  return (
    <section className="rounded-2xl border border-teal-200 bg-white p-4 shadow-xs" aria-label="Fulfillment" data-testid="fulfillment-panel">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
          <LuPackageOpen size={14} className="text-teal-700" /> Fulfillment · ready for pickup and releases
        </h3>
        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-inset ring-emerald-200">
          {q.released} of {unitsText(q.N)} released
        </span>
      </div>

      {problems.length > 0 && (
        <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900" data-testid="ledger-warning">
          <LuTriangleAlert size={16} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">The fulfillment records do not match their history. Nothing was corrected automatically.</p>
            <ul className="mt-1 list-disc pl-4">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <p className="mt-1">Check the history below before recording anything else.</p>
          </div>
        </div>
      )}

      <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-gray-200 bg-gray-200">
        <Stat label="Requested" value={q.N} />
        <Stat label="Released" value={q.released} note={`stock ${q.Rs} · donors ${q.Rd}`} tone="text-emerald-700" />
        <Stat label="Not yet released" value={q.remaining} note="Requested minus released" />
        <Stat label="Ready now" value={q.readyTotal} note={`stock ${q.readyStock} · donors ${q.readyDonor}`} tone="text-teal-700" />
        <Stat label="Reserved at PRC" value={q.S} tone="text-violet-700" />
        <Stat label="Needed from donors" value={q.stillNeeded} note={`${q.coverage} covered by donors`} tone={q.stillNeeded ? "text-amber-700" : "text-gray-900"} />
      </dl>
      <div className="mt-3">
        <UnitBar q={q} />
      </div>

      {pickup && (
        <div
          className={`mt-3 rounded-xl border p-3 text-xs ${overdue ? "border-rose-300 bg-rose-50 text-rose-950" : "border-teal-200 bg-teal-50 text-teal-950"}`}
          data-testid="pickup-box"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-bold">
              <LuClock size={14} />
              {deadline ? `Pick up by ${formatDate(new Date(deadline), true)}` : "Pickup window starts when the server records the time"}
              {pickup.windowHours > 12 && <span className="font-normal">(extended to {pickup.windowHours} h)</span>}
            </p>
            {overdue && (
              <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">Pickup overdue: PRC review</span>
            )}
          </div>
          <p className="mt-1">{pickup.instructions}</p>
          {overdue && (
            <p className="mt-1 font-semibold">
              Nothing happens automatically. Extend the pickup time, mark the units no longer ready, or return reserved stock.
            </p>
          )}
          {open && (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={`${btn} bg-emerald-600 text-white hover:bg-emerald-700`} onClick={() => open_(LogType.released)}>
                <LuSendHorizontal size={14} /> Record release…
              </button>
              <button type="button" className={`${btn} border border-teal-300 bg-white text-teal-800 hover:bg-teal-50`} onClick={() => open_(LogType.extended)}>
                <LuClock size={14} /> Extend +{PICKUP_EXTENSION_HOURS} h…
              </button>
              <button type="button" className={`${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`} onClick={() => open_(LogType.unready)}>
                <LuUndo2 size={14} /> No longer ready…
              </button>
            </div>
          )}
        </div>
      )}

      {open && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!canReady}
            title={canReady ? undefined : "Reserve PRC stock, or assess and allocate a donor collection first"}
            className={`${btn} bg-teal-700 text-white hover:bg-teal-800`}
            onClick={() => open_(LogType.ready)}
          >
            <LuPackageCheck size={14} /> Mark ready for pickup…
          </button>
          {q.S > 0 && (
            <button type="button" className={`${btn} border border-violet-200 text-violet-800 hover:bg-violet-50`} onClick={() => open_(LogType.returnedToStock)}>
              <LuUndo2 size={14} /> Return reserved units to PRC stock…
            </button>
          )}
        </div>
      )}

      <div className="mt-4">
        <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
          <LuDroplet size={13} /> Donor collections
        </h4>
        {donated.length === 0 && Object.keys(collections).length === 0 ? (
          <p className="text-xs text-gray-400">No donated blood assigned yet. It appears here when a donor responds to this request with a donation PRC marked Available (Donors › Donations).</p>
        ) : (
          // Compact rows (the inspector is narrow): one per collected offer.
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200" data-testid="collections">
            {awaiting.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 bg-amber-50/60 px-3 py-2 text-xs">
                <span>
                  <span className="font-mono font-semibold text-gray-900">{o.donorCode || o.id.slice(0, 6)}</span>
                  <span className="block text-amber-900">
                    Collected{o.donatedOn ? ` ${o.donatedOn}` : ""}: awaiting PRC assessment (counted as 1 expected unit)
                  </span>
                </span>
                {open && (
                  <button type="button" className={`${btn} border border-teal-300 bg-white py-1 text-teal-800 hover:bg-teal-50`} onClick={() => open_(LogType.assessed, o.id)}>
                    Assess…
                  </button>
                )}
              </li>
            ))}
            {Object.entries(collections).map(([id, c]) => (
              <li key={id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-gray-900">{codeOf(id)}</span>
                  <dl className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-gray-600">
                    {[
                      ["Usable", c.usableUnits, "text-gray-900"],
                      ["Allocated", c.allocatedUnits, "text-sky-700"],
                      ["Ready", c.readyUnits, "text-teal-700"],
                      ["Released", c.releasedUnits, "text-emerald-700"],
                      ["Unusable", c.unusableUnits, "text-gray-500"],
                    ].map(([label, n, tone]) => (
                      <div key={label} className="flex gap-1">
                        <dt>{label}</dt>
                        <dd className={`font-bold tabular-nums ${tone}`}>{n}</dd>
                      </div>
                    ))}
                    {c.usableUnits > c.allocatedUnits && (
                      <div className="text-gray-400">({c.usableUnits - c.allocatedUnits} unallocated, stays with PRC)</div>
                    )}
                  </dl>
                </div>
                {open && (
                  <select
                    aria-label={`Actions for ${codeOf(id)}`}
                    value=""
                    onChange={(e) => e.target.value && open_(e.target.value, id)}
                    className="rounded-lg border border-gray-200 px-1.5 py-1 text-[11px] text-gray-700"
                  >
                    <option value="">Actions…</option>
                    {c.usableUnits > c.allocatedUnits && <option value={LogType.allocated}>Allocate more</option>}
                    {c.allocatedUnits - c.readyUnits - c.releasedUnits > 0 && <option value={LogType.deallocated}>Return to PRC</option>}
                    <option value={LogType.markedUnusable}>Mark unusable</option>
                    <option value={LogType.reassessed}>Reassess</option>
                  </select>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {dialog && (
        <ActionDialog
          type={dialog.type}
          offerId={dialog.offerId}
          request={request}
          offers={offers}
          codeOf={codeOf}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      )}
    </section>
  );
}
