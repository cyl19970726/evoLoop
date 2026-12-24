/** One session of one's own (canvas boards DevTerm, DevEnd): the conversation on the left, what it works on to the right. */
import { useCallback, useMemo, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { fitted, writePointed, type Pointed } from "../../../shared/pointed";
import { ask, useChat, useLink, useResource, useSpace } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { LineIcon } from "../../shell/icons";
import { Chat } from "../agent/Chat";
import { Bubble } from "../agent/RowView";
import { Said } from "../agent/Said";
import { Scene } from "../scene/Scene";
import { useLeft } from "./left";

interface Props { back: { name: string; go: () => void }; onOpenAgent: (memberId: string) => void }

export function SessionPage({ id, ...props }: Props & { id: string }) {
  const list = useResource("ownSessions");
  const session = list.data?.find(item => item.id === id);
  if (session) return <Open key={session.id} session={session} {...props} />;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="会话" back={props.back} />
      <p role="status" className="flex flex-1 items-center justify-center px-7 text-heading text-text-secondary">{list.data || list.error ? "这个会话读不到" : "正在读会话"}</p>
    </div>
  );
}

function Open({ session, back, onOpenAgent }: Props & { session: OwnSession }) {
  const { id: spaceId } = useSpace(), link = useLink(), me = useResource("me").data;
  const [right, change, read] = useLeft(session.id);
  const point = useCallback((next: Pointed | null) => change({ pointed: next && fitted(next) }), [change]);
  const who = useMemo(() => ({ id: session.id, name: "它", roleId: null, sessionIds: [session.sessionId], state: session.activity }), [session.id, session.sessionId, session.activity]);
  const target = useMemo(() => ({ seatId: session.seatId }), [session.seatId]);
  const coming = session.state === "preparing" || session.state === "failed";
  const offline = link.state === "offline" || link.state === "stopped";
  const blocked = offline ? "离线，发不出去" : me?.mayMessage === false ? "你没有发话的权限" : coming ? "会话还没建好" : null;
  const chat = useChat(target);
  const working = chat.data?.session === "working";
  // Once the words are in the Session the list no longer has them, and the conversation is read a moment later: they stay until it shows them.
  const [first, setFirst] = useState(session.firstMessage);
  if (session.firstMessage && session.firstMessage.messageId !== first?.messageId) setFirst(session.firstMessage);
  const say = async (words: string) => {
    const said = words.trim();
    if (blocked) return blocked;
    if (!said) return "还没写要说什么";
    const content = right.pointed ? writePointed(right.pointed, said) : said;
    if (content.length > 16_000) return "太长了，删短一点，或少选一些";
    const reply = await ask("chat.send", { spaceId, target, content, whenBusy: working || chat.data?.session === "blocked" ? "queue" : "interject" });
    if (!reply.ok) return reply.error.message;
    point(null);
    return null;
  };
  const head = <PageHead title={session.title} back={back} long actions={right.open ? undefined
    : <button type="button" aria-label="打开右边" title="打开右边" onClick={() => change({ open: true })} className="flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-selected"><LineIcon name="pane" /></button>} />;
  // One's own session begins with words: it never asks for the first ones.
  const opening = <div className="flex flex-1 flex-col justify-end px-7 pb-3">{first && <Bubble><Said text={first.text} /></Bubble>}</div>;
  return (
    <div className="appear flex min-h-0 flex-1">
      <div className={`flex min-h-0 min-w-0 flex-col ${!right.open ? "flex-1" : right.wide ? "w-[320px] flex-none" : "w-2/5 min-w-[320px] flex-none"}`}>
        {coming ? <>
          {head}
          {opening}
          <p role="status" className={`px-7 pb-5 ${session.state === "failed" ? "text-warning" : "text-text-secondary"}`}>{session.state === "failed" ? `没建成${session.problem ? `：${session.problem}` : ""}` : "正在准备"}</p>
        </> : <Chat who={who} target={target} head={() => head} onOpenAgent={onOpenAgent} opening={opening}
          composer={{ placeholder: "继续说", model: session.model.name, whenBusy: "queue", ...read ? { attach: { pointed: right.pointed, point } } : {} }} />}
      </div>
      {right.open && <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-border">
        <Scene sessionId={session.sessionId} own={session} tab={right.tab} onTab={tab => change({ tab })} wide={right.wide} onWide={wide => change({ wide })}
          close={() => change({ open: false })} pointed={right.pointed} point={point} say={say} sayBlocked={blocked} covered={false} />
      </div>}
    </div>
  );
}
