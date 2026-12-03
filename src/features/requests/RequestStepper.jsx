import { LuCheck } from "react-icons/lu";
import { WORKFLOW_STAGES, remainingUnitsOf, workflowStageOf } from "./requestQueue";

/**
 * Where the request is in the Official Workflow (section 2). Stages before
 * the current one are done; a request that stopped early shows where it
 * ended instead of the stages it never reached.
 */
export default function RequestStepper({ request }) {
  const { current, ending, done, cancellation } = workflowStageOf(request);
  const stages = ending ? [...WORKFLOW_STAGES.slice(0, current + 1), ending] : WORKFLOW_STAGES;
  // Partial ready / release: the rest is still to come (as in the app).
  const rest = remainingUnitsOf(request);

  return (
    <nav aria-label="Workflow progress" className="rounded-2xl border border-gray-200 bg-white px-5 py-4">
      <ol className="flex items-start">
        {stages.map((label, index) => {
          const isEnding = Boolean(ending) && index === stages.length - 1;
          const isDone = done ? true : index < current;
          const isCurrent = !done && !isEnding && index === current;
          const dot = isEnding
            ? ending === "Rejected"
              ? "bg-rose-600 text-white"
              : "bg-gray-500 text-white"
            : isDone
              ? "bg-emerald-600 text-white"
              : isCurrent
                ? "bg-[#D91E2A] text-white ring-4 ring-red-100"
                : "border-2 border-gray-200 bg-white text-gray-400";
          return (
            <li key={label} className="relative flex flex-1 flex-col items-center text-center" aria-current={isCurrent ? "step" : undefined}>
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute right-1/2 top-3.5 h-0.5 w-full ${isDone || isCurrent || isEnding ? "bg-emerald-500" : "bg-gray-200"}`}
                />
              )}
              <span className={`relative z-10 grid h-7 w-7 place-items-center rounded-full text-xs font-bold ${dot}`}>
                {isDone ? <LuCheck size={14} /> : index + 1}
              </span>
              <span
                className={`mt-2 text-xs ${
                  isCurrent ? "font-bold text-gray-900" : isEnding ? "font-bold text-gray-700" : isDone ? "font-medium text-gray-700" : "text-gray-400"
                }`}
              >
                {label}
              </span>
              {isCurrent && !cancellation && rest.units > 0 && (
                <span className="mt-1 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                  {rest.units} unit{rest.units === 1 ? "" : "s"} still to come
                </span>
              )}
              {isCurrent && cancellation && (
                <span className="mt-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                  Cancellation requested
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
