// Announcements page helpers (Official Workflow §6.2 #10): event timing,
// list filters, the push preview and unsaved-change checks. Display only:
// the stored fields are unchanged (see services/firestore/announcements.js).
import { AnnouncementKind } from "../../services/firestore/announcements";

const PH_OFFSET = "+08:00";

/** Today's date in the Philippines as 'YYYY-MM-DD'. */
export function phToday(now = new Date()) {
  const ph = new Date(now.getTime() + 8 * 3600000);
  return ph.toISOString().slice(0, 10);
}

const dayNumber = (ymd) => Math.round(new Date(`${ymd}T00:00:00${PH_OFFSET}`).getTime() / 86400000);

/**
 * Where an event stands: { state: 'upcoming' | 'today' | 'past', days, label }.
 * Null for announcements and events without a valid date.
 */
export function eventTiming(item, now = new Date()) {
  if (item?.kind !== AnnouncementKind.event || !/^\d{4}-\d{2}-\d{2}$/.test(item?.eventDate || "")) return null;
  const days = dayNumber(item.eventDate) - dayNumber(phToday(now));
  if (Number.isNaN(days)) return null;
  if (days < 0) return { state: "past", days, label: days === -1 ? "Ended yesterday" : `Ended ${-days} days ago` };
  if (days === 0) return { state: "today", days, label: "Today" };
  if (days === 1) return { state: "upcoming", days, label: "Tomorrow" };
  return { state: "upcoming", days, label: `In ${days} days` };
}

export const FILTERS = [
  { id: "all", label: "All" },
  { id: "announcement", label: "Announcements" },
  { id: "upcoming", label: "Upcoming events" },
  { id: "past", label: "Past events" },
];

const matchesFilter = (item, filter, now) => {
  if (filter === "all") return true;
  if (filter === "announcement") return item.kind !== AnnouncementKind.event;
  const timing = eventTiming(item, now);
  if (filter === "past") return timing?.state === "past";
  if (filter === "upcoming") return item.kind === AnnouncementKind.event && timing?.state !== "past";
  return true;
};

const textOf = (item) => [item.title, item.message, item.content, item.eventPlace].map((v) => String(v || "")).join(" ").toLowerCase();

export function filterAnnouncements(list, { filter = "all", term = "", now = new Date() } = {}) {
  const q = String(term).trim().toLowerCase();
  return (list || []).filter((item) => matchesFilter(item, filter, now) && (!q || textOf(item).includes(q)));
}

export function filterCounts(list, now = new Date()) {
  return Object.fromEntries(FILTERS.map((f) => [f.id, filterAnnouncements(list, { filter: f.id, now }).length]));
}

/** What the phone shows; matches blood_connect_backend notifications/content.py announcement(). */
export function pushPreview(form) {
  const title = String(form?.title || "").trim() || "PRC announcement";
  const text = String(form?.message || "").split(/\s+/).filter(Boolean).join(" ");
  const body = text.length <= 160 ? text : `${text.slice(0, 159).trimEnd()}…`;
  return { title, body: body || "Open Blood-Connect to read the announcement." };
}

const FIELDS = ["kind", "title", "message", "eventDate", "eventTime", "eventPlace"];

/** True when the form differs from what it opened with (ignoring spaces at the ends). */
export function isDirty(initial, form) {
  return FIELDS.some((k) => String(initial?.[k] ?? "").trim() !== String(form?.[k] ?? "").trim());
}

/** "62 / 120" turns amber at 90% of the limit and red over it. */
export function counterTone(length, max) {
  if (length > max) return "over";
  if (length >= max * 0.9) return "near";
  return "ok";
}
