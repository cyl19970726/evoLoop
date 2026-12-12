// The task's right column (docs/frontend/layout.md 右栏, 任务; design drawing WorkE 任务信息 and the 12-08 right-column drawing), as cards:
// 谁在做 (who, and why it is not moving) → its milestone as a span of days → state and reconciliation phase → 文档, each saying what it is →
// 交付 (this round and the ones before) → 历次修改. The same blocks serve the task page and the table view's
// selected row. Documents open as tabs beside the center (useContextPanel().openInPanel), never replacing it.
import { personalStatus, personalWork } from "./taskExperience";
import { BriefText, TaskActor } from "./TaskActor";
import { currentStageText, usedWaitResponsibility } from "../../shared/leaderWorkLoad";
import React from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { useQueries } from "@tanstack/react-query";
import { Button, CollapsibleRow, ErrorState, Icon, IconTile, ListRow, LoadingState, Meter, Notice, StatusTag, cardSurface, cn, type IconName, type Tone } from "@evoloop/ui";
import { ApiError, api, errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { deliveryTarget } from "../../shared/deliveryPresentation";
import { queryKeys, useProjectQuery } from "../../shared/query";
import { timingDuration, timingStageLabel } from "../../shared/taskTiming";
import { taskAssignmentRecordHref, type TaskSection } from "../../shared/taskNavigation";
import { personalPhaseLabel, taskStateStatus } from "../../shared/taskStatus";
import { mayRespondAsHuman } from "@evoloop/contracts";
import { readerNextText, relayProgress, relayRecipient, relayStageLabel, relayStateLabel, waitingText } from "../../shared/workPresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { ResponsibleName } from "../../shared/ui/RecordName";
import { useContextPanel } from "../../shared/ui/ContextPanel";
import { date, href } from "../../shared/ui/shared";
import { TaskAgentBlock } from "./TaskAgentBlock";
import { PeekBoundary, TaskDocumentPeek } from "./TaskDocumentPeek";
import { observationResultLabel, observationsForDelivery } from "./observationPresentation";
import { currentDelivery, matchingProjection, matchingTaskDetail } from "./taskExperience";
import { acceptanceReports, currentRoundText, deliveryRounds, documentLabel, earlierRoundsText, usedDespiteFailedCheck } from "./taskSidePresentation";
import { taskPhaseTone } from "./taskListPresentation";
import { phaseFact, type Read, type ReadState } from "./taskFactsPresentation";
import { taskMethodCaption, taskTimestamp, taskType } from "./taskWorkspacePresentation";
import { useRevisionOrigin } from "../../shared/useRevisionOrigin";
import { milestoneDetailHref, milestoneName } from "../stages";
import { milestoneSpan } from "./taskPagePresentation";
import { useStages } from "./journeyRead";

// The cards of the right column (the canvas drawing of 任务, its <aside>): `cardSurface` (14px corners, the card colour, a 1px line and the dark
// top highlight), 16px above and below and 18px at the sides, 8px between its lines, under a quiet 13px heading.
const card = cn(cardSurface, "flex min-w-0 flex-col gap-2 px-4.5 py-4");
const cardHeading = "flex min-w-0 items-center gap-1.5 text-label font-semibold text-muted-foreground";

function FactsSection({ title, children, label, className }: { title: string; children: React.ReactNode; label?: string; className?: string }) {
  return <section aria-label={label ?? title} className={cn(card, className)}>
    <h3 className={cardHeading}>{title}</h3>
    {children}
  </section>;
}

// Facts are label/value pairs in plain blocks: the old CSS still styles every `dl > div` as a two-column grid.
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div role="group" aria-label={label} className="flex flex-col gap-0.5"><p className="text-caption text-muted-foreground">{label}</p><div className="text-label text-foreground">{children}</div></div>;
}

/** The right column for one task. `detail` and `leader` are passed when the page already read them. */
export function TaskFacts({ context, taskId, detail: given, leader: givenLeader, leaderState: givenState, linkForTab, reopenAssignmentRecord, heading = false, outsideFilter = false }: {
  context: MutationContext; taskId: string; detail?: TaskDetail | null; leader?: LeaderWorkTask | null; leaderState?: ReadState;
  linkForTab(tab: TaskSection): string; reopenAssignmentRecord?: (() => void) | undefined; heading?: boolean; outsideFilter?: boolean;
}) {
  const projectId = context.projectId;
  const detailRead = useProjectQuery(projectId, ["task", taskId, "detail"], async () => {
    const value = await api().task(projectId, taskId);
    if (!matchingTaskDetail(value, projectId, taskId)) throw new Error("任务响应与所选项目、任务不符");
    return value;
  }, { enabled: given === undefined });
  const detail = given ?? (detailRead.data && matchingTaskDetail(detailRead.data, projectId, taskId)) ?? null;
  const leaderRead = useProjectQuery(projectId, ["task", taskId, "leader"], async () => {
    try { return await api().leaderTask(projectId, taskId); }
    catch (cause) { if (cause instanceof ApiError && cause.status === 404) return null; throw cause; }
  }, { enabled: givenLeader === undefined });
  const leader = givenLeader !== undefined ? givenLeader : leaderRead.data;
  const leaderState: ReadState = givenState ?? (givenLeader !== undefined ? "ready" : leaderRead.isPending ? "loading" : leaderRead.isError ? "failed" : "ready");
  const outside = outsideFilter && <p className="mb-2 rounded-md bg-muted px-3 py-1.5 text-caption text-text-secondary">保留所选任务 · 不在当前筛选结果中</p>;
  if (!detail) return <div data-ui="" data-task-facts={taskId}>{outside}{detailRead.error
    ? <ErrorState title="任务信息读取失败" happened={errorText(detailRead.error)} next="可以重新读取，或打开任务查看。"
      action={<span className="flex gap-2"><Button size="compact" onClick={() => void detailRead.refetch()}>重新读取</Button><Button asChild size="compact" variant="ghost"><a href={linkForTab("overview")}>打开任务</a></Button></span>} />
    : <LoadingState lines={6} label="正在读取任务信息" />}</div>;
  const matched = matchingProjection(detail.task, leader ?? undefined);
  const projection = matched?.personalHandoff?.version === detail.personalHandoff?.version ? matched : undefined;
  // A projection of another task version is being confirmed again; it is never shown as the current one.
  const phaseRead: Read<LeaderWorkTask | null> = leaderState === "ready" && leader && !projection ? { state: "checking", value: null }
    : { state: leaderState, value: leaderState === "ready" ? projection ?? null : null };
  const person = personalWork(phaseRead.value);
  const reviewBy = phaseRead.value?.personalHandoff?.reviewBy;
  return <div data-ui="" className="flex flex-col gap-3" data-task-facts={taskId}>
    {outside}
    {heading && <header className="mb-2 flex flex-col gap-1">
      <p className="text-caption text-muted-foreground">{taskType(detail.task.kind)} · 第 {detail.task.version} 版{taskMethodCaption(detail.revision?.method)}</p>
      <h2 className="text-body font-semibold leading-(--leading-tight) text-foreground">{detail.task.title}</h2>
      <a href={linkForTab("overview")} className="self-start text-label text-primary hover:underline">打开任务</a>
    </header>}
    <FactsSection title="谁在做">{reviewBy ? <p>等<TaskActor projectId={projectId} actor={reviewBy} me={context.principal.actorId} />核对交回的结果</p> : person ? <div data-personal-holder="">
      <p className="font-semibold"><TaskActor projectId={projectId} actor={person.recipientActorId} me={context.principal.actorId} /></p>
      <p className="text-label text-text-secondary">{person.stale ? "仅承接了旧版" : personalStatus(person.state)}</p>
    </div> : (detail.personalHandoff || leader?.personalHandoff) && phaseRead.state !== "ready" ? "待核对个人交接" : <TaskAgentBlock context={context} task={detail.task} work={phaseRead} runtimeHref={linkForTab("runtime")}
      recordHref={taskAssignmentRecordHref(linkForTab("overview"))} reopenAssignmentRecord={reopenAssignmentRecord} />}</FactsSection>
    <FactsSection title="里程碑"><MilestoneFacts projectId={projectId} read={phaseRead} /></FactsSection>
    {given === undefined && <FactsSection title="状态与对账阶段"><StatusFacts context={context} detail={detail} read={phaseRead} linkForTab={linkForTab} /></FactsSection>}
    <FactsSection title="文档" className="gap-1"><DocumentFacts projectId={projectId} detail={detail} /></FactsSection>
    <FactsSection title="交付"><DeliveryFacts projectId={projectId} detail={detail} phase={phaseRead.state === "ready" ? phaseRead.value?.phase ?? null : null} linkForTab={linkForTab} /></FactsSection>
    {/* Collapsed to one line, not boxed (design drawing WorkE): the version card sits below the other cards, not inside one. */}
    <VersionFacts projectId={projectId} detail={detail} linkForTab={linkForTab} />
  </div>;
}

export function StatusFacts({ context, detail, read, linkForTab }: {
  context: MutationContext; detail: TaskDetail; read: Read<LeaderWorkTask | null>; linkForTab(tab: TaskSection): string;
}) {
  const projection = read.state === "ready" ? read.value ?? undefined : undefined;
  const phase = phaseFact(read);
  const projectId = context.projectId;
  const task = detail.task;
  const open = task.state === "todo" || task.state === "in_progress";
  const pending = detail.impacts.filter(impact => impact.state === "pending").length;
  const timing = projection?.timing;
  const readerNext = readerNextText(projection?.reader, context.principal.actorId, mayRespondAsHuman(context.principal, context.projectId));
  const state = taskStateStatus[task.state];
  return <div className="flex flex-col gap-2.5" aria-label="状态与下一步">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      {(!open || !projection) && <span className="flex items-center gap-1.5 text-caption text-muted-foreground">任务<StatusTag tone={state.tone} label={state.label} /></span>}
      <span className="flex items-center gap-1.5 text-caption text-muted-foreground">{readerNext ? "技术对账" : "对账"}<StatusTag tone={phase.tone} indicatorTone={taskPhaseTone(projection?.phase)} label={phase.label} data-task-phase="" /></span>
    </div>
    {open || projection ? <Fact label="下一步">{readerNext ?? phase.next}
      {projection && projection.reader?.kind !== "acceptance" && projection.reader?.kind !== "opinion" &&
        !(projection.reader?.kind === "followed" && projection.reader.nextTask.state === "done") &&
        <span className="mt-0.5 block text-caption text-muted-foreground"><ResponsibleName projectId={projectId} item={projection} /></span>}</Fact> : null}
    {timing && <Fact label="阶段时间">{(projection && personalPhaseLabel(projection)) ?? currentStageText(timing.current.stage, projection?.phase, timingStageLabel[timing.current.stage] ?? "阶段未知")}
      <span className="mt-0.5 block text-caption text-muted-foreground">已历时 {timingDuration(timing.current.elapsedMs)}
        {!readerNext && <> · {(projection && usedWaitResponsibility(projection)) ?? waitingText(timing.current.waitingFor, projection?.assignment ?? null)}</>}</span></Fact>}
    {projection?.plan && (projection.plan.priority || projection.plan.dueAt || projection.plan.plannedStartAt) && <Fact label="优先级与截止">
      {[projection.plan.priority ? `P${projection.plan.priority}` : "", projection.plan.dueAt ? `截止 ${taskTimestamp(projection.plan.dueAt)}` : "",
        projection.plan.plannedStartAt ? `计划开始 ${taskTimestamp(projection.plan.plannedStartAt)}` : ""].filter(Boolean).join(" · ")}</Fact>}
    {projection && projection.dependencies.length > 0 && <Fact label="前置任务">{projection.dependencies.filter(item => !item.acceptanceSatisfied).length
      ? `${projection.dependencies.filter(item => !item.acceptanceSatisfied).length} 项尚未验收` : `${projection.dependencies.length} 项均已验收`}</Fact>}
    {projection?.review && <Fact label="Leader 决定">{projection.review.decision === "deferred" ? "已暂缓" : "已核对"}<span className="mt-0.5 block text-caption text-muted-foreground">{projection.review.reason}</span></Fact>}
    {pending > 0 && <p className="text-label text-warning">{pending} 项依据变化待复核。<a className="text-primary hover:underline" href={linkForTab("basis")}>去复核</a></p>}
  </div>;
}

/**
 * 里程碑: its name, its due date in numerals, and a track from the day it was set (the stage record's creation) to its due date with today on it, then the
 * days left. A milestone without a due date, or whose start is not read, gets a dashed track and the words say which end is missing.
 */
function MilestoneFacts({ projectId, read }: { projectId: string; read: Read<LeaderWorkTask | null> }) {
  const projection = read.state === "ready" ? read.value : null;
  const ownership = projection?.stageOwnership;
  const stage = projection?.stage && ownership?.state !== "none" && ownership?.state !== "unassigned" ? projection.stage : null;
  // The stage records, under the same key as 目标与里程碑 reads them (journeyRead.useStages): one read, one cache entry.
  const records = useStages(projectId, !!stage);
  if (read.state !== "ready") return <p className="text-label text-muted-foreground" data-task-milestone="unread">{read.state === "failed" ? "里程碑没有读到：当前工作安排暂不可读取。" : "正在读取里程碑…"}</p>;
  if (!stage) return <p className="text-label text-text-secondary" data-task-milestone="none">{!projection ? "当前工作安排未登记，里程碑无从判断。"
    : ownership?.state === "none" ? `不属于里程碑${ownership.reason ? `：${ownership.reason}` : ""}` : ownership?.state === "unassigned" ? "还没有登记属于哪个里程碑。" : "里程碑未登记。"}</p>;
  const record = Array.isArray(records.data) ? records.data.find(item => item.id === stage.stageId) : undefined;
  const span = milestoneSpan(record?.createdAt, stage.dueOn, Date.now());
  const overdue = span.daysLeft !== null && span.daysLeft < 0;
  // The due date sits at the row's end, under the track (design drawing WorkE); the name stays alone above it.
  return <div className="flex min-w-0 flex-col gap-2" data-task-milestone={stage.stageId}>
    <a className="min-w-0 font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere] hover:text-primary" href={milestoneDetailHref(projectId, stage.stageId)}>{milestoneName(stage, stage.deliverable)}</a>
    <Meter percent={span.percent} label={span.label} tone={overdue ? "waiting" : "blue"} />
    <div className="flex min-w-0 justify-between gap-2 text-caption text-muted-foreground">
      <span className="font-numeric tabular-nums">{span.setLabel ? `${span.setLabel} 定下` : records.isError ? "定下的日子没有读到" : records.isPending ? "读取中…" : record ? "定下的日子未记录" : "这个里程碑的记录没有读到"}</span>
      <span className={cn(overdue && "font-semibold text-warning")} data-milestone-days={span.daysLeft ?? "none"}>{span.words}</span>
      {span.dueLabel && <span className="shrink-0 font-numeric tabular-nums" title={stage.dueOn ?? undefined}>{span.dueLabel}</span>}
    </div>
  </div>;
}

type RelatedDocument = { key: string; relation: "content" | "visual" | "link" | "basis" | "delivery" | "report"; documentId: string; revisionId: string | null; report?: string };
/** Each kind of related document has its own tile (design drawing: the task's text a page, a fixed basis a shield, a report a check). */
const documentTile: Record<RelatedDocument["relation"], { icon: IconName; tone: Tone }> = {
  content: { icon: "document", tone: "blue" }, visual: { icon: "paperclip", tone: "teal" }, link: { icon: "paperclip", tone: "teal" }, basis: { icon: "shield", tone: "violet" },
  delivery: { icon: "box", tone: "sky" }, report: { icon: "search-check", tone: "teal" },
};
const relationWord: Record<RelatedDocument["relation"], string> = {
  content: "任务正文", visual: "当前图和目标图", link: "关联到任务的文档", basis: "开始时固定的依据", delivery: "这一轮交付的文档", report: "验收报告",
};

/**
 * 文档 (the 12-08 right-column drawing): one row per document, each saying what it is — 任务正文, 当前图和目标图, 第二次验收报告：没通过 — never the
 * record's type word. Acceptance reports come from the acceptor's answers that name them, numbered by the delivery they judged.
 */
function DocumentFacts({ projectId, detail }: { projectId: string; detail: TaskDetail }) {
  const panel = useContextPanel();
  const task = detail.task;
  const latest = currentDelivery(detail);
  const deliveryDoc = latest ? deliveryTarget(latest, projectId) : null;
  const reports = acceptanceReports(projectId, detail.deliveries ?? [], detail.observations ?? []);
  const visuals = detail.revision.visualEvidence?.documents ?? [];
  const visualIds = new Set(visuals.map(document => document.documentId));
  const linked = new Set([...detail.links.map(link => link.documentId), ...visualIds]);
  const reportOf = new Map(reports.map(report => [report.documentId, report]));
  const rows: RelatedDocument[] = [
    { key: "content", relation: "content", documentId: task.contentDocumentId, revisionId: task.contentRevisionId },
    ...visuals.map(document => ({ key: `visual:${document.documentId}:${document.revisionId}`, relation: "visual" as const, ...document })),
    ...detail.links.filter(link => !visualIds.has(link.documentId) && !reportOf.has(link.documentId)).map(link => ({ key: `link:${link.id}`, relation: "link" as const, documentId: link.documentId, revisionId: null })),
    ...(detail.basis?.members ?? []).filter(member => member.documentId !== task.contentDocumentId && !linked.has(member.documentId))
      .map(member => ({ key: `basis:${member.documentId}:${member.revisionId}`, relation: "basis" as const, documentId: member.documentId, revisionId: member.revisionId })),
    // Reports open the fixed version named by the reviewer, even when the document is also linked to the task.
    ...reports.map(report => ({ key: `report:${report.documentId}`, relation: "report" as const, documentId: report.documentId,
      revisionId: report.revisionId, report: report.label })),
    ...(deliveryDoc?.kind === "document" ? [{ key: "delivery", relation: "delivery" as const, documentId: deliveryDoc.documentId, revisionId: deliveryDoc.revisionId }] : []),
  ];
  const ids = [...new Set(rows.map(row => row.documentId))];
  // Same validation as taskDocuments.ts's useTaskDocuments (same queryKey, a separate read here since this ids
  // set also covers deliveries and reports): a response that comes back 200 but is not actually this document is treated as a
  // failed read, not silently kept as "still loading" forever (there was nothing here to catch it).
  const reads = useQueries({ queries: ids.map(id => ({ queryKey: queryKeys.project(projectId, "document-detail", id), queryFn: async () => {
    const value = await api().document(projectId, id);
    if (value?.document?.id !== id || value.document.projectId !== projectId) throw new Error("文档响应与当前项目不符");
    return value;
  }, retry: false })) });
  const documents = Object.fromEntries(ids.map((id, index) => [id, reads[index]]));
  // One flat list, 44px rows 2px apart (design drawing WorkE `.out`, `.box`'s own gap).
  return <ul className="-mx-2 flex flex-col gap-0.5" data-task-documents="">
    {rows.map(row => {
      const read = documents[row.documentId];
      const document = read?.data?.document;
      const title = documentLabel(row, document) ?? (read?.error ? "文档名称暂不可读" : "正在读取…");
      const moved = row.revisionId && document && document.currentRevisionId !== row.revisionId;
      const tile = documentTile[row.relation];
      const leading = <IconTile icon={<Icon name={tile.icon} size={16} />} tone={tile.tone} size={32} />;
      // The document's own title and how it relates stay in the hover title; the row says what it is.
      const meta = [document?.title, relationWord[row.relation], row.revisionId ? moved ? "任务按旧版 · 文档已有新版" : "任务按的这一版" : "最新一版"].filter(Boolean).join(" · ");
      // A moved document is a real warning, not just a descriptive word: visible in the row itself and read out as part of its name.
      const trailing = moved ? <span className="flex shrink-0 items-center gap-1 text-caption text-warning"><Icon name="warning" size={13} />有新版</span> : undefined;
      const relation = `${relationWord[row.relation]}${row.revisionId ? " · 任务固定的修订" : ""}`;
      const open = () => panel?.openInPanel({
        id: `document:${row.documentId}@${row.revisionId ?? "current"}`, title: document?.title ?? "文档",
        ownerTaskId: task.id,
        href: href(projectId, "document", row.documentId, row.revisionId ?? undefined),
        render: () => <PeekBoundary><TaskDocumentPeek projectId={projectId} documentId={row.documentId} revisionId={row.revisionId} relation={relation} /></PeekBoundary>,
      });
      return <li key={row.key} title={meta} data-document-relation={row.relation}>{panel
        ? <ListRow onSelect={open} leading={leading} title={title} trailing={trailing} className="py-1.5" />
        : <ListRow href={href(projectId, "document", row.documentId, row.revisionId ?? undefined)} leading={leading} title={title} trailing={trailing} className="py-1.5" />}</li>;
    })}
  </ul>;
}

/** 交付 (the 12-08 right-column drawing): whether this round delivered, how many times before and with what result, then the details of this round's. */
function DeliveryFacts({ projectId, detail, phase, linkForTab }: { projectId: string; detail: TaskDetail; phase: LeaderWorkTask["phase"] | null; linkForTab(tab: TaskSection): string }) {
  const panel = useContextPanel();
  const latest = currentDelivery(detail);
  const relays = useProjectQuery(projectId, ["task", detail.task.id, "acceptance-relay"], () => api().acceptanceRelay(projectId, detail.task.id));
  const observations = latest ? observationsForDelivery(detail.observations ?? [], latest.id) : [];
  const target = latest ? deliveryTarget(latest, projectId) : null;
  const rounds = deliveryRounds(detail.deliveries ?? [], detail.observations ?? [], latest?.id ?? null);
  const closed = detail.task.state === "done" || detail.task.state === "cancelled";
  return <div className="flex flex-col gap-2.5">
    <div className="flex flex-col gap-1" data-delivery-rounds="">
      <p className="text-label text-foreground" data-delivery-current="">{currentRoundText(rounds.current, {
        closed, rework: phase === "rework", usedDespiteFailedCheck: usedDespiteFailedCheck(latest, observations),
      })}</p>
      <p className="text-caption text-muted-foreground" data-delivery-earlier="">{earlierRoundsText(rounds.earlier)}</p>
    </div>
    {latest && target && <div className="flex flex-col gap-2.5">
      <Fact label="交了什么">{target.kind === "document"
        ? panel ? <Button variant="link" className="whitespace-normal text-left" onClick={() => panel.openInPanel({
          id: `document:${target.documentId}@${target.revisionId}`, title: "这一轮交付的文档", ownerTaskId: detail.task.id, href: target.href,
          render: () => <PeekBoundary><TaskDocumentPeek projectId={projectId} documentId={target.documentId} revisionId={target.revisionId} relation="这一轮交付的文档 · 交付时的那一版" /></PeekBoundary>,
        })}>阅读这一轮交付的文档</Button> : <a className="text-primary hover:underline" href={target.href}>阅读这一轮交付的文档</a>
        : target.href ? <a className="text-primary hover:underline" href={target.href} target={target.href.startsWith("/") ? undefined : "_blank"} rel="noopener noreferrer">{target.label}</a>
          : <span>{target.kind === "fallback" ? target.label : "成果入口不可打开"}</span>}
        <span className="mt-0.5 block text-caption text-muted-foreground">登记于 {date(latest.createdAt)}</span></Fact>
      <Fact label="技术检查"><StatusTag tone={latest.technicalResult === "passed" ? "done" : "blocked"} label={latest.technicalResult === "passed" ? "已通过" : "未通过"} /></Fact>
      <Fact label="验收">{observations.length
        ? <ul className="flex flex-col gap-0.5">{observations.map(item => <li key={item.id}>{observationResultLabel[item.result]} · <TaskActor projectId={projectId} actor={item.observer} fallback="验收者" />（{item.observerKind === "human" ? "人" : "智能体"}）</li>)}</ul>
        : <span className="text-text-secondary">还没有人用过这一轮交付。</span>}</Fact>
    </div>}
    {relays.error && <p role="status" className="text-caption text-muted-foreground">验收安排暂未读回：{errorText(relays.error)}</p>}
    {!!relays.data?.items?.length && <div className="flex flex-col gap-1.5" aria-label="验收接力">
      <h4 className="text-caption font-medium text-muted-foreground">验收接力</h4>
      {relays.data.items.map(item => <div key={item.relayId} className="rounded-md bg-muted px-3 py-2 text-caption text-text-secondary">
        <p className="font-medium text-foreground">{relayStageLabel[item.stage] ?? "验收"} · {relayStateLabel[item.state] ?? "状态未识别"}</p>
        <p><BriefText projectId={projectId} text={item.scopeDescription} /></p>
        <p><BriefText projectId={projectId} text={relayRecipient(item)} /></p>
        {item.blockedReason && <p className="text-warning">投递受阻，需要处理；原因见完整标识。</p>}
        <p>{relayProgress(item)}</p>
        <FullIdentifiers className="mt-1" rows={[{ label: "验收范围", value: item.scopeKey }, { label: "接收者", value: item.recipientActorId },
          { label: "受阻原因", value: item.blockedReason, text: true }, { label: "验收安排", value: item.relayId }]} />
      </div>)}
    </div>}
    <Button asChild size="compact" className="self-start"><a href={linkForTab("delivery")}>看每一次交付和验收</a></Button>
  </div>;
}

function VersionFacts({ projectId, detail, linkForTab }: { projectId: string; detail: TaskDetail; linkForTab(tab: TaskSection): string }) {
  const { task, revision } = detail;
  const pending = detail.impacts.filter(impact => impact.state === "pending").length;
  const origin = useRevisionOrigin(projectId, revision, task.id);
  // 评价与后果 is not in the navigation; this task's page links to it only when the task has an evaluation.
  const evaluations = useProjectQuery(projectId, ["task-evaluations", task.id], () => api().evaluations(projectId, undefined, task.id), { retry: false });
  const evaluated = (evaluations.data?.items.length ?? 0) > 0;
  // One line, undecorated (design drawing WorkE; named 历次修改 by the 12-08 right-column drawing); the card it used to be is what opens.
  return <CollapsibleRow className="px-0.5" triggerClassName="text-caption"
    summary={<span className="inline-flex items-center gap-1.5"><Icon name="history" size={16} />历次修改</span>}>
    <div className="flex flex-col gap-2 pt-1">
      <Fact label="当前版本">第 {task.version} 版 · {date(revision.createdAt)}<span className="mt-0.5 block text-caption text-muted-foreground" data-revision-origin="">{origin.line}</span></Fact>
      <Fact label="固定依据">{detail.basis ? `${detail.basis.members.length} 份文档的固定修订` : "这个修订没有固定依据集合"}{pending > 0 && <span className="mt-0.5 block text-caption text-warning">{pending} 项依据变化待复核</span>}</Fact>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-label">
        <a className="text-primary hover:underline" href={linkForTab("history")}>历史修订与决定</a>
        <a className="text-primary hover:underline" href={linkForTab("basis")}>依据与影响</a>
        {evaluated && <a className="text-primary hover:underline" href={`${href(projectId, "evaluations")}?taskId=${encodeURIComponent(task.id)}`}>评价与后果</a>}
      </div>
      <FullIdentifiers rows={[{ label: "任务", value: task.id }, { label: "任务修订", value: revision.id },
        { label: "正文文档", value: task.contentDocumentId }, { label: "正文修订", value: task.contentRevisionId }, ...origin.identifiers]} />
      {detail.task.legacyDecision && <Notice tone="waiting">这个任务带有旧版判断记录，请在历史里核对理由。</Notice>}
    </div>
  </CollapsibleRow>;
}
