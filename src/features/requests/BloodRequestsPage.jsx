import { LuChevronRight, LuInbox, LuPackageCheck } from "react-icons/lu";
import {
  isRequestArchived,
  releasedUnitsOf,
  requestStateLabel,
  requestStatusClasses,
  unitsNeededOf,
} from "../../constants/statuses";
import { isPickupOverdue } from "../../services/firestore/fulfillment";
import {
  BLOOD_TYPES,
  needsOverdueReview,
  nextStepOf,
  QUEUE_TABS,
  SORSOGON_MUNICIPALITIES,
  URGENCY,
  reservedUnitsOf,
  requestNumberOf,
  showsUrgency,
  urgencyOf,
  patientNameOf,
} from "./requestQueue";

const NEXT_TONES = {
  amber: "text-amber-800",
  sky: "text-sky-800",
  teal: "text-teal-800",
  rose: "font-semibold text-rose-700",
  gray: "text-gray-500",
};

const selectClasses =
  "rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 focus:border-[#D91E2A] focus:outline-none";

/**
 * Workflow tabs, quick filters and the request table. Every row says what
 * PRC does next; clicking it opens the request page. Data and filters live
 * in ParentBloodRequestsManager.
 */
const BloodRequestsPage = ({ rows, counts, filters, onFilter, onSelect, loading, error }) => (
  <section className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-xs" aria-label="Blood requests">
    <div role="tablist" aria-label="Request status" className="flex gap-1 overflow-x-auto border-b border-gray-100 px-4 pt-3">
      {QUEUE_TABS.map((t) => {
        const active = t.id === filters.tab;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={active}
            onClick={() => onFilter({ tab: t.id })}
            className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-2.5 pt-1 text-sm font-semibold transition-colors ${
              active ? "border-[#D91E2A] text-[#D91E2A]" : "border-transparent text-gray-500 hover:text-gray-900"
            }`}
          >
            {t.label}
            <span className={`rounded-full px-1.5 py-px text-[10px] tabular-nums ${active ? "bg-red-50 text-[#D91E2A]" : "bg-gray-100 text-gray-500"}`}>
              {counts[t.id] ?? 0}
            </span>
          </button>
        );
      })}
    </div>

    <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 bg-gray-50/60 px-4 py-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Blood type">
        {["", ...BLOOD_TYPES].map((type) => {
          const active = filters.bloodType === type;
          return (
            <button
              key={type || "all"}
              onClick={() => onFilter({ bloodType: type })}
              aria-pressed={active}
              className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                active ? "bg-[#D91E2A] text-white" : "border border-gray-200 bg-white text-gray-600 hover:border-red-200 hover:text-[#D91E2A]"
              }`}
            >
              {type || "All"}
            </button>
          );
        })}
      </div>
      <div className="ml-auto flex flex-wrap gap-2">
        <select aria-label="Municipality" value={filters.municipality} onChange={(e) => onFilter({ municipality: e.target.value })} className={selectClasses}>
          <option value="">All municipalities</option>
          {SORSOGON_MUNICIPALITIES.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <select aria-label="Urgency" value={filters.urgency} onChange={(e) => onFilter({ urgency: e.target.value })} className={selectClasses}>
          <option value="">Any urgency</option>
          <option value="urgent">Urgent</option>
          <option value="normal">Normal</option>
          <option value="due">Needed today or overdue</option>
        </select>
      </div>
    </div>

    {error && (
      <p role="alert" className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800">{error}</p>
    )}

    <div className="overflow-x-auto">
      <table className="min-w-full text-left text-xs">
        <thead className="bg-white text-[10px] font-bold uppercase tracking-wider text-gray-400">
          <tr className="border-b border-gray-100">
            <th className="px-4 py-3">Patient</th>
            <th className="px-3 py-3">Type</th>
            <th className="px-3 py-3 text-right">Units</th>
            <th className="px-3 py-3">Hospital</th>
            <th className="px-3 py-3">Urgency</th>
            <th className="px-3 py-3">Status and next step</th>
            <th className="w-8 px-2 py-3"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? (
            <tr><td colSpan={7} className="px-4 py-12 text-center text-gray-400">Loading blood requests...</td></tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-14 text-center text-gray-400">
                <LuInbox size={26} className="mx-auto mb-2" />
                No requests match these filters.
              </td>
            </tr>
          ) : (
            rows.map(({ request, requesterName, municipality }) => {
              const next = nextStepOf(request);
              const urgency = showsUrgency(request) ? urgencyOf(request) : null;
              const reserved = reservedUnitsOf(request);
              const released = releasedUnitsOf(request);
              const overdue = isPickupOverdue(request);
              const review = needsOverdueReview(request);
              const ageSex = [request.patientAge && `${request.patientAge}y`, request.patientSex].filter(Boolean).join(" ");
              return (
                <tr key={request.id} onClick={() => onSelect(request.id)} className="group cursor-pointer transition-colors hover:bg-red-50/40">
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(request.id);
                      }}
                      className="max-w-[220px] truncate text-left text-[13px] font-semibold text-gray-900 hover:text-[#D91E2A] focus:outline-none focus-visible:underline"
                    >
                      {patientNameOf(request) || "Unnamed patient"}
                    </button>
                    <p className="max-w-[220px] truncate text-[11px] text-gray-500">
                      {requesterName || "Requester"} · <span className="font-mono">{requestNumberOf(request)}</span>
                      {ageSex ? ` · ${ageSex}` : ""}
                    </p>
                  </td>
                  <td className="px-3 py-3">
                    <span className="inline-block min-w-9 rounded-full border border-red-100 bg-red-50 px-2 py-0.5 text-center text-[11px] font-extrabold text-[#D91E2A]">
                      {request.bloodType || "?"}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    <span className="font-bold text-gray-900">{unitsNeededOf(request)}</span>
                    {reserved > 0 && (
                      <span className="ml-1 inline-flex items-center gap-0.5 text-[10px] font-bold text-violet-700" title={`${reserved} reserved at PRC`}>
                        <LuPackageCheck size={11} />{reserved}
                      </span>
                    )}
                    {released > 0 && (
                      <span className="block text-[10px] font-bold text-emerald-700" title="Units released to the requester">
                        {released}/{unitsNeededOf(request)} released
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <p className="max-w-[200px] truncate font-medium text-gray-800">{request.hospitalName || request.hospital || "—"}</p>
                    <p className="text-[11px] text-gray-500">{municipality || "Municipality not set"}</p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    {urgency ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-gray-700">
                        <span className={`h-2 w-2 rounded-full ${urgency.dot}`} />
                        {urgency.label}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-gray-400">
                        <span className={`h-2 w-2 rounded-full ${URGENCY.none.dot}`} />—
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${requestStatusClasses(request.status)}`}>
                      {requestStateLabel(request)}
                    </span>
                    {overdue && (
                      <span className="ml-1 whitespace-nowrap rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                        Pickup overdue
                      </span>
                    )}
                    {review && !overdue && (
                      <span
                        className="ml-1 whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                        title="Past its needed-by date: requests never expire automatically, so PRC decides"
                      >
                        Past needed-by date
                      </span>
                    )}
                    {isRequestArchived(request) && (
                      <span className="ml-1 rounded-full bg-gray-200 px-2 py-0.5 text-[11px] font-semibold text-gray-600">Archived</span>
                    )}
                    <p className={`mt-1 max-w-[320px] text-[11px] leading-snug ${NEXT_TONES[next.tone] || NEXT_TONES.gray}`}>{next.text}</p>
                  </td>
                  <td className="px-2 py-3 text-gray-300 group-hover:text-[#D91E2A]"><LuChevronRight size={16} /></td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  </section>
);

export default BloodRequestsPage;
