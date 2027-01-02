/**
 * How long a command has been running. It moves once a second and draws only its own few words, not the list; it stands still with no connection,
 * while a stop holds the agent, and while the window is hidden or minimised. Behind another window it goes on: it may be looked at from there. A command
 * whose start is not known gets none of this.
 */
import { useContext, useEffect, useState } from "react";
import { onScreen } from "../../shell/useInFront";
import { ChatContext } from "./context";
import { elapsed, stepKind, type Step } from "./rows";

export const timed = (step: Step): step is Step & { occurredAt: string } => step.kind === "tool" && stepKind(step) === "command" && step.state === "running" && !!step.occurredAt;

/** Null: there is nothing to time, and no words come of it. */
export function useElapsed(since: string | null): string {
  // The strip stands where there is no conversation yet too: a session still being made.
  const chat = useContext(ChatContext), offline = chat?.offline, held = chat?.held;
  const [now, setNow] = useState(() => Date.now()), [counted, setCounted] = useState(since);
  // The line stands before there is anything to time: what it counts first is from now, not from when it came.
  if (counted !== since) { setCounted(since); setNow(Date.now()); }
  useEffect(() => {
    if (!since || offline || held) return;
    let timer: number;
    // Just after each whole second of its run, so that none is skipped or shown twice.
    const next = () => { timer = window.setTimeout(() => { if (onScreen()) setNow(Date.now()); next(); }, 1000 - (Math.max(0, Date.now() - Date.parse(since)) % 1000) + 20); };
    setNow(Date.now());
    next();
    return () => clearTimeout(timer);
  }, [since, offline, held]);
  return since ? elapsed(since, now) : "";
}

// Digits of one width, and room for the longest usual figure, so that nothing beside it moves as it counts.
const figure = "min-w-[5.5em] flex-none text-right text-caption tabular-nums";

export function Elapsed({ since }: { since: string }) {
  return <span className={`${figure} text-muted-foreground`}>{useElapsed(since)}</span>;
}
