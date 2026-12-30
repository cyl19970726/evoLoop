/**
 * 环环 and one line of what is going on, where there is no conversation yet: a session still being made. A conversation has the strip on its box
 * (PlanBar.tsx), which takes the kinds of thing going on, and 环环's drawing of each, from here.
 */
import { Buddy, type Mood } from "./Buddy";
import { figure } from "./Running";

export type Doing = "thinking" | "writing" | "command" | "edit" | "read" | "waiting" | "done";
export const moods: Record<Doing, Mood> = { thinking: "think", writing: "think", command: "work", edit: "work", read: "work", waiting: "wait", done: "rest" };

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
