/** One row of the conversation. Each kind of thing has its own shape: the person's words, the agent's, what it did, what stopped it. */
import { unsaidWait, useLate } from "./late";
import { useSettles } from "./settle";
import { useContext, useEffect, type ReactNode, useMemo, useRef } from "react";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceMessage, WorkspaceRecord } from "@evoloop/contracts/session-timeline";
import { Check, ChevronRight, CircleHelp, CornerDownRight, FileText, GitCompare, Quote, X } from "lucide-react";
import { WayIcon } from "./HowToSend";
import { useRise, type Rise } from "./rise";
import { Standing } from "./Standing";
import { messageIdOf, waitLine, wentIn } from "./where";
import { useWholeMessage, useZone, useSceneRead } from "../../data/hooks";
import { useCalled } from "./called";
import { DayLine, useMinute } from "./Days";
import { Sentence } from "./Hover";
import { readPointed } from "../../../shared/pointed";
import { Elapsed, timed, useElapsed } from "./Running";
import { WorkingLine } from "./WorkingLine";
import { Withdraw } from "./Withdraw";
import { CardHead, cardOf, type Latest } from "./StopCard";
import { clockTime, dayLabel, dayOf, readTime } from "../../../shared/day";
import { OpenFile, useChatActions } from "./context";
import { FileButton, Markdown } from "./Markdown";
import { Media } from "./Media";
import { TaskCard } from "./TaskCard";
import { Said } from "./Said";
import { duration, failed, groupSummary, messageFailure, stepKind, stepTarget, stepVerbs, waitReason, type Receipt, type Row, type Step } from "./rows";

const column = "mx-auto w-full max-w-[1192px] px-7";

/** `hold`: given to the card of the latest stop only, while the stop holds the Session. */
export function RowView({ row, latest }: { row: Row; latest: Latest | null }) {
  const content = <Content row={row} latest={latest} />;
  return <div className={column}>{row.kind === "input" || row.kind === "answer" ? <Spoken row={row}>{content}</Spoken> : content}</div>;
}

/** What somebody said can be asked about and copied: the person's words plain, what is drawn from Markdown as it is drawn. A line that only says
 * what a button or the queue sent is not a sentence of anybody's. */
function Spoken({ row, children }: { row: Extract<Row, { kind: "input" | "answer" }>; children: ReactNode }) {
  const { me, agentName } = useChatActions(), { entry, at } = row, called = useCalled();
  const mine = row.kind === "input" && entry.author.kind === "actor" && entry.author.id === me;
  const sent = row.kind === "input" && (mine ? ownSessionPullRequestTexts.includes(entry.body) : !!dispatch.exec(entry.body));
  if (!entry.body.trim() || sent) return children;
  const who = row.kind === "answer" ? agentName : mine ? "你" : entry.author.kind === "actor" ? called(entry.author.id, entry.author.label) : entry.author.label;
  return <Sentence who={who} at={at} source={mine ? readPointed(entry.body)?.words ?? entry.body : entry.body} formatted={!mine}>{children}</Sentence>;
}

function Content({ row, latest }: { row: Row; latest: Latest | null }) {
  switch (row.kind) {
    case "input": return <Input sessionKey={row.sessionKey} entry={row.entry} stopped={row.stopped} waits={row.waits} />;
    // Drawn by the page, which has what its buttons do.
    case "sending": return null;
    case "answer": return <Answer sessionKey={row.sessionKey} entry={row.entry} />;
    case "group": return <Group row={row} />;
    case "step": return <StepRow row={row} />;
    case "handover": return <Handover at={row.at} by={row.by} reason={row.reason} day={row.day} />;
    case "day": return <DayLine date={row.date} />;
    case "record": return <RecordRow sessionKey={row.sessionKey} entry={row.entry} />;
    case "gap": return <p role="status" className="py-3 text-center text-label text-text-secondary">这里有一段读不到</p>;
    case "failure": return <Failure row={row} latest={latest} />;
    case "held": return latest && <Held latest={latest} />;
    case "receipt": return <ReceiptRow receipt={row.receipt} />;
    case "task": return <TaskCard row={row} />;
    case "working": return <Working row={row} />;
  }
}

// ---- Words ------------------------------------------------------------------------------------------------------------------------------

export function Bubble({ tone, children, below, rise }: { tone?: "queued" | "failed" | "gone" | "landed"; children: ReactNode; below?: ReactNode;
  /** The words were just sent from the box: they come up out of it. */ rise?: Rise }) {
  const skin = tone === "queued" ? "border border-dashed border-line-strong text-foreground"
    : tone === "landed" ? "border border-running bg-selected text-foreground"
    : tone === "failed" ? "border border-destructive bg-danger-soft text-foreground"
    : tone === "gone" ? "bg-selected text-muted-foreground line-through" : "bg-selected text-foreground";
  return (
    <div className={`flex flex-col items-end gap-1.5 py-2.5 ${rise?.rising ? "rise-clip" : ""}`}>
      <div onAnimationEnd={rise?.risen} style={rise?.rising && rise.into ? { animationDelay: `-${rise.into}ms` } : undefined} className={`max-w-[560px] select-text whitespace-pre-wrap rounded-lg px-3.5 py-[9px] leading-[1.65] [overflow-wrap:anywhere] transition-[background-color,border-color] duration-150 ${skin} ${rise?.rising ? "rise-up" : ""}`}>{children}</div>
      {below}
    </div>
  );
}

const quietButton = "rounded-sm px-1 text-foreground hover:underline";

/** How the queue's words to have a Task done begin (`session-line/dispatch-text`): ids and command names follow, which are for the agent. */
const dispatch = /^Session 队伍(?:轮到任务|排到了：[^\n「]*?执行)「([^\n]*?)」（/;

/** Words made by the system or by a button: one line that says what they were, and they are there for whoever opens it. */
function Sent({ line, at, body }: { line: string; at: string | null; body: string }) {
  const zone = useZone();
  return (
    <details className="group/sent py-1">
      <summary className="flex min-h-7 w-fit max-w-full cursor-default list-none items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">
        <CornerDownRight size={13} aria-hidden="true" className="flex-none" />
        <span className="min-w-0 truncate">{line}</span>
        {at && <time className="flex-none text-caption text-muted-foreground" dateTime={at}>{readTime(at, zone)}</time>}
        <ChevronRight size={12} aria-hidden="true" className="flex-none transition-transform duration-150 group-open/sent:rotate-90" />
      </summary>
      <div className="mt-1.5 rounded-lg border border-border px-3 py-2.5 leading-[1.7]"><Markdown source={body} /></div>
    </details>
  );
}

function Input({ sessionKey, entry, stopped, waits }: { sessionKey: SessionKey; entry: WorkspaceMessage; stopped: boolean; waits: boolean }) {
  const zone = useZone(), called = useCalled();
  const { me, withdraw, held, releasable, ownStop, halting } = useChatActions();
  const places = useContext(Standing);
  const mine = entry.author.kind === "actor" && entry.author.id === me;
  const rise = useRise(mine ? { words: entry.body, said: entry.occurredAt } : null);
  const pictures = usePictures(entry);
  // Held by a stop, everything saved waits. Not picked up after a moment, it waits too.
  const late = useLate(unsaidWait), pending = entry.state === "pending", queued = pending && (waits || held || late), gone = entry.outcome === "cancelled", broke = entry.state === "failed";
  const media = entry.media?.length ? <Media sessionKey={sessionKey} media={entry.media} words={entry.body} align="end" /> : null;
  const waiting = waitReason(entry.blockedCode, entry.blockedReason, releasable, ownStop), wrong = messageFailure(entry.failureReason);
  const line = waitLine(places.get(messageIdOf(entry)), entry.blockedCode, waiting);
  const from = entry.author.kind === "actor" ? called(entry.author.id, entry.author.label) : entry.author.label;
  // Read by the Turn that was running when they were said.
  const went = wentIn(entry) && !pending && !broke && !gone;
  const task = !mine && dispatch.exec(entry.body)?.[1];
  if (task) return <Sent line={`派了任务：${task}`} at={entry.occurredAt} body={entry.body} />;
  if (!mine) return (
    <section aria-label={`${from} 发来`} className="my-2.5 overflow-hidden rounded-lg border border-border">
      <header className="flex items-center gap-2 border-b border-border bg-field px-3 py-1.5 text-label text-text-secondary">
        <CornerDownRight size={13} aria-hidden="true" />{entry.origin?.kind === "run" ? "收到任务" : from}
        {entry.occurredAt && <time className="ml-auto text-caption text-muted-foreground" dateTime={entry.occurredAt}>{readTime(entry.occurredAt, zone)}</time>}
      </header>
      <div className="px-3 py-2.5 leading-[1.7]"><Markdown source={entry.body} pictures={pictures} /></div>
      {media}
    </section>
  );
  const below = <>
    {media}
    {pending && !queued && <p role="status" className="text-label text-text-secondary">正在发</p>}
    {queued && <p role="status" className="flex items-center gap-2 text-label text-text-secondary">
      {!halting && <WayIcon way="queue" size={14} className="text-warning" />}
      <span title={halting ? undefined : line.unsaid || undefined}>{halting ? "停好就送" : line.said}{!halting && line.unsaid && <span className="sr-only">：{line.unsaid}</span>}</span>
      {entry.id.startsWith("message:") && <Withdraw className={quietButton} run={() => withdraw(entry.id.slice("message:".length))} />}
    </p>}
    {/* Under the words only when they did not get through; a Turn that ran and stopped says so where its answer would be. */}
    {broke && !stopped && <p role="alert" className="text-label text-destructive">{entry.turnId ? "送到了，这一轮没做成" : "没有送到"}{wrong ? `：${wrong}` : ""}</p>}
    {gone && <p className="text-caption text-muted-foreground">已撤回</p>}
    {went && <p className="flex items-center gap-1.5 text-label text-running"><Check size={14} aria-hidden="true" />插进这一轮了</p>}
  </>;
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

function Answer({ sessionKey, entry }: { sessionKey: SessionKey; entry: WorkspaceMessage }) {
  useWholeMessage(sessionKey, entry);
  const { offline } = useChatActions(), running = entry.state === "running" && !offline;
  const pictures = usePictures(entry);
  return (
    <article aria-busy={running} className="py-2.5 text-small leading-[1.7]">
      {/* What "复制" reads: the words, without what is drawn under them. */}
      <div data-words=""><Markdown source={entry.body} pictures={pictures} /></div>
      {running && <span aria-label="正在写" role="img" className="writing-mark ml-0.5 inline-block h-[14px] w-[7px] translate-y-[2px] rounded-[1px] bg-running" />}
      {entry.truncated && !running && <p className="text-label text-text-secondary">正在读全文</p>}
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
  const { words, failures } = groupSummary(row.steps, row.running);
  return (
    <div className="flex flex-col items-start gap-1 py-1">
      <button type="button" aria-expanded={row.open} onClick={() => toggle(row.id)}
        className="group/steps flex min-h-7 max-w-full items-center gap-1.5 rounded-sm text-left text-label text-muted-foreground hover:text-foreground">
        <span className="min-w-0 truncate">{words}</span>
        {/* Not red: mostly it only looked for something that is not there. Red is for a Turn that did not get done. */}
        {failures > 0 && <span className="flex-none">· {failures} 步没成</span>}
        <ChevronRight size={12} aria-hidden="true" className={`flex-none transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} />
      </button>
    </div>
  );
}

function mark(step: Step) {
  if (step.state === "running") return { node: <span className="size-[7px] rounded-full bg-running" />, word: "进行中" };
  if (failed(step)) return { node: <X size={13} className="text-destructive" />, word: "失败" };
  if (step.state === "unknown" || step.state === "interrupted") return { node: <CircleHelp size={13} className="text-warning" />, word: "结果未确认" };
  return { node: <Check size={13} className="text-(--role-green)" />, word: "完成" };
}

function StepRow({ row }: { row: Extract<Row, { kind: "step" }> }) {
  const { toggle, readDetail } = useChatActions();
  const { step } = row, kind = stepKind(step), state = mark(step), thought = step.kind === "reasoning", openFile = useContext(OpenFile);
  const files = step.kind === "tool" ? step.files : undefined;
  const openable = thought || !!files?.length || step.kind === "tool" && step.detailAvailable;
  const onToggle = () => {
    if (!row.open && step.kind === "tool" && !files?.length && !row.detail) readDetail(row.sessionKey, step);
    toggle(row.id);
  };
  const trail = (
    <>
      {step.kind === "tool" && step.changeTotals && <span className="flex-none text-caption"><span className="text-(--role-green)">+{step.changeTotals.added}</span> <span className="text-destructive">−{step.changeTotals.removed}</span></span>}
      {step.kind === "tool" && step.exitCode !== null && step.exitCode !== 0 && <span className="flex-none text-caption text-destructive">退出码 {step.exitCode}</span>}
      {step.kind === "tool" && step.durationMs !== null && <span className="flex-none text-caption text-muted-foreground">{duration(step.durationMs)}</span>}
      {row.live && timed(step) && <Elapsed since={step.occurredAt} />}
      {openable ? <ChevronRight size={12} aria-hidden="true" className={`flex-none text-muted-foreground transition-transform duration-150 ${row.open ? "rotate-90" : ""}`} /> : <span className="w-3 flex-none" />}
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
        {thought ? <div className="text-label leading-[1.7] text-text-secondary"><Markdown source={step.body} /></div>
          : files?.length ? <ul className="overflow-hidden rounded-lg border border-border">
            {files.map((file, index) => {
              const said = <>
                <FileText size={13} aria-hidden="true" className="flex-none text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono group-hover/file:underline">{file.path ?? "项目外的文件"}</span>
                <span className="flex-none text-caption text-(--role-green)">+{file.added}</span><span className="flex-none text-caption text-destructive">−{file.removed}</span>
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
      <button type="button" className={quietButton} onClick={() => readDetail(row.sessionKey, row.step)}>重读</button></p>
  );
  const block = (title: string, body: string, tone = "text-foreground") => (
    <figure className="overflow-hidden rounded-lg border border-border bg-field">
      <figcaption className="border-b border-border px-3 py-1 text-caption text-muted-foreground">{title}</figcaption>
      <pre tabIndex={0} className={`max-h-[240px] select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-label leading-[1.55] [overflow-wrap:anywhere] ${tone}`}>{body}</pre>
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
const recordNames: Record<string, string> = { "Context compacted": "它整理了一次记忆，更早的细节可能记不全", Image: "看了一张图", "Image generation": "画了一张图",
  "Subagent activity": "子任务在进行", "Review started": "开始复查", "Review ended": "复查结束" };
/** A plan as the native source writes it: "1. [inProgress] step". */
const planLine = /^\d+\.\s\[(pending|inProgress|completed|unknown)\]\s(.+)$/;

function Plan({ body }: { body: string }) {
  const lines = body.split("\n").map(line => line.trim());
  const steps = lines.flatMap(line => { const match = planLine.exec(line); return match ? [{ state: match[1]!, words: match[2]! }] : []; });
  const rest = lines.filter(line => !planLine.test(line)).join("\n").trim();
  const done = steps.filter(step => step.state === "completed").length;
  return (
    <section aria-label="计划" className="my-2.5 rounded-lg border border-border px-4 py-3">
      <h3 className="flex items-baseline gap-2 font-semibold">计划{steps.length > 0 && <span className="text-caption font-normal text-muted-foreground">{done} / {steps.length}</span>}</h3>
      {rest && <div className="mt-2 text-small leading-[1.7]"><Markdown source={rest} /></div>}
      {steps.length > 0 && <ol className="mt-2 flex flex-col gap-1.5">
        {steps.map((step, index) => <li key={index} className="flex items-center gap-2.5 text-label">
          <span aria-hidden="true" className="flex w-4 flex-none justify-center">
            {step.state === "completed" ? <Check size={13} className="text-(--role-green)" /> : <span className={`size-[7px] rounded-full ${step.state === "inProgress" ? "bg-running" : "bg-idle"}`} />}
          </span>
          <span className="sr-only">{step.state === "completed" ? "完成" : step.state === "inProgress" ? "进行中" : "未开始"}：</span>
          <span className={step.state === "pending" ? "text-text-secondary" : "text-foreground"}>{step.words}</span>
        </li>)}
      </ol>}
    </section>
  );
}

function RecordRow({ sessionKey, entry }: { sessionKey: SessionKey; entry: WorkspaceRecord }) {
  if (entry.kind === "plan") return <Plan body={entry.body} />;
  const media = entry.media?.length ? <Media sessionKey={sessionKey} media={entry.media} words={entry.body} /> : null;
  if (entry.kind === "question" || entry.kind === "artifact") return (
    <div className="py-2.5 text-small leading-[1.7]"><Markdown source={entry.body} />{media}</div>
  );
  const name = entry.page ? `发布了一个页面：${entry.page.title}` : recordNames[entry.label];
  // A record with no words for it is left out; its pictures, if any, are not.
  if (!name) return media;
  return (
    <div className="flex flex-col items-start py-1">
      <p className="flex min-h-7 items-center gap-2 text-label text-muted-foreground">
        <span aria-hidden="true" className="size-[5px] flex-none rounded-full bg-idle" />
        <span>{name}</span>
        {entry.imageName && <span className="font-mono text-caption">{entry.imageName}</span>}
      </p>
      {media}
    </div>
  );
}

/** The same thing tried again is one line with how often, newest last. */
const times = (tried: Step[]): Map<string, number> => tried.reduce((seen, step) => {
  const target = stepTarget(step), count = seen.get(target) ?? 0;
  seen.delete(target);
  return seen.set(target, count + 1);
}, new Map<string, number>());

/** A Turn that did not get done. `latest`: given to the one nothing has followed, which says what happens now and has the button. */
function Failure({ row, latest }: { row: Extract<Row, { kind: "failure" }>; latest: Latest | null }) {
  const { turn, tried, last } = row, { byYou, sessionId } = useChatActions(), settles = useSettles(), openFile = useContext(OpenFile);
  // An older one is history: what it was about, and nothing to do or to wait for.
  const card = latest?.card ?? cardOf(null, row, byYou.has(turn.id))!;
  const own = card.mark === "amber" && !turn.failure, failure = turn.failure, hold = latest?.hold ?? null;
  const said = failure ? [failure.summary, failure.message, failure.httpStatus ? `HTTP ${failure.httpStatus}` : null, failure.providerCode].filter(Boolean).join("\n") : "";
  return (
    <section ref={settles} aria-label="这一轮停了" className="my-2.5 flex flex-col gap-3 rounded-lg border border-line-strong p-3.5">
      <CardHead card={card} go={latest?.go ?? null} watch={!!latest?.boxed} now={!!latest} />
      {/* One's own stop: how far it had got, by its own last words and by what it changed. Its steps are above, and a command says neither. */}
      {own && row.said && <p className="flex min-w-0 items-start gap-2"><Quote size={13} role="img" aria-label="停下前说的" className="mt-[5px] flex-none text-muted-foreground" /><span className="line-clamp-2 min-w-0" title={row.said}>{row.said}</span></p>}
      {own && row.changed > 0 && <Changed count={row.changed} open={latest && openFile ? () => openFile(null) : null} />}
      {/* Where it stopped. A last step that did not pass is in the list below already. */}
      {last && !failed(last) && !own && <p className="flex min-w-0 items-center gap-2 text-label"><span className="flex-none text-muted-foreground">停在{stepVerbs[stepKind(last)]}</span><span className="min-w-0 truncate font-mono">{stepTarget(last)}</span></p>}
      {!own && tried.length > 0 && <ul aria-label="没过的步骤" className="overflow-hidden rounded-md border border-border">
        {[...times(tried)].slice(-3).map(([target, count]) => <li key={target} className="flex items-center gap-2.5 border-t border-border px-3 py-1.5 text-label first:border-t-0">
          <X size={13} aria-hidden="true" className="flex-none text-destructive" />
          <span className="min-w-0 flex-1 truncate font-mono">{target}</span>
          {count > 1 && <span className="flex-none text-caption text-muted-foreground">{count} 次</span>}
        </li>)}
      </ul>}
      {latest && card.line && <p role={hold?.state === "released" ? "status" : undefined}>{card.line}</p>}
      {/* The Turn is over; what it started need not be. */}
      {latest && turn.state === "interrupted" && sessionId && <StillRunning sessionId={sessionId} last={last} />}
      {latest && !hold && card.button === "say" && <div className="flex">
        <button type="button" disabled={latest.said} onClick={() => latest.answer("换一种办法做，先用一句话说打算怎么做。")}
          className="flex h-[30px] items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected disabled:opacity-50">换一种办法</button>
      </div>}
      {said && <details className="group/said">
        <summary className="flex w-fit cursor-default list-none items-center gap-1.5 rounded-sm text-label text-text-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">
          看详情<ChevronRight size={12} aria-hidden="true" className="transition-transform duration-150 group-open/said:rotate-90" />
        </summary>
        <pre tabIndex={0} className="mt-2 max-h-[160px] select-text overflow-auto whitespace-pre-wrap rounded-md bg-field px-3 py-2 font-mono text-label text-text-secondary [overflow-wrap:anywhere]">{said}</pre>
      </details>}
    </section>
  );
}

/** How many files the stopped Turn changed. `open`: the changes beside the chat, which are those of the latest Turn; null: they are not to be had, or are of a later one. */
function Changed({ count, open }: { count: number; open: (() => void) | null }) {
  const words = <><GitCompare size={13} aria-hidden="true" className="flex-none text-muted-foreground" />改了 {count} 个文件</>;
  return open ? <button type="button" onClick={open} className="flex w-fit items-center gap-2 rounded-sm text-label hover:text-foreground hover:underline">{words}<ChevronRight size={12} aria-hidden="true" className="text-muted-foreground" /></button>
    : <p className="flex items-center gap-2 text-label">{words}</p>;
}

/** Held with no stopped Turn to say it on. */
function Held({ latest }: { latest: Latest }) {
  const { card, go, boxed } = latest;
  // Why it stands is not read yet: the mark that turns, and no card drawn round nothing.
  if (!card.title) return <div className="my-2.5"><CardHead card={card} go={null} watch={false} now /></div>;
  return (
    <section aria-label="停住了" className="my-2.5 flex flex-col gap-3 rounded-lg border border-line-strong p-3.5">
      <CardHead card={card} go={go} watch={boxed} now />
      {card.line && <p>{card.line}</p>}
    </section>
  );
}

/** A command of the stopped Turn that is still at work, on the service's word; or may be, where it could not tell and the Turn left one unfinished. */
function StillRunning({ sessionId, last }: { sessionId: string; last: Step | null }) {
  const { data, again } = useSceneRead(sessionId, { name: "changes", range: "turn" });
  const undo = data?.undo, reason = undo && !undo.available ? undo.reason : null;
  // Asked a moment after the Turn ended, the service may not have written it down as over yet.
  const early = !!reason?.startsWith("这一轮还在跑");
  useEffect(() => {
    if (!early) return;
    const timer = setTimeout(again, 1000);
    return () => clearTimeout(timer);
  }, [early, again, data]);
  // Only a step the Turn left unfinished lends its name: one that had ended is not what still runs.
  const command = last?.kind === "tool" && last.nativeKind === "commandExecution" && last.state !== "completed" && last.state !== "failed" ? last.preview : null;
  const sure = !!reason?.startsWith("它开的命令还在跑");
  // Only where the service could not tell whether it stopped: any other reason there is nothing to take back says nothing of the command.
  const unsure = !!reason?.startsWith("没看清它开的命令停没停");
  const left = unsure ? command : null;
  if (!sure && !left) return null;
  return <p role="status" title={sure ? reason! : undefined} className="flex min-w-0 items-center gap-2 text-label">
    <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${sure ? "bg-running" : "bg-idle"}`} />
    <span className="min-w-0 truncate">{sure ? command ? `${command} 还在跑` : "它开的命令还在跑" : `${left} 可能还在跑`}</span>
  </p>;
}

function ReceiptRow({ receipt }: { receipt: Receipt }) {
  const zone = useZone();
  if (receipt.withdrawn) return <Bubble tone="gone" below={<p className="text-caption text-muted-foreground">已撤回</p>}><Said text={receipt.question} /></Bubble>;
  return (
    <div className="my-2 flex items-center gap-2.5 rounded-lg border border-border px-3 py-2">
      <Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" />
      <span className="min-w-0 flex-1 truncate text-text-secondary">{receipt.question}</span>
      <span className="flex-none font-semibold">{receipt.answer}</span>
      <time className="flex-none text-caption text-muted-foreground" dateTime={receipt.at}>{readTime(receipt.at, zone)}</time>
    </div>
  );
}

function Working({ row }: { row: Extract<Row, { kind: "working" }> }) {
  const ran = useElapsed(row.since), worked = useRef(false);
  // Done while this line was looked at: it settles down. Done before: it is found at rest.
  if (row.state !== "done") worked.current = true;
  return <WorkingLine state={row.state} doing={row.doing} target={row.target} ran={row.since ? ran : null} still={!worked.current} />;
}
