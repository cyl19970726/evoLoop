/**
 * The one line at the bottom of a conversation while it is busy, and of a session still being made. Its dot is one element from start to end, so it
 * goes on moving where it was as the words change. `ran`: how long the command has run, from a minute on with the dot yellow; the figure is outside
 * what a reader of screens is told of. `state`: which kind of thing is going on, for what stands at the head of the line; waiting for the person,
 * stopped and done are not said here, the line is not drawn then.
 */
import { figure } from "./Running";

export type Doing = "thinking" | "writing" | "command" | "edit" | "read" | "waiting" | "stopped" | "done";

export function WorkingLine({ state, doing, target = "", ran = null }: { state: Doing; doing: string; target?: string; ran?: { words: string; late: boolean } | null }) {
  return (
    <div data-doing={state} className="flex h-8 w-full items-center gap-2 text-label">
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-text-secondary">
        <span aria-hidden="true" className={`running-mark size-[7px] flex-none rounded-full ${ran?.late ? "bg-warning" : "bg-running"}`} />
        <span className="flex-none">{doing}</span>
        {target && <span className="min-w-0 truncate font-mono text-foreground">{target}</span>}
      </p>
      {ran && <span className={`${figure} text-muted-foreground`}>{ran.words}</span>}
    </div>
  );
}
