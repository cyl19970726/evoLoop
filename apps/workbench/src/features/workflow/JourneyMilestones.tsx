// 里程碑 on 目标与里程碑 as the canvas draws it (Journey.dc.html): the chosen milestone open as a card (its due date, state, closed share, what counts as
// done, and one line per open Task with whose hands it is in, the closed ones folded), then every other milestone in one panel, a row each with its
// bar and what it still lacks. A row opens by its link (`?stage=`). Review, acceptance, the milestone's own text and its revisions fold into the card.
import React from "react";
import { plainNames } from "../../shared/actorNames";
import { hasPermission, type Stage, type StageRevision } from "@evoloop/contracts";
import type { StageProjection } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Flag } from "lucide-react";
import { Button, Chip, ErrorState, LoadingState, Meter, Notice, RefreshingIndicator, Select, StatusTag, cn } from "@evoloop/ui";
import { api, errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { useCommand } from "../../shared/command";
import { currentPath, onNavigate } from "../../shared/navigation";
import { useProjectQuery } from "../../shared/query";
import { workItemNextStep } from "../../shared/workPresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { href } from "../../shared/ui/shared";
import { isUnowned, NOT_REGISTERED, unownedLine, useStageStatusOf, type JourneyMilestone } from "../stages";
import { StageAcceptForm, StageCorrectForm, StageReviewForm } from "./JourneyForms";
import { Disclosure, ReviewItem, RevisionHistory, link, muted, readState, type ReadState } from "./journeyParts";
import { checkSummary, milestoneGapLine, milestoneTone, orderReviews, reviewStanding, splitStageTasks, stageNextStep, stageTaskTag } from "./journeyPresentation";
import { journeyKey } from "./journeyRead";
import { TaskCurrentResponsibility } from "./TaskCurrentResponsibility";

const panel = "rounded-lg border bg-raised";

/** The share of closed Tasks as a thin bar in the milestone's colour, with 7/15 beside it. */
function Closed({ row, wide = false }: { row: JourneyMilestone; wide?: boolean }) {
  const tasks = row.tasks;
  return <span className={cn("flex min-w-0 items-center gap-2 text-caption text-muted-foreground", wide ? "flex-[0_0_11.875rem]" : "flex-[0_0_9.375rem]")}>
    {tasks && tasks.total > 0
      ? <Meter thin tone={milestoneTone[row.group]} percent={tasks.closed / tasks.total * 100} label={`任务已关闭 ${tasks.closed} 项，共 ${tasks.total} 项`} className="flex-1" />
      : <span className="h-1.5 flex-1 rounded-full border border-dashed border-figure-rest" aria-hidden="true" />}
    <span data-stage-task-count="" className="whitespace-nowrap tabular-nums"><span className="sr-only">任务 已关闭 / 全部 </span>{tasks ? `${tasks.closed}/${tasks.total}` : NOT_REGISTERED}{wide && tasks ? " 已关闭" : ""}</span>
  </span>;
}

function StateChip({ row }: { row: JourneyMilestone }) {
  return <Chip tone={milestoneTone[row.group]} data-stage-status="" title={row.status}>{row.shortStatus}</Chip>;
}

const dueText = (dueOn: string | null | undefined) => dueOn ? `${dueOn.slice(5)} 到期` : "到期日未定";

export interface ChosenMilestone {
  stage: Stage | undefined; row: JourneyMilestone | undefined; name: string;
  openReview: boolean;
  tasks: LeaderWorkTask[] | null; workState: ReadState; workError: unknown; workComplete: boolean; workProblem: string | undefined;
}

export function MilestonesSection({ context, projection, rows, projectRows, scopedToGoal, chosen, work, paused, recordsFresh, proposeHref, onReread, onApplied }: {
  context: MutationContext; projection: StageProjection | undefined; rows: JourneyMilestone[] | null; chosen: ChosenMilestone | null;
  projectRows: JourneyMilestone[] | null; scopedToGoal: boolean;
  work: { items: LeaderWorkTask[]; complete: boolean } | undefined; paused: string | null; recordsFresh: boolean; proposeHref: string; onReread(): void; onApplied(): void;
}) {
  const projectId = context.projectId;
  const chosenId = chosen?.stage?.id ?? chosen?.row?.stage.id;
  const openReview = chosen?.openReview ?? false;
  const section = React.useRef<HTMLElement>(null);
  const rest = (rows ?? []).filter(row => row.stage.id !== chosenId);
  const stageHref = (id: string) => `${href(projectId, "journey")}?stage=${id}`;
  // Landing on `?stage=` (a link from 今天, a task's milestone, a row below): the chosen card is brought into view, and kept there while the reads
  // above it (the goal, the other milestones) still change the page's height — until the reader scrolls or presses a key, or for three seconds.
  React.useEffect(() => {
    if (!chosenId) return;
    const [path, query = ""] = currentPath().split("?");
    if (path !== href(projectId, "journey") || new URLSearchParams(query).get("stage") !== chosenId) return;
    let done = false;
    let focused = false;
    const stop = () => { done = true; };
    const bring = () => {
      if (done) return;
      const card = section.current?.querySelector(`[data-stage-detail="${CSS.escape(chosenId)}"]`);
      if (!openReview) {
        card?.scrollIntoView?.({ block: "nearest" });
        return;
      }
      const review = card?.querySelector<HTMLElement>("[data-stage-review]");
      if (review && !focused) {
        review.focus({ preventScroll: true });
        focused = true;
      }
      review?.scrollIntoView?.({ block: "start" });
    };
    bring();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(bring);
    observer?.observe(document.body);
    const timer = window.setTimeout(stop, 3000);
    for (const kind of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(kind, stop, { passive: true, once: true });
    return () => {
      stop(); observer?.disconnect(); window.clearTimeout(timer);
      for (const kind of ["wheel", "touchstart", "keydown", "pointerdown"]) window.removeEventListener(kind, stop);
    };
  }, [chosenId, openReview, projectId]);
  return <section ref={section} aria-labelledby="journey-milestones" className="flex flex-col gap-3" data-stages="">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
      <h2 id="journey-milestones" className="m-0 text-body font-semibold text-foreground">里程碑{rows ? <span className="text-muted-foreground"> · {rows.length}</span> : null}</h2>
      {rows && rows.length > 1 && <span className={muted}>按 在做 → 等你回看 → 已达成 排；点一行看它名下的任务和检查方法</span>}
      {scopedToGoal && rows?.length === 0 && !chosen && <span className={muted}>这个目标名下的里程碑</span>}
    </div>
    {chosen && <MilestoneCard context={context} chosen={chosen} paused={paused} recordsFresh={recordsFresh} proposeHref={proposeHref} onReread={onReread} />}
    {rest.length > 0 && <ul aria-label="其余里程碑" className={cn(panel, "m-0 flex list-none flex-col border-border px-4.5 py-1")}>{rest.map(row =>
      <li key={row.stage.id} data-stage-row={row.stage.id} className="flex flex-wrap items-center gap-x-4.5 gap-y-1.5 border-t border-border py-3 first:border-t-0">
        <a className={cn(link, "min-w-0 flex-[1_1_17.5rem] font-medium text-primary [overflow-wrap:anywhere]")} href={stageHref(row.stage.id)}>{row.name}</a>
        <span className="flex-[0_0_4.75rem] text-caption text-muted-foreground tabular-nums" title={row.stage.dueOn ?? undefined}>{dueText(row.stage.dueOn)}</span>
        <span className="flex-[0_0_5.75rem]"><StateChip row={row} /></span>
        <Closed row={row} />
        <span data-stage-gap="" className="min-w-0 flex-[1_1_16.25rem] text-label text-text-secondary [overflow-wrap:anywhere]"><span className="sr-only">还差什么 </span>{milestoneGapLine(row)}</span>
      </li>)}</ul>}
    {rows?.length === 0 && !chosen && (scopedToGoal
      ? <div className="flex items-start gap-4 rounded-lg border border-dashed border-line-strong px-5 py-5 compact:px-6" data-no-stages="">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-line-strong text-muted-foreground">
          <Flag aria-hidden="true" className="size-3.5" />
        </span>
        <div className="flex flex-col gap-1">
          <p className="m-0 text-small font-semibold text-foreground">这个目标还没有里程碑</p>
          <p className="m-0 text-label text-text-secondary">里程碑登记后会列在这里。</p>
        </div>
      </div>
      : <p className="m-0 text-small text-text-secondary" data-no-stages="">这个项目还没有里程碑。可以在“展开目标全文”里为目标提出里程碑。</p>)}
    {projection && <Unassigned context={context} projection={projection} work={work} rows={projectRows ?? []} onApplied={onApplied} />}
  </section>;
}

function MilestoneCard({ context, chosen, paused, recordsFresh, proposeHref, onReread }: {
  context: MutationContext; chosen: ChosenMilestone; paused: string | null; recordsFresh: boolean; proposeHref: string; onReread(): void;
}) {
  const projectId = context.projectId;
  const { stage, row, name, tasks, workState, workError, workComplete, workProblem } = chosen;
  const shownTasks = workState === "loading" || workState === "failed" ? null : tasks ?? [];
  const check = checkSummary(row?.stage.checkMethod);
  const id = stage?.id ?? row!.stage.id;
  return <article aria-label={name} data-stage-row={id} data-stage-detail={id} className={cn(panel, "flex flex-col gap-3.5 border-line-strong px-4.5 py-4")}>
    <div className="flex flex-wrap items-center gap-x-4.5 gap-y-1.5">
      <h3 className="m-0 min-w-0 flex-[1_1_17.5rem] text-body font-semibold text-foreground [overflow-wrap:anywhere]">{name}</h3>
      {row && <>
        <span className="text-caption text-muted-foreground tabular-nums" title={row.stage.dueOn ?? undefined}>{dueText(row.stage.dueOn)}</span>
        <StateChip row={row} />
        <Closed row={row} wide />
      </>}
    </div>
    <div data-check-method="" className="flex flex-col gap-1 text-label text-text-secondary">
      <p className="m-0 [overflow-wrap:anywhere]">算做成：{check ? check.short : NOT_REGISTERED}</p>
      {check?.cut && <Disclosure summary="看检查方法全文"><p className="m-0 whitespace-pre-wrap text-label text-text-secondary [overflow-wrap:anywhere]" data-check-method-full="">{row!.stage.checkMethod}</p></Disclosure>}
    </div>
    <section aria-label="里程碑下的任务" className="flex flex-col">
      <h4 className="sr-only">里程碑下的任务{shownTasks ? ` · ${shownTasks.length}` : ""}</h4>
      {workState === "checking" && <span className="self-end"><RefreshingIndicator /></span>}
      {workState === "loading" && <LoadingState lines={3} label="正在读取里程碑下的任务" />}
      {workState === "failed" && <ErrorState title="里程碑下的任务暂不可读取" happened={errorText(workError)} next="这不表示里程碑没有任务；可以重新读取，或到任务列表查看。"
        action={<Button size="compact" onClick={onReread}>重新读取</Button>} />}
      {workState === "stale" && <Notice tone="error">任务没有重新读回：{errorText(workError)}。下面是上次读回的任务，当前待核对。</Notice>}
      {shownTasks && !workComplete && <p className={cn(muted, "m-0 pb-1")} data-work-partial="">任务只读了一部分{workProblem ? `（${workProblem}）` : ""}；没有列出的任务不能断定不属于这个里程碑。</p>}
      {shownTasks && !shownTasks.length && <p className="m-0 text-small text-text-secondary">{workComplete
        ? stage?.state === "active" ? "这个里程碑还没有所属任务。" : "这个里程碑没有所属任务。"
        : "已读的任务里没有属于这个里程碑的；任务没有读全，不能断定没有。"}
        {stage?.state === "active" && <> <a href={proposeHref} className={cn(link, "font-medium text-primary")}>新建所属任务</a></>}</p>}
      {shownTasks && shownTasks.length > 0 && <StageTaskList projectId={projectId} me={context.principal.actorId} tasks={shownTasks} />}
    </section>
    {stage && <StageReviewArea key={`${stage.id}:${chosen.openReview}`} context={context} stage={stage} name={name} openReview={chosen.openReview}
      tasks={shownTasks} workComplete={workComplete} paused={paused} recordsFresh={recordsFresh} />}
  </article>;
}

/** The milestone's text, its next step, acceptance or review, the review records and its revisions: one fold at the foot of the card. */
function StageReviewArea({ context, stage, name, tasks, workComplete, paused, recordsFresh, openReview }: {
  context: MutationContext; stage: Stage; name: string; tasks: LeaderWorkTask[] | null; workComplete: boolean; paused: string | null; recordsFresh: boolean; openReview: boolean;
}) {
  const projectId = context.projectId;
  const statusOf = useStageStatusOf(projectId);
  const reviewsRead = useProjectQuery(projectId, [journeyKey, "stage", stage.id, "reviews", stage.version], async () => {
    const reviews = await api().stageReviews(projectId, stage.id);
    if (reviews.some(review => review.stageId !== stage.id)) throw new Error("里程碑回看与所选里程碑不符");
    return reviews;
  });
  const reviews = orderReviews(reviewsRead.data ?? []);
  const latest = reviews.at(-1);
  const reviewsState = readState(reviewsRead);
  const reviewsFresh = reviewsState === "fresh" && recordsFresh;
  const action = stage.state === "proposed" ? "接受这个里程碑" : stage.state === "active" ? "记录里程碑回看" : "追加回看纠正";
  const summary = `${action} · 回看记录${reviewsRead.data ? ` ${reviews.length} 条` : ""} · 改动记录`;
  const status = statusOf(stage);
  return <Disclosure summary={summary} defaultOpen={openReview || stage.state !== "active"}>
    <div className="flex flex-col gap-3" data-stage={stage.id}>
      <p className="m-0 flex flex-wrap items-center gap-2 text-small text-text-secondary"><span className="text-muted-foreground">状态</span><StatusTag tone={status.tone} label={status.label} /><span>第 {stage.version} 版</span></p>
      <p className="m-0 whitespace-pre-wrap text-small text-foreground [overflow-wrap:anywhere]"><span className="text-muted-foreground">交付　</span>{stage.deliverable}</p>
      <p className="m-0 text-small text-text-secondary"><span className="text-muted-foreground">学习问题　</span>{stage.learningQuestion}</p>
      <p className="m-0 text-small text-foreground" data-stage-next=""><span className="font-semibold">下一步：</span>{stageNextStep(stage, tasks, workComplete)}</p>
      <section aria-label="接受与回看" data-stage-review="" tabIndex={openReview ? -1 : undefined} className="flex scroll-mt-4 flex-col gap-1.5">
        {stage.state === "proposed" && <><p className={cn(muted, "m-0")}>接受后里程碑进入推进，才能建立所属任务。</p>
          <Disclosure summary="接受这个里程碑"><StageAcceptForm key={stage.id} context={context} stage={stage} paused={paused} /></Disclosure></>}
        {stage.state === "active" && <><p className={cn(muted, "m-0")}>里程碑的交付和使用结果出来后，记录采用了什么、推翻了什么、还差什么，以及下一选择。</p>
          <Disclosure summary={openReview ? `记录里程碑回看 · ${name}` : "记录里程碑回看"} defaultOpen={openReview}>
            <StageReviewForm key={stage.id} context={context} stage={stage} paused={paused} />
          </Disclosure></>}
        {stage.state === "reviewed" && <>
          <p className={cn(muted, "m-0")}>里程碑已回看。新证据改变判断时，追加一条纠正；旧判断保留在下面的记录里。</p>
          {reviewsState === "loading" && <p role="status" className={cn(muted, "m-0")}>正在读取最新回看；读回前不能提交纠正。</p>}
          {reviewsState === "fresh" && !latest && <Notice tone="error">没有读到可纠正的回看记录，请先核对回看历史。</Notice>}
          {latest && <Disclosure summary="追加回看纠正"><StageCorrectForm key={`${stage.id}:${latest.id}`} context={context} stage={stage} latest={latest}
            paused={paused ?? (reviewsFresh ? null : "最新回看正在核对或没有读回，纠正暂停；读回后再提交。")} /></Disclosure>}
        </>}
      </section>
      <section aria-label="里程碑回看记录" className="flex flex-col gap-1.5">
        <h4 className="m-0 flex items-center gap-2 text-label font-semibold text-foreground">回看记录{reviewsRead.data ? ` · ${reviews.length}` : ""}{reviewsState === "checking" && <RefreshingIndicator />}</h4>
        {reviewsState === "loading" && <LoadingState lines={2} label="正在读取回看记录" />}
        {reviewsState === "failed" && <ErrorState title="回看记录暂不可读取" happened={errorText(reviewsRead.error)} next="这不表示没有回看；可以重新读取。"
          action={<Button size="compact" onClick={() => void reviewsRead.refetch()}>重新读取</Button>} />}
        {reviewsState === "stale" && <Notice tone="error">回看记录没有重新读回：{errorText(reviewsRead.error)}。下面保留上次读回的记录，当前待核对。</Notice>}
        {reviewsRead.data && !reviews.length && <p className="m-0 text-small text-text-secondary">还没有回看记录。</p>}
        {reviews.length > 0 && <ol className="m-0 flex list-none flex-col p-0">{[...reviews].reverse().map(review => <ReviewItem key={review.id} review={review}
          standing={reviewStanding(review, latest?.id, reviewsFresh)} />)}</ol>}
      </section>
      <RevisionHistory projectId={projectId} summary="里程碑改动记录" queryKey={["stage", stage.id, "revisions", stage.version]}
        read={async () => (await api().stageRevisions(projectId, stage.id)).map((revision: StageRevision) => ({
          key: revision.id, title: `第 ${revision.version} 版`, body: [`交付：${revision.deliverable}`, `学习问题：${revision.learningQuestion}`],
          reason: revision.reason, createdAt: revision.createdAt, actorId: revision.actorId,
        }))} />
    </div>
  </Disclosure>;
}

/** The Tasks under the chosen milestone: the open ones, each with whose hands it is in (the sentence 今天 and the task page say); the closed ones folded. */
function StageTaskList({ projectId, me, tasks }: { projectId: string; me: string; tasks: readonly LeaderWorkTask[] }) {
  const { open, closed } = splitStageTasks(tasks);
  return <>
    {open.length > 0 ? <ul className="m-0 flex list-none flex-col p-0">{open.map(item =>
      <li key={item.taskId} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border py-2.25" data-stage-task={item.taskId}>
        <span className="flex-[0_0_4.75rem]"><TaskTag item={item} /></span>
        <a href={href(projectId, "task", item.taskId)} className={cn(link, "min-w-0 flex-[999_1_23.75rem] font-medium text-primary [overflow-wrap:anywhere]")}>{plainNames(item.title)}</a>
        <span className="min-w-0 flex-[1_1_16.25rem] text-label text-text-secondary [overflow-wrap:anywhere]"><TaskCurrentResponsibility projectId={projectId} leader={item} me={me} /></span>
      </li>)}</ul>
      : <p className="m-0 border-t border-border py-2.25 text-small text-text-secondary">没有未关闭的任务。</p>}
    {closed.length > 0 && <div data-stage-closed="" className="pt-1.5"><Disclosure summary={`已关闭的 ${closed.length} 项`}>
      <ul className="m-0 flex list-none flex-col p-0">{closed.map(item => <li key={item.taskId} className="flex flex-col gap-1 border-t border-border py-2.5 first:border-t-0 first:pt-0" data-stage-task={item.taskId}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex-[0_0_4.75rem]"><TaskTag item={item} /></span>
          <a href={href(projectId, "task", item.taskId)} className={cn(link, "min-w-0 flex-1 font-medium text-primary [overflow-wrap:anywhere]")}>{plainNames(item.title)}</a>
        </div>
        <p className={cn(muted, "m-0")}>{workItemNextStep(item)}</p>
        <FullIdentifiers rows={[{ label: "任务", value: item.taskId }, { label: "下一责任", value: item.responsible.id }, { label: "下一动作原文", value: item.nextAction, text: true }]} />
      </li>)}</ul>
    </Disclosure></div>}
  </>;
}

function TaskTag({ item }: { item: LeaderWorkTask }) {
  const tag = stageTaskTag(item);
  return <Chip tone={tag.tone} data-stage-task-tag="">{tag.label}</Chip>;
}

/** Open Tasks with no milestone yet, each with a select that files it under an accepted one (`task.stage.set`). Out of the way unless there are some or the address asks (#unassigned). */
function Unassigned({ context, projection, work, rows, onApplied }: { context: MutationContext; projection: StageProjection; work: { items: LeaderWorkTask[]; complete: boolean } | undefined; rows: JourneyMilestone[]; onApplied(): void }) {
  const { unowned: count, declared } = projection.tasksNoStage;
  const unowned = (work?.items ?? []).filter(isUnowned);
  const options = rows.filter(({ stage }) => stage.state === "active").map(({ stage, name }) => ({ id: stage.id, name }));
  const [open, setOpen] = React.useState(() => typeof location !== "undefined" && location.hash === "#unassigned");
  React.useEffect(() => onNavigate(() => { if (location.hash === "#unassigned") setOpen(true); }), []);
  if (!count && !open && !declared) return null;
  return <div className="flex flex-wrap items-start gap-x-5 gap-y-1">
    {(count > 0 || open) && <details id="unassigned" className="group text-small" open={open} onToggle={event => setOpen(event.currentTarget.open)} data-unassigned="">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-label text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
        未归属的 {count} 项未关闭任务</summary>
      <div className="mt-2 pl-5">
        <p className={cn(muted, "m-0 mb-1")} data-unowned-line="">{unownedLine(count, work ? { items: unowned.length, complete: work.complete } : null)}</p>
        {work ? <ul className="m-0 flex list-none flex-col p-0">{unowned.map(task => <AssignRow key={task.taskId} context={context} task={task} options={options} onApplied={onApplied} />)}</ul>
          : <p className={cn(muted, "m-0")}>任务正在读取，读回后在这里列出。</p>}
      </div>
    </details>}
    {declared > 0 && <span className={muted} data-declared="">明确不属于里程碑 {declared} 项</span>}
  </div>;
}

/** One open Task with no stage: a select that files it under an active stage. The row leaves the area when the reread shows it owned. */
function AssignRow({ context, task, options, onApplied }: { context: MutationContext; task: LeaderWorkTask; options: Array<{ id: string; name: string }>; onApplied(): void }) {
  const command = useCommand(context, undefined);
  const allowed = hasPermission(context.principal, context.projectId, "task");
  const reread = () => { context.onChanged(); onApplied(); };
  const choose = (stageId: string) => { if (stageId) void command.submit(() => ({ type: "task.stage.set", taskId: task.taskId, stageId, reason: "在目标与里程碑页归到里程碑" }), reread); };
  const hint = `${task.taskId}-assign-hint`;
  return <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border py-2 first:border-t-0" data-unowned-task={task.taskId}>
    <a href={href(context.projectId, "task", task.taskId)} className="min-w-0 flex-1 text-small text-foreground [overflow-wrap:anywhere] hover:underline">{plainNames(task.title)}</a>
    <label className="flex items-center gap-2"><span className={muted}>归到里程碑</span>
      <Select aria-label={`把「${task.title}」归到里程碑`} aria-describedby={allowed ? undefined : hint} className="w-48 max-w-full" value="" disabled={!allowed || command.busy || !options.length} onChange={event => choose(event.target.value)}>
        <option value="">选一个里程碑…</option>{options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</Select></label>
    {!allowed && <p id={hint} className={cn(muted, "m-0 basis-full")}>这个身份没有任务写权限，不能归里程碑。</p>}
    {!options.length && allowed && <p className={cn(muted, "m-0 basis-full")}>现在没有已接受的里程碑可以选。</p>}
    {command.outcome && !command.outcome.applied && <p role="status" className={cn(muted, "m-0 basis-full")}>{command.outcome.message}</p>}
  </li>;
}
