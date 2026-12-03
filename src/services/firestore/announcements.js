/**
 * Announcements (Official Workflow §6.2 #10): "a section for PRC-related
 * announcements and events". Every signed-in app user reads the published
 * ones; only PRC writes (firestore.rules). The backend pushes each one once,
 * the first time it is published (FCM topic "announcements").
 *
 * announcements/{id}: kind 'announcement' | 'event', title (<=120), message
 * (<=2000), event only: eventDate 'YYYY-MM-DD', eventTime 'HH:MM'?,
 * eventPlace; status 'published' | 'archived'; createdAt, createdBy
 * {uid, name}, publishedAt, updatedAt, updatedBy, archivedAt, archivedBy.
 */
import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { db } from "../../firebase/config";
import { logAdminAction } from "../auditService";

export const ANNOUNCEMENTS = "announcements";
export const AnnouncementKind = { announcement: "announcement", event: "event" };
export const AnnouncementStatus = { published: "published", archived: "archived" };
export const TITLE_MAX = 120;
export const MESSAGE_MAX = 2000;

const text = (v) => String(v ?? "").trim();

const isValidDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

const isValidTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Checks the form; `data` holds only the fields for its kind, trimmed. */
export function validateAnnouncement(input = {}) {
  const errors = {};
  const kind = text(input.kind) || AnnouncementKind.announcement;
  const title = text(input.title);
  const message = text(input.message);

  if (!Object.values(AnnouncementKind).includes(kind)) errors.kind = "Choose Announcement or Event.";
  if (!title) errors.title = "Enter a title.";
  else if (title.length > TITLE_MAX) errors.title = `Keep the title to ${TITLE_MAX} characters.`;
  if (!message) errors.message = "Enter the message.";
  else if (message.length > MESSAGE_MAX) errors.message = `Keep the message to ${MESSAGE_MAX} characters.`;

  const data = { kind, title, message };
  if (kind === AnnouncementKind.event) {
    const eventDate = text(input.eventDate);
    const eventTime = text(input.eventTime);
    const eventPlace = text(input.eventPlace);
    if (!eventDate) errors.eventDate = "Enter the event date.";
    else if (!isValidDate(eventDate)) errors.eventDate = "Enter a valid date.";
    if (eventTime && !isValidTime(eventTime)) errors.eventTime = "Enter a valid time.";
    if (!eventPlace) errors.eventPlace = "Enter where the event is.";
    else if (eventPlace.length > TITLE_MAX) errors.eventPlace = `Keep the place to ${TITLE_MAX} characters.`;
    Object.assign(data, { eventDate, eventPlace });
    if (eventTime) data.eventTime = eventTime;
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, data };
}

const byOf = (adminUser) => ({
  uid: adminUser?.uid || "",
  name: adminUser?.displayName || adminUser?.email || "PRC Admin",
});

const failure = (error) => ({ success: false, error: error?.message || String(error) });

export async function createAnnouncement(input, adminUser) {
  const checked = validateAnnouncement(input);
  if (!checked.ok) return { success: false, errors: checked.errors, error: "Please fix the highlighted fields." };
  try {
    const ref = await addDoc(collection(db, ANNOUNCEMENTS), {
      ...checked.data,
      status: AnnouncementStatus.published,
      createdAt: serverTimestamp(),
      createdBy: byOf(adminUser),
      publishedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await logAdminAction(adminUser, "PUBLISH_ANNOUNCEMENT", "N/A", `${ref.id}: ${checked.data.title}`);
    return { success: true, id: ref.id };
  } catch (error) {
    return failure(error);
  }
}

/** Edits the text (fixing a typo, say). Never re-publishes or re-pushes. */
export async function updateAnnouncement(id, input, adminUser) {
  const checked = validateAnnouncement(input);
  if (!checked.ok) return { success: false, errors: checked.errors, error: "Please fix the highlighted fields." };
  const fields = { ...checked.data, updatedAt: serverTimestamp(), updatedBy: byOf(adminUser) };
  for (const key of ["eventDate", "eventTime", "eventPlace"]) {
    if (!(key in checked.data)) fields[key] = deleteField();
  }
  try {
    await updateDoc(doc(db, ANNOUNCEMENTS, id), fields);
    await logAdminAction(adminUser, "EDIT_ANNOUNCEMENT", "N/A", id);
    return { success: true };
  } catch (error) {
    return failure(error);
  }
}

/** Hides it from the app. */
export async function archiveAnnouncement(id, adminUser) {
  try {
    await updateDoc(doc(db, ANNOUNCEMENTS, id), {
      status: AnnouncementStatus.archived,
      archivedAt: serverTimestamp(),
      archivedBy: byOf(adminUser),
      updatedAt: serverTimestamp(),
    });
    await logAdminAction(adminUser, "ARCHIVE_ANNOUNCEMENT", "N/A", id);
    return { success: true };
  } catch (error) {
    return failure(error);
  }
}

/** Shows it in the app again. The backend does not push it a second time. */
export async function restoreAnnouncement(id, adminUser) {
  try {
    await updateDoc(doc(db, ANNOUNCEMENTS, id), {
      status: AnnouncementStatus.published,
      archivedAt: deleteField(),
      archivedBy: deleteField(),
      updatedAt: serverTimestamp(),
      updatedBy: byOf(adminUser),
    });
    await logAdminAction(adminUser, "RESTORE_ANNOUNCEMENT", "N/A", id);
    return { success: true };
  } catch (error) {
    return failure(error);
  }
}

/** Deletes an archived announcement; a published one must be archived first. */
export async function deleteAnnouncement(id, adminUser) {
  try {
    const snap = await getDoc(doc(db, ANNOUNCEMENTS, id));
    if (!snap.exists()) return { success: true };
    if (text(snap.data().status).toLowerCase() !== AnnouncementStatus.archived) {
      return { success: false, error: "Archive the announcement before deleting it." };
    }
    await deleteDoc(doc(db, ANNOUNCEMENTS, id));
    await logAdminAction(adminUser, "DELETE_ANNOUNCEMENT", "N/A", id);
    return { success: true };
  } catch (error) {
    return failure(error);
  }
}

const millisOf = (value) => {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
};

/** Newest first by publishedAt (else createdAt); undated items last. */
export function sortNewestFirst(list) {
  const when = (a) => millisOf(a.publishedAt) ?? millisOf(a.createdAt);
  return [...list].sort((a, b) => {
    const x = when(a);
    const y = when(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return y - x;
  });
}

/** Live list for one status, newest first (sorted here: no index needed). */
export function subscribeToAnnouncements(status, onData, onError) {
  const q = query(collection(db, ANNOUNCEMENTS), where("status", "==", status));
  return onSnapshot(
    q,
    (snap) => onData(sortNewestFirst(snap.docs.map((d) => ({ id: d.id, ...d.data() })))),
    (error) => onError?.(error),
  );
}
