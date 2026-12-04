// Support Chat Management (Official Workflow §6.2 #9): which conversations
// wait for PRC, how times are shown, and messages grouped by day.
// PRC replies are saved with lastMessage "Admin: …" (admin portal and the
// app's welcome), so a chat whose last message lacks it is the user's turn.

const PRC_PREFIX = "Admin: ";

const toDate = (ts) => {
  if (!ts) return null;
  const d = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** The user wrote last: PRC has not answered yet. */
export const needsReply = (chat) => {
  const last = String(chat?.lastMessage || "");
  return last.trim() !== "" && !last.startsWith(PRC_PREFIX);
};

export const previewOf = (chat) => {
  const last = String(chat?.lastMessage || "");
  if (!last.trim()) return "No messages yet";
  return last.startsWith(PRC_PREFIX) ? `You: ${last.slice(PRC_PREFIX.length)}` : last;
};

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
const time = (d) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "2m", "10:42 AM", "Yesterday", "Nov 28" or "Nov 28, 2025". */
export function listTime(ts, now = new Date()) {
  const d = toDate(ts);
  if (!d) return "";
  const days = daysBetween(d, now);
  if (days <= 0) {
    const minutes = Math.floor((now - d) / 60000);
    return minutes < 60 ? `${Math.max(1, minutes)}m` : time(d);
  }
  if (days === 1) return "Yesterday";
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export const messageTime = (ts) => {
  const d = toDate(ts);
  return d ? time(d) : "Sending…";
};

/** Centered time stamp: "10:00 AM", "Yesterday at 9:00 AM", "Wed, Dec 2 at 9:00 AM", "Nov 28, 2025 at 1:05 PM". */
function stampLabel(d, now) {
  const days = daysBetween(d, now);
  if (days <= 0) return time(d);
  if (days === 1) return `Yesterday at ${time(d)}`;
  const date =
    d.getFullYear() === now.getFullYear()
      ? d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
      : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `${date} at ${time(d)}`;
}

const STAMP_GAP_MS = 15 * 60000;

/**
 * Messenger-style thread, oldest first: a time stamp before the first message,
 * on a new day or after a 15-minute gap, and messages as
 * { kind: "msg", m, first, last } where first/last mark the ends of a run of
 * one sender (rounded corners, avatar on the last). A message still sending
 * counts as now.
 */
export function messengerThread(messages, now = new Date()) {
  const dated = messages.map((m) => ({ m, d: toDate(m.createdAt) || now })).sort((a, b) => a.d - b.d);
  const items = [];
  let prev = null;
  for (const { m, d } of dated) {
    const stamp = !prev || daysBetween(prev.d, d) !== 0 || d - prev.d >= STAMP_GAP_MS;
    if (stamp) items.push({ kind: "stamp", key: `stamp_${m.id}`, label: stampLabel(d, now) });
    const first = stamp || prev.m.senderId !== m.senderId;
    if (first && prev) prev.item.last = true;
    const item = { kind: "msg", key: m.id, m, first, last: false };
    items.push(item);
    prev = { m, d, item };
  }
  if (prev) prev.item.last = true;
  return items;
}

/** state: all | needs_reply | answered. Needs reply first, then newest. */
export function filterChats(chats, { state = "all", term = "" } = {}) {
  const q = String(term).toLowerCase().trim();
  const time = (c) => toDate(c.lastMessageTime)?.getTime() || 0;
  return chats
    .filter((c) => state === "all" || (state === "needs_reply") === needsReply(c))
    .filter((c) => !q || [c.userName, c.memberId, c.lastMessage, c.userId].some((v) => String(v || "").toLowerCase().includes(q)))
    .sort((a, b) => Number(needsReply(b)) - Number(needsReply(a)) || time(b) - time(a));
}

export function chatCounts(chats) {
  const waiting = chats.filter(needsReply).length;
  return { all: chats.length, needs_reply: waiting, answered: chats.length - waiting };
}
