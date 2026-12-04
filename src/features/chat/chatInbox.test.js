import { describe, expect, it } from "vitest";
import { chatCounts, filterChats, listTime, messengerThread, needsReply, previewOf } from "./chatInbox";

// Support Chat Management (Official Workflow §6.2 #9).

const at = (y, m, d, h = 9, min = 0) => ({ toDate: () => new Date(y, m - 1, d, h, min) });
const now = new Date(2026, 11, 4, 15, 0);

const juan = { id: "u1_prc_support", userId: "u1", userName: "Juan Dela Cruz", lastMessage: "Hi, my request BR-1", lastMessageTime: at(2026, 12, 4, 14, 58) };
const ana = { id: "u2_prc_support", userId: "u2", userName: "Ana Reyes", lastMessage: "Admin: We will check.", lastMessageTime: at(2026, 12, 4, 15, 0) };
const old = { id: "u3_prc_support", userId: "u3", userName: "Mark Lim", lastMessage: "Thanks", lastMessageTime: at(2026, 11, 20) };

describe("needs reply", () => {
  it("the user wrote last", () => {
    expect(needsReply(juan)).toBe(true);
    expect(needsReply(ana)).toBe(false);
    expect(needsReply({ lastMessage: "" })).toBe(false);
  });

  it("previews say who wrote", () => {
    expect(previewOf(ana)).toBe("You: We will check.");
    expect(previewOf(juan)).toBe("Hi, my request BR-1");
    expect(previewOf({})).toBe("No messages yet");
  });
});

describe("list", () => {
  it("needs reply first, then newest; counts and search", () => {
    const all = [ana, old, juan];
    expect(filterChats(all, {}).map((c) => c.userId)).toEqual(["u1", "u3", "u2"]);
    expect(filterChats(all, { state: "answered" }).map((c) => c.userId)).toEqual(["u2"]);
    expect(filterChats(all, { term: "ana" }).map((c) => c.userId)).toEqual(["u2"]);
    expect(chatCounts(all)).toEqual({ all: 3, needs_reply: 2, answered: 1 });
  });

  it("time labels", () => {
    expect(listTime(at(2026, 12, 4, 14, 58), now)).toBe("2m");
    expect(listTime(at(2026, 12, 4, 14, 59, 50), now)).toBe("1m");
    expect(listTime(at(2026, 12, 4, 10, 42), now)).toBe("10:42 AM");
    expect(listTime(at(2026, 12, 3, 16), now)).toBe("Yesterday");
    expect(listTime(at(2026, 11, 28), now)).toBe("Nov 28");
    expect(listTime(at(2025, 11, 28), now)).toBe("Nov 28, 2025");
    expect(listTime(null, now)).toBe("");
  });
});

describe("conversation (Messenger style)", () => {
  const msg = (id, senderId, createdAt) => ({ id, senderId, createdAt });
  const shape = (items) => items.map((i) => (i.kind === "stamp" ? `[${i.label}]` : `${i.m.id}${i.first ? "^" : ""}${i.last ? "$" : ""}`));

  it("time stamps on a new day or after a 15-minute gap; oldest first", () => {
    const items = messengerThread(
      [
        msg("c", "u1", at(2026, 12, 4, 10)),
        msg("a", "u1", at(2026, 12, 2, 9)),
        msg("b", "u1", at(2026, 12, 3, 9)),
        msg("d", "u1", at(2026, 12, 4, 10, 14)),
        msg("e", "u1", at(2026, 12, 4, 10, 30)),
        msg("f", "prc", null), // just sent: server time pending
      ],
      now
    );
    expect(shape(items)).toEqual(["[Wed, Dec 2 at 9:00 AM]", "a^$", "[Yesterday at 9:00 AM]", "b^$", "[10:00 AM]", "c^", "d$", "[10:30 AM]", "e^$", "[3:00 PM]", "f^$"]);
  });

  it("a run of one sender is grouped: first and last bubbles", () => {
    const items = messengerThread(
      [msg("a", "u1", at(2026, 12, 4, 9)), msg("b", "u1", at(2026, 12, 4, 9, 1)), msg("c", "u1", at(2026, 12, 4, 9, 2)), msg("d", "prc", at(2026, 12, 4, 9, 3)), msg("e", "u1", at(2026, 12, 4, 9, 4))],
      now
    );
    expect(shape(items)).toEqual(["[9:00 AM]", "a^", "b", "c$", "d^$", "e^$"]);
  });

  it("older years show the year", () => {
    expect(shape(messengerThread([msg("a", "u1", at(2025, 11, 28, 13, 5))], now))).toEqual(["[Nov 28, 2025 at 1:05 PM]", "a^$"]);
  });
});
