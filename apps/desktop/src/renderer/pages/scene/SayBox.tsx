/** The small box by what was picked: one sentence about it. Enter sends; 取消 or Esc drops the pick and the words; words that did not get through stay. */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from "react";
import { Button } from "@evoloop/ui";
import type { SceneProps } from "../session/slot";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import { useIO } from "./io";

/** A tab says that a small box stands on it: while one does, the chat's box carries nothing of the pick. Said by the tab and not by the box, which a
 * long list takes out of the page when it is scrolled out of sight. */
export function useBoxed({ boxed }: SceneProps, stands: boolean): void {
  useLayoutEffect(() => { if (!stands) return; boxed(true); return () => boxed(false); }, [stands, boxed]);
}

/** `focus`: the pick was a press made to say something about it. Words marked by the mouse may be there to be copied, so they keep the cursor.
 * `takeBack` is the box's own 取消, for an Esc heard outside it. */
export function SayBox({ props, focus, inline = false, style, takeBack }: { props: SceneProps; focus: boolean; inline?: boolean; style?: CSSProperties; takeBack?: Ref<() => void> }) {
  const [words, setWords] = useIO().useKept(`scene-say:${props.sessionId}`);
  const { wrote } = props, written = !!words.trim();
  useLayoutEffect(() => wrote(written), [wrote, written]);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // Without scrolling to it: what the person was looking at stays put.
  useEffect(() => { if (focus) box.current?.focus({ preventScroll: true }); }, [props.pointed]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    const said = words.trim();
    if (!said || busy || props.sayBlocked) return;
    setBusy(true);
    const failure = await props.say(said);
    setBusy(false);
    setTrouble(failure);
    if (failure === null) setWords("");
  };
  // Taken back, what was written goes too; picking something else keeps it. What is on its way is not taken back: it comes back if it fails.
  const cancel = () => { if (!busy) setWords(""); props.point(null); };
  useImperativeHandle(takeBack, () => cancel);
  const onKeyDown = (event: KeyboardEvent) => {
    // 229 is the key the input method takes while a word is being chosen.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); cancel(); }
    else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); }
  };
  const field = <textarea ref={box} rows={inline ? 1 : 2} value={words} onChange={event => setWords(event.target.value)} onKeyDown={onKeyDown}
    aria-label="对选中的说一句" placeholder="对这一处说一句" className={`${inline ? "min-w-0 flex-1" : "block w-full"} resize-none bg-transparent leading-6 outline-none`} />;
  const buttons = <>
    {/* Why nothing can be sent is on the button, which the keyboard still reaches. */}
    <Why words={props.sayBlocked}>
      <Button variant="primary" size="compact" onClick={() => void send()} disabled={!props.sayBlocked && (!words.trim() || busy)} aria-disabled={!!props.sayBlocked || undefined} className={dimmed}>发送</Button>
    </Why>
    <Button variant="ghost" size="compact" onClick={cancel}>取消</Button>
  </>;
  return (
    <div role="group" aria-label="对选中的说一句" data-takes-keys="" data-say-box="" style={style}
      // A press in the box is not a pick of lines under it. The release is let through: the button's tooltip waits for it at the document (kept from
      // it, a button once pressed never says its reason to the keyboard again), and so does a drag of lines that ends over the box.
      onPointerDown={event => event.stopPropagation()}
      className={`box-border rounded-lg border border-line-strong bg-popover font-sans text-small ${inline ? "mx-4 my-1.5" : "w-[292px] p-3 shadow-lg"}`}>
      {inline ? <div className="flex h-12 items-center gap-2 pl-3 pr-2">{field}{trouble && <NotDone title={trouble} className="max-w-[40%] text-label">{trouble}</NotDone>}{buttons}</div>
        : <>{field}{trouble && <NotDone className="pb-1.5 text-label">{trouble}</NotDone>}<div className="flex items-center gap-2 pt-1.5">{buttons}</div></>}
    </div>
  );
}
