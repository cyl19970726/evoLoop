// 统筹安排 (`/arrangement`, 团队 › 统筹安排; Task 0f8c7a15, redrawn in step 6 of the redesign after the drawing TeamE): the one Leader home — the only page that shows
// who is free, the queues and the conflicts. The centre shows 现在的状态 and 今天的用量 as two cards, the system layer as three fixed positions, the business layer as
// one row per agent, then personal handoffs and tasks nobody holds; the right
// column the conflicts the records prove, the milestones ahead and who is free. The Leader's own overview document has no marker yet, so the page says so
// instead of guessing one. A read that is still running or failed is never shown as "free", "no conflict" or 0; a failed reread that keeps the previous
// answer says it is the previous answer.
import { Suspense, useContext, useEffect, useState, type ReactNode } from "react";
import { useIsFetching } from "@tanstack/react-query";
import { Button, ErrorState, Icon, IconButton, LoadingState, Notice, Segmented, SegmentedItem, cardSurface, cn } from "@evoloop/ui";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { MutationContext } from "../../shared/ActionForm";
import { api, errorText } from "../../shared/api";
import { reviewDueCount, useDuties } from "../../shared/duties";
import { sessionClient } from "../../shared/sessionClient";
import { queueClient } from "../../shared/queueClient";
import { appendLeaderWorkPage } from "../../shared/leaderWorkLoad";
import type { ReturnFrom } from "../../shared/returnLink";
import { useProjectMembers } from "../../shared/projectConfiguration";
import { queryKeys, useProjectQuery } from "../../shared/query";
import { useContextPanel } from "../../shared/ui/ContextPanel";
import { date, href } from "../../shared/ui/shared";
import { milestonesAhead, useStageProjection } from "../stages";
import { readSessionDirectoryPages } from "./useSessionDirectoryGroup";
import { buildArrangement } from "./arrangementModel";
import { leaderSeat, readStateOf, staleLabel } from "./arrangementPresentation";
import { workNextStep } from "../../shared/workPresentation";
import { ProjectUsageSection } from "./ProjectUsageSection";
import { appHistory, onNavigate, replaceQuietly } from "../../shared/navigation";
import { PageActive } from "../../shared/ui/pageActive";
import { ArrangementPanel, riskRows, type MilestonesRead, type PanelReads } from "./ArrangementPanel";
import { TaskLine, muted, sectionHeading } from "./ArrangementParts";
import { sessionClass } from "./sessionDirectoryPresentation";
import { BusinessLayer, NowCards, SystemLayer, type UsageRead } from "./TeamLayers";
import { usageTodayBySession } from "./teamNowPresentation";
import { useAgentStatusOf } from "./useAgentStatusOf";
import { useUsageRead } from "./UsageBudgetPanel";
import { pageWidth } from "../../shared/ui/pageBlocks";

// 动态 is its own chunk, loaded by the app and passed in (a feature does not import the app): the other pages, and 安排 itself, do not carry it.
type View = "board" | "flow";
const viewOfAddress = (): View => new URLSearchParams(appHistory().location.search).get("view") === "flow" ? "flow" : "board";

const maxSessionPages = 10;
const maxTaskPages = 20;

async function readOpenTasks(token: string, projectId: string, signal: AbortSignal): Promise<{ items: LeaderWorkTask[]; complete: boolean; observedAt: string }> {
  const client = api(token);
  const read = async (cursor?: string) => await client.leaderWork(projectId, "tasks", cursor, false, signal) as LeaderWorkPage<LeaderWorkTask>;
  let page = await read();
  for (let pages = 1; page.nextCursor && pages < maxTaskPages; pages++) {
    signal.throwIfAborted(); // another project or a newer read took over: stop paging
    page = appendLeaderWorkPage(page, await read(page.nextCursor));
  }
  return { items: page.items.filter(item => item.kind === "task"), complete: !page.nextCursor && !page.partial, observedAt: page.observedAt };
}

export function ArrangementPage({ context, refresh, flow, operations }: { context: MutationContext; refresh: number;
  flow: (props: { leaderSessionId: string | null; active: boolean }) => ReactNode;
  /** 编排与队列: the loops and queues, shown under the board (supplied by the app: a feature does not import its siblings' pages). */
  operations?: ReactNode }) {
  const { token, projectId } = context;
  const panel = useContextPanel();
  const pageActive = useContext(PageActive);
  const [view, setView] = useState<View>(viewOfAddress);
  useEffect(() => onNavigate(() => setView(viewOfAddress())), []);
  const chooseView = (next: View) => {
    setView(next);
    replaceQuietly(next === "flow" ? `${href(projectId, "arrangement")}?view=flow` : href(projectId, "arrangement"));
  };
  const from: ReturnFrom = { href: href(projectId, "arrangement"), actorId: context.principal.actorId };
  const sessions = useProjectQuery(projectId, ["arrangement", "agents"],
    signal => readSessionDirectoryPages(sessionClient(token, projectId), "current", "", maxSessionPages, signal));
  const tasks = useProjectQuery(projectId, ["arrangement", "tasks"], signal => readOpenTasks(token, projectId, signal));
  const queues = useProjectQuery(projectId, ["arrangement", "queues"], async signal => {
    const items = await queueClient(token, projectId).list(signal);
    if (items.some(item => item.projectId !== projectId)) throw new Error("队列响应与当前项目不符");
    return items;
  });
  const usageRead = useUsageRead(projectId, token);
  const duties = useDuties(projectId);
  const stages = useStageProjection(projectId);
  const status = useAgentStatusOf(projectId);
  const reread = () => { void sessions.refetch(); void tasks.refetch(); void queues.refetch(); void usageRead.refetch(); duties.reread(); void stages.refetch(); };
  useEffect(() => { if (refresh) reread(); }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  // The button turns while anything it asked for is still being read: the agents, Tasks and queues, and the usage, duties and milestones the page also draws.
  const dutiesFetching = useIsFetching({ queryKey: queryKeys.project(projectId, "duties") }) > 0;
  const busy = sessions.isFetching || tasks.isFetching || queues.isFetching || usageRead.isFetching || dutiesFetching || stages.isFetching;
  const sessionRead = readStateOf(sessions);
  const reads: PanelReads = {
    tasks: readStateOf(tasks), tasksComplete: !!tasks.data?.complete, tasksError: tasks.error ? errorText(tasks.error) : "",
    queues: readStateOf(queues), stale: false,
  };
  reads.stale = reads.tasks === "stale" || reads.queues === "stale" || sessionRead === "stale";
  const queuesError = queues.error ? errorText(queues.error) : "";
  const agents = sessions.data?.items ?? [];
  const board = sessions.data ? buildArrangement(agents, tasks.data?.items ?? [], queues.data ?? [], Date.now(), {
    tasksComplete: reads.tasksComplete, tasksStale: reads.tasks === "stale", directoryComplete: !sessions.data.page.nextCursor,
    queuesRead: !!queues.data, queuesStale: reads.queues === "stale",
  }) : null;
  useProjectMembers(projectId, { enabled: !!board?.personal.size });
  const moreAgents = !!sessions.data?.page.nextCursor;
  const leaderKey = board?.leader?.key ?? null;
  const leaderSessionId = leaderKey ? leaderKey.replace(/^owned:/, "") : null;
  const tasksShown = reads.tasks === "ready" || reads.tasks === "stale";
  const usage: UsageRead = {
    usage: usageRead.data ?? null, error: usageRead.isError && !usageRead.data ? errorText(usageRead.error) : null, stale: usageRead.stale,
    today: usageTodayBySession(usageRead.data),
  };
  const milestones: MilestonesRead = stages.data ? { state: "ready", rows: milestonesAhead(stages.data) }
    : stages.isError ? { state: "failed", error: errorText(stages.error) } : { state: "loading" };
  const systemRows = board?.rows.filter(row => sessionClass(row.session) === "system") ?? [];
  const businessRows = board?.rows.filter(row => sessionClass(row.session) !== "system") ?? [];
  const layer = { projectId, status, duties, tasks: reads.tasks, queues: reads.queues, from };
  const systemLayer = <SystemLayer {...layer} board={board} rows={systemRows} directoryComplete={!!board && !moreAgents}
    leaderSeat={leaderSeat(duties, sessionRead, sessions.data?.page)} />;
  const dueReviews = duties.roles ? reviewDueCount(duties.roles, Date.now()) : null;
  // The same rows the right column lists; null while Tasks are not read, so the button never shows a count the box cannot back.
  const riskCount = board && tasksShown ? riskRows({ board, tasksShown, dueReviews, milestones, status }).listed : null;
  return <div data-ui="" className={cn(pageWidth, "arrangement-page flex flex-col gap-[22px] px-4 py-5 compact:px-9 compact:py-[26px]")}>
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="m-0 text-title font-semibold leading-(--leading-tight) text-foreground" tabIndex={-1}>统筹安排</h1>
        <p className="m-0 text-label text-muted-foreground">谁在做什么，分工合不合理</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* The page's only sign of the conflicts while the right column is not in sight: a drawer below 1100px, or folded by the reader above it. Beside the open column it would repeat its first box, and the drawing has none. */}
        {view === "board" && board && <Button size="compact" variant="ghost" onClick={() => panel?.setOpen(true)} data-risk-count=""
          className={cn("gap-1.5 font-normal", panel?.open && "min-[1100px]:hidden", riskCount ? "text-warning hover:text-warning" : "text-text-secondary")}>
          <Icon name="warning" size={16} />冲突与风险 <span className="font-numeric font-semibold tabular-nums">{riskCount ?? "待核对"}</span></Button>}
        <Segmented role="tablist" aria-label="统筹安排的视图">
          {([["board", "安排"], ["flow", "动态"]] as const).map(([id, label]) =>
            <SegmentedItem key={id} role="tab" selected={view === id} onClick={() => chooseView(id)} className="min-w-[84px]">{label}</SegmentedItem>)}
        </Segmented>
        <IconButton label="重新读取" onClick={reread} disabled={busy} data-rereading={busy ? "" : undefined} icon={<Icon name="refresh" size={20} className={busy ? "animate-spin motion-reduce:animate-none" : undefined} />} />
      </div>
    </header>
    {view === "flow" ? <div role="tabpanel" aria-label="动态">
      {sessions.isPending ? <LoadingState label="正在读取智能体目录" lines={2} />
        : <Suspense fallback={<LoadingState label="正在加载动态" lines={4} />}>{flow({ leaderSessionId, active: pageActive })}</Suspense>}
    </div> : sessionRead === "failed" ? <>
      <ErrorState title="智能体目录暂不可读取" happened={errorText(sessions.error)} next="稍后重试；如果一直失败，检查与服务的连接。" action={<Button onClick={reread}>重试</Button>} />
      {systemLayer}
    </>
      : !board ? <LoadingState label="正在读取智能体与任务" lines={4} />
        : <>
          <NowCards projectId={projectId} sessions={agents} status={status} duties={duties} usage={usage}
            attention={sessions.data?.page.attention ?? null} directoryStale={sessionRead === "stale"} more={moreAgents} />
          {sessionRead === "stale" && <Notice tone="waiting" title={`智能体目录重新读取失败 · ${staleLabel}`}>{errorText(sessions.error)}。下面沿用上次读回的智能体。</Notice>}
          {reads.tasks === "failed" && <Notice tone="error" title="任务暂不可读取">{reads.tasksError}。每个智能体的安排里，“已分派”只列出智能体目录记录的当前工作，阶段未读取；谁手上没有任务、冲突和没有承接者的任务都无法判断。</Notice>}
          {reads.tasks === "stale" && <Notice tone="waiting" title={`任务重新读取失败 · ${staleLabel}`}>{reads.tasksError}。下面沿用 {date(tasks.data!.observedAt)} 读回的任务。</Notice>}
          {reads.queues === "failed" && <Notice tone="waiting" title="队列暂不可读取">{queuesError}。每个智能体的“排队”不完整，谁手上没有任务也无法确认。</Notice>}
          {reads.queues === "stale" && <Notice tone="waiting" title={`队列重新读取失败 · ${staleLabel}`}>{queuesError}。“排队”沿用上次读回的记录。</Notice>}
          {tasks.data && !tasks.data.complete && <Notice tone="waiting">任务较多，下面只包含已读取的前 {tasks.data.items.length} 项。</Notice>}
          {systemLayer}
          <BusinessLayer {...layer} board={board} rows={businessRows} usage={usage} more={moreAgents} total={agents.length} />
          {board.elsewhere.map(group => <section key={group.target} aria-label={group.label} className="flex flex-col gap-2">
            <h2 className={sectionHeading}>{group.label}<span className="ml-1.5 font-numeric font-normal tabular-nums text-muted-foreground">{group.tasks.length}</span></h2>
            <ul className={cn(cardSurface, "m-0 flex list-none flex-col gap-2 px-4 py-3")}>{group.tasks.map(task => <TaskLine key={task.taskId} projectId={projectId} task={task} waiting={board.waiting.get(task.taskId)} from={from} stale={board.stale} />)}</ul>
          </section>)}
          {tasksShown && board.personal.size > 0 && <section aria-labelledby="arrangement-personal" className="flex flex-col gap-2">
            <h2 id="arrangement-personal" className={sectionHeading}>个人交接<span className="ml-1.5 font-numeric font-normal tabular-nums text-muted-foreground">{board.personal.size}</span></h2>
            <ul className={cn(cardSurface, "m-0 flex list-none flex-col gap-2 px-4 py-3")}>{[...board.personal.values()].map(item =>
              <TaskLine key={item.task.taskId} projectId={projectId} task={item.task} personal={item} from={from} stale={board.stale} />)}</ul>
          </section>}
          {tasksShown && <section aria-labelledby="arrangement-unassigned" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="arrangement-unassigned" className={sectionHeading}>没有承接者的任务<span className="ml-1.5 font-numeric font-normal tabular-nums text-muted-foreground">{board.unassigned.length}</span></h2>
              <span className={muted}>{tasks.data ? `任务${reads.tasks === "stale" ? "上次" : ""}读于 ${date(tasks.data.observedAt)}` : ""}</span>
            </div>
            {board.unassigned.length ? <ul className={cn(cardSurface, "m-0 flex list-none flex-col gap-2 px-4 py-3")}>{board.unassigned.map(task =>
              <TaskLine key={task.taskId} projectId={projectId} task={task} from={from} stale={board.stale}
                checkQueue={board.checkQueue.has(task.taskId)} extra={workNextStep(task.phase)} />)}</ul>
              : <p className={cn(muted, "m-0")}>{reads.tasksComplete ? "没有另待分派的任务。" : "已读取的任务里没有另待分派的。"}</p>}
            {(reads.queues === "failed" || reads.queues === "loading") && <p className={cn(muted, "m-0")}>队列还没读到：从排队中领取的任务也可能列在这里。</p>}
          </section>}
          {/* The project's daily limit and recent days; an agent's card links here when the project is near its limit. */}
          <ProjectUsageSection projectId={projectId} token={token} />
          {/* What the page is and where the rest lives, in small print at its foot: the header keeps to one short line (design drawing TeamE). */}
          <div className="flex flex-col gap-1">
            <p className={cn(muted, "m-0")} data-page-role="">统筹安排：谁在做什么、谁空闲、队伍与冲突，是唯一显示安排的页面。要调整安排，回到与 Leader 的对话；执行服务、连接与恢复看<a href={href(projectId, "runtime")} className="text-primary hover:underline">运行与接入</a>，具体的智能体看<a href={href(projectId, "sessions")} className="text-primary hover:underline">智能体目录</a>。</p>
            <p className={cn(muted, "m-0 flex items-center gap-1.5")}><Icon name="calendar" size={14} />优先级、截止时间和依赖由 Leader 经 CLI 设置；这里只读。</p>
            <p className={cn(muted, "m-0")}>系统还没有标出哪份文档是当前的编排总览，这里暂时不能固定显示；Leader 写的过程文档在<a href={href(projectId, "documents")} className="underline">文档</a>里。</p>
          </div>
          {operations}
          <ArrangementPanel projectId={projectId} board={board} reads={reads} from={from} directoryComplete={!moreAgents} status={status} duties={duties}
            dueReviews={dueReviews} milestones={milestones} />
        </>}
  </div>;
}
