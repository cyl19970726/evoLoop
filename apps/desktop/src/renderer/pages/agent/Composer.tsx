/** Where the person speaks. Enter sends, Shift+Enter breaks the line, an Enter that picks a word in the input method does neither. */
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ArrowUp, Check, ChevronDown, X } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { readPointed, shownName, writePointed, type Pointed } from "../../../shared/pointed";
import { pointedIcons } from "./Said";
import { ask, chatDraftKey, useDraft, useLink, useSpace } from "../../data/hooks";
import { ReleaseAboveBox, type Hold } from "./Release";
import { useTyping } from "./typing";
import { useBackToBox } from "./backToBox";
import type { Stop } from "./useStop";

const modes = { interject: { name: "马上告诉它" }, queue: { name: "排在后面" } } as const;
export type Mode = keyof typeof modes;

/** The most one message takes (shared/bridge.ts). */
const most = 16_000;
export interface ComposerExtras {
  /** Said in the empty box instead of naming who is written to. */
  placeholder?: string;
  /** The model that answers, named beside the send button. */
  model?: string;
  /** What words do while it is busy, until the person picks the other. */
  whenBusy?: Mode;
  /** A place pointed at goes with the next words, and is shown above them until then; not while the small box by it can be seen, which takes what
   * is said about it. `leave`: the person pressed into this box. */
  attach?: { pointed: Pointed | null; point(next: Pointed | null): void; small: boolean; leave(): void };
}

export function Composer({ target, name, busy, hold, onSent, stop, placeholder, model, attach, whenBusy = "interject" }: { target: ChatTarget; name: string; busy: boolean; hold: Hold | null; onSent: () => void; /** While it is busy and this person may stop it. */ stop?: Stop } & ComposerExtras) {
  const { id: spaceId } = useSpace(), link = useLink(), [text, setText] = useDraft(chatDraftKey(target));
  const [mode, setMode] = useState<Mode>(whenBusy), [trouble, setTrouble] = useState<string | null>(null);
  const sending = useRef(false), box = useRef<HTMLTextAreaElement>(null);
  const offline = link.state === "offline" || link.state === "stopped";
  // Enter with no connection: why nothing happened is said by the box, until it is back.
  const [unsent, setUnsent] = useState(false);
  if (unsent && !offline) setUnsent(false);
  const held = !!hold && hold.state !== "released";
  useTyping(box);
  const back = useBackToBox(box);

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

  const carried = attach && !attach.small ? attach.pointed : null;

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim(), pointed = carried;
    if (!words || sending.current) return;
    const content = pointed ? writePointed(pointed, words) : words;
    if (content.length > most) { setTrouble("太长了，连选中的一起超过了一句话能带的。删短一点，或拿掉选中的。"); return; }
    if (offline) { setUnsent(true); return; }
    sending.current = true;
    const reply = await ask("chat.send", { spaceId, target, content, whenBusy: held ? "queue" : busy ? mode : "interject", fromBox: true });
    sending.current = false;
    setTrouble(reply.ok ? null : reply.error.message);
    if (reply.ok) { setText(""); if (pointed) attach!.point(null); onSent(); }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // 229 is the key the input method takes while a word is being chosen.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  };

  return (
    <form onSubmit={event => void send(event)} className="mx-auto w-full max-w-[1192px] flex-none px-7 pb-5 pt-1">
      {unsent && <p role="alert" className="pb-1.5 text-label text-warning">离线，这句还没发，留在框里。接上以后再按回车。</p>}
      {trouble && <p role="alert" className="pb-1.5 text-label text-warning">{trouble}</p>}
      {stop?.trouble && <p role="alert" className="pb-1.5 text-label text-warning">{stop.trouble}</p>}
      {hold && <ReleaseAboveBox hold={hold} name={name} />}
      <div className="flex flex-col gap-2.5 rounded-[10px] border border-line-strong bg-raised p-2.5 transition-colors duration-150 focus-within:border-figure-rest">
        {carried && <PointedChip pointed={carried} remove={() => { attach!.point(null); box.current?.focus(); }} />}
        <textarea ref={box} data-composer="" aria-label={`给${name}发消息`} rows={1} value={text} placeholder={placeholder ?? `给${name}发消息`} onChange={event => { typed.current = event.target.value; setText(event.target.value); }} onKeyDown={onKeyDown} onPointerDown={attach?.leave}
          className="min-h-[26px] w-full resize-none overflow-y-auto bg-transparent px-1 py-0.5 leading-6 outline-none" />
        <div className="flex items-center justify-end gap-2">
          {/* Only while it is working is there a choice to make. */}
          {busy && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`忙的时候：${modes[mode].name}`} className="flex h-[30px] items-center gap-1.5 rounded-md px-2 text-label text-text-secondary hover:bg-selected">
                {modes[mode].name}<ChevronDown size={12} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-[200px]" onCloseAutoFocus={back.onCloseAutoFocus}>
              {(Object.keys(modes) as Mode[]).map(key => (
                <DropdownMenuItem key={key} onSelect={() => { back.chosen(); setMode(key); }}>
                  <span className="min-w-0 flex-1">{modes[key].name}</span>
                  {mode === key && <Check size={13} aria-label="已选" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>}
          {stop?.phase === "slow" && <span role="status" className="text-label text-warning">还没停下来</span>}
          {model && <span className="min-w-0 truncate px-2 text-label text-text-secondary">{model}</span>}
          {stop && <button type="button" onClick={stop.press} disabled={stop.phase === "stopping"}
            className="flex h-[30px] flex-none items-center gap-2 rounded-md bg-destructive px-3 text-label font-semibold text-background transition-opacity duration-150 hover:opacity-90 disabled:cursor-default disabled:opacity-60">
            <i aria-hidden="true" className="size-[9px] rounded-[2px] bg-current" />{stop.phase === "stopping" ? "正在停" : "停下"}
          </button>}
          <button type="submit" aria-label="发送" disabled={!text.trim() || offline} title={offline ? "离线，草稿会留着" : "发送"}
            className="flex size-[30px] flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40">
            <ArrowUp size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
}

function PointedChip({ pointed, remove }: { pointed: Pointed; remove: () => void }) {
  const Icon = pointedIcons[pointed.kind];
  return (
    <div role="group" aria-label="带着选中的一处" className="flex h-8 items-center gap-2 rounded-md border border-line-strong pl-2.5 pr-1 text-label">
      <Icon size={14} aria-hidden="true" className="flex-none text-brand" />
      <span className="min-w-0 flex-1 truncate">{shownName(pointed)}</span>
      <button type="button" aria-label="移除" onClick={remove} className="flex size-6 flex-none items-center justify-center rounded-md text-text-secondary hover:bg-selected"><X size={13} aria-hidden="true" /></button>
    </div>
  );
}
