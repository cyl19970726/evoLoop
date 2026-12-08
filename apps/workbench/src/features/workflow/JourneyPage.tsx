// 目标与里程碑 (docs/frontend/pages/journey.md), laid out as the canvas draws it (Journey.dc.html): the header, the goal card (its path of milestones,
// the counts and what is still missing), the chosen milestone open with its Tasks, the other milestones in one panel, and the other goals in a dashed
// card at the foot. Goals with their stages stay in the inner rail; read scope and full identifiers in the right column. `?action=propose` opens
// 新建任务 in the center for the chosen stage. Reads are project queries (journeyRead.ts); writes go through useCommand (JourneyForms.tsx).
import React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Goal, Stage } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Plus, RefreshCw } from "lucide-react";
import { Button, ErrorState, ListRow, LoadingState, Notice, RefreshingIndicator, StatusTag, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { leaderPhaseLabel } from "../../shared/leaderWorkLoad";
import { currentPath, onNavigate } from "../../shared/navigation";
import { isRoleOwnerId } from "../../shared/ownerRole";
import { queryKeys } from "../../shared/query";
import { readReturn } from "../../shared/returnLink";
import { ContextPanelContent, useContextPanel } from "../../shared/ui/ContextPanel";
import { ContextRailContent } from "../../shared/ui/ContextRail";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { RoleName } from "../../shared/ui/RecordName";
import { ReturnLink } from "../../shared/ui/ReturnLink";
import { date, href } from "../../shared/ui/shared";
import { journeyMilestones, StageLabel, type JourneyMilestone, useStageLabelOf, useStageProjection, useStageStatusOf } from "../stages";
import { CreateTaskView } from "./CreateTaskPage";
import { GoalCard, OtherGoals } from "./JourneyGoal";
import { DraftsContext, type Drafts } from "./JourneyForms";
import { MilestonesSection, type ChosenMilestone } from "./JourneyMilestones";
import { link, muted, readState, type ReadState } from "./journeyParts";
import { defaultSelection, goalTree, groupByStage, phaseCounts } from "./journeyPresentation";
import { journeyKey, useGoals, useStageWork, useStages } from "./journeyRead";

type Selection = { stageId: string } | { goalId: string };

function selectionFrom(path: string): Selection | null {
  const query = new URLSearchParams(path.split("?")[1] ?? "");
  const stageId = query.get("stage"), goalId = query.get("goal");
  return stageId ? { stageId } : goalId ? { goalId } : null;
}
const isPropose = (path: string) => new URLSearchParams(path.split("?")[1] ?? "").get("action") === "propose";

export function JourneyPage({ context, active, propose }: { context: MutationContext; active: boolean; propose: boolean }) {
  const { projectId } = context;
  const returnTo = readReturn(currentPath(), projectId, context.principal.actorId);
  const drafts = React.useRef<Drafts>(new Map()).current;
  const client = useQueryClient();
  const panel = useContextPanel();
  const journeyHref = href(projectId, "journey");
  const [selection, setSelection] = React.useState<Selection | null>(() => selectionFrom(currentPath()));
  // Links in the rail, the rows and Back change the address; this page instance follows only addresses of its own kind.
  React.useEffect(() => onNavigate(() => {
    const path = currentPath();
    if (path.split("?")[0] !== journeyHref || isPropose(path) !== propose) return;
    setSelection(selectionFrom(path));
  }), [journeyHref, propose]);
  const goalsRead = useGoals(projectId);
  const stagesRead = useStages(projectId);
  const workRead = useStageWork(projectId);
  const projectionRead = useStageProjection(projectId, active);
  const statusOf = useStageStatusOf(projectId);
  const labelOf = useStageLabelOf(projectId, active);
  const goals = goalsRead.data?.items ?? [];
  const stages = stagesRead.data ?? [];
  const work = workRead.data;
  const states = { goals: readState(goalsRead), stages: readState(stagesRead), work: readState(workRead) };
  // Goals and stages are read apart: goals can be on screen while stages are still unread, and then nothing about
  // stages ("0 个里程碑", "还没有里程碑", tasks outside any stage) may be concluded.
  const goalsKnown = goalsRead.data !== undefined;
  const stagesKnown = stagesRead.data !== undefined;
  const recordsShown = goalsKnown && stagesKnown;
  const stagesUnknown = states.stages === "failed" ? "里程碑无法判断" : "里程碑正在读取";
  const recordsFresh = states.goals === "fresh" && states.stages === "fresh";
  const paused = recordsFresh ? null : "目标与里程碑正在核对或没有读回最新状态，提交暂停；读回后再提交，草稿会保留。";
  const projection = projectionRead.data;
  const milestones = projection ? journeyMilestones(projection, new Map(stages.map(item => [item.id, item.deliverable]))) : null;
  const selectedStageId = selection && "stageId" in selection ? selection.stageId : null;
  const selectedGoal = selection && "goalId" in selection ? goals.find(item => item.id === selection.goalId) : undefined;
  // A stage is known from its record or from the projection (which also lists milestones whose record is not among those read).
  const stageKnown = (id: string) => stages.some(item => item.id === id) || !!milestones?.some(row => row.stage.id === id);
  // A chosen stage or goal that is not among the records read: say so, and show the default instead.
  const missingChoice = recordsShown && !!selection && !(selectedStageId ? stageKnown(selectedStageId) : selectedGoal);
  // With no stage in the address the milestone opened is the current one the service names, else the first in the table's order (in work first),
  // within the chosen goal when one is chosen; before the projection is read, the first accepted stage. Nothing is chosen before the stages are read.
  const goalOnly = !missingChoice ? selectedGoal : undefined;
  const inGoal = (row: JourneyMilestone) => !goalOnly || row.stage.goalId === goalOnly.id;
  const firstRow = milestones?.find(row => row.current && inGoal(row)) ?? milestones?.find(inGoal);
  const fallback = firstRow ? { stageId: firstRow.stage.id } : defaultSelection(goalOnly ? [goalOnly] : goals, goalOnly ? stages.filter(item => item.goalId === goalOnly.id) : stages);
  const chosenId = selectedStageId && !missingChoice ? selectedStageId : stagesKnown && fallback && "stageId" in fallback ? fallback.stageId : null;
  const stage = chosenId ? stages.find(item => item.id === chosenId) : undefined;
  const chosenRow = chosenId ? milestones?.find(row => row.stage.id === chosenId) : undefined;
  const chosenGoalId = stage?.goalId ?? chosenRow?.stage.goalId;
  const goal = goalOnly ?? (chosenGoalId ? goals.find(item => item.id === chosenGoalId) : undefined);
  const summaryGoal = goal ?? (goalsRead.data?.complete && goals.length === 1 ? goals[0] : undefined);
  const groups = work && stagesKnown ? groupByStage(work.items, stages) : null;
  const reread = () => void client.invalidateQueries({ queryKey: queryKeys.project(projectId, journeyKey) });
  const fetching = goalsRead.isFetching || stagesRead.isFetching || workRead.isFetching;
  const proposeStage = stage?.state === "active" ? stage.id : stages.find(item => item.state === "active")?.id;
  const proposeHref = `${journeyHref}?action=propose${proposeStage ? `&stage=${proposeStage}` : ""}`;
  const stageHref = (id: string) => `${journeyHref}?stage=${id}`;
  const goalHref = (id: string) => `${journeyHref}?goal=${id}`;
  const tree = goalTree(goals, stages);
  const stageMeta = (item: Stage) => groups ? `${groups.byStage.get(item.id)?.length ?? 0} 项任务${work?.complete ? "" : "（已读部分）"}` : states.work === "failed" ? "任务暂不可读取" : "正在读取任务";
  // Two lines per stage: its name alone on the first (so a long name takes the whole column), then due date, task count and status.
  const stageFacts = (item: Stage) => {
    const due = labelOf(item).due;
    return <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 whitespace-normal" data-stage-facts="">
      {due && <span className="tabular-nums" title={due.title} data-stage-label-due="">{due.text}</span>}
      <span>{stageMeta(item)}</span>
      <StatusTag tone={statusOf(item).tone} label={statusOf(item).label} />
    </span>;
  };
  const rail = <ContextRailContent><div data-ui="">
    <nav aria-label="目标与里程碑" className="flex flex-col gap-0.5 pb-2 pt-2">
      <div className="flex items-center gap-2 px-3 pb-1.5 pt-2"><span className={cn(muted, "flex-1")}>目标与里程碑{goalsKnown ? ` · ${goals.length} 个目标` : ""}</span>
        {(states.goals === "checking" || states.stages === "checking") && <RefreshingIndicator />}</div>
      {!goalsKnown && (states.goals === "failed" ? <p className={cn(muted, "px-3")}>目标没有读回。</p> : <LoadingState lines={3} label="正在读取目标与里程碑" />)}
      {goalsKnown && !stagesKnown && <p className={cn(muted, "px-3")} data-stages-unknown="">{states.stages === "failed" ? "里程碑没有读回，无法判断各目标下有哪些里程碑。" : "正在读取各目标下的里程碑…"}</p>}
      {tree.items.map(({ goal: item, stages: owned }) => <div key={item.id} className="flex flex-col gap-0.5">
        <ListRow href={goalHref(item.id)} selected={!!goalOnly && goal?.id === item.id} title={<span title={item.outcome}>{item.outcome}</span>} meta={stagesKnown ? `目标 · ${owned.length} 个里程碑` : `目标 · ${stagesUnknown}`} />
        {owned.length > 0 && <ul aria-label={`${item.outcome}的里程碑`} className="flex flex-col gap-0.5 pl-3">{owned.map(entry => <li key={entry.id}>
          <ListRow href={stageHref(entry.id)} selected={stage?.id === entry.id} title={<span title={entry.deliverable} className="block min-w-0"><StageLabel {...labelOf(entry)} due={null} /></span>}
            meta={stageFacts(entry)} />
        </li>)}</ul>}
      </div>)}
      {tree.orphans.length > 0 && <div className="mt-2 flex flex-col gap-0.5"><span className={cn(muted, "px-3")}>所属目标未读到的里程碑</span>
        {tree.orphans.map(entry => <ListRow key={entry.id} href={stageHref(entry.id)} selected={stage?.id === entry.id} title={<span title={entry.deliverable} className="block min-w-0"><StageLabel {...labelOf(entry)} due={null} /></span>} meta={stageFacts(entry)} />)}</div>}
      {goalsRead.data && !goalsRead.data.complete && <p className={cn(muted, "px-3")}>目标只列出了已读的部分。</p>}
    </nav>
  </div></ContextRailContent>;
  // The canvas's header: the title and 回到今天 on one line; reread and 新建任务 as quiet buttons at its right end.
  const header = <header className="flex flex-col gap-1">
    {returnTo && <ReturnLink projectId={projectId} href={returnTo.href} place={returnTo.place} label={returnTo.label} />}
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
      <h1 tabIndex={-1} className="m-0 text-title font-semibold text-foreground outline-none compact:text-display">目标与里程碑</h1>
      <a className={cn(link, "text-label text-primary")} data-back-overview="" href={href(projectId, "overview")}>回到今天</a>
      <span className="ml-auto flex flex-wrap items-center gap-1">
        {panel && !propose && <Button size="compact" variant="ghost" className="desktop:hidden" onClick={() => panel.setOpen(true)}>里程碑信息</Button>}
        <Button size="compact" variant="ghost" onClick={reread} disabled={fetching}><RefreshCw aria-hidden="true" className={fetching ? "animate-spin motion-reduce:animate-none" : undefined} />{fetching ? "正在核对…" : "重新读取"}</Button>
        {!propose && <Button asChild size="compact" variant="ghost"><a href={proposeHref}><Plus aria-hidden="true" />新建任务</a></Button>}
      </span>
    </div>
    <p className="sr-only" role="status" data-read-scope="">{scopeLine(goalsRead.data, stagesKnown ? stages.length : stagesUnknown, work, goalsKnown, fetching)}</p>
  </header>;
  const readNotices = <>
    {(states.goals === "failed" || states.stages === "failed") && <ErrorState
      title={states.goals !== "failed" ? "里程碑读取失败" : states.stages === "failed" ? "目标与里程碑读取失败" : "目标读取失败"}
      happened={errorText(goalsRead.error ?? stagesRead.error)} next="可以重新读取；读取失败不代表项目没有目标或里程碑。" action={<Button size="compact" onClick={reread}>重新读取</Button>} />}
    {(states.goals === "stale" || states.stages === "stale") && <Notice tone="error" title="重新读取失败，下面是上次读回的内容，当前待核对"
      action={<Button size="compact" onClick={reread}>再试一次</Button>}>{errorText(goalsRead.error ?? stagesRead.error)}。不能据此判断当前进度；草稿保留，提交暂停。</Notice>}
    {(states.goals === "checking" || states.stages === "checking") && <p role="status" className={cn(muted, "m-0")}>正在核对目标与里程碑；旧内容和草稿保留，读回前不能据此判断当前进度。</p>}
    {goalsRead.data?.problem && <Notice tone="waiting">目标只读了一部分：{goalsRead.data.problem}。没有列出的目标不在下面的关系里。</Notice>}
    {missingChoice && <Notice tone="waiting">地址里所选的目标或里程碑不在已读的记录里，下面改为显示默认的里程碑。</Notice>}
  </>;
  const chosenMilestone: ChosenMilestone | null = chosenId && (stage || chosenRow) ? {
    stage, row: chosenRow, name: chosenRow?.name ?? (stage ? labelOf(stage).name : ""),
    tasks: work ? work.items.filter(task => task.stage?.stageId === chosenId) : null, workState: states.work, workError: workRead.error, workComplete: !!work?.complete, workProblem: work?.problem,
  } : null;
  const center = propose
    ? <CreateTaskView context={context} active={active} pathname={journeyHref} embedded back={{ href: stage ? stageHref(stage.id) : journeyHref, label: "返回目标与里程碑" }} />
    : <>
      {header}
      {readNotices}
      {summaryGoal && <GoalCard key={summaryGoal.id} context={context} active={active} goal={summaryGoal} paused={paused} today={projection?.today}
        milestones={milestones?.filter(row => row.stage.goalId === summaryGoal.id) ?? null} projectionError={projectionRead.isError} />}
      {projectionRead.isError && !projection && <Notice tone="error">里程碑表没有读到：{errorText(projectionRead.error)}。读不到不代表没有里程碑。</Notice>}
      {states.goals === "loading" && <LoadingState lines={5} label="正在读取目标与里程碑" />}
      {goalsKnown && !stagesKnown && (states.stages === "failed" ? <p className="m-0 text-small text-text-secondary">里程碑没有读回，可以在左栏选一个目标阅读；里程碑读回前不判断目标下有哪些里程碑。</p>
        : <LoadingState lines={4} label="正在读取里程碑" />)}
      {(milestones || chosenMilestone) && <MilestonesSection context={context} projection={projection} rows={milestones} chosen={chosenMilestone} work={work}
        paused={paused} recordsFresh={recordsFresh} proposeHref={proposeHref} onReread={reread} onApplied={reread} />}
      {projectionRead.isPending && <p role="status" className={cn(muted, "m-0")}>正在读取里程碑表…</p>}
      {recordsShown && <OtherGoals context={context} goals={goals} shown={summaryGoal} paused={paused} complete={!!goalsRead.data?.complete} />}
    </>;
  return <DraftsContext.Provider value={drafts}>
    {rail}
    <div data-ui="" className="mx-auto flex w-full max-w-[1120px] flex-col gap-8 px-4 py-6 compact:px-6 compact:py-10" data-journey="">
      {center}
    </div>
    {!propose && <ContextPanelContent><JourneyFacts projectId={projectId} goal={goal} stage={stage} states={states} goalsComplete={!!goalsRead.data?.complete}
      goalsCount={goals.length} stagesCount={stages.length} work={work} tasks={stage && groups ? groups.byStage.get(stage.id) ?? [] : null}
      observedAt={Math.max(goalsRead.dataUpdatedAt, stagesRead.dataUpdatedAt)} /></ContextPanelContent>}
  </DraftsContext.Provider>;
}

function scopeLine(goals: { items: Goal[]; complete: boolean } | undefined, stages: number | string, work: { items: unknown[]; complete: boolean } | undefined, shown: boolean, fetching: boolean): string {
  if (!shown) return fetching ? "正在读取目标、里程碑与里程碑下的任务…" : "目标与里程碑尚未读回。";
  const tasks = work ? `任务 ${work.items.length} 项${work.complete ? "（含已关闭）" : "（只读了一部分）"}` : "任务尚未读回";
  return `目标 ${goals?.items.length ?? 0} 项${goals?.complete ? "" : "（只读了一部分）"} · ${typeof stages === "number" ? `里程碑 ${stages} 项` : stages} · ${tasks}${fetching ? " · 正在核对" : ""}`;
}

function PanelBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return <section aria-label={title} className="flex flex-col gap-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
    <h2 className="text-label font-semibold text-foreground">{title}</h2>{children}
  </section>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div role="group" aria-label={label} className="flex flex-col gap-0.5"><p className={muted}>{label}</p><div className="text-label text-foreground [overflow-wrap:anywhere]">{children}</div></div>;
}

function JourneyFacts({ projectId, goal, stage, states, goalsComplete, goalsCount, stagesCount, work, tasks, observedAt }: {
  projectId: string; goal: Goal | undefined; stage: Stage | undefined; states: Record<"goals" | "stages" | "work", ReadState>; goalsComplete: boolean;
  goalsCount: number; stagesCount: number; work: { items: LeaderWorkTask[]; complete: boolean } | undefined;
  tasks: LeaderWorkTask[] | null; observedAt: number;
}) {
  const statusOf = useStageStatusOf(projectId);
  const projection = useStageProjection(projectId);
  const noStage = projection.data?.tasksNoStage;
  const kept = (state: ReadState) => state === "stale" ? "上次读回，当前待核对" : state === "checking" ? "正在核对" : state === "failed" ? "没有读回，无法判断" : state === "loading" ? "正在读取" : "";
  // Each read says what it holds, or why it holds nothing yet; a kept answer carries its state after the count.
  const counted = (state: ReadState, count: string) => state === "loading" || state === "failed" ? kept(state) : `${count}${kept(state) ? ` · ${kept(state)}` : ""}`;
  return <div data-ui="" role="region" aria-label="目标与里程碑的信息" className="flex flex-col gap-4">
    <PanelBlock title="读取范围">
      <Fact label="目标">{counted(states.goals, `${goalsCount} 项${goalsComplete ? "" : "（只读了一部分）"}`)}</Fact>
      <Fact label="里程碑">{counted(states.stages, `${stagesCount} 项`)}</Fact>
      <Fact label="任务">{work ? `${work.items.length} 项${work.complete ? "，已读全（含已关闭）" : "，只读了一部分"}` : kept(states.work)}{work && kept(states.work) ? ` · ${kept(states.work)}` : ""}</Fact>
      {observedAt > 0 && <Fact label="读于">{date(new Date(observedAt).toISOString())}</Fact>}
    </PanelBlock>
    {stage && <PanelBlock title="所选里程碑">
      <Fact label="状态"><StatusTag tone={statusOf(stage).tone} label={statusOf(stage).label} /> · 第 {stage.version} 版</Fact>
      <Fact label="任务进展">{tasks ? tasks.length ? phaseCounts(tasks, phase => leaderPhaseLabel[phase]) : work?.complete ? "没有所属任务" : "已读部分没有所属任务" : kept(states.work) || "无法判断"}</Fact>
      <Fact label="提出于">{date(stage.createdAt)}</Fact>
    </PanelBlock>}
    {goal && <PanelBlock title="目标">
      <Fact label="谁会使用">{goal.consumer}</Fact>
      <Fact label="承接">{isRoleOwnerId(goal.owner) ? <RoleName projectId={projectId} roleId={goal.owner} /> : goal.owner}</Fact>
      <Fact label="版本">第 {goal.version} 版 · 建立于 {date(goal.createdAt)}</Fact>
    </PanelBlock>}
    <PanelBlock title="未归属里程碑的任务">
      {noStage ? <>
        <Fact label="未关闭、未归属">{noStage.unowned} 项</Fact>
        <Fact label="明确不属于里程碑">{noStage.declared} 项</Fact>
        <p className={muted}>与里程碑表下两行同一口径，已关闭的任务不计。<a href="#unassigned" className="text-primary hover:underline">归到里程碑</a></p>
      </> : <p className="text-label text-foreground">{projection.isError ? "没有读回，无法判断" : "正在读取"}</p>}
    </PanelBlock>
    <FullIdentifiers rows={[{ label: "目标", value: goal?.id }, { label: "里程碑", value: stage?.id }, { label: "里程碑提出者", value: stage?.actorId }]} />
  </div>;
}
