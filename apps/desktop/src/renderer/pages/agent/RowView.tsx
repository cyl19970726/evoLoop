/** One row of the conversation. Each kind of thing has its own shape: the person's words, the agent's, what it did, what stopped it. */
import { unsaidWait, useLate } from "./late";
import { useSettles } from "./settle";
import { useContext, useEffect, type ReactNode, useId, useMemo, useState } from "react";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleHelp, CircleX, CornerDownRight, FileText, LoaderCircle, X, Undo2 } from "lucide-react";
import { WayIcon } from "./HowToSend";
import { useRise, type Rise } from "./rise";
import { Standing } from "./Standing";
import { messageIdOf, waitLine, wentIn } from "./where";
import { waitsForStop } from "./stoppedWork";
import { useWholeMessage, useZone, useSceneRead } from "../../data/hooks";
import { useCalled } from "./called";
import { DayLine, useMinute } from "./Days";
import { drawn, isDrawing } from "./drawn";
import { Sentence } from "./Hover";
import { readPointed } from "../../../shared/pointed";
import { Elapsed, timed } from "./Running";
import { Withdraw } from "./Withdraw";
import { planOf } from "./plan";
import { CardHead, cardOf, StopList, type Latest } from "./StopCard";
import type { Card } from "./stop";
import { byService } from "./helping";
import { atButton, writtenFor } from "./goOn";
import { stopLines, stoppedAt } from "./stopLines";
import { clockTime, dayLabel, dayOf, readTime } from "../../../shared/day";
import { OpenFile, useChatActions } from "./context";
import { FileButton, InlineCode, Markdown } from "./Markdown";
import { Media } from "./Media";
import { TaskCard } from "./TaskCard";
import { Said } from "./Said";
import { duration, failed, nothingFound, groupSummary, listedFiles, messageFailure, patchTrouble, stepKind, stepTarget, stepVerbs, unfinished, waitReason, type Receipt, type Row, type Step } from "./rows";

const column = "mx-auto w-full max-w-[1192px] px-7";

/** `hold`: given to the card of the latest stop only, while the stop holds the Session. */
export function RowView({ row, latest, docked = null }: { row: Row; latest: Latest | null; /** The card of this stop is on the strip. */ docked?: Card | null }) {
  const content = <Content row={row} latest={latest} docked={docked} />;
  return <div className={column}>{row.kind === "input" || row.kind === "answer" ? <Spoken row={row}>{content}</Spoken> : content}</div>;
}

/** What somebody said can be asked about and copied: the person's words plain, what is drawn from Markdown as it is drawn. A line that only says
 * what a button or the queue sent is not a sentence of anybody's. */
function Spoken({ row, children }: { row: Extract<Row, { kind: "input" | "answer" }>; children: ReactNode }) {
  const { me, agentName } = useChatActions(), { entry, at } = row, called = useCalled();
  const mine = row.kind === "input" && entry.author.kind === "actor" && entry.author.id === me;
  const sent = row.kind === "input" && (writtenFor(entry.body) || (mine ? ownSessionPullRequestTexts.includes(entry.body) : !!dispatch.exec(entry.body)));
  if (!entry.body.trim() || sent) return children;
  const who = row.kind === "answer" ? agentName : mine ? "你" : entry.author.kind === "actor" ? called(entry.author.id, entry.author.label) : entry.author.label;
  return <Sentence who={who} at={at} source={mine ? readPointed(entry.body)?.words ?? entry.body : entry.body} formatted={!mine}>{children}</Sentence>;
}

function Content({ row, latest, docked }: { row: Row; latest: Latest | null; docked: Card | null }) {
  switch (row.kind) {
    case "input": return <Input sessionKey={row.sessionKey} entry={row.entry} stopped={row.stopped} waits={row.waits} />;
    // Drawn by the page, which has what its buttons do.
    case "sending": return null;
    case "answer": return <Answer row={row} />;
    case "group": return <Group row={row} />;
    case "step": return <StepRow row={row} />;
    case "handover": return <Handover at={row.at} by={row.by} reason={row.reason} day={row.day} />;
    case "day": return <DayLine date={row.date} />;
    case "record": return <RecordRow row={row} />;
    case "gap": return <p role="status" className="py-3 text-center text-label text-text-secondary">这里有一段读不到</p>;
    case "failure": return <Failure row={row} latest={latest} docked={docked} />;
    case "held": return latest && <Held latest={latest} />;
    case "receipt": return <ReceiptRow receipt={row.receipt} />;
    case "task": return <TaskCard row={row} />;
    case "working": return null;
  }
}

// ---- Words ------------------------------------------------------------------------------------------------------------------------------

export function Bubble({ tone, children, below, rise }: { tone?: "queued" | "failed" | "gone" | "landed"; children: ReactNode; below?: ReactNode;
  /** The words were just sent from the box: they come up out of it. */ rise?: Rise }) {
  const skin = tone === "queued" ? "border border-dashed border-line-strong text-foreground"
    : tone === "landed" ? "border border-line-strong bg-selected text-foreground"
    : tone === "failed" ? "border border-line-strong bg-danger-soft text-foreground"
    : tone === "gone" ? "bg-selected text-muted-foreground line-through" : "bg-selected text-foreground";
  return (
    <div className={`flex flex-col items-end gap-1.5 py-2.5 ${rise?.rising ? "rise-clip" : ""}`}>
      <div onAnimationEnd={rise?.risen} style={rise?.rising && rise.into ? { animationDelay: `-${rise.into}ms` } : undefined} className={`max-w-[560px] select-text whitespace-pre-wrap rounded-lg px-3.5 py-[9px] leading-6 [overflow-wrap:anywhere] transition-[background-color,border-color] duration-150 ${skin} ${rise?.rising ? "rise-up" : ""}`}>{children}</div>
      {below}
    </div>
  );
}

const quietButton = "rounded-sm px-1 text-foreground hover:underline";

/** How the queue's words to have a Task done begin (`session-line/dispatch-text`): ids and command names follow, which are for the agent. */
const dispatch = /^Session 队伍(?:轮到任务|排到了：[^\n「]*?执行)「([^\n]*?)」（/;

/** Words made by the system or by a button: one line that says what they were, and they are there for whoever opens it. */
function Sent({ line, at, body, children }: { line: string; at: string | null; body?: string; /** In place of the words as they are. */ children?: ReactNode }) {
  const zone = useZone();
  return (
    <details className="group/sent py-1">
      <summary className="flex min-h-8 w-fit max-w-full cursor-default list-none items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">
        <CornerDownRight size={16} aria-hidden="true" className="flex-none" />
        <span className="min-w-0 truncate">{line}</span>
        {at && <time className="flex-none text-caption text-muted-foreground" dateTime={at}>{readTime(at, zone)}</time>}
        <ChevronRight size={16} aria-hidden="true" className="flex-none transition-transform duration-150 group-open/sent:rotate-90" />
      </summary>
      {children ?? <div className="mt-1.5 rounded-lg border border-border px-3 py-2.5 leading-6"><Markdown source={body ?? ""} /></div>}
    </details>
  );
}

/** The words the service wrote at a button, as one line: opened, what they list, and then all of them, logs and all, half a screen at most. */
export function ButtonSaid({ words, who, at }: { words: string; who: string; at: string | null }) {
  const { line, listed } = atButton(words, who);
  return (
    <Sent line={line} at={at}>
      <div className="mt-1.5 rounded-lg border border-border px-3 py-2.5 leading-6">
        {listed.length > 0 && <ol className="mb-2.5 border-b border-border pb-2.5">{listed.map((each, index) => <li key={index} className="truncate"><InlineCode source={each} /></li>)}</ol>}
        <p tabIndex={0} className="max-h-[50vh] select-text overflow-y-auto whitespace-pre-wrap text-label text-text-secondary [overflow-wrap:anywhere]">{words}</p>
      </div>
    </Sent>
  );
}

function Input({ sessionKey, entry, stopped, waits }: { sessionKey: SessionKey; entry: WorkspaceMessage; stopped: boolean; waits: boolean }) {
  const zone = useZone(), called = useCalled();
  const { me, withdraw, held, releasable, ownStop, halting: stopSays, told } = useChatActions();
  const places = useContext(Standing);
  const mine = entry.author.kind === "actor" && entry.author.id === me;
  const rise = useRise(mine ? { words: entry.body, said: entry.occurredAt } : null);
  const pictures = usePictures(entry);
  // Held by a stop, everything saved waits. Not picked up after a moment, it waits too.
  const late = useLate(unsaidWait), pending = entry.state === "pending", queued = pending && (waits || held || late), gone = entry.outcome === "cancelled", broke = entry.state === "failed";
  const media = entry.media?.length ? <Media sessionKey={sessionKey} media={entry.media} words={entry.body} align="end" /> : null;
  const waiting = told === messageIdOf(entry) ? "" : waitReason(entry.blockedCode, entry.blockedReason, releasable, ownStop), wrong = messageFailure(entry.failureReason);
  const line = waitLine(places.get(messageIdOf(entry)), entry.blockedCode, waiting), halting = waitsForStop(entry.blockedCode, waiting) ? stopSays : null;
  const from = entry.author.kind === "actor" ? called(entry.author.id, entry.author.label) : entry.author.label;
  // Read by the Turn that was running when they were said.
  const went = wentIn(entry) && !pending && !broke && !gone;
  // Written by the service for the model, to have it go on: said in a line of its own, and not as anybody's words.
  if (byService(entry)) return broke && !stopped ? <p role="alert" className="py-1 text-label text-destructive">帮手都停下来了，没能让它接着做{wrong ? `：${wrong}` : ""}</p>
    : <p className="py-1 text-label text-text-secondary">帮手都停下来了{!pending ? "，它接着做" : waiting ? `，还没接着做：${waiting}` : ""}</p>;
  const task = !mine && dispatch.exec(entry.body)?.[1];
  if (task) return <Sent line={`派了任务：${task}`} at={entry.occurredAt} body={entry.body} />;
  if (!mine && !writtenFor(entry.body)) return (
    <section aria-label={`${from} 发来`} className="my-2.5 overflow-hidden rounded-lg border border-border">
      <header className="flex items-center gap-2 border-b border-border bg-field px-3 py-1.5 text-label text-text-secondary">
        <CornerDownRight size={16} aria-hidden="true" />{entry.origin?.kind === "run" ? "收到任务" : from}
        {entry.occurredAt && <time className="ml-auto text-caption text-muted-foreground" dateTime={entry.occurredAt}>{readTime(entry.occurredAt, zone)}</time>}
      </header>
      <div className="px-3 py-2.5 leading-6"><Markdown source={entry.body} pictures={pictures} /></div>
      {media}
    </section>
  );
  const below = <>
    {media}
    {pending && !queued && <p role="status" className="text-label text-text-secondary">正在发</p>}
    {queued && <p role="status" className="flex items-center gap-2 text-label text-text-secondary">
      {!halting && <WayIcon way="queue" size={16} className="text-text-secondary" />}
      <span title={halting ? undefined : line.unsaid || undefined}>{halting ?? line.said}{!halting && line.unsaid && <span className="sr-only">：{line.unsaid}</span>}</span>
      {entry.id.startsWith("message:") && <Withdraw className={quietButton} run={() => withdraw(entry.id.slice("message:".length))} />}
    </p>}
    {/* Under the words only when they did not get through; a Turn that ran and stopped says so where its answer would be. */}
    {broke && !stopped && <p role="alert" className="text-label text-destructive">{entry.turnId ? "送到了，这一轮没做成" : "没有送到"}{wrong ? `：${wrong}` : ""}</p>}
    {gone && <p className="text-caption text-muted-foreground">已撤回</p>}
    {went && <p className="flex items-center gap-1.5 text-label text-text-secondary"><Check size={16} aria-hidden="true" />插进这一轮了</p>}
  </>;
  // Written by the service at a button of a pull request or of a review: not said by anybody, so no bubble (设计, 12-31).
  if (writtenFor(entry.body)) return <><ButtonSaid words={entry.body} who={mine ? "你" : from} at={entry.occurredAt} />{below}</>;
  // Said by the button, not typed: one line that says so, with what became of it under it.
  if (ownSessionPullRequestTexts.includes(entry.body)) return <><Sent line="你让它开 PR" at={entry.occurredAt} body={entry.body} />{below}</>;
  return (
    <Bubble {...(queued ? { tone: "queued" as const } : gone ? { tone: "gone" as const } : went ? { tone: "landed" as const } : {})} below={below} rise={rise}>
      <Said text={entry.body} />
    </Bubble>
  );
}

/** Names of the pictures shown under a message, so its text does not name them again. */
const usePictures = ({ media }: WorkspaceMessage): ReadonlySet<string> => useMemo(() => new Set(media?.filter(item => item.kind === "image" && item.state === "stored").map(item => item.name)), [media]);

function Answer({ row: { sessionKey, entry, running } }: { row: Extract<Row, { kind: "answer" }> }) {
  useWholeMessage(sessionKey, entry);
  const pictures = usePictures(entry);
  return (
    <article aria-busy={running} className="py-2.5 text-small leading-6">
      {/* What "复制" reads: the words, without what is drawn under them. */}
      <div data-words=""><Markdown source={entry.body} pictures={pictures} streaming={running} /></div>
      {running && <span aria-label="正在写" role="img" className="writing-mark ml-0.5 inline-block h-[14px] w-[7px] translate-y-[2px] rounded-[2px] bg-running" />}
      {entry.truncated && entry.state !== "running" && <p className="text-label text-text-secondary">正在读全文</p>}
      {entry.media?.length ? <Media sessionKey={sessionKey} media={entry.media} words={entry.body} /> : null}
    </article>
  );
}

/** `day`: a day begins beside this line, and it says the date: before its own time, or ahead of it when the day is of what follows. */
function Handover({ at, by, reason, day }: { at: string; by: string; reason: string; day: string | null }) {
  const zone = useZone(), called = useCalled(), now = useMinute();
  const said = day && zone ? dayLabel(day, zone, now) : "", own = !!said && day === dayOf(at, zone!);
  const words = !said ? `${readTime(at, zone)} 从这里起换了一段对话` : own ? `${said} ${clockTime(at, zone)} 从这里起换了一段对话` : `${said} · 从这里起换了一段对话（${readTime(at, zone)}）`;
  return (
    <div role="separator" aria-label={said || undefined} className="flex items-center gap-3 py-3 text-caption text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span>{words}，{called(by, by)}{reason ? `：${reason}` : ""}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

// ---- What it did --------------------------------------------------------------------------------------------------------------------------

function Group({ row }: { row: Extract<Row, { kind: "group" }> }) {
  const { toggle } = useChatActions();
  const { words, failures } = groupSummary(row.steps, row.running, row.cut);
  return (
    <div className="flex flex-col items-start gap-1 py-1">
      <button type="button" aria-expanded={row.open} onClick={() => toggle(row.id)}
        className="group/steps flex min-h-8 max-w-full items-center gap-1.5 rounded-sm text-left text-label text-muted-foreground hover:text-foreground">
        <span className="min-w-0 truncate">{words}</span>
        {/* Not red: mostly it only looked for something that is not there. Red is for a Turn that did not get done. */}
        {failures > 0 && <span className="-ml-1.5 flex-none">，{failures} 步没成</span>}
        <ChevronRight size={16} aria-hidden="true" className={`flex-none transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} />
      </button>
    </div>
  );
}

function mark(step: Step) {
  if (step.state === "running") return { node: <span className="size-[7px] rounded-full bg-running" />, word: "进行中" };
  if (failed(step)) return { node: <X size={16} className="text-text-secondary" />, word: "失败" };
  if (step.state === "unknown" || step.state === "interrupted") return { node: <CircleHelp size={16} className="text-text-secondary" />, word: "结果未确认" };
  if (nothingFound(step)) return { node: <Check size={16} className="text-text-secondary" />, word: "没找到" };
  return { node: <Check size={16} className="text-(--role-green)" />, word: "完成" };
}

function StepRow({ row }: { row: Extract<Row, { kind: "step" }> }) {
  const { toggle, readDetail } = useChatActions();
  const { step } = row, kind = stepKind(step), state = mark(step), thought = step.kind === "reasoning", openFile = useContext(OpenFile);
  const files = listedFiles(step), trouble = patchTrouble(step);
  const openable = thought || !!files?.length || step.kind === "tool" && step.detailAvailable;
  const onToggle = () => {
    if (!row.open && step.kind === "tool" && !files?.length && !row.detail) readDetail(row.sessionKey, step);
    toggle(row.id);
  };
  const trail = (
    <>
      {trouble && <span className="flex-none text-caption text-destructive">{trouble}</span>}
      {step.kind === "tool" && kind === "command" && step.changeTotals && <span className="flex-none text-caption text-muted-foreground">改了 {step.changeTotals.files} 个文件</span>}
      {step.kind === "tool" && !!step.changeTotals && !!(step.changeTotals.added || step.changeTotals.removed) && <span className="flex-none text-caption">{!!step.changeTotals.added && <span className="text-(--role-green)">+{step.changeTotals.added}</span>} {!!step.changeTotals.removed && <span className="text-destructive">−{step.changeTotals.removed}</span>}</span>}
      {nothingFound(step) ? <span className="flex-none text-caption text-muted-foreground">没找到</span>
        : step.kind === "tool" && step.exitCode !== null && step.exitCode !== 0 && <span className="flex-none text-caption text-destructive">退出码 {step.exitCode}</span>}
      {step.kind === "tool" && step.durationMs !== null && <span className="flex-none text-caption text-muted-foreground">{duration(step.durationMs)}</span>}
      {row.live && timed(step) && <Elapsed since={step.occurredAt} />}
      {openable ? <ChevronRight size={16} aria-hidden="true" className={`flex-none text-muted-foreground transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} /> : <span className="w-4 flex-none" />}
    </>
  );
  const line = (
    <>
      <span aria-hidden="true" className="flex w-4 flex-none justify-center">{state.node}</span>
      <span className="sr-only">{state.word}：</span>
      <span className="flex-none text-muted-foreground">{stepVerbs[kind]}</span>
      <span className={`min-w-0 flex-1 truncate ${thought ? "text-text-secondary" : "font-mono text-foreground"}`}>{stepTarget(step)}</span>
      {trail}
    </>
  );
  // A step of one file, where it can be opened: its name is pressed for itself, and anywhere else on the line unfolds the step.
  const only = openFile && files?.length === 1 && files[0]!.path ? files[0]! : null, path = only && (only.movedTo ?? only.path!);
  return (
    <div className={`ml-[7px] border-l border-border pl-3 ${row.last ? "mb-1.5" : ""}`}>
      {path
        // Side by side, never a button in a button: the one that unfolds lies under the line, and only the name is above it.
        ? <div className="relative flex h-8 items-center gap-2.5 rounded-md px-2 text-label hover:bg-selected">
          <button type="button" aria-expanded={row.open} aria-label={`${state.word}：${stepVerbs[kind]} 1 个文件`} onClick={onToggle} className="absolute inset-0 rounded-md" />
          <span aria-hidden="true" className="pointer-events-none relative flex w-4 flex-none justify-center">{state.node}</span>
          <span aria-hidden="true" className="pointer-events-none relative flex-none text-muted-foreground">{stepVerbs[kind]}</span>
          <span className="pointer-events-none relative min-w-0 flex-1 truncate">
            <FileButton onClick={() => openFile!(path)} className="pointer-events-auto font-mono">{path.slice(path.lastIndexOf("/") + 1)}</FileButton>
          </span>
          <span className="pointer-events-none relative flex flex-none items-center gap-2.5">{trail}</span>
        </div>
        : openable
          ? <button type="button" aria-expanded={row.open} onClick={onToggle} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-label hover:bg-selected">{line}</button>
          : <div className="flex h-8 items-center gap-2.5 px-2 text-label">{line}</div>}
      {row.open && <div className="appear pb-2 pl-[30px] pr-2">
        {thought ? <div className="text-label leading-6 text-text-secondary"><Markdown source={step.body} /></div>
          : files?.length ? <ul className="overflow-hidden rounded-lg border border-border">
            {files.map((file, index) => {
              const said = <>
                <FileText size={16} aria-hidden="true" className="flex-none text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono group-hover/file:underline">{file.path ?? "项目外的文件"}</span>
                {!!file.added && <span className="flex-none text-caption text-(--role-green)">+{file.added}</span>}{!!file.removed && <span className="flex-none text-caption text-destructive">−{file.removed}</span>}
              </>;
              const line = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-label";
              return <li key={index} className="border-t border-border first:border-t-0">
                {openFile ? <button type="button" onClick={() => openFile(file.movedTo ?? file.path)} className={`group/file underline-offset-4 hover:bg-selected ${line}`}>{said}</button> : <div className={line}>{said}</div>}
              </li>;
            })}
          </ul>
          : <Detail row={row} />}
      </div>}
    </div>
  );
}

function Detail({ row }: { row: Extract<Row, { kind: "step" }> }) {
  const { readDetail } = useChatActions();
  const detail = row.detail;
  if (!detail || detail.state === "loading") return <p role="status" className="text-label text-text-secondary">正在读</p>;
  if (detail.state === "failed") return (
    <p role="alert" className="flex items-center gap-2 text-label text-text-secondary">{detail.message}
      <button type="button" className={quietButton} onClick={() => readDetail(row.sessionKey, row.step)}>重试</button></p>
  );
  const block = (title: string, body: string, tone = "text-foreground") => (
    <figure className="overflow-hidden rounded-lg border border-border bg-field">
      <figcaption className="border-b border-border px-3 py-1 text-caption text-muted-foreground">{title}</figcaption>
      <pre tabIndex={0} className={`max-h-[240px] select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-caption leading-6 [overflow-wrap:anywhere] ${tone}`}>{body}</pre>
    </figure>
  );
  return (
    <div className="flex flex-col gap-2">
      {detail.input !== null && block("输入", detail.input)}
      {detail.output !== null && block("输出", detail.output)}
      {detail.error !== null && block("错误", detail.error, "text-destructive")}
    </div>
  );
}

// ---- What happened to it --------------------------------------------------------------------------------------------------------------------

/** The native source's records, in words. */
const recordNames: Record<string, string> = { "Context compacted": "它整理了一次记忆，更早的细节可能记不全", Image: "看了一张图",
  "Subagent activity": "用了帮手", "Review started": "开始复查", "Review ended": "复查结束" };
/** A plan as the native source writes it: "1. [inProgress] step". */

/**
 * A list of steps, among the words: one line, with what was written beside the steps under it. The list of the Turn the strip on the box shows is
 * unfolded there; an older one unfolds here. Words with no steps among them stay as they were.
 */
function Plan({ id, body, open }: { id: string; body: string; open: boolean }) {
  const { steps, rest } = planOf(body), { barPlan, showPlan, toggle } = useChatActions();
  const onBar = id === barPlan, Chevron = open && !onBar ? ChevronDown : ChevronRight;
  if (!steps.length) return (
    <section aria-label="计划" className="my-2.5 rounded-lg border border-border px-4 py-3">
      <h3 className="font-semibold">计划</h3>
      {rest && <div className="mt-2 text-small leading-6"><Markdown source={rest} /></div>}
    </section>
  );
  return (
    <section aria-label="计划" className="py-1">
      <button type="button" aria-expanded={onBar ? undefined : open} onClick={() => onBar ? showPlan() : toggle(id)} className="flex h-8 items-center gap-1.5 rounded-md text-label text-text-secondary hover:text-foreground">
        列了计划，{steps.length} 步<Chevron size={16} aria-hidden="true" />
      </button>
      {rest && <div className="text-small leading-6"><Markdown source={rest} /></div>}
      {open && !onBar && <ol className="mt-1 flex flex-col gap-1.5">
        {steps.map((step, index) => <li key={index} className="flex items-center gap-2.5 text-label">
          <span aria-hidden="true" className="flex w-4 flex-none justify-center">
            {step.state === "completed" ? <Check size={16} className="text-(--role-green)" /> : <span className={`size-[7px] rounded-full ${step.state === "inProgress" ? "bg-running" : "bg-idle"}`} />}
          </span>
          <span className="sr-only">{step.state === "completed" ? "完成" : step.state === "inProgress" ? "进行中" : "未开始"}：</span>
          <span className={step.state === "pending" ? "text-text-secondary" : "text-foreground"}>{step.words}</span>
        </li>)}
      </ol>}
    </section>
  );
}

function RecordRow({ row: { sessionKey, entry, turn, open } }: { row: Extract<Row, { kind: "record" }> }) {
  const zone = useZone(), { offline } = useChatActions();
  if (entry.kind === "plan") return <Plan id={entry.id} body={entry.body} open={!!open} />;
  const media = entry.media?.length ? <Media sessionKey={sessionKey} media={entry.media} words={entry.body} /> : null;
  if (entry.kind === "question" || entry.kind === "artifact") return (
    <div className="py-2.5 text-small leading-6"><Markdown source={entry.body} />{media}</div>
  );
  const drawing = isDrawing(entry) ? drawn(entry, turn, offline, zone) : null;
  const name = drawing ? drawing.words : entry.page ? `发布了一个页面：${entry.page.title}` : recordNames[entry.label];
  // A record with no words for it is left out; its pictures, if any, are not.
  if (!name) return media;
  return (
    <div className="flex flex-col items-start py-1">
      <p className="flex min-h-8 items-center gap-2 text-label text-muted-foreground">
        {drawing?.look === "failed" ? <X size={16} aria-hidden="true" className="flex-none text-destructive" />
          : <span aria-hidden="true" className={`size-[5px] flex-none rounded-full ${drawing?.look === "running" ? "bg-running" : "bg-idle"}`} />}
        <span>{name}</span>
        {entry.imageName && <span className="font-mono text-caption">{entry.imageName}</span>}
      </p>
      {media}
    </div>
  );
}

/** A Turn that did not get done, in the conversation. `latest`: given to the one nothing has followed where there is no box for the strip to stand on;
 * it says what happens now and has the button. `docked`: the strip on the box says it (Stopped.tsx), and one line stays here. */
function Failure({ row, latest, docked }: { row: Extract<Row, { kind: "failure" }>; latest: Latest | null; docked: Card | null }) {
  const { turn } = row, { byYou } = useChatActions(), settles = useSettles();
  const box = "my-2.5 flex flex-col gap-3.5 rounded-lg border border-line-strong p-4";
  if (docked) return docked.title ? <p ref={settles} className="flex min-h-8 items-center text-label text-muted-foreground">{docked.title}</p> : null;
  // An older one is history: what it was about in one grey line, and nothing to do or to wait for.
  if (!latest) return <section aria-label="这一轮停了" className="flex min-h-8 items-center text-label text-muted-foreground">{cardOf(null, row, byYou.has(turn.id))!.title}</section>;
  const { card, hold } = latest;
  return (
    <section ref={settles} aria-label="这一轮停了" className={box}>
      <CardHead card={card} go={latest.go} still={longAgo(turn.completedAt)} told={hold?.state === "released"} />
      <StopBody row={row} latest={latest} />
    </section>
  );
}

/** Under the title of the latest stop: where it stopped, what it left at work, and the rest that can be done or looked at. */
export function StopBody({ row, latest }: { row: Extract<Row, { kind: "failure" }>; latest: Latest }) {
  const { turn, last } = row, { sessionId, byYou } = useChatActions(), openFile = useContext(OpenFile);
  const [opened, setOpened] = useState(false), details = useId();
  const failure = turn.failure, coming = latest.hold?.state === "resuming";
  const said = failure ? [failure.summary, failure.message, failure.httpStatus ? `HTTP ${failure.httpStatus}` : null, failure.providerCode].filter(Boolean).join("\n") : "";
  const { another } = latest, dim = !!another && (another.busy || another.pressed);
  return (
    <>
      {!coming && <StopList lines={stopLines(row.plan?.body ?? null, stoppedAt(row.at, byYou.has(turn.id)))} />}
      {/* The Turn is over; what it started need not be. */}
      {turn.state === "interrupted" && sessionId && <StillRunning sessionId={sessionId} last={last} />}
      {(another || row.changed > 0 || said) && <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {another && <button type="button" aria-disabled={dim || undefined} onClick={() => { if (!dim) another.press(); }}
          className="flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent">
          {another.turns && <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}换一种办法
        </button>}
        {row.changed > 0 && <Changed count={row.changed} open={openFile ? () => openFile(null) : null} />}
        {said && <button type="button" aria-expanded={opened} aria-controls={opened ? details : undefined} onClick={() => setOpened(!opened)} className="flex h-8 items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground">
          看详情<ChevronRight size={16} aria-hidden="true" className={`transition-transform duration-150 ${opened ? "rotate-90" : ""}`} />
        </button>}
      </div>}
      {opened && said && <pre id={details} tabIndex={0} className="max-h-[160px] flex-none select-text overflow-auto whitespace-pre-wrap rounded-md bg-field px-3 py-2 font-mono text-caption text-text-secondary [overflow-wrap:anywhere]">{said}</pre>}
    </>
  );
}

/** Longer ago than 环环 moves after a stop, or not known when. */
export const longAgo = (at: string | null): boolean => !at || Date.now() - Date.parse(at) > 10_000;

/** How many files the stopped Turn changed. `open`: the changes beside the chat, which are those of the latest Turn; null: they are not to be had here. */
function Changed({ count, open }: { count: number; open: (() => void) | null }) {
  const words = `改了 ${count} 个文件`;
  return open ? <button type="button" onClick={open} className="flex h-8 items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground">{words}<ChevronRight size={16} aria-hidden="true" /></button>
    : <p className="text-label text-text-secondary">{words}</p>;
}

/** Held with no stopped Turn to say it on, where there is no box for the strip. */
function Held({ latest }: { latest: Latest }) {
  const { card, go, hold } = latest;
  // Found held, it does not move; when it stopped may be read a moment after that it did.
  const [seen] = useState(() => Date.now()), still = !hold?.since || seen - Date.parse(hold.since) > 10_000;
  // Why it stands is not read yet: the mark that turns, and no card drawn round nothing.
  if (!card.title) return <div className="my-2.5"><CardHead card={card} go={null} /></div>;
  return (
    <section aria-label="停住了" className="my-2.5 rounded-lg border border-line-strong p-4">
      <CardHead card={card} go={go} still={still} told={hold?.state === "released"} />
    </section>
  );
}

/** A command of the stopped Turn that is still at work, on the service's word; or may be, where it could not tell and the Turn left one unfinished. */
function StillRunning({ sessionId, last }: { sessionId: string; last: Extract<Row, { kind: "failure" }>["last"] }) {
  const { data, again } = useSceneRead(sessionId, { name: "changes", range: "turn" });
  const undo = data?.undo, reason = undo && !undo.available ? undo.reason : null;
  // Asked a moment after the Turn ended, the service may not have written it down as over yet.
  const early = !!reason?.startsWith("这一轮还在跑");
  useEffect(() => {
    if (!early) return;
    const timer = setTimeout(again, 1000);
    return () => clearTimeout(timer);
  }, [early, again, data]);
  const sure = !!reason?.startsWith("它开的命令还在跑");
  // Only where the service could not tell whether it stopped: any other reason there is nothing to take back says nothing of the command.
  const unsure = !!reason?.startsWith("没看清它开的命令停没停");
  // It may be one the Turn left unfinished: one that had ended is not what still runs.
  if (!sure && !(unsure && last?.nativeKind === "commandExecution" && unfinished(last))) return null;
  return <p role="status" title={sure ? reason! : undefined} className="flex min-w-0 items-center gap-2 text-label">
    <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${sure ? "bg-running" : "bg-idle"}`} />
    <span className="min-w-0 truncate">它开的命令{sure ? "" : "可能"}还在跑</span>
  </p>;
}

/** A line of what became of the work, with when; pressed, the page that says the whole of it. */
function NotedRow({ noted, at }: { noted: NonNullable<Receipt["noted"]>; at: string }) {
  const zone = useZone(), open = useContext(OpenFile);
  const said = <>
    {noted.found ? <CircleX size={16} aria-hidden="true" className="flex-none text-destructive" /> : <CircleCheck size={16} aria-hidden="true" className="flex-none text-(--role-green)" />}
    <span className="min-w-0 flex-1 truncate">{noted.words}</span>
    <time className="flex-none text-caption text-muted-foreground" dateTime={at}>{readTime(at, zone)}</time>
  </>;
  const frame = "my-2 flex min-h-12 w-full items-center gap-3 rounded-lg border border-border px-3.5 py-2 text-left";
  return open ? <button type="button" className={`${frame} hover:bg-selected`} onClick={() => open(null)}>{said}</button> : <div className={frame}>{said}</div>;
}

function ReceiptRow({ receipt }: { receipt: Receipt }) {
  const zone = useZone();
  if (receipt.withdrawn) return writtenFor(receipt.question) ? <><ButtonSaid words={receipt.question} who="你" at={receipt.at} /><p className="text-caption text-muted-foreground">已撤回</p></>
    : <Bubble tone="gone" below={<p className="text-caption text-muted-foreground">已撤回</p>}><Said text={receipt.question} /></Bubble>;
  const { undone, noted } = receipt;
  if (noted) return <NotedRow noted={noted} at={receipt.at} />;
  if (undone) return (
    <div className="my-2 flex items-center gap-2.5 rounded-lg border border-border px-3 py-2">
      <Undo2 size={16} aria-hidden="true" className="flex-none text-text-secondary" />
      <span className="min-w-0 flex-1 truncate">已撤销 {undone.files} 个文件</span>
      {undone.restored !== null && <span className="flex-none text-text-secondary">{undone.restored === 0 ? "恢复过，没放回来" : undone.restored < undone.files ? `后来恢复了 ${undone.restored} 个` : "后来恢复了"}</span>}
      <time className="flex-none text-caption text-muted-foreground" dateTime={receipt.at}>{readTime(receipt.at, zone)}</time>
    </div>
  );
  return (
    <div className="my-2 flex items-center gap-2.5 rounded-lg border border-border px-3 py-2">
      <Check size={16} aria-hidden="true" className="flex-none text-(--role-green)" />
      <span className="min-w-0 flex-1 truncate text-text-secondary"><InlineCode source={receipt.question} /></span>
      <span className="flex-none font-semibold"><InlineCode source={receipt.answer} /></span>
      <time className="flex-none text-caption text-muted-foreground" dateTime={receipt.at}>{readTime(receipt.at, zone)}</time>
    </div>
  );
}
