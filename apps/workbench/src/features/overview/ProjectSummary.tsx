import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Button, Icon, Notice, cardSurface, cn } from "@evoloop/ui";
import type { Task, TaskDetail } from "@evoloop/contracts";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { ResidentQueue } from "@evoloop/contracts/queues";
import { api, errorText, request, type TaskTimingView } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { currentPath } from "../../shared/navigation";
import { queueClient } from "../../shared/queueClient";
import { date, href } from "../../shared/ui/shared";
import { ContextPanelContent } from "../../shared/ui/ContextPanel";
import { isRoleOwnerId, readOwnerRole } from "../../shared/ownerRole";
import { nameText } from "../../shared/workPresentation";
import { roleStateText, roleTakesWork } from "../../shared/rolePresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { SessionName } from "../../shared/ui/RecordName";
import { holdText, scheduledEmptyText, timingWaitText, unsettledRunText } from "./overviewPresentation";
import { scanProjectTasks, selectSummary, taskMatchesQueue, type SummaryItem } from "./summary";
import { visibleWorkGroups, type WorkTaskStatus } from "../../shared/workStatusPresentation";
import { formatScheduled, inboxKeys, nextTimingLabel, repeatLabel } from "../workflow";

import { ProjectContext } from "./ProjectContext";
import { LatestReviewLink } from "./OverviewTop";
import { useBriefParam, useTodayKey } from "./briefReads";
import { dotDate, weekdayOf } from "./todayPresentation";
import type { ReceiptFacts } from "../settings";

// The first key part (after the project) of the reads 重新读取 starts that this page shows: the briefs, the list 等你处理的 (not the 30 s poll of the
// runtime holds), the latest review and the milestones ("journey", features/stages/stagesRead.ts).
const rereadScopes = new Set<unknown>(["today", "overview", "journey", inboxKeys.acceptance[0], inboxKeys.impacts[0], inboxKeys.decisions("")[0]]);

const BriefReader = React.lazy(() => import("./BriefReader"));

interface Snapshot {
  scope: string;
  queues: ResidentQueue[];
  activeTasks: Task[];
  scheduled: { task: Task; timing: TaskTimingView }[];
  timingReadFailed: number;
  timingScanLimited: boolean;
  taskScan: { total: number; truncated: boolean; pages: number };
  tasks: Record<string, Task>;
  roles: Record<string, RoleRecord>;
  statuses: Record<string, WorkTaskStatus>;
  statusError: string;
  failedNames: number;
  observedAt: string;
}
// A name that the summary read could not get back; the identifier stays in the item's source layer.
const unreadRole = nameText("职责", { state: "failed" });
const unreadTask = nameText("任务", { state: "failed" });

async function readSnapshot(token: string, projectId: string, scope: string, signal: AbortSignal): Promise<Snapshot> {
  const [queues, scan] = await Promise.all([
    queueClient(token, projectId).list(),
    scanProjectTasks(projectId, cursor => api(token).tasks(projectId, cursor), signal),
  ]);
  if (signal.aborted) throw new Error("读取已取消");
  if (queues.some(queue => queue.projectId !== projectId || queue.entries.some(entry => entry.projectId !== projectId || entry.queueId !== queue.id)))
    throw new Error("队列响应与当前项目不符");
  const selection = selectSummary(queues);
  const entries = [...selection.current, ...selection.next, ...selection.held];
  const activeTasks = scan.items.filter(task => task.state === "in_progress");
  const timingCandidates = scan.items.filter(task => task.state === "todo" || task.state === "in_progress");
  const timingScanLimited = scan.truncated || timingCandidates.length > 60;
  const scheduled: { task: Task; timing: TaskTimingView }[] = [];
  let timingReadFailed = 0, timingCursor = 0;
  async function readTiming() {
    while (!signal.aborted && timingCursor < Math.min(60, timingCandidates.length)) {
      const task = timingCandidates[timingCursor++]!;
      try {
        const timing = await api(token).taskTiming(projectId, task.id);
        if (timing) scheduled.push({ task, timing });
      } catch { if (!signal.aborted) timingReadFailed++; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, timingCandidates.length) }, () => readTiming()));
  if (signal.aborted) throw new Error("读取已取消");
  scheduled.sort((a, b) => Date.parse(a.timing.executeAtUtc) - Date.parse(b.timing.executeAtUtc));
  let statuses: Record<string, WorkTaskStatus> = {}, statusError = "";
  if (activeTasks.length) {
    const chunks: Task[][] = [];
    for (let at = 0; at < activeTasks.length; at += 50) chunks.push(activeTasks.slice(at, at + 50));
    let nextChunk = 0, failed = false;
    await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, async () => {
      while (!signal.aborted && nextChunk < chunks.length) {
        const chunk = chunks[nextChunk++]!;
        try {
          const result = await api(token).workStatuses(projectId, chunk.map(task => task.id));
          for (const item of result.items) statuses[item.taskId] = item;
        } catch { failed = true; }
      }
    }));
    if (signal.aborted) throw new Error("读取已取消");
    if (failed) statusError = "部分任务的工作分类暂不可读";
  }
  const classified = visibleWorkGroups(activeTasks, statuses, !!statusError && !Object.keys(statuses).length);
  const shownActive = [...classified.primary.slice(0, 12), ...classified.unknown.slice(0, 3), ...classified.cognition.slice(0, 3)];
  const tasks: Record<string, Task> = Object.fromEntries(scan.items.map(task => [task.id, task]));
  const taskIds = [...new Set(entries.map(item => item.entry.taskId))].filter(id => !tasks[id]);
  const roleIds = [...new Set([...entries.map(item => item.entry.roleId), ...shownActive.map(task => task.owner)])].filter(isRoleOwnerId);
  const base = `/api/projects/${encodeURIComponent(projectId)}`;
  const work = [
    ...taskIds.map(id => ({ kind: "task" as const, id })),
    ...roleIds.map(id => ({ kind: "role" as const, id })),
  ];
  const roles: Record<string, RoleRecord> = {};
  let cursor = 0, failedNames = 0;
  async function worker() {
    while (!signal.aborted && cursor < work.length) {
      const item = work[cursor++]!;
      try {
        if (item.kind === "task") {
          const result = await request<TaskDetail>(token, `${base}/tasks/${encodeURIComponent(item.id)}`, 15000, { signal });
          if (result.task.projectId !== projectId || result.task.id !== item.id) throw new Error("任务响应不匹配");
          tasks[item.id] = result.task;
        } else {
          roles[item.id] = await readOwnerRole(token, projectId, item.id, signal);
        }
      } catch { if (!signal.aborted) failedNames++; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, work.length) }, () => worker()));
  if (signal.aborted) throw new Error("读取已取消");
  return { scope, queues, activeTasks: shownActive, scheduled, timingReadFailed, timingScanLimited,
    taskScan: { total: activeTasks.length, truncated: scan.truncated, pages: scan.pages },
    tasks, roles, statuses, statusError, failedNames, observedAt: new Date().toISOString() };
}

const muted = "text-caption text-muted-foreground";
const link = "text-foreground hover:underline";

function ActiveTaskItem({ task, snapshot, projectId }: { task: Task; snapshot: Snapshot; projectId: string }) {
  const roleOwner = isRoleOwnerId(task.owner);
  const role = roleOwner ? snapshot.roles[task.owner] : undefined;
  const owner = role?.proposal.title?.trim() || (roleOwner ? unreadRole : task.owner || "负责人未登记");
  const run = unsettledRunText(snapshot.statuses[task.id]?.unsettledRunState);
  return <li className="flex flex-col gap-0.5 border-t border-border py-2.5 first:border-t-0">
    <a href={href(projectId, "task", task.id)} className={cn("text-small font-medium", link)}>{task.title?.trim() || unreadTask}</a>
    <span className={muted}>负责人 {role ? <a href={href(projectId, "roles")} className="hover:underline">{owner}</a> : <span title={roleOwner ? task.owner : undefined}>{owner}</span>}
      {role && !roleTakesWork(role.state) && ` · 职责当前为${roleStateText(role.state)}，请核对分工`}
      {run && ` · ${run}`}</span>
  </li>;
}

function QueueItem({ item, snapshot, projectId, kind }: { item: SummaryItem; snapshot: Snapshot; projectId: string; kind: "current" | "next" | "held" }) {
  const { entry, queue } = item;
  const task = snapshot.tasks[entry.taskId];
  const validTask = taskMatchesQueue(task, entry);
  const taskName = task?.title?.trim() || unreadTask;
  const role = snapshot.roles[entry.roleId];
  const roleName = role?.proposal.title || unreadRole;
  const taskLink = href(projectId, "task", entry.taskId);
  const sessionKey = `owned:${entry.sessionId}`;
  const sessionLink = `${href(projectId, "sessions")}?session=${encodeURIComponent(sessionKey)}`;
  const note = "rounded-md bg-warning-soft px-2 py-1 text-caption text-text-secondary";
  return <li className="flex flex-col gap-1 border-t border-border py-2.5 first:border-t-0">
    <a href={taskLink} className={cn("text-small font-medium", link)}>{taskName}</a>
    <span className={muted}><a href={href(projectId, "roles")} className="hover:underline">{roleName}</a> · <a href={sessionLink} className="hover:underline"><SessionName projectId={projectId} sessionKey={sessionKey} /></a></span>
    <span className={muted}>{kind === "current" ? "队列已领取／占用；实际执行状态请进原任务核对" : kind === "next" ? "下一顺位；启动仍须通过依赖、授权和智能体校验" : holdText(entry.holdCode)}</span>
    {!validTask && <span role="status" className={note}>任务负责人、状态或固定修订未核对一致；请以<a href={taskLink} className="underline">原任务</a>为准。</span>}
    {role && !roleTakesWork(role.state) && <span role="status" className={note}>承接职责当前为{roleStateText(role.state)}，不能按正常承接理解；请核对<a href={href(projectId, "roles")} className="underline">分工记录</a>。</span>}
    {kind === "held" && entry.holdCode === "awaiting_acceptance" && <span className={muted}>待指定的消费者使用与验收；领取不代表验收完成。<a href={`${taskLink}?tab=runtime`} className="underline">核对原任务协作与交付</a></span>}
    {queue.adoptedVersion !== queue.version && <span className={muted}>队列 v{queue.version} 尚未采纳当前顺序。</span>}
    <FullIdentifiers rows={[
      { label: "任务", value: entry.taskId }, { label: "职责", value: entry.roleId }, { label: "智能体", value: entry.sessionId },
      { label: "指定消费者", value: entry.consumerId },
      ...kind === "held" ? [{ label: "暂停原因原文", value: entry.holdReason, text: true }] : [],
    ]} />
  </li>;
}

function PanelSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section aria-label={title} className="flex flex-col gap-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
    <h2 className="text-figure font-semibold text-foreground">{title}</h2>
    {children}
  </section>;
}

/**
 * 今天 (`/overview`): the day, 今日简报, 等你处理的 (the complete list), 结果是否有效, the 里程碑 table, then what the organisation handles itself and the
 * work in progress. `?brief=<文档>` shows one brief in the center instead; the page behind it stays as it was read.
 * 重新读取 rereads everything the page shows and nothing else: the page's own two reads, the list 等你处理的, the briefs, the latest review and the
 * milestones (`rereadScopes`, which also light the button), and the 调度动态, the runtime holds, the names in the rows and 团队现在; pages kept behind
 * this one do not read again for it.
 */
export function ProjectSummary({ context, receipts, refresh, active, flowGlance }: { context: MutationContext; receipts: readonly ReceiptFacts[]; refresh: number; active: boolean; flowGlance?: React.ReactNode }) {
  const { token, projectId } = context;
  const brief = useBriefParam();
  const todayKey = useTodayKey();
  const scope = `${projectId}:${token}`;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reread, setReread] = useState(0);
  const [contextReading, setContextReading] = useState(false);
  // The reads of the page that 重新读取 starts, other than this component's own: counted by key, so a background poll never lights the button.
  const onPage = React.useCallback((key: readonly unknown[]) => key[0] === "project" && key[1] === projectId && rereadScopes.has(key[2]), [projectId]);
  const fetching = useIsFetching({ predicate: query => onPage(query.queryKey) }) > 0;
  // 重新读取 rereads what this page shows (its own two reads and the reads named above), not every read of the project: pages that were visited and
  // are kept behind this one do not read again for it. A write still makes every read stale (context.onChanged).
  const client = useQueryClient();
  const rereadPage = () => {
    setReread(value => value + 1);
    // Also the rest of what the page shows: the 调度动态 folded in 组织自己在处理 and the runtime holds (both poll on their own, so `fetching` leaves
    // them out), the names in the rows (agents, Tasks, duty titles and colours), and the agent directory of 团队现在 in the inner rail.
    void client.invalidateQueries({ predicate: ({ queryKey: key }) => onPage(key) || (key[0] === "project" && key[1] === projectId
      && (key[2] === "flow-glance" || key[2] === "provider-holds" || key[2] === "session-names" || key[2] === "duties"
        || (key[2] === "name" && key[3] === "task") || (key[2] === "role" && key[4] === "title") || (key[2] === "arrangement" && key[3] === "agents"))) });
  };
  const busy = pending || contextReading || fetching;
  const epoch = useRef(0);
  useEffect(() => {
    if (!active) return;
    const current = ++epoch.current;
    const controller = new AbortController();
    setPending(true); setError("");
    void readSnapshot(token, projectId, scope, controller.signal).then(value => {
      if (epoch.current === current && !controller.signal.aborted) setSnapshot(value);
    }).catch(cause => {
      if (epoch.current === current && !controller.signal.aborted) setError(errorText(cause));
    }).finally(() => {
      if (epoch.current === current && !controller.signal.aborted) setPending(false);
    });
    return () => { controller.abort(); epoch.current++; };
  }, [token, projectId, scope, refresh, reread, active]);
  useEffect(() => {
    const onFocus = () => { if (active && document.visibilityState === "visible") setReread(value => value + 1); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active]);
  // Reading a brief starts at its top; coming back, 今天 is where the reader left it (the two share one address path, so the shell keeps one position).
  // A layout effect: the listener is taken off in the same commit that hides the page, before the browser reports the scroll the shorter page causes.
  const place = useRef(0), readingBrief = useRef(false);
  useLayoutEffect(() => {
    // Leaving the page (hidden, or the address is no longer 今天) ends the reading: only a return from a brief to 今天 on this page restores the place.
    if (!active) { readingBrief.current = false; return; }
    if (brief) { readingBrief.current = true; return; }
    if (!/\/overview\/?$/.test(currentPath().split("?")[0] ?? "")) { readingBrief.current = false; return; }
    const remember = () => { place.current = window.scrollY; };
    let frame = 0;
    if (readingBrief.current) { readingBrief.current = false; const to = place.current; frame = requestAnimationFrame(() => window.scrollTo(0, to)); }
    window.addEventListener("scroll", remember, { passive: true });
    return () => { window.removeEventListener("scroll", remember); cancelAnimationFrame(frame); };
  }, [brief, active]);
  const current = snapshot?.scope === scope ? snapshot : null;
  const selection = current ? selectSummary(current.queues) : null;
  const groups = current ? visibleWorkGroups(current.activeTasks, current.statuses, !!current.statusError && !Object.keys(current.statuses).length) : null;
  const stale = !!current && (pending || !!error);
  const read = current ? `观察于 ${date(current.observedAt)}${stale ? " · 上次读回，当前状态待核对" : ""}` : pending ? "正在读取项目摘要…" : "尚未读回项目摘要";
  const empty = (text: string) => <p className={muted}>{text}</p>;
  // 当前工作 is not in the drawing; it is a card as the other pages draw theirs (14px corners, the top light).
  const card = cn(cardSurface, "flex min-w-0 flex-col px-4 py-3 compact:px-5");
  const reload = (phone: boolean) => <Button aria-label="重新读取" title="重新读取" onClick={rereadPage} disabled={busy} {...phone ? { "data-today-reread-phone": "" } : { "data-today-reread": "" }}
    className={phone ? "-ml-3 compact:hidden" : "hidden h-9.5 px-3.5 font-semibold compact:inline-flex"} variant={phone ? "ghost" : "secondary"} size="default">
    <Icon name="refresh" size={16} spin={busy} /><span>重新读取</span></Button>;
  return <>{brief && <React.Suspense fallback={<p className="px-4 py-5 text-small text-muted-foreground compact:px-8 compact:py-7" role="status">正在打开简报…</p>}><BriefReader projectId={projectId} documentId={brief} active={active} /></React.Suspense>}
  {/* As the drawing TodayE: 28px above, 44px to the sides and below, the content at most 920px wide and set at the left; 26px between blocks. A phone
      (MobileE) has 14px above and between blocks and 16px to the sides. */}
  <div data-ui="" hidden={!!brief} className={cn("project-overview w-full max-w-[1008px] flex-col gap-3.5 px-4 pb-3 pt-3.5 compact:gap-6.5 compact:px-8 compact:pb-11 compact:pt-7 desktop:px-11", brief ? "hidden" : "flex")}>
    {/* The day leads: 今天, the date in the narrow numerals, the weekday, and 重新读取 at the right end; nothing else, as drawn. On a phone the top bar
        carries the day (今天 11.10 周二), so the page says it to a screen reader only. */}
    <header className="max-compact:sr-only compact:flex compact:items-end compact:justify-between compact:gap-4">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
        <h1 className="m-0 font-semibold leading-(--leading-tight) text-foreground outline-none text-display" tabIndex={-1}>今天</h1>
        <span className="font-numeric font-medium leading-(--leading-tight) tabular-nums text-running text-display" data-today-date={todayKey}>{dotDate(todayKey)}</span>
        <span className="text-label text-muted-foreground">{weekdayOf(todayKey)}</span>
      </div>
      {reload(false)}
    </header>
    {error && <Notice tone="error">摘要读取失败：{error}。{current ? "以下保留上次读回，不能视为当前状态。" : "请重试或进入原页面核对。"}</Notice>}
    {current?.failedNames ? <Notice tone="waiting">有 {current.failedNames} 个名称未读回，显示为“名称暂不可读”；完整标识在各项的来源里，原任务与承载入口仍保留。</Notice> : null}
    <ProjectContext context={context} receipts={receipts} refresh={refresh + reread} active={active && !brief} onReading={setContextReading} flowGlance={flowGlance}
      footer={/* Not in the drawing, kept under what it draws: when this page was read, 最新复盘, and on a phone 重新读取 (its top bar has no room). */
        <p className={cn(muted, "m-0 flex flex-wrap items-center gap-x-3 gap-y-1")} data-today-footer="">
          <span data-today-observed="">{read}</span><LatestReviewLink projectId={projectId} active={active} />{reload(true)}</p>} />

    <section className={cn(card, "overview-current-work")} aria-label="当前工作">
      <div className="flex items-center justify-between gap-2 pb-1"><h2 className="text-figure font-semibold text-foreground">当前工作</h2><a href={href(projectId, "work")} className="flex items-center gap-1 text-caption text-text-secondary hover:text-foreground">全部工作 <ArrowRight size={13} aria-hidden="true" /></a></div>
      {groups?.primary.length ? <ul>{groups.primary.slice(0, 4).map(task => <ActiveTaskItem key={task.id} task={task} snapshot={current!} projectId={projectId} />)}</ul>
        : current && !stale && !current.taskScan.truncated ? empty("已读任务中没有可确认的进行中业务任务；判断接续与未分类记录见下方。")
          : current?.taskScan.truncated ? empty("已读范围内未见进行中的任务；后续任务尚未读到，不能判断项目为空。")
            : empty("进行中的任务待读回。")}
      {current?.statusError && empty(`工作分类暂不可读：${current.statusError}；上方保留已读任务，请到原任务核对。`)}
      {current && empty(`已读 ${current.taskScan.pages} 页，见到 ${current.taskScan.total} 项进行中。${current.taskScan.truncated ? "后续任务尚未读完。" : ""}`)}
    </section>
    {!!(groups?.cognition.length || groups?.unknown.length) && <details className={cn(card, "text-small")}>
      <summary className="cursor-pointer font-medium text-foreground">判断接续与来源待核对 · {(groups?.cognition.length ?? 0) + (groups?.unknown.length ?? 0)} 项</summary>
      <p className={cn(muted, "mt-1")}>这些任务仍保持原状态与责任；此处按已读结构化来源分组，打开原任务可查看完整依据。</p>
      <ul>{[...(groups?.cognition ?? []), ...(groups?.unknown ?? [])].map(task => <ActiveTaskItem key={task.id} task={task} snapshot={current!} projectId={projectId} />)}</ul>
    </details>}
    <ContextPanelContent>
      <div className="overview-panel flex flex-col gap-4">
        <PanelSection title="读取范围">
          <p className={muted}>队列摘要读取项目已登记的驻留队列；每轮最多展开并核对 12 个队列条目。{selection?.omitted ? `另有 ${selection.omitted} 个队列条目未展开。` : ""}</p>
        </PanelSection>
        <PanelSection title="定时任务">
          {current?.scheduled.length ? <ul>{current.scheduled.slice(0, 8).map(({ task, timing }) => {
            const latestDone = timing.occurrences.slice().reverse().find(item => item.state === "done");
            return <li key={task.id} className="flex flex-col gap-0.5 border-t border-border py-2.5 first:border-t-0">
              <a href={href(projectId, "task", task.id)} className={cn("text-small font-medium", link)}>{task.title}</a>
              <span className={muted}>本次 {formatScheduled(timing.executeAtUtc, timing.timezone)} · {repeatLabel(timing.repeat)} · {nextTimingLabel(timing)}</span>
              <span className={muted}>同系列最近 {timing.occurrences.length} 份
                {timing.previousTaskId && <> · <a href={href(projectId, "task", timing.previousTaskId)} className="hover:underline">上一份</a></>}
                {timing.nextTaskId && <> · <a href={href(projectId, "task", timing.nextTaskId)} className="hover:underline">后一份已生成任务</a></>}
                {latestDone ? <> · <a href={href(projectId, "task", latestDone.taskId)} className="hover:underline">最近已完成任务的结果</a></> : " · 尚无已完成结果"}
                {timing.waitingReason && ` · ${timingWaitText}`}</span>
              <FullIdentifiers rows={[{ label: "任务", value: task.id }, { label: "等待原因原文", value: timing.waitingReason, text: true }]} />
            </li>;
          })}</ul> : empty(scheduledEmptyText({ hasSnapshot: !!current, stale, timingReadFailed: current?.timingReadFailed ?? 0, timingScanLimited: current?.timingScanLimited ?? false }))}
          {!!current?.scheduled.length && (current.timingScanLimited || current.timingReadFailed > 0) && empty(`最多核对已载入的前 60 项未结束任务；${current.timingReadFailed} 项执行时间未读回，完整范围请到任务列表核对。`)}
        </PanelSection>
        <PanelSection title="队列与承接">
          <p className={muted}>队列占用不等于任务进度，当前进度以原任务为准。{selection ? ` ${selection.total.held} 条暂停或待核记录。` : ""}</p>
          <section className="overview-queue flex flex-col">
            <h3 className="pt-1 text-caption font-semibold text-muted-foreground">待处理</h3>
            {selection?.held.length ? <ul>{selection.held.map(item => <QueueItem key={item.entry.id} item={item} snapshot={current!} projectId={projectId} kind="held" />)}</ul> : selection?.total.held === 0 && !stale ? empty("已读队列中没有暂停项。") : empty("暂停事项待读回。")}
            {!!selection?.omittedByKind.held && <p className={muted}>另有 {selection.omittedByKind.held} 项未展开。<a href={href(projectId, "runtime")} className="underline">查看完整队列</a></p>}
            <p className={muted}>任务讨论中的待答问题尚无项目级精确汇总，请在原任务核对。</p>
          </section>
          <section className="overview-queue flex flex-col">
            <h3 className="pt-1 text-caption font-semibold text-muted-foreground">现在由谁承接</h3>
            {selection?.current.length ? <ul>{selection.current.map(item => <QueueItem key={item.entry.id} item={item} snapshot={current!} projectId={projectId} kind="current" />)}</ul> : selection?.total.current === 0 && !stale ? empty("已读队列范围内没有确认的领取占用。") : !selection?.omittedByKind.current ? empty("当前占用待读回。") : null}
            {!!selection?.omittedByKind.current && <p role="status" className={muted}>另有 {selection.omittedByKind.current} 项当前占用未展开；请看<a href={href(projectId, "runtime")} className="underline">完整队列</a>。</p>}
          </section>
          <section className="overview-queue flex flex-col">
            <h3 className="pt-1 text-caption font-semibold text-muted-foreground">下一项</h3>
            {selection?.next.length ? <ul>{selection.next.map(item => <QueueItem key={item.entry.id} item={item} snapshot={current!} projectId={projectId} kind="next" />)}</ul> : selection?.total.next === 0 && !stale ? empty("已采纳队列中没有读到下一顺位。") : !selection?.omittedByKind.next ? empty("下一顺位待读回。") : null}
            {!!selection?.omittedByKind.next && <p role="status" className={muted}>另有 {selection.omittedByKind.next} 项下一顺位未展开；请看<a href={href(projectId, "runtime")} className="underline">完整队列</a>。</p>}
          </section>
          <div className="flex flex-wrap gap-3 text-small"><a href={href(projectId, "runtime")} className="underline">运行与接入</a></div>
        </PanelSection>
      </div>
    </ContextPanelContent>
  </div></>;
}
