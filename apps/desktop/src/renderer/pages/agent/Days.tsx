/** The line between two days of a conversation. It turns 今天 into 昨天 at the project's midnight while it stands on screen. */
import { useEffect, useState } from "react";
import { useZone } from "../../data/hooks";
import { dayLabel, everyMinute } from "../../../shared/day";

export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => everyMinute(setNow), []);
  return now;
}

export function DayLine({ at }: { at: string }) {
  const zone = useZone(), words = dayLabel(at, zone, useMinute());
  return (
    <div role="separator" aria-label={words} className="flex items-center gap-3 py-3 text-label font-semibold text-text-secondary">
      <span className="h-px flex-1 bg-border" />
      <time dateTime={at}>{words}</time>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
