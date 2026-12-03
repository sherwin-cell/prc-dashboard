import { useEffect, useState } from "react";
import { AlertCircle, Archive, CalendarDays, MapPin, Megaphone, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";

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

/** How the item looks in the mobile app. */
function AnnouncementCard({ item }) {
  const isEvent = item.kind === AnnouncementKind.event;
  return (
    <div className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 shadow-xs">
      <div className="flex items-start gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${isEvent ? "bg-sky-100 text-sky-800" : "bg-red-50 text-[#B71C1C]"}`}>
          {isEvent ? "Event" : "Announcement"}
        </span>
      </div>
      <h3 className="text-base font-bold text-gray-900 break-words">{item.title || "Title"}</h3>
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
      <p className="whitespace-pre-line break-words text-sm text-gray-700">{item.message || "Message"}</p>
    </div>
  );
}

function Field({ label, error, hint, children }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-semibold text-gray-700">{label}</span>
      {children}
      {error ? <span className="block text-xs text-red-600">{error}</span> : hint ? <span className="block text-xs text-gray-400">{hint}</span> : null}
    </label>
  );
}

const inputClass = (error) => `w-full rounded-xl border p-2.5 text-sm ${error ? "border-red-400" : "border-gray-300"}`;

/** New / edit form with a live preview of the app card. */
function AnnouncementForm({ initial, busy, onCancel, onSave }) {
  const [form, setForm] = useState({ ...EMPTY, ...initial });
  const [errors, setErrors] = useState({});
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const isEvent = form.kind === AnnouncementKind.event;
  const editing = Boolean(initial?.id);

  const submit = (e) => {
    e.preventDefault();
    const checked = validateAnnouncement(form);
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) onSave(form, setErrors);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="announcement-form-title">
      <form onSubmit={submit} className="grid w-full max-w-4xl gap-6 rounded-2xl bg-white p-6 shadow-xl md:grid-cols-2">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 id="announcement-form-title" className="text-lg font-bold text-gray-900">
              {editing ? "Edit announcement" : "New announcement"}
            </h2>
            <button type="button" onClick={onCancel} aria-label="Close" className="rounded-lg p-1 text-gray-500 hover:bg-gray-100">
              <X size={18} />
            </button>
          </div>

          <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
            {[
              [AnnouncementKind.announcement, "Announcement"],
              [AnnouncementKind.event, "Event"],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.kind === value}
                onClick={() => setForm((f) => ({ ...f, kind: value }))}
                className={`rounded-xl border px-3 py-2 text-sm font-semibold ${form.kind === value ? "border-[#D32F2F] bg-red-50 text-[#B71C1C]" : "border-gray-300 text-gray-600"}`}
              >
                {label}
              </button>
            ))}
          </div>

          <Field label="Title" error={errors.title} hint={`${form.title.trim().length}/${TITLE_MAX}`}>
            <input value={form.title} onChange={set("title")} maxLength={TITLE_MAX + 20} className={inputClass(errors.title)} />
          </Field>

          {isEvent && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Event date" error={errors.eventDate}>
                <input type="date" value={form.eventDate} onChange={set("eventDate")} className={inputClass(errors.eventDate)} />
              </Field>
              <Field label="Time (optional)" error={errors.eventTime}>
                <input type="time" value={form.eventTime} onChange={set("eventTime")} className={inputClass(errors.eventTime)} />
              </Field>
              <div className="col-span-2">
                <Field label="Place" error={errors.eventPlace}>
                  <input value={form.eventPlace} onChange={set("eventPlace")} maxLength={TITLE_MAX + 20} placeholder="e.g. PRC Sorsogon Chapter, Sorsogon City" className={inputClass(errors.eventPlace)} />
                </Field>
              </div>
            </div>
          )}

          <Field label="Message" error={errors.message} hint={`${form.message.trim().length}/${MESSAGE_MAX}`}>
            <textarea rows={7} value={form.message} onChange={set("message")} maxLength={MESSAGE_MAX + 50} className={inputClass(errors.message)} />
          </Field>

          {!editing && <p className="text-xs text-gray-500">Publishing shows it to every Blood-Connect user and sends one push notification.</p>}

          <div className="flex gap-2">
            <button type="button" onClick={onCancel} className="flex-1 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="flex-1 rounded-xl bg-[#D32F2F] px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
              {busy ? "Saving..." : editing ? "Save changes" : "Publish"}
            </button>
          </div>
        </div>

        <div className="space-y-2 rounded-2xl bg-gray-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Preview in the app</p>
          <AnnouncementCard item={form} />
        </div>
      </form>
    </div>
  );
}

function ConfirmDialog({ title, body, button, danger, busy, onCancel, onConfirm }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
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
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(null); // null | {} (new) | item (edit)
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

  const done = (message) => {
    setError("");
    setNotice(message);
  };

  const save = async (values, setErrors) => {
    setBusy(true);
    const result = form?.id ? await updateAnnouncement(form.id, values, currentUser) : await createAnnouncement(values, currentUser);
    setBusy(false);
    if (!result.success) {
      if (result.errors) setErrors(result.errors);
      setError(result.error || "Could not save the announcement.");
      return;
    }
    done(form?.id ? "Changes saved." : "Published. Every Blood-Connect user can now see it.");
    setForm(null);
    if (!form?.id) setTab(AnnouncementStatus.published);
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

  const shown = lists[tab];

  return (
    <section className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="rounded-xl bg-red-50 p-3 text-[#B71C1C]">
          <Megaphone size={24} />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-extrabold text-gray-900">Announcements</h1>
          <p className="text-sm text-gray-600">PRC-Sorsogon announcements and events. Published ones show in the Blood-Connect app for every user.</p>
        </div>
        <button onClick={() => setForm({})} className="inline-flex items-center gap-2 rounded-xl bg-[#D32F2F] px-4 py-2.5 text-sm font-bold text-white hover:bg-red-700">
          <Plus size={16} /> New announcement
        </button>
      </header>

      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle size={18} className="shrink-0" /> {error}
        </div>
      )}
      {notice && !error && (
        <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          {notice}
        </p>
      )}

      <div role="tablist" className="flex gap-1 border-b border-gray-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold ${tab === t.id ? "border-[#D32F2F] text-[#B71C1C]" : "border-transparent text-gray-500 hover:text-gray-900"}`}
          >
            {t.label}
            <span className="ml-1.5 rounded-full bg-gray-100 px-1.5 text-[11px] text-gray-600">{lists[t.id]?.length ?? "…"}</span>
          </button>
        ))}
      </div>

      {shown === null ? (
        <LoadingSpinner />
      ) : shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 p-10 text-center text-sm text-gray-500">
          {tab === AnnouncementStatus.published ? "Nothing published yet. Use New announcement to post one." : "No archived announcements."}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {shown.map((item) => (
            <article key={item.id} className="space-y-3">
              <AnnouncementCard item={item} />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="mr-auto text-gray-500">
                  {tab === AnnouncementStatus.published ? "Published" : "Archived"} {stampLabel(tab === AnnouncementStatus.published ? item.publishedAt || item.createdAt : item.archivedAt)}
                  {item.createdBy?.name ? ` · by ${item.createdBy.name}` : ""}
                </span>
                {tab === AnnouncementStatus.published ? (
                  <>
                    <button onClick={() => setForm(item)} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-2.5 py-1.5 font-semibold hover:bg-gray-50">
                      <Pencil size={13} /> Edit
                    </button>
                    <button onClick={() => setConfirm({ action: "archive", item })} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-2.5 py-1.5 font-semibold hover:bg-gray-50">
                      <Archive size={13} /> Archive
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={() => setConfirm({ action: "restore", item })} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-2.5 py-1.5 font-semibold hover:bg-gray-50">
                      <RotateCcw size={13} /> Restore
                    </button>
                    <button onClick={() => setConfirm({ action: "delete", item })} className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 font-semibold text-red-700 hover:bg-red-50">
                      <Trash2 size={13} /> Delete
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {form && (
        <AnnouncementForm
          initial={form.id ? { ...EMPTY, ...form, message: form.message ?? form.content ?? "", kind: form.kind || AnnouncementKind.announcement } : EMPTY}
          busy={busy}
          onCancel={() => setForm(null)}
          onSave={save}
        />
      )}
      {confirm && (
        <ConfirmDialog
          {...ACTIONS[confirm.action]}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={runConfirm}
        />
      )}
    </section>
  );
}
