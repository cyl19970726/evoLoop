/** Where the person speaks. Enter sends, Shift+Enter breaks the line, an Enter that picks a word in the input method does neither. */
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ArrowUp, Check, ChevronDown } from "lucide-react";
import type { ChatTarget } from "../../../shared/bridge";
import { ask, chatDraftKey, useDraft, useLink, useSpace } from "../../data/hooks";
import { ReleaseAboveBox, type Hold } from "./Release";
import { useTyping } from "./typing";

const modes = { interject: { name: "马上告诉它" }, queue: { name: "排在后面" } } as const;
export type Mode = keyof typeof modes;

export function Composer({ target, name, busy, hold, onSent }: { target: ChatTarget; name: string; busy: boolean; hold: Hold | null; onSent: () => void }) {
  const { id: spaceId } = useSpace(), link = useLink(), [text, setText] = useDraft(chatDraftKey(target));
  const [mode, setMode] = useState<Mode>("interject"), [trouble, setTrouble] = useState<string | null>(null);
  const sending = useRef(false), box = useRef<HTMLTextAreaElement>(null);
  const offline = link.state === "offline" || link.state === "stopped";
  // Enter with no connection: why nothing happened is said by the box, until it is back.
  const [unsent, setUnsent] = useState(false);
  if (unsent && !offline) setUnsent(false);
  const held = !!hold && hold.state !== "released";
  useTyping(box);

  // As tall as its words, up to eight lines.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 24 * 8)}px`;
  }, [text]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const content = text.trim();
    if (!content || sending.current) return;
    if (offline) { setUnsent(true); return; }
    sending.current = true;
    const reply = await ask("chat.send", { spaceId, target, content, whenBusy: held ? "queue" : busy ? mode : "interject", fromBox: true });
    sending.current = false;
    setTrouble(reply.ok ? null : reply.error.message);
    if (reply.ok) { setText(""); onSent(); }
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
      {hold && <ReleaseAboveBox hold={hold} name={name} />}
      <div className="flex flex-col gap-2.5 rounded-[10px] border border-line-strong bg-raised p-2.5 transition-colors duration-150 focus-within:border-figure-rest">
        <textarea ref={box} data-composer="" aria-label={`给${name}发消息`} rows={1} value={text} placeholder={`给${name}发消息`} onChange={event => setText(event.target.value)} onKeyDown={onKeyDown}
          className="min-h-[26px] w-full resize-none overflow-y-auto bg-transparent px-1 py-0.5 leading-6 outline-none" />
        <div className="flex items-center justify-end gap-2">
          {/* Only while it is working is there a choice to make. */}
          {busy && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`忙的时候：${modes[mode].name}`} className="flex h-[30px] items-center gap-1.5 rounded-md px-2 text-label text-text-secondary hover:bg-selected">
                {modes[mode].name}<ChevronDown size={12} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-[200px]">
              {(Object.keys(modes) as Mode[]).map(key => (
                <DropdownMenuItem key={key} onSelect={() => setMode(key)}>
                  <span className="min-w-0 flex-1">{modes[key].name}</span>
                  {mode === key && <Check size={13} aria-label="已选" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>}
          <button type="submit" aria-label="发送" disabled={!text.trim() || offline} title={offline ? "离线，草稿会留着" : "发送"}
            className="flex size-[30px] flex-none items-center justify-center rounded-md bg-brand text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:cursor-default disabled:opacity-40">
            <ArrowUp size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
}
