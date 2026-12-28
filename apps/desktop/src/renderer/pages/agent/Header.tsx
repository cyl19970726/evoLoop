/** The head of the page: the agent's name, one sentence about what it is doing now, and behind it the steps of that stretch of work. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { Check, ChevronDown, CircleHelp, X } from "lucide-react";
import { ask, useLink, useResource, useSpace, useZone } from "../../data/hooks";
import { readTime } from "../../../shared/day";
import { PageHead } from "../../shell/PageHead";
import { useFloating } from "../scene/cover";
import { maybeStuck, sessionStates, triesAt, waitingForYou } from "../../shell/state";
import { useUntil } from "../../shell/useUntil";
import { duration, failed, stepKind, stepTarget, stepVerbs, stoppedWords, type Step } from "./rows";

/** Redraws every so often, for "so long by now". */
function useNow(every: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), every); return () => clearInterval(timer); }, [every]);
  return now;
}

/** A break shorter than this is mended before anybody need hear of it (shell/LinkLine.tsx). */
const blipMs = 10_000;

/** Null while the service is reached, or has been gone only a moment. Else when it was last heard, as the head says it. */
function useGone(): { heard: string } | null {
  const link = useLink(), zone = useZone(), since = link.state === "offline" ? Date.parse(link.since) : null;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const left = since + blipMs - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => redraw(count => count + 1), left);
    return () => clearTimeout(timer);
  }, [since]);
  return link.state === "offline" && Date.now() - since! >= blipMs ? { heard: link.heardAt && zone ? readTime(link.heardAt, zone) : "" } : null;
}

/** The service is gone: since when what is on screen stands. What it had got to still opens from here; "再试" comes to the pointer and the keyboard. */
function Gone({ heard, steps }: { heard: string; steps: Row[] }) {
  const { id: spaceId } = useSpace();
  return (
    <div className="group flex min-w-0 items-center gap-2">
      <Status dot="bg-idle" words={heard ? `离线 ${heard}` : "离线"} steps={steps} />
      <button type="button" onClick={() => void ask("link.retry", { spaceId })}
        className="window-still flex-none rounded-sm px-1 text-foreground opacity-0 transition-opacity duration-150 hover:underline focus-visible:opacity-100 group-hover:opacity-100">再试</button>
    </div>
  );
}

interface Stretch { turn: WorkspaceTurn | null; entries: WorkspaceEntry[] }
const stretchOf = (entries: readonly WorkspaceEntry[], turns: readonly WorkspaceTurn[]): Stretch => {
  const id = entries.findLast(entry => entry.turnId)?.turnId;
  return { turn: turns.find(turn => turn.id === id) ?? null, entries: id ? entries.filter(entry => entry.turnId === id) : [] };
};

export function Header({ name, state, offline, resuming = false, retryAt, stuck, asks, asked, stopped, entries, turns, actions }: { /** What can be done on the page, at the right of its head. */ actions?: ReactNode; name: string; state: ProjectSessionState | null; offline: boolean; /** A stop it comes back from by itself. */ resuming?: boolean; retryAt?: string | undefined; /** It compacts in circles. */ stuck: boolean; asks: boolean; /** What it asks, when a card for it is on the page. */ asked: string; /** The Turn waits for an answer. */ stopped: boolean; entries: readonly WorkspaceEntry[]; turns: readonly WorkspaceTurn[] }) {
  const { turn, entries: own } = stretchOf(entries, turns);
  const gone = useGone(), zone = useZone();
  useUntil(retryAt);
  const running = !offline && !stopped && state === "working" && turn?.state === "running";
  const taskId = turn?.origin?.taskId;
  const rows = own.filter((entry): entry is Step | Extract<WorkspaceEntry, { kind: "message" }> => entry.kind === "tool" || entry.kind === "message" && entry.role === "assistant" && entry.body !== "");
  return (
    <PageHead title={name} actions={actions}>
      {/* What it is doing comes first; only when it is doing nothing is the head about what it waits for. */}
      {gone ? <Gone heard={gone.heard} steps={rows} />
        : resuming ? <Status dot="bg-idle" words="正在接上" title={triesAt(retryAt, zone)} steps={rows} />
        : stuck && !stopped ? <Status dot={maybeStuck.dot} words={maybeStuck.word} tone="text-warning" steps={rows} />
        : running && taskId ? <Task id={taskId} dot={sessionStates.working.dot} since={turn!.startedAt} steps={rows} />
        : running ? <Running dot={sessionStates.working.dot} since={turn!.startedAt} entries={own} steps={rows} />
        : turn?.failure || turn?.state === "failed" ? <Status dot="bg-destructive" words={`停住了：${stoppedWords(turn).title}`} steps={rows} />
        : asks ? <Status dot={waitingForYou.dot} words={asked ? `等你定“${asked}”` : "等你选一个"} steps={rows} />
        : offline && (state === "working" || state === "starting") ? <Status dot="bg-idle" words="离线" steps={rows} />
        : state ? <Status dot={sessionStates[state].dot} words={sessionStates[state].word} steps={rows} /> : null}
    </PageHead>
  );
}

function elapsed(since: string | null, now: number): string {
  if (!since) return "";
  const ms = now - Date.parse(since);
  return ms >= 60_000 ? `，已 ${duration(Math.floor(ms / 60_000) * 60_000)}` : "";
}

function Task({ id, dot, since, steps }: { id: string; dot: string; since: string | null; steps: Row[] }) {
  const { data } = useResource("task", id), now = useNow(30_000);
  return <Status dot={dot} words={`${data ? `在做“${data.task.title}”` : "在做任务"}${elapsed(since, now)}`} steps={steps} />;
}

function Running({ dot, since, entries, steps }: { dot: string; since: string | null; entries: readonly WorkspaceEntry[]; steps: Row[] }) {
  const now = useNow(30_000);
  const step = entries.findLast((entry): entry is Step => (entry.kind === "tool" || entry.kind === "reasoning") && entry.state === "running");
  const writing = entries.some(entry => entry.kind === "message" && entry.role === "assistant" && entry.state === "running");
  const words = writing ? "正在回答" : step ? `正在${stepVerbs[stepKind(step)]} ${stepTarget(step)}` : "正在处理";
  return <Status dot={dot} words={`${words}${elapsed(since, now)}`} steps={steps} />;
}

type Row = Step | Extract<WorkspaceEntry, { kind: "message" }>;
const shownSteps = 14;

function Status({ dot, words, tone = "", title, steps }: { dot: string; words: string; tone?: string; /** Said on the way over it. */ title?: string | undefined; steps: Row[] }) {
  // The list drops over the right half, where the preview is a view of its own: that is put out of the way before the list opens.
  const [open, setOpen] = useFloating();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); root.current?.querySelector("button")?.focus(); } };
    window.addEventListener("pointerdown", outside); window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", outside); window.removeEventListener("keydown", escape); };
  }, [open, setOpen]);
  const mark = <><span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${dot}`} /><span className={`min-w-0 truncate ${tone}`}>{words}</span></>;
  if (!steps.length) return <p role="status" title={title} className="flex min-w-0 items-center gap-2">{mark}</p>;
  return (
    <div ref={root} className="window-still relative min-w-0">
      <button type="button" title={title} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className="flex h-7 max-w-full items-center gap-2 rounded-md px-2 text-left hover:bg-selected">
        {mark}
        <ChevronDown size={12} aria-hidden="true" className={`flex-none text-muted-foreground transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
      <span role="status" className="sr-only">{words}</span>
      {open && (
        <section aria-label="进度" className="appear absolute left-0 top-9 z-20 w-[420px] max-w-[70vw] rounded-lg border border-line-strong bg-raised px-3.5 py-2 shadow-lg">
          {steps.length > shownSteps && <p className="py-1 text-caption text-muted-foreground">前面还有 {steps.length - shownSteps} 步</p>}
          <ol>{steps.slice(-shownSteps).map(step => <ProgressLine key={step.id} step={step} />)}</ol>
        </section>
      )}
    </div>
  );
}

function ProgressLine({ step }: { step: Row }) {
  const running = step.state === "running";
  const message = step.kind === "message";
  const broke = !message && failed(step);
  return (
    <li className={`flex h-[30px] items-center gap-2.5 text-label ${running ? "text-foreground" : "text-text-secondary"}`}>
      <span aria-hidden="true" className="flex w-4 flex-none justify-center">
        {running ? <span className="running-mark size-[7px] rounded-full bg-running" /> : broke ? <X size={13} className="text-destructive" />
          : step.state === "unknown" ? <CircleHelp size={13} className="text-warning" /> : <Check size={13} className="text-(--role-green)" />}
      </span>
      <span className="sr-only">{running ? "进行中" : broke ? "失败" : "完成"}：</span>
      <span className="min-w-0 flex-1 truncate">{message ? step.body.split("\n")[0]!.replace(/[*#`]/g, "") : <>{stepVerbs[stepKind(step)]} <span className="font-mono">{stepTarget(step)}</span></>}</span>
      {!message && step.kind === "tool" && step.durationMs !== null && <span className="flex-none text-caption text-muted-foreground">{duration(step.durationMs)}</span>}
    </li>
  );
}
