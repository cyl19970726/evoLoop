/**
 * The one line at the bottom of a conversation, and of a session still being made: 环环 and what it is at. Of one height and one element from start
 * to end, so nothing above moves as the words and the drawing change. `ran`: how long the command has run, which a reader of screens is not told of.
 */
import { Buddy, type Mood } from "./Buddy";
import { figure } from "./Running";

export function WorkingLine({ mood, doing, target = "", ran = null, still = false }: { mood: Exclude<Mood, "stop">; doing: string; target?: string; ran?: string | null; still?: boolean }) {
  return (
    <div className="flex h-8 w-full items-center gap-2.5 text-label">
      <Buddy mood={mood} still={still} />
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-text-secondary">
        <span className="flex-none">{doing}</span>
        {target && <span className="min-w-0 truncate font-mono text-foreground">{target}</span>}
      </p>
      {ran !== null && <span className={`${figure} text-muted-foreground`}>{ran}</span>}
    </div>
  );
}
