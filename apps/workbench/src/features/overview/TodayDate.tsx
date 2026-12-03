// The day as the phone's top bar writes it after 今天 (the drawing MobileE: 今天 11.28 周六): the date in the narrow numerals in blue, then the weekday
// in the caption size. It is the day of the page's own title line (useTodayKey: the reader's calendar day, moved on after midnight). The shell owns the
// bar and places this in it; the type size of the date is the bar's own (20px), so the two read as one line.
import { cn } from "@evoloop/ui";
import { useTodayKey } from "./briefReads";
import { dotDate, weekdayOf } from "./todayPresentation";

export function TodayDate({ className }: { className?: string }) {
  const key = useTodayKey();
  return <span className={cn("inline-flex items-baseline gap-2.5", className)} data-today-date-bar={key}>
    <span className="font-numeric font-medium tabular-nums text-running">{dotDate(key)}</span>
    <span className="text-caption font-normal text-muted-foreground">{weekdayOf(key)}</span>
  </span>;
}
