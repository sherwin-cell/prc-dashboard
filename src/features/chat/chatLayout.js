// Support Chats: the line between the conversation list and the open chat
// can be dragged to make the list wider or narrower. Dragged far enough left,
// the list collapses to avatars only (like Messenger's narrow mode).

export const LIST_MIN = 260;
export const LIST_MAX = 520;
export const LIST_DEFAULT = 352;
export const LIST_COLLAPSED = 84;
/** Dragging the line left of this collapses the list. */
export const COLLAPSE_BELOW = 180;

const KEY = "supportChats.list";

/** Where the dragged line is (px from the list's left edge) → the list's size. */
export function listSizeAt(x) {
  if (!Number.isFinite(x)) return { collapsed: false, width: LIST_DEFAULT };
  if (x < COLLAPSE_BELOW) return { collapsed: true, width: LIST_COLLAPSED };
  return { collapsed: false, width: Math.round(Math.min(LIST_MAX, Math.max(LIST_MIN, x))) };
}

/** Saved size, or the default when nothing valid is stored. */
export function loadListSize(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) || "null");
    if (saved?.collapsed === true) return { collapsed: true, width: LIST_COLLAPSED };
    return listSizeAt(Number(saved?.width));
  } catch {
    return { collapsed: false, width: LIST_DEFAULT };
  }
}

export function saveListSize(size, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, JSON.stringify(size));
  } catch {
    // Private mode or full storage: the size just isn't remembered.
  }
}
