// A short time in the flow ("01:02") whose full moment shows on hover or keyboard focus, as a hint that fades in over the time; the
// accessible name carries the full moment, so a screen reader hears it without the hint.
import { cn } from "@evoloop/ui";
import { fullTime, shortTime } from "../shanghaiTime";

export function ShortTime({ at, prefix = "", className }: { at: string | null | undefined; prefix?: string; className?: string }) {
  const short = shortTime(at), full = fullTime(at);
  if (!short || !full) return null;
  return <time dateTime={at!} tabIndex={0} aria-label={`${prefix}${full}`} data-short-time=""
    className={cn("group/time relative inline-block cursor-default rounded-sm tabular-nums outline-none focus-visible:shadow-[var(--focus-ring)]", className)}>
    {prefix}{short}
    <span aria-hidden="true" className="time-hint pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-raised px-2 py-1 text-caption text-foreground opacity-0 shadow-md group-hover/time:opacity-100 group-focus-visible/time:opacity-100">{full}</span>
  </time>;
}
