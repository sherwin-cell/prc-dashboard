import { beforeEach, describe, expect, it, vi } from "vitest";

// Announcements (Official Workflow §6.2 #10): PRC publishes announcements and
// events for every Blood-Connect user.

const fake = vi.hoisted(() => ({ store: null }));
vi.mock("firebase/firestore", async (importOriginal) => {
  const actual = await importOriginal();
  const { createFakeFirestore } = await import("../../test/fakeFirestore");
  fake.store = createFakeFirestore();
  return { ...actual, ...fake.store.api };
});
vi.mock("../../firebase/config", () => ({ db: {}, auth: {} }));
vi.mock("../auditService", () => ({ logAdminAction: vi.fn(async () => {}) }));

const {
  validateAnnouncement,
  createAnnouncement,
  updateAnnouncement,
  archiveAnnouncement,
  restoreAnnouncement,
  deleteAnnouncement,
  sortNewestFirst,
} = await import("./announcements");

const ADMIN = { uid: "prc-admin", displayName: "PRC Staff" };
const plain = { kind: "announcement", title: "Blood drive", message: "Join us." };
const event = {
  kind: "event",
  title: "Mobile blood drive",
  message: "Bring a valid ID.",
  eventDate: "2026-12-20",
  eventTime: "08:00",
  eventPlace: "Sorsogon City Gym",
};

beforeEach(() => fake.store.reset());

describe("validateAnnouncement", () => {
  it("accepts a plain announcement", () => {
    expect(validateAnnouncement(plain)).toEqual({
      ok: true,
      data: { kind: "announcement", title: "Blood drive", message: "Join us." },
    });
  });

  it("rejects blank title or message", () => {
    const r = validateAnnouncement({ ...plain, title: "   ", message: " \n " });
    expect(r.ok).toBe(false);
    expect(r.errors.title).toBeTruthy();
    expect(r.errors.message).toBeTruthy();
  });

  it("enforces length limits", () => {
    expect(validateAnnouncement({ ...plain, title: "a".repeat(121) }).errors.title).toBeTruthy();
    expect(validateAnnouncement({ ...plain, message: "a".repeat(2001) }).errors.message).toBeTruthy();
    expect(validateAnnouncement({ ...plain, title: "a".repeat(120), message: "a".repeat(2000) }).ok).toBe(true);
  });

  it("requires event date and place", () => {
    const missing = validateAnnouncement({ kind: "event", title: "T", message: "M" });
    expect(missing.errors.eventDate).toBeTruthy();
    expect(missing.errors.eventPlace).toBeTruthy();
    expect(validateAnnouncement({ ...event, eventDate: "2026-13-40" }).errors.eventDate).toBeTruthy();
    expect(validateAnnouncement({ ...event, eventTime: "25:00" }).errors.eventTime).toBeTruthy();
    const noTime = validateAnnouncement({ ...event, eventTime: "" });
    expect(noTime.ok).toBe(true);
    expect("eventTime" in noTime.data).toBe(false);
    expect(validateAnnouncement(event).data).toEqual(event);
  });

  it("drops event fields for announcement kind", () => {
    const r = validateAnnouncement({ ...event, kind: "announcement" });
    expect(r.ok).toBe(true);
    expect(Object.keys(r.data).sort()).toEqual(["kind", "message", "title"]);
  });

  it("rejects an unknown kind", () => {
    expect(validateAnnouncement({ ...plain, kind: "promo" }).errors.kind).toBeTruthy();
  });
});

describe("writes", () => {
  it("creates a published announcement", async () => {
    const r = await createAnnouncement(plain, ADMIN);
    expect(r.success).toBe(true);
    const saved = fake.store.read(`announcements/${r.id}`);
    expect(saved).toMatchObject({ ...plain, status: "published", createdBy: { uid: "prc-admin", name: "PRC Staff" } });
    expect(saved.publishedAt).toBeTruthy();
  });

  it("does not save an invalid announcement", async () => {
    const r = await createAnnouncement({ ...plain, title: "" }, ADMIN);
    expect(r.success).toBe(false);
    expect(r.errors.title).toBeTruthy();
  });

  it("editing turns an event into an announcement without leftover event fields", async () => {
    fake.store.seed("announcements/a1", { ...event, status: "published", publishedAt: "T1" });
    const r = await updateAnnouncement("a1", { ...event, kind: "announcement", title: "Fixed" }, ADMIN);
    expect(r.success).toBe(true);
    const saved = fake.store.read("announcements/a1");
    expect(saved).toMatchObject({ kind: "announcement", title: "Fixed", status: "published", publishedAt: "T1" });
    expect(saved.eventDate).toBeUndefined();
    expect(saved.eventPlace).toBeUndefined();
  });

  it("archives and restores", async () => {
    fake.store.seed("announcements/a1", { ...plain, status: "published", publishedAt: "T1" });
    await archiveAnnouncement("a1", ADMIN);
    expect(fake.store.read("announcements/a1")).toMatchObject({ status: "archived", archivedBy: { uid: "prc-admin", name: "PRC Staff" } });
    await restoreAnnouncement("a1", ADMIN);
    const restored = fake.store.read("announcements/a1");
    expect(restored.status).toBe("published");
    expect(restored.archivedAt).toBeUndefined();
    expect(restored.publishedAt).toBe("T1");
  });

  it("deleteAnnouncement refuses a published item", async () => {
    fake.store.seed("announcements/a1", { ...plain, status: "published" });
    const r = await deleteAnnouncement("a1");
    expect(r.success).toBe(false);
    expect(fake.store.read("announcements/a1")).toBeTruthy();
  });

  it("deleteAnnouncement removes an archived item", async () => {
    fake.store.seed("announcements/a1", { ...plain, status: "archived" });
    expect((await deleteAnnouncement("a1")).success).toBe(true);
    expect(fake.store.read("announcements/a1")).toBeUndefined();
  });
});

describe("sortNewestFirst", () => {
  it("orders by publishedAt, falls back to createdAt, missing dates last", () => {
    const ts = (ms) => ({ toMillis: () => ms });
    const list = sortNewestFirst([
      { id: "old", publishedAt: ts(1) },
      { id: "none" },
      { id: "legacy", createdAt: ts(5) },
      { id: "new", publishedAt: ts(9) },
    ]);
    expect(list.map((a) => a.id)).toEqual(["new", "legacy", "old", "none"]);
  });
});
