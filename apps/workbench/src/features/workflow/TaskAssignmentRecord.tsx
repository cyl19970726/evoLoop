import { useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import type { MutationContext } from "../../shared/ActionForm";
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { RuntimeRecordEvent } from "@evoloop/contracts/runtime";
import { StatusTag } from "@evoloop/ui";
import { projectQueryOptions, useProjectQuery } from "../../shared/query";
import { runtimeClient } from "../../shared/runtimeClient";
import { sessionClient } from "../../shared/sessionClient";
import { ResponsibleName, RoleName } from "../../shared/ui/RecordName";
import { sessionHref } from "../sessions";
import { SessionLabel, TaskActor } from "./TaskActor";
import { useTaskWho } from "./TaskAgentBlock";
import { assignmentKey, type Read } from "./taskFactsPresentation";
import { usedDespiteFailedCheck, whoReasonText } from "./taskSidePresentation";
import { currentDelivery } from "./taskExperience";
import { assignmentRecordMeaning, assignmentRounds, assignmentRunWindow, assignmentTime, couldStartInAssignment, runInAssignment,
  stoppedReason, type AssignmentRound, type AssignmentRun } from "./assignmentRecordPresentation";
import { taskOrigin } from "./taskOrigin";

const link = "w-fit text-primary hover:underline";
const quiet = "text-caption text-text-secondary";
const collapsed = "cursor-pointer rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]";

function RecordSteps({ projectId, round, runs, complete, stoppedAt, cause }: {
  projectId: string; round: AssignmentRound; runs: AssignmentRun[]; complete: boolean; stoppedAt?: RuntimeRecordEvent | undefined; cause?: string;
}) {
  const target = round.rows[0]!;
  const recipient = <SessionLabel projectId={projectId} id={assignmentKey(target)} />;
  const { dispatch, receipt, release } = round;
  const accepted = receipt?.ack;
  const items: { label: string; at?: string | undefined; text: ReactNode; key?: string }[] = [
    { label: "派出", at: dispatch?.updatedAt, text: dispatch ? <><TaskActor projectId={projectId} actor={dispatch.actorId} /> 派给{recipient}</> : <>派给{recipient}</> },
    { label: "接手", at: accepted?.at, text: accepted ? accepted.method === "direct"
      ? <>{recipient}本人确认</> : <><TaskActor projectId={projectId} actor={accepted.observerActorId} />记录{recipient}已接手</>
      : receipt ? "已接手" : "没有确认记录" },
  ];
  for (const { run, start, end } of runs) {
    items.push({ key: run.id, label: "开工", at: start.createdAt, text: <>开始运行
      {end && end !== stoppedAt && <>，<time dateTime={end.createdAt}>{assignmentTime(end.createdAt)}</time> 结束</>}</> });
  }
  if (!runs.length && !complete && (!release || receipt)) items.push({ label: "开工", text: "开工记录暂时没读到" });
  if (release) {
    const returned = release.reason.startsWith("Returned by the Session:");
    items.push({ label: returned ? "退回分派" : "释放分派", at: release.updatedAt,
      text: <><TaskActor projectId={projectId} actor={release.actorId} />{returned ? "退回了这次分派" : "释放了这次分派"}</> });
  }
  if (stoppedAt) items.push({ label: "停下", at: stoppedAt.createdAt, text: cause });
  return <ol className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-[repeat(auto-fit,minmax(130px,1fr))]" data-assignment-round="">
    {items.map(item => <li key={item.key ?? item.label} className="flex min-w-0 gap-2 rounded-md border border-border/70 px-2.5 py-2">
      <span aria-hidden="true" className={item.at ? "mt-1 text-primary" : "mt-1 text-muted-foreground"}>{item.at ? "●" : "○"}</span>
      <div className="min-w-0"><p className={`m-0 ${quiet}`}>{item.label}</p>
        {item.at && <time className="text-label font-medium text-foreground tabular-nums" dateTime={item.at}>{assignmentTime(item.at)}</time>}
        <p className={`m-0 break-words ${quiet}`}>{item.text}</p></div>
    </li>)}
  </ol>;
}

export function TaskAssignmentRecord({ context, detail, work, runtimeHref }: {
  context: MutationContext; detail: TaskDetail; work: Read<LeaderWorkTask | null>; runtimeHref: string;
}) {
  const { projectId, principal } = context;
  const task = detail.task;
  const who = useTaskWho(projectId, task, work);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const history = useProjectQuery(projectId, ["task", task.id, "assignment-record-history", who.assignment?.version], async signal => {
    const client = sessionClient("", projectId);
    const items = [], seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await client.assignmentHistory(task.id, cursor, signal);
      if (!Array.isArray(page?.items) || page.items.some(item => item.projectId !== projectId || item.taskId !== task.id))
        throw new Error("分派记录与当前任务不符");
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error("没有读全历次分派");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }, { enabled: who.assignmentState === "ready", retry: false });
  const latestRun = who.projection?.latestRun;
  const client = runtimeClient("", projectId);
  const runList = useProjectQuery(projectId, ["runtime", "task", task.id, "runs", latestRun?.runId, latestRun?.state], async () => {
    const runs = await client.runs(task.id);
    if (!Array.isArray(runs) || runs.some(run => run?.projectId !== projectId || run.taskId !== task.id ||
      typeof run.id !== "string" || typeof run.sessionId !== "string" ||
      typeof run.createdAt !== "string" || typeof run.updatedAt !== "string") ||
      (latestRun && !runs.some(run => run.id === latestRun.runId))) throw new Error("没有读全这项任务的运行");
    return runs;
  }, { enabled: who.assignmentState === "ready", retry: false });
  const records = history.isSuccess ? history.data : [];
  const currentIncluded = !who.assignment || records.some(item => item.version === who.assignment!.version);
  const rounds = assignmentRounds(currentIncluded || !who.assignment ? records : [...records, who.assignment]);
  const [current, ...earlier] = rounds;
  const target = current?.rows.at(-1);
  const versions = new Set(records.map(row => row.version));
  const allRead = history.isSuccess && currentIncluded && versions.size === records.length &&
    records.every(row => row.version >= 1 && row.version <= records.length) && (!who.assignment || records.length === who.assignment.version);
  const candidates = (earlierOpen ? rounds : rounds.slice(0, 1)).map((round, index) => {
    const window = assignmentRunWindow(round, rounds[index - 1]);
    return window && runList.isSuccess ? runList.data.filter(run => couldStartInAssignment(run, window)) : [];
  });
  const eventRuns = [...new Map(candidates.flat().map(run => [run.id, run])).values()];
  const eventReads = useQueries({ queries: eventRuns.map(run => projectQueryOptions(projectId, ["runtime", "run", run.id, "events", run.version], async () => {
    const events = await client.events(run.id);
    if (!Array.isArray(events) || !events.some(event => event.projectId === projectId && event.runId === run.id &&
      event.sessionId === run.sessionId && event.nativeTurnId === run.nativeTurnId && event.kind === "run.bound"))
      throw new Error("没有读到运行的开工记录");
    return events;
  }, { retry: false })) });
  const eventsByRun = new Map(eventRuns.map((run, index) => [run.id, eventReads[index]]));
  const readings = candidates.map((runs, index) => {
    const round = rounds[index]!;
    const matched = runs.flatMap(run => {
      const read = eventsByRun.get(run.id);
      if (!read?.isSuccess) return [];
      const linked = runInAssignment(round, rounds[index - 1], run, read.data);
      return linked ? [linked] : [];
    });
    return { runs: matched, complete: allRead && runList.isSuccess && runs.every(run => eventsByRun.get(run.id)?.isSuccess) };
  });
  const currentRead = readings[0] ?? { runs: [], complete: false };
  const activeRun = latestRun ? currentRead.runs.find(item => item.run.id === latestRun.runId) : currentRead.runs.at(-1);
  const { run: effectiveRun, start, end } = activeRun ?? {};
  const category = effectiveRun?.failureCategory ?? /\bcategory=([a-z][a-z0-9_]+)\b/u.exec(end?.detail ?? "")?.[1];
  const stopped = effectiveRun && (effectiveRun.state === "failed" || effectiveRun.state === "interrupted") && !!end;
  const moving = who.reason.kind === "moving" && !stopped;
  const waiting = who.awaitingConfirmation && !start;
  const confirmed = !!start || who.confirmed === true;
  const recipient = target ? <SessionLabel projectId={projectId} id={assignmentKey(target)} /> : null;
  const role = who.projection?.responsible;
  const responsible = role?.kind === "role" && role.id ? <RoleName projectId={projectId} roleId={role.id} />
    : who.projection ? <ResponsibleName item={who.projection} projectId={projectId} /> : recipient;
  const phase = who.projection?.phase;
  const mixedResult = usedDespiteFailedCheck(currentDelivery(detail), detail.observations ?? []);
  const next = phase === "rework" && responsible ? mixedResult
    ? <>本轮成果已使用，交付检查没通过。下一步由{responsible}补齐条件并重新交付。</>
    : <>下一步由{responsible}返工并重新交付。</>
    : phase === "awaiting_acceptance" && responsible ? <>下一步由{responsible}验收。</>
      : phase === "awaiting_close" && responsible ? <>下一步由{responsible}关闭任务。</>
        : phase === "awaiting_release" && responsible ? <>下一步由{responsible}发布。</>
          : (moving || phase === "awaiting_delivery") && recipient ? <>下一步由{recipient}完成并交付。</> : null;
  const cause = stoppedReason(category, end?.detail);

  return <div className="mt-3 flex min-w-0 flex-col gap-4 text-label">
    <div className="space-y-1.5 rounded-lg bg-raised/70 p-3">
      <div className="flex flex-wrap items-center gap-2"><span className={quiet}>现在还要不要确认</span>
        {moving ? <StatusTag tone="progress" label="正在做" /> : stopped ? <StatusTag tone="blocked" label="停住了" />
          : waiting ? <StatusTag tone="waiting" label="等接手" /> : null}</div>
      <p className="m-0 font-medium text-foreground" data-assignment-now="">
        {who.closed ? "不用确认。这项任务已经关闭。" : moving ? <>不用确认。{recipient}正在做。</>
          : stopped ? <>不用确认。{recipient}已接手并开了工，后来停下了。</>
            : waiting ? <>要。{who.reason.kind === "not-acknowledged" ? whoReasonText(who.reason) : <>正在等{recipient}确认接手。</>}</>
              : confirmed ? <>不用确认。{recipient}已接手。</>
                : who.assignmentState === "failed" ? "接手记录暂时未读到。"
                  : who.assignmentState === "loading" || who.reason.kind === "checking" ? "正在读取接手记录…"
                    : who.assignment && !who.live ? "不用确认。这次分派已经释放。"
                      : target ? "目前没有读到需要确认这次分派的依据。" : "目前没有分派记录。"}</p>
      {stopped && end && <p className={`m-0 ${quiet}`}>{assignmentTime(end.createdAt)} 停下。{cause}。</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-secondary">
        {waiting ? <>下一步由{recipient}本人确认接手。<a className={link} href={runtimeHref}>确认接手</a></> : next}
        {who.key && !waiting && <a className={link} href={sessionHref(projectId, who.key, taskOrigin(projectId, task, principal.actorId))}>进入对话</a>}
      </div>
    </div>
    {history.isError && <p className={`m-0 ${quiet}`}>历次分派暂时未读全。</p>}
    {current && <div className="space-y-2">
      <p className={`m-0 font-medium ${quiet}`}>最近一次分派 · {allRead ? "一共" : "已读到"} {rounds.length} 次 · 北京时间</p>
      <RecordSteps projectId={projectId} round={current} {...currentRead} stoppedAt={stopped ? end : undefined} cause={cause} />
    </div>}
    {earlier.length > 0 && <details data-assignment-earlier="" className="text-text-secondary" onToggle={event => setEarlierOpen(event.currentTarget.open)}>
      <summary className={collapsed}>更早的 {earlier.length} 次分派</summary>
      {earlierOpen && <div className="mt-3 flex flex-col gap-3">{earlier.map((round, index) => <RecordSteps key={round.rows[0]!.version}
        projectId={projectId} round={round} {...readings[index + 1]!} />)}</div>}
    </details>}
    {(current || effectiveRun) && <details data-assignment-diagnostics="" className="min-w-0 border-t border-border pt-3">
      <summary className={`${collapsed} text-text-secondary`}>排查信息 <span className={quiet}>原始编号和系统原句</span></summary>
      <ul className="m-0 mt-3 list-none space-y-2 p-0 text-caption [overflow-wrap:anywhere]">
        {current?.rows.map(row => <li key={row.version} className="rounded-md bg-muted/30 p-2">
          <p className="m-0 font-medium text-foreground">{assignmentRecordMeaning(row)}</p>
          <p className="m-0 text-text-secondary">{assignmentTime(row.updatedAt)} · 第 {row.version} 版 · {row.state} · {row.taskRevisionId}</p>
          <p className="m-0 text-text-secondary">{row.reason}</p>
        </li>)}
        {effectiveRun && <li className="rounded-md bg-muted/30 p-2">
          <p className="m-0 font-medium text-foreground">这次运行{stopped ? "记下了停止" : moving ? "正在进行" : "的原始记录"}{stopped && category ? `，${cause}` : ""}</p>
          <p className="m-0 text-text-secondary">{effectiveRun.id} · {effectiveRun.sessionId}{category && ` · ${category}`}</p>
          {end && <p className="m-0 text-text-secondary">{end.detail}</p>}
        </li>}
      </ul>
    </details>}
  </div>;
}
