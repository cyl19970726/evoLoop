/**
 * The one line at the bottom of a conversation, and of a session still being made: 环环 and what it is at. Of one height and one element from start
 * to end, so nothing above moves as the words and the drawing change. `state`: which kind of thing is going on; a stop is said on its card, not
 * here. `ran`: how long the command has run, which a reader of screens is not told of. `still`: done since before anybody looked.
 */
import { Buddy, type Mood } from "./Buddy";
import { figure } from "./Running";

export type Doing = "thinking" | "writing" | "command" | "edit" | "read" | "waiting" | "done";
const moods: Record<Doing, Mood> = { thinking: "think", writing: "think", command: "work", edit: "work", read: "work", waiting: "wait", done: "rest" };

export function WorkingLine({ state, doing, target = "", ran = null, still = false }: { state: Doing; doing: string; target?: string; ran?: string | null; still?: boolean }) {
  return (
    <div data-doing={state} className="flex h-8 w-full items-center gap-2.5 text-label">
      <Buddy mood={moods[state]} still={still} />
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-text-secondary">
        <span className="flex-none">{doing}</span>
        {target && <span className="min-w-0 truncate font-mono text-foreground">{target}</span>}
      </p>
      {ran !== null && <span className={`${figure} text-muted-foreground`}>{ran}</span>}
    </div>
  );
}
