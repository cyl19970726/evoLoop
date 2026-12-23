import { useCallback, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { Button, Textarea } from "@evoloop/ui";
import type { ChatTarget, ChatView, OutgoingMessage, Snapshot } from "../../shared/bridge";
import type { TeamMember } from "../../shared/team";
import { ask, chatDraftKey, editMessage, useChat, useDraft, useLink, useSpace, useWholeMessage } from "../data/hooks";
import { LongList } from "../list/LongList";
import { PageHead } from "../shell/PageHead";
import { readTime, sessionStates } from "../shell/state";
import { Unfinished } from "../shell/Unfinished";

/**
 * A stand-in for package C2 (canvas boards Agent, AgentWide): it reads and sends for real, and looks like nothing. C2 replaces this file and keeps
 * using `useChat`, `useWholeMessage`, `useDraft`, `editMessage`, `LongList` and the `chat.*` requests as they are used here.
 */
export function AgentPage({ member }: { member: TeamMember }) {
  const state = member.state && sessionStates[member.state];
  return (
    <>
      <PageHead title={member.name}>
        {state && <><span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${state.dot}`} />{state.word}</>}
      </PageHead>
      <Unfinished>这一页的样子还没做，现在能看对话、发消息。</Unfinished>
      {member.chat ? <Chat target={member.chat} /> : <p className="px-5 py-4">它现在没有打开的会话，还不能跟它说话。</p>}
    </>
  );
}

const keyOf = (entry: WorkspaceEntry) => entry.id;
function Line({ sessionKey, entry }: { sessionKey: SessionKey; entry: WorkspaceEntry }) {
  useWholeMessage(sessionKey, entry);
  if (entry.kind === "tool") return <p className="truncate px-5 py-0.5 text-label text-text-secondary">{entry.state === "running" ? "正在 " : ""}{entry.preview || entry.summary}</p>;
  if (entry.kind === "message" && entry.role === "input") return <div className="flex justify-end px-5 py-2"><p className="max-w-[80%] whitespace-pre-wrap rounded-lg bg-raised px-3 py-2">{entry.body}</p></div>;
  if (entry.kind === "message") return <p className="whitespace-pre-wrap px-5 py-2 leading-relaxed">{entry.body}</p>;
  if (entry.kind === "reasoning") return entry.readable ? <p className="line-clamp-2 px-5 py-1 text-label text-text-secondary">{entry.body}</p> : null;
  return <p className="px-5 py-1 text-label text-text-secondary">{entry.body || entry.label}</p>;
}

const sendStates: Record<OutgoingMessage["state"], string> = { sending: "正在发送", unconfirmed: "还没确认收到", refused: "没有发出去", waiting: "排队中" };
function Outgoing({ message, target }: { message: OutgoingMessage; target: ChatTarget }) {
  const { id: spaceId } = useSpace(), { operationId, state, error } = message;
  // Said into a Turn, and nobody can tell whether it arrived: saying it again is a new message.
  const doubtful = error?.code === "DELIVERY_UNCONFIRMED";
  return (
    <div className="flex flex-col items-end gap-1 px-5 py-2">
      <p className="max-w-[80%] whitespace-pre-wrap rounded-lg bg-raised px-3 py-2">{message.content}</p>
      <p className="flex items-center gap-2 text-label text-text-secondary">
        <span>{sendStates[state]}{(state === "refused" || doubtful) && error ? `：${error.message}` : ""}</span>
        {(state === "refused" || state === "unconfirmed") && <button type="button" className="text-foreground hover:underline" onClick={() => void ask("chat.retry", { spaceId, operationId })}>{doubtful ? "再说一遍" : "再发一次"}</button>}
        {(state === "refused" || doubtful) && <button type="button" className="text-foreground hover:underline" onClick={() => void editMessage(spaceId, target, operationId)}>改一改</button>}
      </p>
    </div>
  );
}

function Chat({ target }: { target: ChatTarget }) {
  const { id: spaceId } = useSpace(), chat = useChat(target), list = useRef<LongList<WorkspaceEntry>>(null), [following, setFollowing] = useState(true);
  const name = `${spaceId}:${chatDraftKey(target)}`, segment = chat.data?.segments[0], sessionKey = segment?.sessionKey;
  const line = useCallback((entry: WorkspaceEntry) => sessionKey && <Line sessionKey={sessionKey} entry={entry} />, [sessionKey]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Trouble chat={chat} />
      {chat.data ? (
        <LongList ref={list} key={name} name={name} label="对话" items={segment?.entries ?? []} keyOf={keyOf} render={line} guess={56} className="select-text py-2"
          onNearStart={() => void ask("chat.older", { spaceId, target })} onFollowing={setFollowing}
          before={chat.data.older === "failed" && <p className="px-5 py-2 text-center text-label text-text-secondary">更早的没有读到。
            <button type="button" className="text-foreground hover:underline" onClick={() => void ask("chat.older", { spaceId, target })}>重试</button></p>}
          after={chat.data.outgoing.map(message => <Outgoing key={message.messageId} message={message} target={target} />)} />
      ) : <p role="status" className="flex-1 px-5 py-4">{chat.freshness === "failed" || chat.freshness === "saved" ? "" : "正在读对话"}</p>}
      {!following && <Button className="absolute bottom-24 left-1/2 -translate-x-1/2" onClick={() => list.current?.toEnd()}>回到最新</Button>}
      <Composer target={target} onSent={() => list.current?.toEnd()} />
    </div>
  );
}
function Trouble({ chat }: { chat: Snapshot<ChatView> }) {
  const words = chat.freshness === "failed" ? chat.error?.message : chat.freshness === "saved" ? chat.readAt ? `内容截至 ${readTime(chat.readAt)}` : "离线，这台电脑上还没有这段对话" : null;
  return words ? <p role="status" className="px-5 py-1.5 text-label text-text-secondary">{words}</p> : null;
}

function Composer({ target, onSent }: { target: ChatTarget; onSent: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), [text, setText] = useDraft(chatDraftKey(target)), [trouble, setTrouble] = useState<string | null>(null), busy = useRef(false);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const content = text.trim();
    if (!content || busy.current) return;
    busy.current = true;
    // Answered as soon as the words are written down on this computer; whether the service took them shows in the conversation.
    const reply = await ask("chat.send", { spaceId, target, content });
    busy.current = false;
    setTrouble(reply.ok ? null : reply.error.message);
    if (reply.ok) { setText(""); onSent(); }
  };
  const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } };
  return (
    <form onSubmit={event => void send(event)} className="flex flex-none flex-col gap-1.5 border-t border-border px-5 py-3">
      {trouble && <p role="alert" className="text-label text-text-secondary">{trouble}</p>}
      <div className="flex items-end gap-2">
        <Textarea aria-label="消息" rows={2} value={text} onChange={event => setText(event.target.value)} onKeyDown={onKeyDown} className="flex-1 resize-none" />
        <Button type="submit" disabled={!text.trim() || link.state === "offline"}>发送</Button>
      </div>
    </form>
  );
}
