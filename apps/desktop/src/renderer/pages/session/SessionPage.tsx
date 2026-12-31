/** One session of one's own (canvas boards DevTerm, DevEnd): the conversation on the left, what it works on to the right. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { fitted, writePointed, type Pointed } from "../../../shared/pointed";
import { useFloating } from "../scene/cover";
import { firstTab, tabsOf } from "../scene/entry";
import { ask, useChat, useLink, useResource, useSpace } from "../../data/hooks";
import { waitingIn } from "../../../shared/team";
import { PageHead } from "../../shell/PageHead";
import { NotDone } from "../../shell/NotDone";
import { Reading } from "../../shell/Reading";
import { LineIcon } from "../../shell/icons";
import { Chat } from "../agent/Chat";
import { Media } from "../agent/Media";
import { letGoFirst, useGone } from "../agent/useTakeBack";
import { firstUploads, mediaFrom } from "../../../shared/attach";
import { Bubble } from "../agent/RowView";
import { OpenFile, OpenLinked } from "../agent/context";
import { OpenLocal } from "../agent/Markdown";
import { Said } from "../agent/Said";
import { committedToEnd, prButton } from "../scene/asked";
import { besideScene, Scene } from "../scene/Scene";
import { chatArea, overChat, tabbed, useSides } from "../scene/narrow";
import { useParted } from "../scene/parted";
import { useLinkedFiles } from "../scene/useLinkedFiles";
import { WhoAnswers } from "./WhoAnswers";
import { points } from "./points";
import { Act } from "./Act";
import { EndDialog } from "./EndDialog";
import { useLeft } from "./left";
import { useSmallBox } from "./smallbox";
import { justMade, notSent } from "./made";
import { lands } from "./landing";
import { PrAgain } from "./PrAgain";
import { useEdited } from "./useEdited";
import { isWebFile } from "./opening";
import { filePath } from "../scene/address";
import { FILES } from "../../../shared/preview-state";
import { useOpensPreview } from "./useOpens";
import { useReviewNotes } from "./useReviewNotes";
import { later } from "../../../shared/replied";
import { useSeen } from "../../shell/side";
import { useUndone } from "./Undone";

interface Props { back: { name: string; go: () => void }; onOpenAgent: (memberId: string) => void; onOpenTask: (taskId: string) => void; onNew: () => void; onOpenSession: (id: string) => void }

export function SessionPage({ id, ...props }: Props & { id: string }) {
  const list = useResource("ownSessions"), { id: spaceId } = useSpace();
  const session = list.data?.find(item => item.id === id) ?? justMade.get(id);
  if (session) return <Open key={session.id} session={session} {...props} />;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="会话" back={props.back} arrow />
      {list.data || list.error ? <div className="flex flex-1 flex-col items-center justify-center gap-2 px-7">
        <p role="status" className="text-heading">这个会话读不到</p>
        {list.error && <Button variant="secondary" size="compact" onClick={() => void ask("resource.refresh", { spaceId, ref: { name: "ownSessions" } })}>重试</Button>}
      </div> : <div className="flex flex-1 items-center justify-center"><Reading what="正在读会话" /></div>}
    </div>
  );
}

function Open({ session, back, onOpenAgent, onOpenTask, onNew, onOpenSession }: Props & { session: OwnSession }) {
  const { id: spaceId, actorId } = useSpace(), link = useLink(), me = useResource("me").data;
  const [right, change, read] = useLeft(session.id);
  const point = useCallback((next: Pointed | null) => change({ pointed: next && fitted(next) }), [change]);
  const { boxed, wrote, away, small, leave } = useSmallBox(right.pointed);
  const [address, setAddress] = useState<{ port: number; path: string; keep?: boolean } | null>(null);
  const [file, setFile] = useState<{ path: string | null; whole?: boolean } | null>(null);
  const who = useMemo(() => ({ id: session.id, name: "它", roleId: null, sessionIds: [session.sessionId], state: session.activity, troubles: session.troubles, own: { id: session.id, helpers: !!session.helpersAtWork, ...session.helpers && { list: session.helpers }, ...session.review && { review: session.review }, prFailed: session.pullRequestFailed } }), [session.id, session.sessionId, session.activity, session.troubles, session.helpersAtWork, session.helpers, session.pullRequestFailed, session.review]);
  // Its files are being written, by itself or by a helper it opened.
  const writing = session.activity === "working" || !!session.helpersAtWork;
  const target = useMemo(() => ({ seatId: session.seatId }), [session.seatId]);
  const coming = session.state === "preparing" || session.state === "failed";
  const offline = link.state === "offline" || link.state === "stopped";
  const chat = useChat(target);
  const working = chat.data?.session === "working";
  const { edits: edited, turns } = useEdited(session, chat);
  const undone = useUndone(session.sessionId, tabsOf(session).includes("changes"), writing);
  const reviewed = useReviewNotes(session.sessionId, session.review);
  const marks = useMemo(() => reviewed ? [...undone.marks ?? [], ...reviewed] : undone.marks, [undone.marks, reviewed]);
  // ---- The preview opens by itself when a page is ready (opening.ts) ------------------------------------------------------------------------
  const tabs = tabsOf(session), chosen = firstTab(session.mode, right.tab), tab = tabs.includes(chosen) ? chosen : tabs[0]!;
  const [picking, setPicking] = useState(false);
  // Narrowed, the two sides are one row of tabs.
  const asked = waitingIn(useResource("decisions").data, [session.sessionId]);
  const sides = useSides(true, chat.data ? working : null, asked, right.open && right.wide), { narrow, front } = sides;
  const { column, style, line } = useParted(!narrow && right.open && !right.wide);
  // Open, in front and in sight, what it has said counts as seen: the reply on record, and the answers whose words are all here. Narrowed with
  // another tab up the conversation is not in sight, and until what was left of the right side is read it is not known which is up.
  const outOfSight = sides.aside || narrow && !read;
  useSeen(session.id, outOfSight ? null : session.repliedAt,
    outOfSight ? null : chat.data?.segments.at(-1)?.turns.reduce<string | null>((last, turn) => later(last, turn.completedAt), null) ?? null);
  const opens = useOpensPreview({ session, chat, ready: read, showing: (narrow ? sides.aside : right.open) && tab === "preview", narrow, held: picking || right.pointed?.kind === "preview",
    // Opened from being put away, it leaves the chat and its box in sight whatever width it was last left at.
    open: next => { setAddress({ ...next, keep: true }); change({ open: true, tab: "preview", ...right.open ? {} : { wide: false } }); } });
  const { touched, chose, go } = opens;
  /** The person turns to a tab, by its own button or by what they pressed in the chat. */
  const turn = useCallback((to: typeof tab, more: Partial<typeof right> = {}) => {
    if (to !== tab) touched(); else if (to === "preview") go();
    // Widened again, the right side stands on what was picked.
    if (narrow) front(true);
    change({ ...narrow ? { open: true, ...right.open ? {} : { wide: false } } : {}, ...more, tab: to });
  }, [tab, touched, go, change, narrow, front, right.open]);
  const show = useCallback((next: { port: number; path: string }) => { chose(); setAddress(next); turn("preview", { open: true }); }, [chose, turn]);
  const openFile = useCallback((path: string | null) => { setFile({ path }); turn("changes", { open: true }); }, [turn]);
  // A link of a reply to a file: a web page is shown in the preview, another is read among the files.
  const openLinked = useCallback((path: string) => {
    const read = () => { setFile({ path, whole: true }); turn("files", { open: true }); };
    if (!isWebFile(path)) return read();
    const page = { port: FILES, path: filePath(path) };
    // Where the service cannot hand it out (an older one, or a file it does not serve) it is read as a file.
    void ask("preview.probe", { spaceId, sessionId: session.sessionId, ...page }).then(reply => { if (reply.ok && reply.value) show(page); else read(); });
  }, [turn, show, spaceId, session.sessionId]);
  const linked = useLinkedFiles(session.sessionId, openLinked);
  // Put aside or over: its conversation is read, and there is no box. One that is ending and held still needs its box, to be let go.
  const over = session.state === "kept" || session.state === "ended" || session.state === "ending" && chat.data?.session !== "blocked" ? session.state : null;
  // The preview is put away before the dialog is opened over the page.
  const [ending, setEnding] = useFloating();
  // Come here from a new one that turned out to be made already: the words changed since have not been sent.
  // Come from a new one as its words were sent: it stands where that box comes down to (landing.ts).
  const [landed] = useState(lands);
  const [left, setLeft] = useState(() => notSent.get(session.id));
  useEffect(() => { notSent.delete(session.id); }, [session.id]);
  const blocked = offline ? "离线，发不出去" : me?.mayMessage === false ? "你没有发话的权限" : coming ? "会话还没建好"
    : over === "kept" ? "先留着了，接着做以后才能说" : over ? "会话已经结束" : null;
  // Once the words are in the Session the list no longer has them, and the conversation is read a moment later: they stay until it shows them.
  const [first, setFirst] = useState(session.firstMessage);
  if (session.firstMessage && session.firstMessage.messageId !== first?.messageId) setFirst(session.firstMessage);
  useEffect(() => { if (first && !session.firstMessage) letGoFirst(first.messageId); }, [first, session.firstMessage]);
  const gone = useGone(session.sessionId);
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
  const mayEnd = session.state !== "preparing" && session.state !== "ended";
  const head = <>
    <PageHead title={session.title} back={back} arrow long actions={<>
      {mayEnd && <Button variant="secondary" size="compact" onClick={() => setEnding(true)}>结束会话</Button>}
      {!right.open && !narrow && <button type="button" aria-label={opens.mark ? "打开右边，预览有新的" : "打开右边"} title="打开右边" onClick={() => change({ open: true, ...opens.mark ? { tab: "preview" } : {} })}
        className="relative flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-selected"><LineIcon name="pane" />
        {opens.mark && <span aria-hidden="true" className="absolute right-1 top-1 size-[7px] rounded-full bg-running" />}</button>}
    </>}>{session.mode === "look" && <span className="ml-auto flex-none">只读代码</span>}</PageHead>
    {/* What the service could not do when last asked. A pull request it can tell is not there is said on the strip and at the foot of 改动, not here too. */}
    {session.problem && session.state !== "failed" && !(session.pullRequestFailed && (session.state === "open" || session.state === "kept") && !committedToEnd.has(session.sessionId)) && <div className="flex flex-none items-center gap-3 border-b border-border px-7 py-2">
      <p role="status" className="min-w-0 flex-1 text-pretty break-keep text-label text-destructive [overflow-wrap:anywhere]">{session.problem}</p>
      {/* A pull request that was not made is asked for again, or, where it was on the way to ending, ending is gone on with: what would be
          removed is looked at once more. Anything else was said while ending it, which is looked at again. */}
      {!prButton(session, false, undefined).again ? mayEnd && !ending && <Button variant="ghost" size="compact" onClick={() => setEnding(true)}>去结束</Button>
        : session.state !== "open" ? null : !committedToEnd.has(session.sessionId) ? <PrAgain session={session} />
          : !ending && <Button variant="secondary" size="compact" onClick={() => setEnding(true)}>接着结束</Button>}
    </div>}
    {left && left !== "box" && <div className="flex flex-none items-center gap-3 border-b border-border px-7 py-2">
      <p role="status" className="min-w-0 flex-1 text-label">新改的字没发，还在新会话页的框里</p>
      <Button variant="ghost" size="compact" onClick={() => setLeft(undefined)}>知道了</Button>
    </div>}
    {ending && <EndDialog session={session} working={working || writing} onClose={() => setEnding(false)} />}
  </>;
  // One's own session begins with words: it never asks for the first ones.
  // As wide as the conversation's rows, so that the words stay where they are when the conversation comes.
  // Pictures go under the words, as in the conversation that takes this one's place.
  const opening = <div className="mx-auto flex w-full max-w-[1192px] flex-1 flex-col justify-end px-7 pb-3">{first && !gone &&
    <Bubble below={first.attachments && <Media sessionKey={firstUploads} media={first.attachments.map(item => ({ ...item, sessionKey: mediaFrom(item.sessionId) }))} words={first.text} align="end" />}><Said text={first.text} /></Bubble>}</div>;
  // Until a Turn takes them they can be taken back.
  const unread = session.firstMessage && (session.state === "preparing" || session.activity === "starting") && !offline ? session.firstMessage : null;
  const taking = useMemo(() => unread && { seatId: session.seatId, sessionId: session.sessionId, messageId: unread.messageId, text: unread.text, files: unread.attachments ?? [] },
    [unread, session.seatId, session.sessionId]);
  return (
    <div className={`${landed ? "" : "appear "}@container relative flex min-h-0 flex-1`}>
      <div ref={column} style={style} className={`flex min-h-0 min-w-0 flex-col ${narrow ? "flex-1" : besideScene(right.open, right.wide)}`}>
        {session.state === "failed" ? <>
          {head}
          {/* Like Chat, start at the end of the words and leave the line below in view. */}
          <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">{opening}</div>
          <div className="flex flex-none flex-wrap items-center gap-3 px-7 pb-5">
            <NotDone>{`没建成${session.problem ? `：${session.problem}` : ""}`}</NotDone>
            <Act session={session} what="own.retry" label="再试" onOpen={onOpenSession} />
          </div>
        </> : <OpenLocal.Provider value={show}><OpenLinked.Provider value={linked}><OpenFile.Provider value={tabsOf(session).includes("changes") ? openFile : null}><Chat who={who} target={target} head={() => head} onOpenAgent={onOpenAgent} opening={opening} first={taking} making={coming} marks={marks} area={coming ? "" : chatArea(sides)} note={writing ? null : undone.words}
          footer={over ? <div className="flex flex-none flex-wrap items-center gap-3 border-t border-border px-7 py-4">
            {over === "kept" && undone.foot && <div className="w-full">{undone.foot}</div>}
            {over === "kept" ? <p role="status" className="flex items-center gap-2"><span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-muted-foreground" />先留着</p>
              : <p role="status" className="text-text-secondary">{over === "ending" ? "正在结束。" : "已经结束"}</p>}
            {over === "kept" && <Act session={session} what="own.resume" label="接着做" onOpen={onOpenSession} />}
            {over === "ended" && <Button variant="secondary" size="compact" onClick={onNew}>新会话</Button>}
          </div> : undefined}
          composer={coming ? { placeholder: "继续说", engine: session.model.runtime, model: session.model.name, notYet: "建好了才发得出去" } : { placeholder: "继续说", engine: session.model.runtime, model: session.model.name, who: (plain, instead) => <WhoAnswers session={session} plain={plain} instead={instead} onOpen={onOpenSession}
            words={() => points(session.title, chat.data, actorId)} />,
             // While it works nothing can be taken back or put back.
             ...read ? { attach: { pointed: right.pointed, point, small, leave } } : {} }} /></OpenFile.Provider></OpenLinked.Provider></OpenLocal.Provider>}
      </div>
      {line}
      {/* Narrowed, one not made yet is its conversation alone: the box stands where it will. */}
      {!(coming && narrow) && (narrow || right.open) && <div className={`flex min-h-0 min-w-0 flex-col ${narrow ? overChat(sides.aside) : "flex-1 border-l border-border"}`}>
        <Scene end={mayEnd ? () => setEnding(true) : undefined} onOpenTask={onOpenTask} onOpenAgent={onOpenAgent} sessionId={session.sessionId} own={session} tab={chosen} onTab={to => turn(to)} wide={right.wide} onWide={wide => change({ wide })}
          close={() => { touched(); change({ open: false }); }} news={opens.mark} found={opens.take} tabbed={tabbed(sides, () => change({ wide: false }))} picking={setPicking} chose={chose} edited={edited} turns={turns} pointed={right.pointed} point={point} away={away} boxed={boxed} wrote={wrote} say={say} sayBlocked={blocked} covered={false}
          address={address} went={() => setAddress(null)} file={file} sought={() => setFile(null)} />
      </div>}
    </div>
  );
}
