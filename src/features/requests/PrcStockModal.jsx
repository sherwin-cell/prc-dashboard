import { useState } from "react";
import { LuPackageCheck, LuX } from "react-icons/lu";
import { RequestStatus, unitsNeededOf } from "../../constants/statuses";
import { patientNameOf } from "./requestQueue";
import { LogType, PICKUP_WINDOW_HOURS, quantities, reservationLimits } from "../../services/firestore/fulfillment";
import { runFulfillmentAction } from "../../services/firestore/fulfillmentService";
import { notifyPrcStock } from "../../services/prcStockService";

const unitsText = (n) => `${n} unit${n === 1 ? "" : "s"}`;
/**
 * What the person picking up the blood brings: their own valid ID and the
 * patient's latest Blood Request Form. Named when the requester said who
 * picks up (blood_requests.bloodPickup, request step 1).
 */
const bringFor = (request) => {
  const name = String(request?.bloodPickup?.name || "").trim();
  return name
    ? `${name}, who will pick up the blood, must bring their own valid ID and the patient's latest Blood Request Form (BRF).`
    : "The person picking up the blood must bring their own valid ID and the patient's latest Blood Request Form (BRF).";
};

/**
 * Suggested pickup instructions. The wording depends on whether PRC's stock
 * covers every unit still needed and whether PRC marks it ready now
 * (Official Workflow §2.3 / §5: the requester goes to PRC only after the
 * Ready for Pickup notice).
 *   ready   - all units covered and ready: claim within the pickup time.
 *   waiting - all units covered, not ready yet: wait for the notice.
 *   partial - some units still needed: those come from donors.
 */
const instructionsFor = (mode, rest, bring) =>
  ({
    ready: `Claim the blood at the PRC Sorsogon Chapter blood bank within ${PICKUP_WINDOW_HOURS} hours. ${bring}`,
    waiting: `Please wait for the Ready for Pickup notice before going to PRC. Then claim the blood at the PRC Sorsogon Chapter blood bank. ${bring}`,
    partial:
      `The other ${unitsText(rest)} will come from blood donors through PRC. Please wait for the Ready for Pickup notice before going to PRC. ${bring}`,
  })[mode];

const chatTextFor = (request, units, mode, instructions) => {
  const blood = `${request.bloodType || "blood"}${request.component ? ` (${request.component})` : ""}`;
  const patient = patientNameOf(request) || "your patient";
  const lead =
    mode === "ready"
      ? `Good news: PRC Sorsogon has ${unitsText(units)} of ${blood} ready for pickup for ${patient}.`
      : `PRC Sorsogon has reserved ${unitsText(units)} of ${blood} for ${patient}.`;
  return `${lead} ${instructions}`;
};

/**
 * "Notify: Blood Available at PRC". The backend records the reservation,
 * notifies the requester (in-app + push) and optionally posts in their PRC
 * Support chat. On a pending request this is also PRC's approval.
 */
export default function PrcStockModal({ request, adminUser, onClose, onDone }) {
  const needed = unitsNeededOf(request);
  const previous = request.prcStock || {};
  // Step 4: the notice replaces the reservation, so released units and donor
  // units allocated to this request leave less to reserve, and stock already
  // marked ready cannot be taken back here (same limits as the backend).
  const limits = reservationLimits(request);
  const q = quantities(request);
  const [units, setUnits] = useState(
    Math.min(limits.max, Math.max(limits.min, Number(previous.reservedUnits) || limits.max))
  );
  // null = follow the suggested wording; a string once PRC edits it.
  const [instructionsEdit, setInstructionsEdit] = useState(previous.pickupInstructions || null);
  // All units covered: PRC may confirm the blood is ready now (starts the
  // 12-hour pickup time and sends the Ready for Pickup notice).
  const [markReady, setMarkReady] = useState(true);
  const [sendChat, setSendChat] = useState(true);
  // null = follow the units and instructions; a string once PRC edits it.
  const [chatEdit, setChatEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const pending = (request.status || RequestStatus.pending) === RequestStatus.pending;
  // Units still needed after this reservation (before any donor).
  const remaining = Math.max(0, needed - q.released - (Number.isInteger(units) ? units : 0));
  const covered = remaining === 0;
  const mode = covered ? (markReady ? "ready" : "waiting") : "partial";
  const instructions = instructionsEdit ?? instructionsFor(mode, remaining, bringFor(request));
  const chatText = chatEdit ?? chatTextFor(request, units, mode, instructions.trim());
  const unitsValid = limits.max > 0 && Number.isInteger(units) && units >= limits.min && units <= limits.max;
  const instructionsValid = instructions.trim().length >= 10;

  const submit = async (event) => {
    event.preventDefault();
    if (!unitsValid || !instructionsValid || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await notifyPrcStock(
        request.id,
        { reservedUnits: units, pickupInstructions: instructions.trim(), chatMessage: sendChat ? chatText.trim() : null },
        adminUser
      );
      let readyMarked = false;
      let readyError = "";
      if (mode === "ready") {
        try {
          // The notice above advanced fulfillmentRevision by one.
          await runFulfillmentAction(
            request.id,
            { type: LogType.ready, fromStock: units, donorUnits: [], instructions: instructions.trim() },
            adminUser,
            (Number(request.fulfillmentRevision) || 0) + 1
          );
          readyMarked = true;
        } catch (err) {
          readyError = err.message || "Could not mark the blood ready.";
        }
      }
      onDone({ ...result, readyMarked, readyError });
    } catch (err) {
      setError(err.message || "Could not notify the requester.");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="prc-stock-title">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-100 text-violet-700">
              <LuPackageCheck size={18} />
            </span>
            <div>
              <h3 id="prc-stock-title" className="text-base font-bold text-gray-900">Notify: Blood Available at PRC</h3>
              <p className="text-xs text-gray-500">
                {patientNameOf(request) || "Patient"} · {request.bloodType} · {needed} unit{needed === 1 ? "" : "s"} requested
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Close">
            <LuX size={18} />
          </button>
        </div>

        {previous.reservedUnits && (
          <p className="rounded-xl border border-violet-100 bg-violet-50 p-3 text-xs text-violet-900">
            The requester was already told about {previous.reservedUnits} reserved unit(s). Sending again replaces
            that with the details below and notifies them again.
          </p>
        )}

        {(q.released > 0 || q.allocatedTotal > 0 || q.readyStock > 0) && (
          <p className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-xs text-gray-700" data-testid="reservation-limits">
            {q.released > 0 && `${q.released} unit(s) already released (${q.Rs} from stock). `}
            {q.allocatedTotal > 0 && `${q.allocatedTotal} donor unit(s) allocated to this request. `}
            {q.readyStock > 0 && `${q.readyStock} reserved unit(s) are ready for pickup and stay reserved. `}
            {limits.max > 0 ? `You can reserve ${limits.min} to ${limits.max} unit(s).` : "Nothing is left to reserve."}
          </p>
        )}

        <label className="block text-xs font-semibold text-gray-700">
          Units PRC can give from its stock
          <input
            type="number"
            min={limits.min}
            max={limits.max}
            value={Number.isNaN(units) ? "" : units}
            onChange={(e) => setUnits(e.target.valueAsNumber)}
            className="mt-1 w-28 rounded-xl border border-gray-300 p-2 text-sm font-normal text-gray-900 focus:border-violet-500 focus:outline-none"
          />
          <span className="ml-2 font-normal text-gray-500">of {needed}</span>
          {!unitsValid && (
            <span className="mt-1 block font-normal text-rose-700">
              {limits.max > 0 ? `Enter ${limits.min} to ${limits.max}.` : "Every unit is already released or allocated from donors."}
            </span>
          )}
        </label>

        <label className="block text-xs font-semibold text-gray-700">
          PRC Sorsogon pickup instructions
          <textarea
            value={instructions}
            onChange={(e) => setInstructionsEdit(e.target.value)}
            rows={4}
            maxLength={600}
            className="mt-1 w-full rounded-xl border border-gray-300 p-2.5 text-xs font-normal text-gray-800 focus:border-violet-500 focus:outline-none"
          />
          <span className="mt-0.5 block text-right font-normal text-gray-400">{instructions.trim().length}/600</span>
          {!instructionsValid && <span className="block font-normal text-rose-700">Add at least a short instruction (10+ characters).</span>}
        </label>

        {instructionsEdit !== null && (
          <button type="button" onClick={() => setInstructionsEdit(null)} className="-mt-2 text-[11px] font-semibold text-violet-700 hover:underline">
            Use the suggested instructions
          </button>
        )}

        {unitsValid && covered && (
          <label className="flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 p-3 text-xs font-semibold text-teal-950" data-testid="mark-ready-now">
            <input type="checkbox" checked={markReady} onChange={(e) => setMarkReady(e.target.checked)} className="mt-0.5 accent-teal-600" />
            <span>
              The blood is ready now: also mark it Ready for pickup
              <span className="block font-normal text-teal-900">
                The requester gets the Ready for Pickup notice and has {PICKUP_WINDOW_HOURS} hours to claim it. Untick if PRC still has to prepare it.
              </span>
            </span>
          </label>
        )}

        <div className="space-y-2 rounded-xl border border-gray-200 p-3">
          <label className="flex items-center gap-2 text-xs font-semibold text-gray-700">
            <input type="checkbox" checked={sendChat} onChange={(e) => setSendChat(e.target.checked)} className="accent-violet-600" />
            Also send a message in Support Chats
          </label>
          {sendChat && (
            <>
              <textarea
                value={chatText}
                onChange={(e) => setChatEdit(e.target.value)}
                rows={4}
                maxLength={1000}
                aria-label="Support chat message"
                className="w-full rounded-xl border border-gray-300 p-2.5 text-xs text-gray-800 focus:border-violet-500 focus:outline-none"
              />
              {chatEdit !== null && (
                <button type="button" onClick={() => setChatEdit(null)} className="text-[11px] font-semibold text-violet-700 hover:underline">
                  Reset to the suggested message
                </button>
              )}
            </>
          )}
        </div>

        <ul className="list-disc space-y-1 pl-5 text-[11px] text-gray-600">
          <li>The requester gets an in-app notification and a push on their phone.</li>
          {pending && <li><strong>This also approves the request</strong> (the review checklist is complete).</li>}
          {unitsValid && (remaining > 0
            ? <li>The other {remaining} unit{remaining === 1 ? "" : "s"} stay outstanding: authorize donor matching for them if PRC needs donors.</li>
            : <li>PRC stock covers every unit, so no donors are needed.</li>)}
        </ul>

        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800">{error}</p>}

        <div className="flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-gray-300 px-4 py-2.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">
            Cancel
          </button>
          <button
            type="submit"
            disabled={!unitsValid || !instructionsValid || busy}
            className="flex-1 rounded-xl bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-violet-700 disabled:opacity-50"
          >
            {busy ? "Sending..." : "Notify requester"}
          </button>
        </div>
      </form>
    </div>
  );
}
