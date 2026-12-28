/**
 * The one line at the bottom of a conversation while it is busy, and of a session still being made. Its dot is one element from start to end, so it
 * goes on moving where it was as the words change. `ran`: how long the command has run, from a minute on with the dot yellow; the figure is outside
 * what a reader of screens is told of.
 */
import { figure } from "./Running";

export function WorkingLine({ doing, target = "", ran = null }: { doing: string; target?: string; ran?: { words: string; late: boolean } | null }) {
  return (
    <div className="flex h-8 w-full items-center gap-2 text-label">
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-text-secondary">
        <span aria-hidden="true" className={`running-mark size-[7px] flex-none rounded-full ${ran?.late ? "bg-warning" : "bg-running"}`} />
        <span className="flex-none">{doing}</span>
        {target && <span className="min-w-0 truncate font-mono text-foreground">{target}</span>}
      </p>
      {ran && <span className={`${figure} text-muted-foreground`}>{ran.words}</span>}
    </div>
  );
}
