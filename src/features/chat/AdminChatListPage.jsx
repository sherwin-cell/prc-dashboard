// Support Chat Management (Official Workflow §6.2 #9): users write to PRC
// through Chat with PRC (§6.1 #12). Laid out like Messenger: the conversation
// list stays on the left (waiting for PRC first), the open conversation has its
// own URL (/chat/:chatId), and "About this user" sits on the right.
// Retired donor–requester chats stay readable for records only.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { collection, onSnapshot, orderBy, query } from "firebase/firestore";
import { Archive, ArrowLeft, ChevronLeft, ChevronRight, Inbox, MessageCircle, Search } from "lucide-react";
import { db } from "../../firebase/config";
import { isMatchChat, nameOfChat, userIdOf } from "./chatTypes";
import { chatCounts, filterChats, listTime, needsReply, previewOf } from "./chatInbox";
import { AboutUser, Avatar, Conversation } from "./ChatParts";
import { LIST_DEFAULT, listSizeAt, loadListSize, saveListSize } from "./chatLayout";
import LoadingSpinner from "../../components/common/LoadingSpinner";

const STATES = [
  { id: "all", label: "All" },
  { id: "needs_reply", label: "Needs reply" },
  { id: "answered", label: "Answered" },
];

export default function AdminChatPage() {
  const { chatId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const [chats, setChats] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [, setTick] = useState(0);
  // Width of the conversation list; the line beside it can be dragged.
  const [size, setSize] = useState(loadListSize);
  const [dragging, setDragging] = useState(false);
  const listRef = useRef(null);
  const lastOpenWidth = useRef(size.collapsed ? LIST_DEFAULT : size.width);
  const applySize = (next, save = true) => {
    if (!next.collapsed) lastOpenWidth.current = next.width;
    setSize(next);
    if (save) saveListSize(next);
  };
  const toggleList = () => applySize(size.collapsed ? { collapsed: false, width: lastOpenWidth.current } : { collapsed: true, width: listSizeAt(0).width });
  const dragTo = (clientX) => applySize(listSizeAt(clientX - (listRef.current?.getBoundingClientRect().left || 0)), false);
  const divider = {
    onPointerDown: (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    },
    onPointerMove: (e) => dragging && dragTo(e.clientX),
    onPointerUp: (e) => {
      if (!dragging) return;
      setDragging(false);
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      saveListSize(listSizeAt(e.clientX - (listRef.current?.getBoundingClientRect().left || 0)));
    },
    onDoubleClick: (e) => !e.target.closest("button") && toggleList(),
    onKeyDown: (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const from = size.collapsed ? 0 : size.width;
        applySize(listSizeAt(e.key === "ArrowLeft" ? from - 24 : Math.max(from + 24, 260)));
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleList();
      }
    },
  };
  const compact = size.collapsed;

  // An old match chat opened by link shows the old-chats list beside it.
  const archived = params.get("view") === "archived" || isMatchChat({ id: chatId });
  const state = params.get("state") || "all";
  const term = params.get("q") || "";
  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (!v || v === "all") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  // Opening a conversation keeps the list's filter and search.
  const chatLink = (id) => {
    const next = new URLSearchParams(params);
    if (archived) next.set("view", "archived");
    const qs = next.toString();
    return `/chat/${encodeURIComponent(id)}${qs ? `?${qs}` : ""}`;
  };

  useEffect(() => {
    const q = query(collection(db, "chats"), orderBy("lastMessageTime", "desc"));
    return onSnapshot(
      q,
      (snapshot) => {
        setChats(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoadError("");
      },
      (error) => {
        console.error("Error fetching chats:", error);
        setLoadError("Could not load conversations. Check your connection and refresh.");
        setChats((c) => c || []);
      }
    );
  }, []);

  // Keep "2m" / "Yesterday" current.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60000);
    return () => clearInterval(id);
  }, []);

  const support = useMemo(() => (chats || []).filter((c) => !isMatchChat(c)), [chats]);
  const old = useMemo(() => (chats || []).filter(isMatchChat), [chats]);
  const counts = chatCounts(support);
  const shown = archived ? filterChats(old, { term }) : filterChats(support, { state, term });
  const selected = (chats || []).find((c) => c.id === chatId) || null;
  const aboutId = selected && !isMatchChat(selected) ? userIdOf(selected) : "";

  if (!chats) return <LoadingSpinner />;

  return (
    // One screen (the layout's top bar is 4rem, its padding 2 x 2rem): only
    // the conversation list, the messages and the user panel scroll.
    <div className={`flex h-[calc(100vh-8rem)] min-h-[420px] overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm ${dragging ? "cursor-col-resize select-none" : ""}`}>
      {/* Chats */}
      <div ref={listRef} style={{ width: size.width }} className="flex shrink-0 flex-col">
        {compact ? (
          <div className="flex justify-center px-2 pb-2 pt-4">
            <button type="button" onClick={toggleList} title="Show conversation list" aria-label="Show conversation list" className="grid h-10 w-10 place-items-center rounded-full bg-gray-100 text-gray-700 hover:bg-gray-200">
              {archived ? <Archive size={18} /> : <MessageCircle size={18} />}
            </button>
          </div>
        ) : (
        <div className="space-y-3 px-4 pb-2 pt-4">
          {archived ? (
            <Link to="/chats" className="flex items-center gap-2 text-lg font-extrabold text-gray-900 hover:text-[#B71C1C]">
              <ArrowLeft size={18} /> Old chats
            </Link>
          ) : (
            <h1 className="text-2xl font-extrabold text-gray-900">Chats</h1>
          )}
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={term}
              onChange={(e) => update({ q: e.target.value })}
              placeholder={archived ? "Search old chats" : "Search Support Chats"}
              aria-label="Search conversations"
              className="w-full rounded-full border-0 bg-gray-100 py-2 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-rose-200"
            />
          </div>
          {archived ? (
            <p className="text-xs text-gray-500">Read-only records. Requesters and donors no longer chat directly; PRC coordinates.</p>
          ) : (
            <div className="flex gap-1.5" role="group" aria-label="Filter">
              {STATES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => update({ state: s.id })}
                  aria-pressed={state === s.id}
                  className={`rounded-full px-3 py-1.5 text-xs font-bold ${state === s.id ? "bg-rose-50 text-[#B71C1C]" : "text-gray-600 hover:bg-gray-100"}`}
                >
                  {s.label} {s.id !== "all" && <span className="tabular-nums opacity-70">{counts[s.id]}</span>}
                </button>
              ))}
            </div>
          )}
          {loadError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-2 text-xs font-semibold text-rose-800">{loadError}</p>}
        </div>
        )}

        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {shown.length === 0 ? (
            <li className="px-4 py-12 text-center text-sm text-gray-400">
              <Inbox size={24} className="mx-auto mb-2" />
              {compact ? "" : archived ? "No old donor–requester chats." : state === "needs_reply" ? "No one is waiting for a reply." : "No conversations yet."}
            </li>
          ) : (
            shown.map((c) => {
              const waiting = !archived && needsReply(c);
              const active = c.id === chatId;
              return (
                <li key={c.id}>
                  <Link
                    to={chatLink(c.id)}
                    aria-current={active ? "page" : undefined}
                    title={compact ? `${nameOfChat(c)}${waiting ? " · needs reply" : ""}` : undefined}
                    className={`flex items-center gap-3 rounded-xl px-2.5 py-2 ${compact ? "justify-center" : ""} ${active ? "bg-rose-50" : "hover:bg-gray-100"}`}
                  >
                    <span className="relative shrink-0">
                      <Avatar name={nameOfChat(c)} size="h-12 w-12 text-sm" />
                      {compact && waiting && <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-[#B71C1C]" aria-label="Needs reply" />}
                    </span>
                    {!compact && (
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-[15px] ${waiting ? "font-bold text-gray-900" : "font-medium text-gray-900"}`}>{nameOfChat(c)}</span>
                      <span className={`flex min-w-0 items-center gap-1 text-[13px] ${waiting ? "font-semibold text-gray-900" : "text-gray-500"}`}>
                        <span className="truncate">{previewOf(c)}</span>
                        <span className="shrink-0">· {listTime(c.lastMessageTime)}</span>
                      </span>
                    </span>
                    )}
                    {!compact && waiting && <span className="h-3 w-3 shrink-0 rounded-full bg-[#B71C1C]" aria-label="Needs reply" />}
                  </Link>
                </li>
              );
            })
          )}
        </ul>
        {!archived && !compact && (
          <Link to="/chats?view=archived" className="flex items-center gap-1.5 border-t border-gray-100 px-4 py-2.5 text-xs font-semibold text-gray-500 hover:text-gray-800">
            <Archive size={13} /> Old donor–requester chats (read-only) · {old.length}
          </Link>
        )}
      </div>

      {/* The line between list and chat: drag to resize, double-click or the button to collapse. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize conversation list"
        aria-valuenow={size.width}
        tabIndex={0}
        title="Drag to resize · double-click to collapse"
        {...divider}
        className="group relative w-px shrink-0 cursor-col-resize touch-none bg-gray-200 outline-none focus-visible:bg-[#B71C1C]"
      >
        <span className={`absolute inset-y-0 -left-1.5 -right-1.5 ${dragging ? "bg-rose-200/60" : "group-hover:bg-rose-100/70"}`} />
        <button
          type="button"
          onClick={toggleList}
          aria-label={compact ? "Expand conversation list" : "Collapse conversation list"}
          className="absolute left-1/2 top-1/2 z-10 grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-gray-200 bg-white text-gray-500 opacity-0 shadow-sm hover:text-[#B71C1C] focus-visible:opacity-100 group-hover:opacity-100"
        >
          {compact ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
      </div>

      {/* Conversation */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selected ? (
          <>
            <div className="flex items-center gap-3 border-b border-gray-100 px-4 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
              <Avatar name={nameOfChat(selected)} size="h-10 w-10 text-xs" />
              <div className="min-w-0">
                <h2 className="truncate text-[15px] font-bold text-gray-900">{nameOfChat(selected)}</h2>
                <p className="text-xs text-gray-500">
                  {isMatchChat(selected) ? "Read-only record" : needsReply(selected) ? <span className="font-semibold text-[#B71C1C]">Waiting for PRC reply</span> : "Answered"}
                </p>
              </div>
            </div>
            <Conversation key={selected.id} chat={selected} readOnly={isMatchChat(selected)} />
          </>
        ) : (
          <div className="grid flex-1 place-items-center text-center text-sm text-gray-400">
            <div>
              <MessageCircle size={32} className="mx-auto mb-2" />
              {chatId ? "This conversation does not exist." : "Choose a conversation."}
            </div>
          </div>
        )}
      </div>

      {/* About this user */}
      {aboutId && (
        <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-gray-100 xl:block" aria-label="About this user">
          <div className="flex flex-col items-center gap-2 border-b border-gray-100 px-4 py-5 text-center">
            <Avatar name={nameOfChat(selected)} size="h-16 w-16 text-lg" />
            <p className="text-sm font-bold text-gray-900">{nameOfChat(selected)}</p>
          </div>
          <AboutUser key={aboutId} userId={aboutId} />
        </aside>
      )}
    </div>
  );
}
