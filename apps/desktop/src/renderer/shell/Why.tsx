/** A reason that is not written out: shown where the pointer rests or the keyboard stands on the thing it is about, and read there. */
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@evoloop/ui";

/** For a button that cannot be pressed now and says why: `aria-disabled`, not `disabled`, so that the keyboard reaches it. */
export const dimmed = "aria-disabled:cursor-default aria-disabled:opacity-50";

/** `open` and `onOpenChange`: where the page shows it unasked, as for something just refused under the cursor. */
export function Why({ words, open, onOpenChange, children }: { words: string | null; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactElement }) {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip {...open === undefined ? {} : { open, ...onOpenChange ? { onOpenChange } : {} }}>
        <TooltipTrigger asChild aria-description={words ?? undefined}>{children}</TooltipTrigger>
        {words && <TooltipContent className="max-w-80 text-pretty break-keep [overflow-wrap:anywhere]">{words}</TooltipContent>}
      </Tooltip>
    </TooltipProvider>
  );
}
