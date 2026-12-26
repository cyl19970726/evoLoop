/** The small bar that lies over the conversation (by a sentence, or by marked words), and what every "复制" does: what was read goes on the
 * clipboard, formatted and as words, and the button says so for a moment. */
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyTwo } from "./copy";

/** The height `barFrame` draws, for placing it. */
export const barHeight = 26;
export const barButton = "flex h-[22px] flex-none items-center gap-1.5 rounded-md px-2 text-label text-foreground hover:bg-selected";
export const barFrame = "appear z-20 flex h-[26px] items-center gap-0.5 rounded-lg border border-line-strong bg-raised px-0.5 shadow-[var(--shadow-popover)]";

/** What a button says of its last copy, for a moment: null nothing, true the system took it, false it did not. */
export function useCopied(): [boolean | null, (html: string | null, text: string) => void] {
  const [done, setDone] = useState<boolean | null>(null), timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [done, (html, text) => {
    setDone(copyTwo(html, text));
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1400);
  }];
}

export function CopyButton({ read }: { read: () => { html: string | null; text: string } }) {
  const [done, copy] = useCopied();
  const press = () => { const { html, text } = read(); copy(html, text); };
  return (
    <button type="button" onMouseDown={event => event.preventDefault()} onClick={press} className={barButton}>
      {done ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      <span aria-live="polite">{done === null ? "复制" : done ? "复制好了" : "没复制成"}</span>
    </button>
  );
}
