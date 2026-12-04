import { describe, expect, it } from "vitest";
import { counterTone, eventTiming, filterAnnouncements, filterCounts, isDirty, phToday, pushPreview } from "./announcementView";

// Dec 5, 2026 09:00 in the Philippines (01:00 UTC).
const now = new Date("2026-12-05T01:00:00Z");
const ev = (id, eventDate, extra = {}) => ({ id, kind: "event", title: `Event ${id}`, message: "Bring an ID", eventDate, eventPlace: "PRC Sorsogon", ...extra });
const an = (id, extra = {}) => ({ id, kind: "announcement", title: `News ${id}`, message: "Office closed", ...extra });

describe("event timing (Philippine dates)", () => {
  it("today, tomorrow, in N days, ended", () => {
    expect(phToday(new Date("2026-12-04T17:00:00Z"))).toBe("2026-12-05"); // 1 AM PH
    expect(eventTiming(ev("a", "2026-12-05"), now)).toMatchObject({ state: "today", label: "Today" });
    expect(eventTiming(ev("a", "2026-12-06"), now)).toMatchObject({ state: "upcoming", label: "Tomorrow" });
    expect(eventTiming(ev("a", "2026-12-12"), now)).toMatchObject({ state: "upcoming", label: "In 7 days" });
    expect(eventTiming(ev("a", "2026-12-04"), now)).toMatchObject({ state: "past", label: "Ended yesterday" });
    expect(eventTiming(ev("a", "2026-11-30"), now)).toMatchObject({ state: "past", label: "Ended 5 days ago" });
  });

  it("no timing for announcements or missing dates", () => {
    expect(eventTiming(an("x"), now)).toBeNull();
    expect(eventTiming(ev("x", ""), now)).toBeNull();
  });
});

describe("filters and search", () => {
  const list = [an("1"), ev("2", "2026-12-10"), ev("3", "2026-11-01"), ev("4", "2026-12-05", { eventPlace: "Gubat Gym" })];

  it("by type and timing", () => {
    expect(filterAnnouncements(list, { filter: "announcement", now }).map((i) => i.id)).toEqual(["1"]);
    expect(filterAnnouncements(list, { filter: "upcoming", now }).map((i) => i.id)).toEqual(["2", "4"]);
    expect(filterAnnouncements(list, { filter: "past", now }).map((i) => i.id)).toEqual(["3"]);
    expect(filterCounts(list, now)).toEqual({ all: 4, announcement: 1, upcoming: 2, past: 1 });
  });

  it("search looks at title, message and place", () => {
    expect(filterAnnouncements(list, { term: "gubat", now }).map((i) => i.id)).toEqual(["4"]);
    expect(filterAnnouncements(list, { term: "closed", now }).map((i) => i.id)).toEqual(["1"]);
  });
});

describe("push preview (same as the backend)", () => {
  it("title and a 160-character excerpt", () => {
    expect(pushPreview({ title: " Blood drive ", message: "Join   us\nSaturday" })).toEqual({ title: "Blood drive", body: "Join us Saturday" });
    const long = pushPreview({ title: "T", message: "a".repeat(200) });
    expect(long.body).toHaveLength(160);
    expect(long.body.endsWith("…")).toBe(true);
    expect(pushPreview({})).toEqual({ title: "PRC announcement", body: "Open Blood-Connect to read the announcement." });
  });
});

describe("form helpers", () => {
  it("unsaved changes", () => {
    const start = { kind: "announcement", title: "Hi", message: "" };
    expect(isDirty(start, { ...start, title: "Hi " })).toBe(false);
    expect(isDirty(start, { ...start, message: "x" })).toBe(true);
  });

  it("counter tone", () => {
    expect(counterTone(50, 120)).toBe("ok");
    expect(counterTone(110, 120)).toBe("near");
    expect(counterTone(121, 120)).toBe("over");
  });
});
