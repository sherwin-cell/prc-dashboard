import { LuFlaskConical } from "react-icons/lu";

import { EMULATOR } from "../../firebase/emulator";

/**
 * Always-visible notice that the portal is on local emulators with test data.
 * Renders nothing outside emulator mode. Fixed in a corner so it never shifts
 * the page layout (screenshots match the real portal apart from this badge).
 */
const EmulatorBadge = () => {
  if (!EMULATOR) return null;
  return (
    <div
      role="status"
      data-testid="emulator-badge"
      aria-label={`Emulator mode: local test data (${EMULATOR.projectId}). Not connected to production; backend features are off.`}
      className="pointer-events-none fixed bottom-3 right-3 z-[1000] flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50/95 px-3 py-1 text-[11px] text-amber-900 shadow-md backdrop-blur"
    >
      <LuFlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="font-bold uppercase tracking-wide">Emulator mode</span>
      <span aria-hidden="true">· local test data, not production</span>
    </div>
  );
};

export default EmulatorBadge;
