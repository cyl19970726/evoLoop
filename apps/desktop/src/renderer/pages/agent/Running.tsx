/**
 * How long a command has been running. It moves once a second and draws only its own few words, not the list; it stands still with no connection,
 * while a stop holds the agent, and while the window is not in front. A command whose start is not known gets none of this.
 */
import { useEffect, useState } from "react";
import { Terminal } from "lucide-react";
import { useChatActions } from "./context";
import { elapsed, stepKind, stepTarget, type Step } from "./rows";

export const timed = (step: Step): step is Step & { occurredAt: string } => step.kind === "tool" && stepKind(step) === "command" && step.state === "running" && !!step.occurredAt;

const inFront = () => document.hasFocus() && !document.documentElement.hasAttribute("data-away");

function useElapsed(since: string): { words: string; late: boolean } {
  const { offline, held } = useChatActions();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (offline || held) return;
    let timer: number;
    // Just after each whole second of its run, so that none is skipped or shown twice.
    const next = () => { timer = window.setTimeout(() => { if (inFront()) setNow(Date.now()); next(); }, 1000 - (Math.max(0, Date.now() - Date.parse(since)) % 1000) + 20); };
    setNow(Date.now());
    next();
    return () => clearTimeout(timer);
  }, [since, offline, held]);
  return elapsed(since, now);
}

// Digits of one width, and room for the longest usual figure, so that nothing beside it moves as it counts.
const figure = "min-w-[5.5em] flex-none text-right text-caption tabular-nums";

export function Elapsed({ since }: { since: string }) {
  const { words, late } = useElapsed(since);
  return <span className={`${figure} ${late ? "text-warning" : "text-muted-foreground"}`}>{words}</span>;
}

/** The line under a fold that is at a command: what runs, and for how long. The figure is outside what a reader of screens is told of. */
export function RunningCommand({ step }: { step: Step & { occurredAt: string } }) {
  const { words, late } = useElapsed(step.occurredAt);
  return (
    <div className="flex w-full items-center gap-2 text-label">
      <p role="status" className="flex min-w-0 flex-1 items-center gap-2">
        <Terminal size={13} aria-hidden="true" className={`flex-none ${late ? "text-warning" : "text-running"}`} />
        <span className="sr-only">正在运行</span>
        <span className="min-w-0 truncate font-mono text-foreground">{stepTarget(step)}</span>
      </p>
      <span className={`${figure} ${late ? "text-warning" : "text-muted-foreground"}`}>{words}</span>
    </div>
  );
}
