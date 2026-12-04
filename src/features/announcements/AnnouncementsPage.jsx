import { useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  Megaphone,
  Pencil,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";

import { useAuth } from "../../context/useAuth";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import {
  AnnouncementKind,
  AnnouncementStatus,
  MESSAGE_MAX,
  TITLE_MAX,
  archiveAnnouncement,
  createAnnouncement,
  deleteAnnouncement,
  restoreAnnouncement,
  subscribeToAnnouncements,
  updateAnnouncement,
  validateAnnouncement,
} from "../../services/firestore/announcements";
import { FILTERS, counterTone, eventTiming, filterAnnouncements, filterCounts, isDirty, phToday, pushPreview } from "./announcementView";

const EMPTY = { kind: AnnouncementKind.announcement, title: "", message: "", eventDate: "", eventTime: "", eventPlace: "" };

const dateLabel = (date) =>
  date ? new Date(`${date}T00:00:00+08:00`).toLocaleDateString("en-PH", { weekday: "short", month: "long", day: "numeric", year: "numeric" }) : "";

const timeLabel = (time) => {
  if (!time) return "";
  const [h, m] = time.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
};

const stampLabel = (value) => {
  const date = value?.toDate?.();
  return date ? date.toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Just now";
};

const TIMING_CLASSES = {
  today: "bg-emerald-100 text-emerald-800",
  upcoming: "bg-sky-100 text-sky-800",
  past: "bg-amber-100 text-amber-800",
};

/** The form fields of a stored item (older records kept the text in `content`). */
const formOf = (item) => ({
  ...EMPTY,
  ...item,
  message: item.message ?? item.content ?? "",
  kind: item.kind || AnnouncementKind.announcement,
  eventTime: item.eventTime || "",
});

/** How the item looks in the mobile app. */
function AnnouncementCard({ item }) {
  const isEvent = item.kind === AnnouncementKind.event;
  return (
    <div className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
      <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${isEvent ? "bg-sky-100 text-sky-800" : "bg-red-50 text-[#B71C1C]"}`}>
        {isEvent ? "Event" : "Announcement"}
      </span>
      <h3 className={`break-words text-base font-bold ${item.title ? "text-gray-900" : "text-gray-300"}`}>{item.title || "Title"}</h3>
      {isEvent && (item.eventDate || item.eventPlace) && (
        <div className="space-y-1 rounded-xl bg-sky-50 p-2.5 text-xs text-sky-900">
          {item.eventDate && (
            <p className="flex items-center gap-1.5">
              <CalendarDays size={14} /> {dateLabel(item.eventDate)}
              {item.eventTime ? `, ${timeLabel(item.eventTime)}` : ""}
            </p>
          )}
          {item.eventPlace && (
            <p className="flex items-center gap-1.5">
              <MapPin size={14} /> {item.eventPlace}
            </p>
          )}
        </div>
      )}
      <p className={`whitespace-pre-line break-words text-sm ${item.message ? "text-gray-700" : "text-gray-300"}`}>{item.message || "Message"}</p>
    </div>
  );
}

/** The push notification every user receives when it is first published. */
function PushPreview({ form }) {
  const push = pushPreview(form);
  return (
    <div className="flex gap-3 rounded-2xl bg-white/90 p-3 shadow-sm ring-1 ring-gray-200">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#B71C1C] text-white">
        <Bell size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex justify-between gap-2 text-[11px] text-gray-500">
          <span className="font-semibold uppercase tracking-wide">Blood-Connect</span>
          <span>now</span>
        </p>
        <p className="truncate text-sm font-bold text-gray-900">{push.title}</p>
        <p className="line-clamp-2 text-xs text-gray-600">{push.body}</p>
      </div>
    </div>
  );
}

function Field({ label, error, hint, counter, children }) {
  const tone = counter ? counterTone(counter[0], counter[1]) : "ok";
  return (
    <label className="block space-y-1">
      <span className="flex items-baseline justify-between gap-2 text-xs font-semibold text-gray-700">
        {label}
        {counter && (
          <span className={`font-normal tabular-nums ${tone === "over" ? "text-red-600" : tone === "near" ? "text-amber-600" : "text-gray-400"}`}>
            {counter[0]} / {counter[1]}
          </span>
        )}
      </span>
      {children}
      {error ? <span className="block text-xs text-red-600">{error}</span> : hint ? <span className="block text-xs text-gray-500">{hint}</span> : null}
    </label>
  );
}

const inputClass = (error) =>
  `w-full rounded-xl border p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-red-100 ${error ? "border-red-400" : "border-gray-300 focus:border-[#D32F2F]"}`;

/** New / edit form with live previews; a new one is confirmed before it is pushed to everyone. */
function AnnouncementForm({ initial, editing, busy, onCancel, onSave }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const [step, setStep] = useState("edit"); // edit | confirm | discard
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const isEvent = form.kind === AnnouncementKind.event;
  const dirty = isDirty(initial, form);
  const today = phToday();
  const pastDate = isEvent && form.eventDate && form.eventDate < today;

  const close = () => (dirty && !busy ? setStep("discard") : onCancel());

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (step === "edit") close();
      else setStep("edit");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const submit = (e) => {
    e.preventDefault();
    const checked = validateAnnouncement(form);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    if (editing) onSave(form, setErrors);
    else setStep("confirm");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="announcement-form-title"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <form onSubmit={submit} className="grid w-full max-w-5xl overflow-hidden rounded-2xl bg-white shadow-xl md:grid-cols-[1fr_22rem]">
        <div className="space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h2 id="announcement-form-title" className="text-lg font-bold text-gray-900">
              {editing ? "Edit announcement" : "New announcement"}
            </h2>
            <button type="button" onClick={close} aria-label="Close" className="rounded-lg p-1 text-gray-500 hover:bg-gray-100">
              <X size={18} />
            </button>
          </div>

          <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
            {[
              [AnnouncementKind.announcement, "Announcement", Megaphone, "News, reminders, office notices"],
              [AnnouncementKind.event, "Event", CalendarDays, "Blood drives and activities with a date"],
            ].map(([value, label, Icon, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.kind === value}
                onClick={() => setForm((f) => ({ ...f, kind: value }))}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left ${form.kind === value ? "border-[#D32F2F] bg-red-50 ring-1 ring-[#D32F2F]" : "border-gray-300 hover:bg-gray-50"}`}
              >
                <Icon size={18} className={form.kind === value ? "text-[#B71C1C]" : "text-gray-400"} />
                <span>
                  <span className={`block text-sm font-bold ${form.kind === value ? "text-[#B71C1C]" : "text-gray-800"}`}>{label}</span>
                  <span className="block text-xs text-gray-500">{hint}</span>
                </span>
              </button>
            ))}
          </div>

          <Field label="Title" error={errors.title} counter={[form.title.trim().length, TITLE_MAX]}>
            <input
              value={form.title}
              onChange={set("title")}
              maxLength={TITLE_MAX + 20}
              placeholder={isEvent ? "e.g. Bloodletting activity at Sorsogon State University" : "e.g. PRC office closed on December 25"}
              className={inputClass(errors.title)}
            />
          </Field>

          {isEvent && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-sky-100 bg-sky-50/50 p-3">
              <Field label="Event date" error={errors.eventDate}>
                <input type="date" value={form.eventDate} min={editing ? undefined : today} onChange={set("eventDate")} className={inputClass(errors.eventDate)} />
              </Field>
              <Field label="Time (optional)" error={errors.eventTime}>
                <input type="time" value={form.eventTime} onChange={set("eventTime")} className={inputClass(errors.eventTime)} />
              </Field>
              {pastDate && !errors.eventDate && (
                <p className="col-span-2 flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                  <AlertTriangle size={14} /> This date has already passed. Check the date before posting.
                </p>
              )}
              <div className="col-span-2">
                <Field label="Place" error={errors.eventPlace}>
                  <input value={form.eventPlace} onChange={set("eventPlace")} maxLength={TITLE_MAX + 20} placeholder="e.g. PRC Sorsogon Chapter, Sorsogon City" className={inputClass(errors.eventPlace)} />
                </Field>
              </div>
            </div>
          )}

          <Field label="Message" error={errors.message} counter={[form.message.trim().length, MESSAGE_MAX]} hint="The first 160 characters appear in the push notification.">
            <textarea rows={7} value={form.message} onChange={set("message")} maxLength={MESSAGE_MAX + 50} className={inputClass(errors.message)} />
          </Field>

          {step === "discard" ? (
            <div role="alert" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-sm font-semibold text-amber-900">Discard your changes?</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setStep("edit")} className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold">
                  Keep editing
                </button>
                <button type="button" onClick={onCancel} className="flex-1 rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700">
                  Discard
                </button>
              </div>
            </div>
          ) : step === "confirm" ? (
            <div role="alert" className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-3">
              <p className="flex items-start gap-2 text-sm text-red-900">
                <Send size={16} className="mt-0.5 shrink-0" />
                <span>
                  <strong>Publish to every Blood-Connect user?</strong> It appears in the app right away and each user gets the push notification shown on the right.
                  The notification can&apos;t be taken back, but you can still edit or archive the post later.
                </span>
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setStep("edit")} disabled={busy} className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold">
                  Back
                </button>
                <button type="button" onClick={() => onSave(form, setErrors, () => setStep("edit"))} disabled={busy} className="flex-1 rounded-xl bg-[#D32F2F] px-4 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50">
                  {busy ? "Publishing..." : "Publish and notify"}
                </button>
              </div>
            </div>
          ) : (
            <>
              <p className="text-xs text-gray-500">
                {editing ? "Saving changes updates the post in the app. No new notification is sent." : "Next, you'll confirm before it goes to every user."}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={close} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold hover:bg-gray-50">
                  Cancel
                </button>
                <button type="submit" disabled={busy || (editing && !dirty)} className="flex-1 rounded-xl bg-[#D32F2F] px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
                  {busy ? "Saving..." : editing ? "Save changes" : "Review and publish"}
                </button>
              </div>
            </>
          )}
        </div>

        <aside className="space-y-4 border-t border-gray-100 bg-gray-50 p-5 md:border-l md:border-t-0">
          {!editing && (
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
                <Bell size={13} /> Push notification
              </p>
              <PushPreview form={form} />
            </div>
          )}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
              <Smartphone size={13} /> In the app
            </p>
            <AnnouncementCard item={form} />
          </div>
        </aside>
      </form>
    </div>
  );
}

function ConfirmDialog({ title, body, button, danger, busy, onCancel, onConfirm }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="text-lg font-bold text-gray-900">{title}</h3>
        <p className="text-sm text-gray-600">{body}</p>
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold">
            Back
          </button>
          <button onClick={onConfirm} disabled={busy} className={`flex-1 rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${danger ? "bg-red-600 hover:bg-red-700" : "bg-gray-900"}`}>
            {busy ? "Working..." : button}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One post in the list: date tile, timing, clamped message, who/when, actions. */
function AnnouncementRow({ item, published, onEdit, onArchive, onRestore, onTemplate, onDelete }) {
  const [open, setOpen] = useState(false);
  const isEvent = item.kind === AnnouncementKind.event;
  const timing = eventTiming(item);
  const message = item.message ?? item.content ?? "";
  const long = message.length > 220 || message.split("\n").length > 3;
  const date = isEvent && item.eventDate ? new Date(`${item.eventDate}T00:00:00+08:00`) : null;
  const btn = "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold";

  return (
    <article className={`flex gap-4 rounded-2xl border bg-white p-4 shadow-xs ${published && timing?.state === "past" ? "border-amber-200" : "border-gray-200"}`}>
      {date ? (
        <div className="flex h-16 w-14 shrink-0 flex-col overflow-hidden rounded-xl border border-sky-200 text-center">
          <span className="bg-sky-600 py-0.5 text-[10px] font-bold uppercase text-white">{date.toLocaleDateString("en-PH", { month: "short" })}</span>
          <span className="grid flex-1 place-items-center text-xl font-extrabold text-sky-900">{date.getDate()}</span>
        </div>
      ) : (
        <div className="grid h-16 w-14 shrink-0 place-items-center rounded-xl bg-red-50 text-[#B71C1C]">
          <Megaphone size={22} />
        </div>
      )}

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${isEvent ? "bg-sky-100 text-sky-800" : "bg-red-50 text-[#B71C1C]"}`}>{isEvent ? "Event" : "Announcement"}</span>
          {timing && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${TIMING_CLASSES[timing.state]}`}>{timing.label}</span>}
          {item.updatedBy && <span className="text-[11px] text-gray-400">Edited</span>}
        </div>
        <h3 className="break-words text-base font-bold text-gray-900">{item.title || "PRC announcement"}</h3>
        {isEvent && (item.eventDate || item.eventPlace) && (
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-sky-900">
            {item.eventDate && (
              <span className="inline-flex items-center gap-1">
                <Clock size={13} /> {dateLabel(item.eventDate)}
                {item.eventTime ? `, ${timeLabel(item.eventTime)}` : ""}
              </span>
            )}
            {item.eventPlace && (
              <span className="inline-flex items-center gap-1">
                <MapPin size={13} /> {item.eventPlace}
              </span>
            )}
          </p>
        )}
        <p className={`whitespace-pre-line break-words text-sm text-gray-700 ${open ? "" : "line-clamp-3"}`}>{message}</p>
        {long && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="text-xs font-semibold text-[#B71C1C] hover:underline">
            {open ? "Show less" : "Show more"}
          </button>
        )}
        {published && timing?.state === "past" && (
          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
            <AlertTriangle size={13} /> This event is over but still shows in the app. Archive it to hide it.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="mr-auto text-xs text-gray-500">
            {published ? "Published" : "Archived"} {stampLabel(published ? item.publishedAt || item.createdAt : item.archivedAt)}
            {item.createdBy?.name ? ` · by ${item.createdBy.name}` : ""}
          </span>
          {published ? (
            <>
              <button onClick={onEdit} className={`${btn} border-gray-300 hover:bg-gray-50`}>
                <Pencil size={13} /> Edit
              </button>
              <button onClick={onArchive} className={`${btn} ${timing?.state === "past" ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100" : "border-gray-300 hover:bg-gray-50"}`}>
                <Archive size={13} /> Archive
              </button>
            </>
          ) : (
            <>
              <button onClick={onRestore} className={`${btn} border-gray-300 hover:bg-gray-50`}>
                <RotateCcw size={13} /> Restore
              </button>
              <button onClick={onTemplate} title="Start a new post with this text" className={`${btn} border-gray-300 hover:bg-gray-50`}>
                <Copy size={13} /> Use as template
              </button>
              <button onClick={onDelete} className={`${btn} border-red-200 text-red-700 hover:bg-red-50`}>
                <Trash2 size={13} /> Delete
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

const TABS = [
  { id: AnnouncementStatus.published, label: "Published" },
  { id: AnnouncementStatus.archived, label: "Archived" },
];

/**
 * Announcements (Official Workflow §6.2 #10): PRC-related announcements and
 * events. Published ones appear in the mobile app for every user; archived
 * ones are hidden but kept.
 */
export default function AnnouncementsPage() {
  const { currentUser } = useAuth();
  const [lists, setLists] = useState({ published: null, archived: null });
  const [tab, setTab] = useState(AnnouncementStatus.published);
  const [filter, setFilter] = useState("all");
  const [term, setTerm] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(null); // null | { initial, id? }
  const [confirm, setConfirm] = useState(null); // {action, item}
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const failed = () => setError("Unable to load announcements. Check your connection and try again.");
    const stops = TABS.map((t) =>
      subscribeToAnnouncements(
        t.id,
        (list) => setLists((l) => ({ ...l, [t.id]: list })),
        () => {
          setLists((l) => ({ ...l, [t.id]: [] }));
          failed();
        },
      ),
    );
    return () => stops.forEach((stop) => stop());
  }, []);

  // Success messages fade after a few seconds.
  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(id);
  }, [notice]);

  const done = (message) => {
    setError("");
    setNotice(message);
  };

  const openNew = () => setForm({ initial: EMPTY });
  const openEdit = (item) => setForm({ id: item.id, initial: formOf(item) });
  // A fresh post from an archived one; the old event date is cleared on purpose.
  const openTemplate = (item) => setForm({ initial: { ...formOf(item), id: undefined, eventDate: "", eventTime: "" } });

  const save = async (values, setErrors, backToEdit) => {
    setBusy(true);
    const result = form?.id ? await updateAnnouncement(form.id, values, currentUser) : await createAnnouncement(values, currentUser);
    setBusy(false);
    if (!result.success) {
      if (result.errors) setErrors(result.errors);
      backToEdit?.();
      setError(result.error || "Could not save the announcement.");
      return;
    }
    done(form?.id ? "Changes saved." : "Published. Every Blood-Connect user can now see it and gets a notification.");
    setForm(null);
    if (!form?.id) {
      setTab(AnnouncementStatus.published);
      setFilter("all");
      setTerm("");
    }
  };

  const ACTIONS = {
    archive: {
      title: "Archive this announcement?",
      body: "It will no longer show in the mobile app. You can restore it later.",
      button: "Archive",
      run: (item) => archiveAnnouncement(item.id, currentUser),
      done: "Archived. It is hidden from the app.",
    },
    restore: {
      title: "Restore this announcement?",
      body: "It will show in the mobile app again. No new push notification is sent.",
      button: "Restore",
      run: (item) => restoreAnnouncement(item.id, currentUser),
      done: "Restored. It shows in the app again.",
    },
    delete: {
      title: "Delete this announcement?",
      body: "It will be removed permanently. This cannot be undone.",
      button: "Delete",
      danger: true,
      run: (item) => deleteAnnouncement(item.id, currentUser),
      done: "Deleted.",
    },
  };

  const runConfirm = async () => {
    const action = ACTIONS[confirm.action];
    setBusy(true);
    const result = await action.run(confirm.item);
    setBusy(false);
    if (!result.success) {
      setError(result.error || "Something went wrong.");
    } else {
      done(action.done);
    }
    setConfirm(null);
  };

  const all = lists[tab];
  const counts = all ? filterCounts(all) : null;
  const shown = all ? filterAnnouncements(all, { filter, term }) : null;
  const published = tab === AnnouncementStatus.published;
  const pastShowing = lists.published ? filterCounts(lists.published).past : 0;
  const switchTab = (id) => {
    setTab(id);
    setFilter("all");
  };

  return (
    <section className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="rounded-xl bg-red-50 p-3 text-[#B71C1C]">
          <Megaphone size={24} />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-extrabold text-gray-900">Announcements</h1>
          <p className="text-sm text-gray-600">PRC-Sorsogon announcements and events. Published ones show in the Blood-Connect app for every user.</p>
        </div>
        <button onClick={openNew} className="inline-flex items-center gap-2 rounded-xl bg-[#D32F2F] px-4 py-2.5 text-sm font-bold text-white hover:bg-red-700">
          <SquarePen size={16} /> New announcement
        </button>
      </header>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle size={18} className="shrink-0" />
          <span className="flex-1">{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss" className="rounded p-0.5 hover:bg-red-100">
            <X size={15} />
          </button>
        </div>
      )}
      {notice && !error && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          <CheckCircle2 size={17} className="shrink-0" /> {notice}
        </p>
      )}

      {pastShowing > 0 && !(published && filter === "past") && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle size={17} className="shrink-0" />
          <span className="flex-1">
            {pastShowing === 1 ? "1 event is over but still shows in the app." : `${pastShowing} events are over but still show in the app.`}
          </span>
          <button
            onClick={() => {
              setTab(AnnouncementStatus.published);
              setFilter("past");
            }}
            className="rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"
          >
            Review past events
          </button>
        </div>
      )}

      <div role="tablist" className="flex gap-1 border-b border-gray-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => switchTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold ${tab === t.id ? "border-[#D32F2F] text-[#B71C1C]" : "border-transparent text-gray-500 hover:text-gray-900"}`}
          >
            {t.label}
            <span className="ml-1.5 rounded-full bg-gray-100 px-1.5 text-[11px] text-gray-600">{lists[t.id]?.length ?? "…"}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Search title, message or place"
            aria-label="Search announcements"
            className="w-full rounded-xl border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-[#D32F2F] focus:outline-none focus:ring-2 focus:ring-red-100"
          />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              aria-pressed={filter === f.id}
              className={`rounded-full px-3 py-1.5 text-xs font-bold ${filter === f.id ? "bg-red-50 text-[#B71C1C] ring-1 ring-red-200" : "text-gray-600 hover:bg-gray-100"}`}
            >
              {f.label} <span className="tabular-nums opacity-70">{counts?.[f.id] ?? ""}</span>
            </button>
          ))}
        </div>
      </div>

      {shown === null ? (
        <LoadingSpinner />
      ) : shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 p-10 text-center text-sm text-gray-500">
          {all.length > 0 ? (
            <>
              Nothing matches this search or filter.{" "}
              <button
                onClick={() => {
                  setFilter("all");
                  setTerm("");
                }}
                className="font-semibold text-[#B71C1C] hover:underline"
              >
                Clear filters
              </button>
            </>
          ) : published ? (
            <>
              <Megaphone size={28} className="mx-auto mb-2 text-gray-300" />
              Nothing published yet.{" "}
              <button onClick={openNew} className="font-semibold text-[#B71C1C] hover:underline">
                Post the first announcement
              </button>
            </>
          ) : (
            "No archived announcements."
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((item) => (
            <AnnouncementRow
              key={item.id}
              item={item}
              published={published}
              onEdit={() => openEdit(item)}
              onArchive={() => setConfirm({ action: "archive", item })}
              onRestore={() => setConfirm({ action: "restore", item })}
              onTemplate={() => openTemplate(item)}
              onDelete={() => setConfirm({ action: "delete", item })}
            />
          ))}
        </div>
      )}

      {form && <AnnouncementForm initial={form.initial} editing={Boolean(form.id)} busy={busy} onCancel={() => setForm(null)} onSave={save} />}
      {confirm && <ConfirmDialog {...ACTIONS[confirm.action]} busy={busy} onCancel={() => setConfirm(null)} onConfirm={runConfirm} />}
    </section>
  );
}
