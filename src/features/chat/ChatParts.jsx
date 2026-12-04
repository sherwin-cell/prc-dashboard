// Pieces of a support conversation, shared by the Support Chats list
// (/chats) and the conversation screen (/chat/:chatId).
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { addDoc, collection, doc, getDoc, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { ChevronRight, Send } from "lucide-react";
import { db } from "../../firebase/config";
import { PRC_SUPPORT_ID, nameOfChat, senderName } from "./chatTypes";
import { messageTime, messengerThread } from "./chatInbox";
import { getUserBloodRequests, getUserById } from "../../services/firestore/userService";
import { verificationOf, initialsOf } from "../users/usersOverview";
import { memberIdLabel } from "../users/userSearch";
import { requestStatusClasses, requestStatusLabel } from "../../constants/statuses";
import { bloodRequestReference } from "../../utils/references";

const fromPrc = (msg) => msg.senderId === PRC_SUPPORT_ID || msg.senderId === "prc_bot_support";

export function Avatar({ name, size = "h-9 w-9 text-xs" }) {
  return <span className={`grid shrink-0 place-items-center rounded-full bg-rose-50 font-bold text-[#B71C1C] ring-1 ring-rose-100 ${size}`}>{initialsOf({ fullName: name })}</span>;
}

/** Who is writing (Official Workflow §6.1 #12: requests, applications, concerns). */
export function AboutUser({ userId }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");

  // Keyed by user in the parent, so this starts fresh per user.
  useEffect(() => {
    let active = true;
    Promise.all([getUserById(userId), getDoc(doc(db, "donors", userId)), getUserBloodRequests(userId)])
      .then(([user, donorSnap, requests]) => {
        if (!active) return;
        setInfo({
          user,
          donor: donorSnap.exists() ? donorSnap.data() : null,
          requests: requests.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0)),
        });
      })
      .catch((err) => active && setError(err.message || "Could not load this user."));
    return () => {
      active = false;
    };
  }, [userId]);

  if (error) return <p role="alert" className="p-4 text-sm text-rose-700">{error}</p>;
  if (!info) return <p className="p-4 text-sm text-gray-500">Loading…</p>;
  if (!info.user) return <p className="p-4 text-sm text-gray-500">This account no longer exists.</p>;

  const { user, donor, requests } = info;
  const v = verificationOf(user);
  const donorStatus = String(donor?.applicationStatus || donor?.donorStatus || "").toLowerCase();
  const donorLabel = !donor ? "Has not applied" : donor.isDonor === true && donorStatus === "approved" ? "Active donor" : `Application ${donorStatus.replace(/_/g, " ") || "submitted"}`;

  return (
    <div className="space-y-4 p-4">
      <div>
        <p className="font-mono text-xs text-gray-500">{memberIdLabel(user)}</p>
        <p className="text-xs text-gray-500">{user.email || user.phoneNumber || "No contact on file"}</p>
        <span className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${v.classes}`}>{v.label}</span>
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-bold uppercase tracking-wider text-gray-500">Blood requests ({requests.length})</p>
        {requests.length === 0 ? (
          <p className="text-sm text-gray-500">None.</p>
        ) : (
          requests.slice(0, 4).map((r) => (
            <Link key={r.id} to={`/blood-requests/${r.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-gray-100 px-2.5 py-2 text-xs hover:bg-gray-50">
              <span className="truncate font-semibold">{r.requestNumber || bloodRequestReference(r.id, r.createdAt)}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${requestStatusClasses(r.status)}`}>{requestStatusLabel(r.status)}</span>
            </Link>
          ))
        )}
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-bold uppercase tracking-wider text-gray-500">Donor</p>
        {donor ? (
          <Link to={`/donors/applications/${userId}`} className="flex items-center justify-between rounded-lg border border-gray-100 px-2.5 py-2 text-xs hover:bg-gray-50">
            <span>{donorLabel}</span>
            <ChevronRight size={14} className="text-gray-400" />
          </Link>
        ) : (
          <p className="text-sm text-gray-500">{donorLabel}.</p>
        )}
      </div>
      <Link to={`/users?user=${encodeURIComponent(userId)}`} className="inline-flex items-center gap-1 text-xs font-semibold text-[#B71C1C] hover:underline">
        Open user profile <ChevronRight size={13} />
      </Link>
    </div>
  );
}

export function Conversation({ chat, readOnly }) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState("");
  const [requestRef, setRequestRef] = useState("");
  const endRef = useRef(null);

  useEffect(() => {
    const q = query(collection(db, "chats", chat.id, "messages"), orderBy("createdAt", "asc"));
    return onSnapshot(
      q,
      (snapshot) => setMessages(snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (error) => console.error("Error fetching messages:", error)
    );
  }, [chat.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  // Request reference ("BR-20261120-ABC") for an old donor–requester chat.
  useEffect(() => {
    if (!readOnly || !chat.requestId) return undefined;
    let active = true;
    getDoc(doc(db, "blood_requests", chat.requestId))
      .then((snap) => active && setRequestRef(snap.exists() ? bloodRequestReference(chat.requestId, snap.data().createdAt) : "Request deleted"))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [readOnly, chat.requestId]);

  // No automatic greeting: the app sends the welcome when the user opens the chat.
  const send = async (e) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body || readOnly) return;
    setText("");
    setSendError("");
    try {
      await addDoc(collection(db, "chats", chat.id, "messages"), { senderId: PRC_SUPPORT_ID, message: body, createdAt: serverTimestamp() });
      await setDoc(doc(db, "chats", chat.id), { lastMessage: `Admin: ${body}`, lastMessageTime: serverTimestamp() }, { merge: true });
    } catch (error) {
      console.error("Failed to send reply:", error);
      setText(body);
      setSendError("Message not sent. Try again.");
    }
  };

  const items = messengerThread(messages);
  const participants = chat.participants || [];
  // Right side: PRC in a support chat; the donor (second participant) in an old match chat.
  const onRight = (msg) => (readOnly ? msg.senderId === participants[1] : fromPrc(msg));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto bg-white px-4 py-3">
        {readOnly && (
          <p className="mb-3 rounded-xl border border-gray-200 bg-gray-50 p-2.5 text-center text-xs text-gray-500">
            Old donor–requester chat{requestRef ? ` · ${requestRef}` : ""}. These are no longer created (donors stay anonymous; PRC coordinates). Read-only record.
          </p>
        )}
        {messages.length === 0 && (
          <div className="pt-16 text-center">
            <Avatar name={nameOfChat(chat)} size="mx-auto h-16 w-16 text-lg" />
            <p className="mt-2 text-sm font-bold text-gray-900">{nameOfChat(chat)}</p>
            <p className="text-xs text-gray-400">No messages yet.</p>
          </div>
        )}
        {items.map((item) => {
          if (item.kind === "stamp") {
            return (
              <p key={item.key} className="pb-2 pt-4 text-center text-[11px] font-semibold text-gray-400">
                {item.label}
              </p>
            );
          }
          const { m: msg, first, last } = item;
          const right = onRight(msg);
          const prc = fromPrc(msg);
          // Messenger corners: the side facing the sender stays tight inside a run.
          const corners = right
            ? `${first ? "" : "rounded-tr-md"} ${last ? "" : "rounded-br-md"}`
            : `${first ? "" : "rounded-tl-md"} ${last ? "" : "rounded-bl-md"}`;
          const showName = first && (readOnly || prc);
          const sending = !msg.createdAt;
          return (
            <div key={item.key} className={`flex items-end gap-2 ${right ? "justify-end" : "justify-start"} ${last ? "mb-2" : "mb-0.5"}`}>
              {!right && <span className="w-7 shrink-0">{last && <Avatar name={senderName(chat, msg.senderId)} size="h-7 w-7 text-[10px]" />}</span>}
              <div className={`flex max-w-[70%] flex-col ${right ? "items-end" : "items-start"}`}>
                {showName && <span className="mb-0.5 px-3 text-[11px] text-gray-400">{senderName(chat, msg.senderId)}</span>}
                <div
                  title={messageTime(msg.createdAt)}
                  className={`whitespace-pre-wrap break-words rounded-[18px] px-3 py-2 text-[15px] leading-snug ${corners} ${
                    prc ? "bg-[#B71C1C] text-white" : right ? "bg-sky-100 text-gray-900" : "bg-gray-100 text-gray-900"
                  } ${sending ? "opacity-60" : ""}`}
                >
                  {msg.message}
                </div>
                {sending && <span className="mt-0.5 px-1 text-[10px] text-gray-400">Sending…</span>}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {readOnly ? (
        <p className="border-t border-gray-100 bg-gray-50 p-3 text-center text-xs text-gray-500">PRC can read this chat but not reply.</p>
      ) : (
        <form onSubmit={send} className="space-y-1 border-t border-gray-100 bg-white px-3 py-2.5">
          {sendError && <p role="alert" className="px-1 text-xs text-rose-700">{sendError}</p>}
          <div className="flex items-end gap-2">
            <textarea
              rows={Math.min(5, Math.max(1, text.split("\n").length))}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Aa"
              title="Enter to send, Shift+Enter for a new line"
              aria-label="Reply as PRC-Sorsogon"
              className="flex-1 resize-none rounded-[20px] border-0 bg-gray-100 px-4 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-rose-200"
            />
            <button type="submit" disabled={!text.trim()} aria-label="Send" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#B71C1C] hover:bg-rose-50 disabled:text-gray-300 disabled:hover:bg-transparent">
              <Send size={20} />
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
