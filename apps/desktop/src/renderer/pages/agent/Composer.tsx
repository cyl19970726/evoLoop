/**
 * Where the person speaks. Enter sends, Shift+Enter breaks the line, an Enter that picks a word in the input method does neither. The box says who
 * answers, and while it is busy which of two ways the words go: Enter takes the lit one, ⌘Enter the other, this once.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Image as PictureIcon, Paperclip, X } from "lucide-react";
import type { ChatTarget, OutgoingMessage } from "../../../shared/bridge";
import { mostAtOnce, pasteAttaches, turnedBack } from "../../../shared/attach";
import { readPointed, shownName, writePointed, type Pointed } from "../../../shared/pointed";
import { pointedIcons } from "./Said";
import { standIn } from "../../../shared/subscriptions";
import { ask, chatDraftKey, editMessage, useDraft, useLink, useListIf, useResource, useResourceIf, useSpace } from "../../data/hooks";
import { draftText, writeDraft } from "../../data/draft";
import { takesNone, useHanging } from "../../data/tray";
import { takingBack } from "../task/send";
import { Tray } from "./Tray";
import type { Hold } from "./Release";
import type { Line } from "./line";
import { useTyping } from "./typing";
import type { Stop } from "./useStop";
import { Answering } from "./Answering";
import { tilt } from "./tilt";
import { HowToSend, useWay } from "./HowToSend";
import { sentFromBox } from "./sentWords";
import { offered, whenBusy, type Busy } from "./ways";
import { modelName, type Engine } from "./who";

/** The most one message takes (shared/bridge.ts). */
const most = 16_000;
/** Turned back with what they carried, and already put back into their box. */
const putBack = new Set<string>();
/** Of a box that talks to a seat: what its words can carry. */
export interface Carry {
  /** The Session they go to now, and whether its engine looks at pictures. Neither known while the chat is being read. */
  sessionId: string | null;
  takesImages: boolean | null | undefined;
  /** Words on their way: one turned back with what it carried goes back into the box. */
  outgoing: readonly OutgoingMessage[];
  /** Files are held over the chat. */
  dragging: boolean;
}
export interface ComposerExtras {
  /** Why nothing can be sent yet, where words can be written all the same. */
  notYet?: string | undefined;
  /** Said in the empty box instead of naming who is written to. */
  placeholder?: string;
  /** Whose engine answers. Absent: the service does not say, and nothing is written. */
  engine?: Engine;
  /** The model's name where the page has it: a session of one's own. Without it, the name of the model the recovery reading gives. */
  model?: string;
  /** Who answers, where it can be changed from the box: given what would be said otherwise, and who stands in for now. */
  who?: (plain: ReactNode, instead: string | null) => ReactNode;
  /** A place pointed at goes with the next words, and is shown above them until then; not while the small box by it can be seen, which takes what
   * is said about it. `leave`: the person pressed into this box. */
  attach?: { pointed: Pointed | null; point(next: Pointed | null): void; small: boolean; leave(): void };
}

export function Composer({ target, name, busy, hold, onSent, stop, stopSaid = "正在停", stopping = false, sessionId, placeholder, engine, model, who, attach, carry, onSaid, notYet }: { target: ChatTarget; name: string; busy: boolean; hold: Hold | null; onSent: () => void; /** While it is busy and this person may stop it. */ stop?: Stop; /** What the button is called while the stop is being done. */ stopSaid?: string | undefined;
  /** What did not go through, for the strip on the box to say: nothing is written over the box. */ onSaid: (said: Line | null) => void;
  /** A stop was pressed, here or elsewhere, and the Turn has not ended. */ stopping?: boolean; /** The Session the chat reaches now. */ sessionId: string | null; carry?: Carry | undefined } & ComposerExtras) {
  const { id: spaceId } = useSpace(), link = useLink(), [text, setText] = useDraft(chatDraftKey(target));
  // `cut`: turned back for want of a connection. It is said until there is one; what was turned back for another reason stays.
  const [trouble, setTrouble] = useState<{ words: string; cut: boolean } | null>(null);
  const sending = useRef(false), box = useRef<HTMLTextAreaElement>(null);
  const offline = link.state === "offline" || link.state === "stopped";
  // Enter with no connection: why nothing happened is said by the box, until it is back.
  const [unsent, setUnsent] = useState(false);
  if (unsent && !offline) setUnsent(false);
  const held = !!hold && hold.holds && hold.state !== "released";
  useTyping(box);

  // ---- What goes with the words ------------------------------------------------------------------------------------------------------------
  const seatId = carry && "seatId" in target ? target.seatId : null;
  // While the session is being made nothing can go up, and what was taken back with its first words hangs here all the same.
  const boxSeat = seatId ?? (notYet && "seatId" in target ? target.seatId : null);
  const [hung, hanging] = useHanging(spaceId, chatDraftKey(target), boxSeat);
  const chooser = useRef<HTMLInputElement>(null);
  const takeOff = useCallback((id: string) => hanging.remove(id), [hanging]);
  const onBox = hung.tiles.filter(tile => !tile.bad?.passing);
  // One that cannot go holds the words until it is taken off.
  const stuck = onBox.some(tile => !!tile.bad);
  const closed = offline ? "offline" as const : null;
  const offer = (files: FileList | File[], pasted: boolean) => void hanging.offer([...files].map(file => ({ file, folder: false })), { closed, takesImages: carry?.takesImages }, pasted);
  const outgoing = carry?.outgoing;
  useEffect(() => {
    if (!seatId) return;
    for (const { other, state: at, operationId, error, attachments } of outgoing ?? []) {
      if (other || at !== "refused" || !error || !attachments?.length || putBack.has(operationId) || !turnedBack(error, attachments)) continue;
      putBack.add(operationId);
      void takingBack(spaceId, operationId, () => editMessage(spaceId, target, operationId, error));
    }
  }, [outgoing, seatId, spaceId]);

  // ---- Who answers, and where words go while it is busy ----------------------------------------------------------------------------------
  const recovery = useResourceIf("recovery", sessionId).data, models = useListIf("ownOptions", !model).data?.models;
  // A service that does not say how hard it thinks has nothing written for it.
  const effort = recovery?.profile ? recovery.profile.effort : undefined;
  // Whether another company answers in the place of the one this Session asks. Read again every few minutes while a box is on screen.
  const plans = useResource("subscriptions").data;
  const byNow = standIn(plans, sessionId, Date.now());
  const answering = <Answering engine={engine} model={model ?? modelName(recovery?.profile?.model, engine, models)} effort={effort} instead={byNow} />;
  // Asked only while it is busy.
  const can = useResourceIf("interjectable", busy && !held ? sessionId : null).data?.can;
  const state: Busy = { busy, held, stopping, can: can ?? null };
  const [chosen, choose] = useWay(), ways = offered(state);

  // Words taken back from a message that pointed somewhere come whole: the place goes above the box again. What is typed stays as typed.
  // While the box already points somewhere, both are kept: the words taken back keep their own lines, as text.
  const typed = useRef<string | null>(null), point = attach?.point, pointing = !!attach?.pointed;
  useEffect(() => {
    if (!point || pointing || text === typed.current) return;
    const back = readPointed(text);
    if (back) { point(back.pointed); setText(back.words); }
  }, [text, point, pointing, setText]);

  // As tall as its words, up to eight lines.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 24 * 8)}px`;
  }, [text]);

  const wrong = hung.over ? `${mostAtOnce}，拿掉几个` : trouble?.words ?? hung.trouble;
  // As it connects, and not while it is connected: what comes back then is there to be read. The words stay in the box, for the person to send.
  const online = link.state === "online";
  useEffect(() => {
    if (!online) return;
    setTrouble(said => said?.cut ? null : said);
    if (hanging.shown().cut) hanging.say(null);
  }, [online, hanging]);
  const bad = unsent ? "离线，这句还没发，留在框里。接上以后再按回车。" : wrong || stop?.trouble || null;
  const slow = stop?.phase === "slow" ? busy ? "还没停下来" : "帮手还没停下来" : null;
  useEffect(() => { onSaid(bad ? { words: bad, tone: "bad" } : slow ? { words: slow, tone: "quiet" } : null); }, [bad, slow, onSaid]);
  useEffect(() => () => onSaid(null), [onSaid]);
  // While there is a choice of how to send, it stands where who answers does, and the box keeps its height.
  const choosing = ways.length > 0 && !!text.trim();
  const carried = attach && !attach.small ? attach.pointed : null;
  // Kept with the box, which outlives this: words that wait for an upload take the place shown above it when they go.
  useEffect(() => { if (attach) hanging.above = { pointed: carried, point: attach.point }; });

  const send = async (other: boolean) => {
    // Pressed again while it waits for what is going up: it is not sent after all.
    if (hung.armed) { hanging.disarm(); return; }
    const way = whenBusy(state, chosen, other), now = attach ? { pointed: carried, point: attach.point } : null;
    /** `later`: it waited for an upload, and the person may have looked elsewhere meanwhile: what went wrong is kept with the box. */
    const say = async (words: string, later = false) => {
      const complain = (why: string | null, cut = false) => { setTrouble(why === null ? null : { words: why, cut }); hanging.say(later ? why : null, cut); };
      const place = later ? hanging.above : now, pointed = place?.pointed ?? null;
      // Looked at again as they really go: what was turned back while these waited may hang here marked, or make one too many.
      if (!words || sending.current || seatId && (hanging.held() || !hanging.fits())) return;
      const content = pointed ? writePointed(pointed, words) : words;
      if (content.length > most) { complain("太长了，连选中的一起超过了一句话能带的。删短一点，或拿掉选中的。"); return; }
      const attachments = seatId ? hanging.carried() : [];
      sending.current = true;
      const operationId = crypto.randomUUID();
      sentFromBox(operationId, content);
      const reply = await ask("chat.send", { spaceId, target, content, whenBusy: way, ...attachments.length ? { attachments } : {}, fromBox: true, operationId });
      sending.current = false;
      complain(reply.ok ? null : reply.error.message, !reply.ok && reply.error.code === "OFFLINE");
      if (!reply.ok) return;
      // Into whichever box shows this draft now.
      writeDraft(spaceId, chatDraftKey(target), "");
      if (attachments.length) hanging.take(new Set(attachments.map(item => item.mediaId)));
      if (pointed) place!.point(null);
      onSent();
    };
    if (!text.trim() || sending.current || stuck || notYet) return;
    if (offline) { setUnsent(true); return; }
    if (seatId && !hanging.fits()) return;
    if (seatId && (!hanging.ready(carry!.sessionId) || hanging.waiting())) {
      // What is in the box when the last one is up is what goes. Marked and nothing to wait for: it all stays.
      hanging.above = now;
      if (hanging.waiting()) hanging.arm(() => void draftText(spaceId, chatDraftKey(target)).then(text => say(text.trim(), true)));
      return;
    }
    await say(text.trim());
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // 229 is the key the input method takes while a word is being chosen.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send(event.metaKey);
  };

  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void send(false); }} className="mx-auto w-full max-w-[1192px] flex-none px-7 pb-3.5">
      {/* The lower half of 环环's block: the strip above is the upper (PlanBar.tsx). */}
      <div className="buddy-ground -mx-1.5 rounded-b-lg px-1.5 pb-1.5">
      <div className={`@container flex flex-col gap-2.5 rounded-md border p-2.5 transition-colors duration-150 ${carry?.dragging && !closed && !takesNone(spaceId) ? "border-running bg-running/10" : "buddy-box focus-within:border-figure-rest"}`}>
        {carry?.dragging && !closed && !takesNone(spaceId) && <p className="flex h-14 items-center justify-center gap-2 rounded-lg border border-dashed border-running font-semibold">
          <PictureIcon size={16} aria-hidden="true" className="text-running" />松手就带上</p>}
        {boxSeat && <Tray tiles={hung.tiles} remove={takeOff} />}
        {carried && <PointedChip pointed={carried} remove={() => { attach!.point(null); box.current?.focus(); }} />}
        <textarea ref={box} data-composer="" aria-label={`给${name}发消息`} rows={1} value={text} placeholder={onBox.length ? "说一句要它做什么" : placeholder ?? `给${name}发消息`} onChange={event => { typed.current = event.target.value; setText(event.target.value); tilt(event.target); }} onKeyDown={onKeyDown} onPointerDown={attach?.leave}
          onPaste={event => {
            // Words and a picture of them often come together, and files come with their names: see `pasteAttaches`.
            const files = event.clipboardData.files;
            if (!seatId || !pasteAttaches(event.clipboardData.getData("text/plain"), [...files].map(file => file.name))) return;
            event.preventDefault();
            offer(files, true);
          }}
          className="min-h-6 w-full resize-none overflow-y-auto bg-transparent px-1 py-0.5 leading-6 outline-none" />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {seatId && !takesNone(spaceId) && <>
            <input ref={chooser} type="file" multiple hidden aria-label="选图或文件" onChange={event => { offer([...event.target.files ?? []], false); event.target.value = ""; }} />
            <button type="button" aria-label="带图或文件" title={offline ? "现在离线" : "带图或文件"} disabled={offline} onClick={() => chooser.current?.click()}
              className="mr-auto flex size-8 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected hover:text-foreground disabled:cursor-default disabled:opacity-40">
              <Paperclip size={16} aria-hidden="true" />
            </button>
          </>}
          {!choosing && (who ? who(answering, byNow) : answering)}
          <div className="flex flex-none items-center gap-2">
            {/* Only while it is working, and with something written, is there a choice to make; not while a stop holds it: then everything waits. */}
            {choosing && <HowToSend ways={ways} coming={!!sessionId && can === undefined && !stopping} chosen={chosen} choose={choose} />}
            {/* Grey-edged until it is pressed (canvas board 141); being stopped, a red-edged square. The strip over the box says so: a word here
                would push the buttons onto a second line, and the box up, where it is narrow (board 145). */}
            {stop && <button type="button" onClick={stop.press} disabled={stop.phase === "stopping"} {...stop.phase === "stopping" ? { "aria-label": stopSaid } : { "aria-label": "停下", title: "停下" }}
              className={`flex size-8 flex-none items-center justify-center rounded-md border transition-colors duration-150 disabled:cursor-default ${stop.phase === "stopping" ? "border-destructive text-destructive" : "border-line-strong hover:bg-selected active:border-destructive active:bg-destructive active:text-background"}`}>
              <i aria-hidden="true" className="size-[9px] rounded-[2px] bg-current" />
            </button>}
            {hung.armed
              ? <button type="submit" title="再按一次就不发了" className="flex h-8 flex-none items-center rounded-md bg-brand px-3 text-label font-semibold text-on-brand hover:bg-brand-hover">传完就发</button>
              : <button type="submit" data-send="" aria-label="发送" disabled={!text.trim() || offline || stuck || !!notYet} title={offline ? "离线，草稿会留着" : notYet ?? "发送"}
                className="flex size-8 flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40">
                <ArrowUp size={16} aria-hidden="true" />
              </button>}
          </div>
        </div>
      </div>
      </div>
    </form>
  );
}

function PointedChip({ pointed, remove }: { pointed: Pointed; remove: () => void }) {
  const Icon = pointedIcons[pointed.kind];
  return (
    <div role="group" aria-label="带着选中的一处" className="flex h-8 items-center gap-2 rounded-md border border-line-strong pl-2.5 pr-1 text-label">
      <Icon size={16} aria-hidden="true" className="flex-none text-brand" />
      <span className="min-w-0 flex-1 truncate">{shownName(pointed)}</span>
      <button type="button" aria-label="移除" onClick={remove} className="flex size-6 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected"><X size={16} aria-hidden="true" /></button>
    </div>
  );
}
