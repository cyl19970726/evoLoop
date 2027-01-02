/** A new session of one's own (canvas board DevNew): the first words, where it works, and the ones to go on with. */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, GitBranch, Paperclip } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@evoloop/ui";
import { ownSessionsFull, type OwnSession, type OwnSessionBranch, type OwnSessionMode, type OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import { shortDay } from "../../../shared/day";
import { takenWith } from "../../../shared/docs";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useDraft, useLink, useResource, useSpace, useZone } from "../../data/hooks";
import { dropped, HangingBox, useHanging } from "../../data/tray";
import { firstUploads, mostAtOnce, pasteAttaches, turnedBack } from "../../../shared/attach";
import { carriedFirst, keepGoing, stopWhenMade, unsend } from "../agent/useTakeBack";
import { Tray } from "../agent/Tray";
import { sessionsWaitingForYou } from "../../../shared/team";
import { Buddy } from "../agent/Buddy";
import { tilt } from "../agent/tilt";
import { PageHead } from "../../shell/PageHead";
import { Reading } from "../../shell/Reading";
import { leaving } from "./landing";
import { EngineMark, HowHard } from "../agent/Answering";
import { useBackToBox } from "../agent/backToBox";
import { Choice, Depth, depthOf, Models } from "../agent/ModelMenu";
import { engineNames } from "../agent/who";
import type { ownState } from "../../shell/state";
import { useOwnState } from "../../shell/useOwnState";
import { useChoices, type Body } from "./choices";
import { Full, What } from "./Full";
import { justMade, notSent } from "./made";
import { useAskForDepths } from "./depths";

const draftKey = "new-session";
export async function fillNewSession(spaceId: string, words: string): Promise<void> {
  HangingBox.of(spaceId, draftKey, firstUploads).disarm();
  const written = await draftText(spaceId, draftKey);
  writeDraft(spaceId, draftKey, takenWith(written, words));
}
/** The words were taken: they leave the box, unless something else is in it by now. Asked of the draft itself, which the page may not have read yet. */
const taken = (spaceId: string, words: string) => void draftText(spaceId, draftKey).then(kept => { if (kept.trim() === words) writeDraft(spaceId, draftKey, ""); });
const modeNames: Record<OwnSessionMode, string> = { branch_new: "另开一份代码改", branch_existing: "接着已有的分支改", look: "只看代码，不改", talk: "只聊，不带代码" };

export function NewSessionPage({ onOpenSession, focusStamp }: { onOpenSession: (id: string) => void; focusStamp: number }) {
  const options = useResource("ownOptions").data;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="新会话" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[916px] flex-col gap-14 px-7 pb-10 pt-[min(13vh,104px)]">
          {options && <Start options={options} onOpenSession={onOpenSession} focusStamp={focusStamp} />}
          <GoOn onOpen={onOpenSession} />
        </div>
      </div>
    </div>
  );
}

function Start({ options, onOpenSession, focusStamp }: { options: OwnSessionOptions; onOpenSession: (id: string) => void; focusStamp: number }) {
  const { id: spaceId } = useSpace(), link = useLink(), list = useResource("ownSessions");
  const [text, setText] = useDraft(draftKey), [choices, keep] = useChoices();
  const [hung, hanging] = useHanging(spaceId, draftKey, firstUploads), takeOff = useCallback((id: string) => hanging.remove(id), [hanging]);
  const chooser = useRef<HTMLInputElement>(null);
  // "停下", pressed while it is being made: the words are taken back once there is a session to take them from.
  const [stopping, setStopping] = useState(false), pressedStop = useRef(false);
  const [trouble, setTrouble] = useState<string | null>(null), [sending, setSending] = useState(false);
  // No more may be open: what the service said, and the words that were to be sent. Under it the ones that can be ended.
  const [full, setFull] = useState<{ said: string; words: string } | null>(null), roomed = useRef(() => {});
  const block = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null), going = useRef(false), here = useRef(true), back = useBackToBox(box);
  // Left, a send that waits for an upload is taken back: it would go with the words as this page last had them.
  useEffect(() => { here.current = true; box.current?.focus(); return () => { here.current = false; hanging.disarm(); }; }, [hanging]);
  useEffect(() => { if (focusStamp) box.current?.focus(); }, [focusStamp]);

  const repository = options.repositories.find(item => item.id === choices?.repositoryId) ?? options.repositories[0] ?? null;
  const model = options.models.find(item => item.model === choices?.model) ?? options.models.find(item => item.default) ?? options.models[0] ?? null;
  const { efforts, effort } = depthOf(model, choices?.effort ?? null);
  useAskForDepths(!!model && model.efforts === undefined);
  const sent = choices?.sent ?? null;
  // 只聊 is for the time it is picked: with a repository every new one starts with code. One that left as 只聊, got no answer and still has its words
  // in the box is still 只聊 on coming back, so that sending it again is the same one: judged once, as the page is come to, not as words are typed.
  const [talk, setTalk] = useState<boolean | null>(null), judged = useRef(false);
  useEffect(() => {
    if (!choices || judged.current) return;
    judged.current = true;
    const waiting = choices.sent;
    if (waiting?.body.mode !== "talk" || waiting.repicked) return;
    void draftText(spaceId, draftKey).then(kept => { if (kept.trim() === waiting.body.text) setTalk(was => was ?? true); });
  }, [choices, spaceId]);
  const mode: OwnSessionMode = !repository || talk ? "talk" : choices?.mode && choices.mode !== "talk" ? choices.mode : "branch_new";
  const branch = mode === "branch_existing" ? choices?.branch ?? null : null;
  const offline = link.state === "offline" || link.state === "stopped";
  // A service that knows nothing of it takes words alone: what is pasted or dropped here says so, and is not taken.
  const takes = !!options.takesAttachments;
  const gate = { closed: !takes ? "new-session" as const : offline ? "offline" as const : null, takesImages: model?.takesImages };
  // A picture the chosen model cannot look at stands crossed while that model is chosen.
  const tiles = model?.takesImages === false ? hung.tiles.map(tile => tile.kind === "image" && !tile.bad ? { ...tile, bad: { said: "它看不了图", why: null, passing: false } } : tile) : hung.tiles;
  const stuck = tiles.some(tile => tile.bad && !tile.bad.passing);
  const offer = (files: FileList | File[], pasted: boolean) => void hanging.offer([...files].map(file => ({ file, folder: false })), gate, pasted);

  // Sent, not answered, and it is in the list all the same: it was made. Its words are not to be sent again.
  const made = !!sent && !sending && !!list.data?.some(item => item.id === sent.ids.id);
  useEffect(() => {
    if (!made || !sent) return;
    if (sent.body.attachmentIds) hanging.take(new Set(sent.body.attachmentIds));
    void draftText(spaceId, draftKey).then(kept => {
      // Changed since: they are still to be sent, and sending them as they are would make a second one without a word.
      if (kept.trim() !== sent.body.text) return setTrouble("上一次已经建成了。再按发送进去看。");
      writeDraft(spaceId, draftKey, "");
      void keep({ sent: null, branch: null });
      setTalk(null);
      setTrouble(null);
    });
  }, [made, sent, spaceId, keep]);

  const pickMode = (next: OwnSessionMode, picked: string | null) => {
    setTalk(next === "talk");
    // What left without an answer is no longer what the page goes by: on coming back the choice made since stands.
    const since = sent ? { sent: { ...sent, repicked: next !== "talk" } } : null;
    if (next !== "talk") void keep({ mode: next, branch: picked, ...since }); else if (since) void keep(since);
  };

  const send = async () => {
    // Pressed again while it waits for what is going up: it is not sent after all.
    if (hanging.shown().armed) return hanging.disarm();
    const words = text.trim();
    if (going.current || !choices || !model || !words || offline || stuck || !hanging.fits()) return;
    // What is in the box when the last one is up is what goes.
    if (hanging.waiting()) return hanging.arm(() => void latest.current());
    if (words.length > 16_000) return setTrouble("太长了，删短一点");
    // The button that picks it says so.
    if (mode === "branch_existing" && !branch) return;
    const attachments = takes ? hanging.carried() : [];
    const body: Body = { text: words, mode, model: model.model, ...effort ? { effort } : {}, ...mode === "talk" ? {} : { repositoryId: repository!.id }, ...branch ? { branch } : {},
      ...attachments.length ? { attachmentIds: attachments.map(item => item.mediaId) } : {} };
    going.current = true; setSending(true); setTrouble(null); pressedStop.current = false;
    /** It did not go: the words and what hangs stay, and there is nothing to take back. */
    const settle = () => { leaving(null); going.current = false; setSending(false); setStopping(false); };
    const stop = (why: string) => { settle(); setTrouble(why); setFull(null); };
    const open = (session: OwnSession, unwanted = pressedStop.current) => {
      going.current = false; setSending(false); setStopping(false);
      // Whether or not this page is still there.
      if (unwanted) unsend(spaceId, session);
      justMade.set(session.id, session);
      void keep({ sent: null, branch: null });
      // Gone to another page meanwhile: it is in the sidebar, and nobody is pulled away.
      if (here.current) onOpenSession(session.id);
    };
    // The same request again goes under the same numbers: whatever became of the first, there is one session.
    const again = sent && same(sent.body, body) ? sent.ids : null;
    // Another one now, and the one before was never answered: if it was made all the same, this would be a second for the same work.
    if (sent && !again) {
      const before = await ask("own.find", { spaceId, id: sent.ids.id });
      if (!before.ok) return stop("没发出去，再按一次。");
      if (before.value) {
        // What the one that was made does not have: other words, or files hung since.
        const reworded = sent.body.text !== words, fresh = attachments.filter(item => !sent.body.attachmentIds?.includes(item.mediaId));
        hanging.take(new Set(sent.body.attachmentIds ?? []));
        if (reworded || fresh.length) {
          // They go to its own box, after anything already there; one with no box leaves them where they are.
          const box = before.value.state === "open" || before.value.state === "preparing";
          if (box) {
            const key = chatDraftKey({ seatId: before.value.seatId }), there = await draftText(spaceId, key);
            if (reworded) writeDraft(spaceId, key, there ? `${there}\n${words}` : words);
            writeDraft(spaceId, draftKey, "");
            // In no Session: they go up again, to its own, when they are sent.
            if (fresh.length) await HangingBox.of(spaceId, key, before.value.seatId).put(hanging.lift(new Set(fresh.map(item => item.mediaId))), "");
          }
          notSent.set(before.value.id, box ? "box" : "new");
        }
        // Pressed send again for the words it has: they are to go after all, unless stopped anew.
        if (!reworded && !fresh.length) keepGoing(sent.ids.id);
        // Stopped, and these are the words it has: taken back. Other ones are not in it.
        return open(before.value, !reworded && !fresh.length && pressedStop.current);
      }
    }
    const ids = again ?? { operationId: crypto.randomUUID(), id: crypto.randomUUID(), messageId: crypto.randomUUID() };
    // Not sent unless it is written down: without that, a restart would forget it and send it as a new one.
    if (!await keep({ sent: { ids, body } })) return stop("没发出去：这台电脑没记下来。");
    leaving(block.current);
    // Sent again as it was: a press that still waits for it is over.
    if (again) keepGoing(again.id);
    const reply = await ask("own.create", { spaceId, create: { ...ids, ...body } });
    if (!reply.ok && reply.error.code === ownSessionsFull) { settle(); return setFull({ said: reply.error.message, words }); }
    if (!reply.ok) {
      // It may have been made all the same.
      if (reply.error.code === "UNREACHABLE" && pressedStop.current) stopWhenMade(spaceId, ids.id, () => { if (here.current) onOpenSession(ids.id); });
      const back = turnedBack(reply.error, attachments);
      if (back) void hanging.back([], { said: back.said, why: reply.error.message, ids: back.bad });
      return stop(reply.error.code === "UNREACHABLE" ? "没收到回话。再按一次发送，不会建出两个。" : reply.error.message);
    }
    taken(spaceId, words);
    if (attachments.length) carriedFirst.set(ids.messageId, hanging.lift(new Set(attachments.map(item => item.mediaId))));
    open(reply.value);
  };
  const latest = useRef(send);
  latest.current = send;
  const halt = () => { pressedStop.current = true; setStopping(true); };
  // A place asked for has come free: the words go as they were pressed. Changed since, they wait to be pressed again.
  roomed.current = () => { if (text.trim() === full?.words) return void send(); setFull(null); box.current?.focus(); };
  const onKeyDown = (event: KeyboardEvent) => {
    // 229 is the key the input method takes while a word is being chosen.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  };

  return (
    <form data-chat="" onSubmit={event => { event.preventDefault(); void send(); }} className="flex flex-col gap-2"
      onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
      onDrop={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); void hanging.offer(dropped(event.dataTransfer), gate, false); } }}>
      {(hung.over || trouble || hung.trouble) && <p role="alert" className="text-label">{hung.over ? `${mostAtOnce}，拿掉几个` : trouble ?? hung.trouble}</p>}
      {full && <Full said={full.said} most={options.maxOpen} onOpen={onOpenSession} onRoom={() => roomed.current()} />}
      {/* 环环 stands on the box from here on (board 145). */}
      {/* One block of 环环's blue holds it and the box (board 151). */}
      <div ref={block} className="buddy-ground -mx-1.5 -mb-1.5 flex flex-col rounded-lg px-1.5 pb-1.5">
      <div data-dock="" className="buddy-on flex min-h-14 items-center gap-3 pl-3 pr-4">
        <span data-buddy="" className="flex flex-none transition-[rotate] duration-200 motion-reduce:transition-none data-looking:rotate-12"><Buddy mood={sending ? "think" : "rest"} still={!sending} /></span>
        <p role="status" className="text-label font-semibold">{stopping ? "正在撤回" : sending ? "正在建" : full ? "开满了，先结束一个" : "等你开口"}</p>
      </div>
      <div className="buddy-box flex flex-col gap-3 rounded-md border p-3 transition-colors duration-150 focus-within:border-figure-rest">
        <Tray tiles={tiles} remove={takeOff} />
        <textarea ref={box} aria-label="第一句话" rows={3} value={text} readOnly={sending} placeholder={tiles.some(tile => !tile.bad?.passing) ? "说一句要它做什么" : "要做什么"} onChange={event => { setText(event.target.value); tilt(event.target); }} onKeyDown={onKeyDown}
          onPaste={event => {
            const files = event.clipboardData.files;
            if (!pasteAttaches(event.clipboardData.getData("text/plain"), [...files].map(file => file.name))) return;
            event.preventDefault();
            offer(files, true);
          }}
          className="max-h-[40vh] min-h-[72px] w-full resize-none bg-transparent leading-6 outline-none [field-sizing:content]" />
        {/* A small window gives way on this row in turn: the repository down to its icon, then 怎么开 down to its least, and only then the model's name. */}
        <div className="flex min-w-0 items-center gap-1">
          {takes && <>
            <input ref={chooser} type="file" multiple hidden aria-label="选图或文件" onChange={event => { offer([...event.target.files ?? []], false); event.target.value = ""; }} />
            <button type="button" aria-label="带图或文件" title={offline ? "现在离线" : "带图或文件"} disabled={offline || sending} onClick={() => chooser.current?.click()}
              className="flex size-8 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected hover:text-foreground disabled:cursor-default disabled:opacity-40">
              <Paperclip size={16} aria-hidden="true" />
            </button>
          </>}
          {repository && mode !== "talk" && <Pick label={`仓库：${repository.name}`} onClose={back.onCloseAutoFocus} 
            // Where even three letters of the name do not fit, it goes under, out of sight, and the icon stands for it.
            shown={<span className="flex h-[1lh] min-w-0 flex-wrap content-start items-center gap-x-1.5 overflow-hidden">
              <span className="flex h-[1lh] flex-none items-center"><GitBranch size={16} aria-hidden="true" /></span><span className="min-w-[3em] max-w-max flex-[1_1_3em] truncate">{repository.name}</span>
            </span>}>
            {options.repositories.map(item => <Choice key={item.id} name={item.name} chosen={item.id === repository.id} onSelect={() => { back.chosen(); void keep({ repositoryId: item.id, branch: null }); }} />)}
          </Pick>}
          {repository && choices && <Modes box={box} spaceId={spaceId} repositoryId={repository.id} mode={mode} branch={branch} onMode={pickMode} />}
          {model && <Pick label={`模型：${model.name}（${engineNames[model.runtime]}）`} align="end" whole wide={!!efforts.length} onClose={back.onCloseAutoFocus} shown={<><EngineMark engine={model.runtime} /><span className="min-w-[3em] truncate">{model.name}</span><HowHard effort={effort} /></>}>
            <Models models={options.models} chosen={model.model} onSelect={next => { back.chosen(); void keep({ model: next }); }} />
            <Depth efforts={efforts} chosen={effort} onSelect={next => { back.chosen(); void keep({ effort: next }); }} />
          </Pick>}
          {/* Where the box's stop stands: from the moment they are sent they can be taken back. */}
          {sending && <button type="button" onClick={halt} disabled={stopping} {...stopping ? { "aria-label": "正在撤回" } : { "aria-label": "停下", title: "停下" }}
            className={`${model ? "" : "ml-auto "}flex size-8 flex-none items-center justify-center rounded-md border transition-colors duration-150 disabled:cursor-default ${stopping ? "border-destructive text-destructive" : "border-line-strong hover:bg-selected"}`}>
            <i aria-hidden="true" className="size-[9px] rounded-[2px] bg-current" />
          </button>}
          {hung.armed
            ? <button type="submit" title="再按一次就不发了" className={`${model ? "" : "ml-auto "}flex h-8 flex-none items-center rounded-md bg-brand px-3 text-label font-semibold text-on-brand hover:bg-brand-hover`}>传完就发</button>
            : <button type="submit" data-send="" aria-label="发送" disabled={!text.trim() || offline || sending || stuck || !model || !choices || mode === "branch_existing" && !branch} title={offline ? "离线，草稿会留着" : "发送"}
              className={`${model || sending ? "" : "ml-auto "}flex size-8 flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40`}>
              <ArrowUp size={16} aria-hidden="true" />
            </button>}
        </div>
      </div>
      </div>
    </form>
  );
}

const same = (a: Body, b: Body): boolean => (["text", "mode", "model", "effort", "repositoryId", "branch"] as const).every(key => a[key] === b[key]) && String(a.attachmentIds ?? "") === String(b.attachmentIds ?? "");

function Pick({ label, shown, children, align = "start", wide, whole, onClose }: { label: string; shown: ReactNode; children: ReactNode; align?: "start" | "end"; /** The others on its row give way to it, and what it says is never cut to nothing. */ whole?: boolean; /** Holds a row of steps under its list: room for them, and as tall as the window allows. */ wide?: boolean; onClose: (event: Event) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* The model's is a grid so that the least it takes counts three letters of the name, not all of it and not none. */}
        <button type="button" aria-label={label} className={`h-8 items-center gap-1 rounded-md px-1.5 text-label text-text-secondary hover:bg-selected ${whole ? "ml-auto grid max-w-[min(280px,60%)] grid-cols-[max-content_minmax(3em,auto)_max-content_max-content]" : "flex min-w-12 max-w-[280px] shrink-[1000000]"}`}>
          {shown}<ChevronDown size={16} aria-hidden="true" className="flex-none" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className={`overflow-y-auto ${wide ? "max-h-[min(460px,var(--radix-dropdown-menu-content-available-height))] w-[304px]" : "max-h-[320px] w-[240px]"}`} onCloseAutoFocus={onClose}>{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Where it works. Choosing an existing branch turns the menu into the list of them. */
function Modes({ box, spaceId, repositoryId, mode, branch, onMode }: { box: RefObject<HTMLTextAreaElement | null>; spaceId: string; repositoryId: string; mode: OwnSessionMode; branch: string | null; onMode: (mode: OwnSessionMode, branch: string | null) => void }) {
  const [open, setOpen] = useState(false), [branches, setBranches] = useState(false), back = useBackToBox(box);
  const pick = (next: OwnSessionMode, picked: string | null) => { back.chosen(); onMode(next, picked); };
  const change = (next: boolean) => { setOpen(next); if (!next) setBranches(false); };
  const shown = mode === "branch_existing" ? branch ? `接着 ${branch} 改` : "选一条分支" : modeNames[mode];
  return (
    <DropdownMenu open={open} onOpenChange={change}>
      <DropdownMenuTrigger asChild>
        {/* A branch name can be long, and gives way before anything else; the other words only after everything else. */}
        <button type="button" aria-label={`怎么开：${shown}`} className={`flex h-8 min-w-24 max-w-[320px] items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-label hover:bg-selected ${mode === "branch_existing" && branch ? "shrink-[100000000]" : "shrink-[10000]"}`}>
          <span className="truncate">{shown}</span><ChevronDown size={16} aria-hidden="true" className="flex-none" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[296px]" onCloseAutoFocus={back.onCloseAutoFocus}>
        {branches
          ? <Branches spaceId={spaceId} repositoryId={repositoryId} chosen={branch} back={() => setBranches(false)} onPick={name => pick("branch_existing", name)} />
          : <>
            <Choice name={modeNames.branch_new} side="建议" chosen={mode === "branch_new"} onSelect={() => pick("branch_new", null)} />
            <DropdownMenuItem onSelect={event => { event.preventDefault(); setBranches(true); }}>
              <span className="flex w-4 flex-none justify-center">{mode === "branch_existing" && <Check size={16} aria-label="已选" />}</span>
              <span className="min-w-0 flex-1">{modeNames.branch_existing}</span><ChevronRight size={16} aria-hidden="true" />
            </DropdownMenuItem>
            <Choice name={modeNames.look} chosen={mode === "look"} onSelect={() => pick("look", null)} />
            <Choice name={modeNames.talk} chosen={mode === "talk"} onSelect={() => pick("talk", null)} />
          </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Branches({ spaceId, repositoryId, chosen, back, onPick }: { spaceId: string; repositoryId: string; chosen: string | null; back: () => void; onPick: (name: string) => void }) {
  const [q, setQ] = useState(""), [read, setRead] = useState<{ items: OwnSessionBranch[] } | { trouble: string } | null>(null), [tries, setTries] = useState(0);
  const zone = useZone(), rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    void ask("own.branches", { spaceId, repository: repositoryId, q }).then(reply => { if (!gone) setRead(reply.ok ? { items: reply.value } : { trouble: reply.error.message }); });
    return () => { gone = true; };
  }, [spaceId, repositoryId, q, tries]);
  return (
    <>
      <DropdownMenuItem onSelect={event => { event.preventDefault(); back(); }}><ChevronLeft size={16} aria-hidden="true" />{modeNames.branch_existing}</DropdownMenuItem>
      <DropdownMenuSeparator />
      {/* The menu takes letters for jumping between its rows; in this box they are what is searched for. */}
      <input aria-label="找分支" placeholder="找分支" value={q} autoFocus onChange={event => setQ(event.target.value)} onKeyDown={event => {
        if (event.key !== "Escape") event.stopPropagation();
        // The menu moves between its rows only from one of them.
        if (event.key === "ArrowDown") { event.preventDefault(); rows.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus(); }
      }}
        className="mx-1 mb-1 h-8 w-[calc(100%-8px)] rounded-md border border-line-strong bg-transparent px-2 text-small outline-none" />
      <div ref={rows} className="max-h-[260px] overflow-y-auto">
        {read && "items" in read && read.items.map(item => (
          <DropdownMenuItem key={item.name} disabled={!!item.checkedOutAt} onSelect={() => onPick(item.name)}>
            <span className="flex w-4 flex-none justify-center">{item.name === chosen && <Check size={16} aria-label="已选" />}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-label">{item.name}</span>
            <span className="flex-none text-caption text-muted-foreground">{item.checkedOutAt ? "别处在用" : shortDay(item.lastAt, zone)}</span>
          </DropdownMenuItem>
        ))}
        <p role="status" className="px-2.5 py-1 text-label text-text-secondary">
          {!read ? <Reading /> : "trouble" in read ? read.trouble : read.items.length ? "" : q ? "没有这样的分支" : "还没有别的分支"}
        </p>
        {read && "trouble" in read && <DropdownMenuItem onSelect={event => { event.preventDefault(); setRead(null); setTries(value => value + 1); }}>重试</DropdownMenuItem>}
      </div>
    </>
  );
}

/** Everything not ended, the ones put aside among them: this is where they are picked up. */
function GoOn({ onOpen }: { onOpen: (id: string) => void }) {
  const list = useResource("ownSessions"), decisions = useResource("decisions"), zone = useZone(), link = useLink();
  const waiting = sessionsWaitingForYou(decisions.data), offline = link.state === "offline" || link.state === "stopped";
  const items = list.data?.filter(item => item.state !== "ended") ?? [], stateOf = useOwnState(items);
  if (!items.length) return list.error && !list.data ? <p role="status" className="text-label">会话没读到</p> : null;
  return (
    <section aria-label="接着做" className="rounded-lg border border-border">
      <h2 className="flex h-12 items-center border-b border-border px-3.5 font-semibold">接着做</h2>
      {items.map(item => <Line key={item.id} item={item} state={stateOf(item, item.waitingYou || waiting.has(item.sessionId), offline, shortDay(item.lastAt, zone))} onOpen={onOpen} />)}
    </section>
  );
}

function Line({ item, state, onOpen }: { item: OwnSession; state: ReturnType<typeof ownState>; onOpen: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(item.id)} className="flex h-12 w-full items-center gap-3 border-b border-border px-3.5 text-left last:rounded-b-lg last:border-b-0 hover:bg-selected">
      <span aria-hidden="true" className={`size-1.5 flex-none rounded-full ${state.dot}`} />
      {/* A small window takes from the branch first: the name keeps some room, and nothing stands out of the frame. */}
      <span className="min-w-[7em] flex-1 truncate">{item.title}</span>
      <span className="w-[200px] min-w-0 truncate font-mono text-label text-text-secondary">{item.branch}</span>
      <What session={item} className="flex-none" />
      <span className={`w-[64px] flex-none text-right text-label ${state.sideClass ?? "text-text-secondary"}`}>{state.side}</span>
    </button>
  );
}
