/** A reason that is not written out: shown where the pointer rests or the keyboard stands on the thing it is about, or where that is pressed, and
 * read there. */
import { useRef, useState, type ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@evoloop/ui";

/** For a button that cannot be pressed now and says why: `aria-disabled`, not `disabled`, so that the keyboard reaches it. */
export const dimmed = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** `open` and `onOpenChange`: where the page shows it unasked, as for something just refused under the cursor. */
export function Why({ words, open, onOpenChange, children }: { words: string | null; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactElement }) {
  const [shown, setShown] = useState(false);
  // A press puts a tooltip away, and it stays away until the pointer has left. A reason is not put away by it: the press asks for it, and on a
  // button that does nothing now it is all the press gets. Not where the page itself says when it shows.
  const held = !!words && open === undefined, pressing = useRef(false), release = () => { pressing.current = false; };
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open ?? shown} onOpenChange={next => { if (!next && pressing.current) return; setShown(next); onOpenChange?.(next); }}>
        <TooltipTrigger asChild aria-description={words ?? undefined}
          onPointerDown={event => { pressing.current = held && event.button === 0; }} onPointerUp={release} onPointerCancel={release} onPointerLeave={release}
          // Kept from the tooltip's own close; a press by a key comes here too.
          onClick={event => { if (held) { event.preventDefault(); setShown(true); } }}>
          {children}
        </TooltipTrigger>
        {words && <TooltipContent className="max-w-80 text-pretty break-keep [overflow-wrap:anywhere]">{words}</TooltipContent>}
      </Tooltip>
    </TooltipProvider>
  );
}
