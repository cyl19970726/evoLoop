// 交付与使用 (tasks.md 内容与状态): every delivery of this task, newest first, with its fixed artifact, technical
// check, declared source run and the use observed for that delivery only; then the acceptance relay and the
// acceptance decisions. A finished run, a technical check and actual use are separate facts; old deliveries keep
// their own records and are never carried over to a newer revision.
import React from "react";
import { useQueries } from "@tanstack/react-query";
import { hasPermission, isProjectMember, type DocumentDetail, DocumentRevision, RuntimeRunRecord, TaskDetail } from "@evoloop/contracts";
import { Button, StatusTag, cn } from "@evoloop/ui";
import { api, ApiError, errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/command";
import type { AcceptanceRelayView } from "@evoloop/contracts/acceptance-relay";
import { deliveryTarget, verifiedDocumentTitle, type DeliveryTarget } from "../../shared/deliveryPresentation";
import { fixedContent, queryKeys, useProjectQuery } from "../../shared/query";
import { runtimeClient } from "../../shared/runtimeClient";
import { taskSectionHref } from "../../shared/taskNavigation";
import { withReturn } from "../../shared/returnLink";
import { taskOrigin } from "./taskOrigin";
import { relayProgress, relayRecipient, relayStageLabel, relayStateLabel } from "../../shared/workPresentation";
import { appPath } from "../../shared/appPath";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { date, href } from "../../shared/ui/shared";
import { preconditionStatus } from "./acceptanceConventionPresentation";
import { deliveryRunHref, recentDeliveryRunIds, verifiedDeliveryRun } from "./deliveryRun";
import { DocumentLink } from "./DocumentLink";
import { EvidenceText } from "./EvidenceText";
import { observationResultLabel, observationsForDelivery, observerKindLabel } from "./observationPresentation";
import { Fine, ReadNote, TabSection } from "./TaskForms";
import { actorRow, actorText } from "../../shared/actorPresentation";
import { ActorIdentifiers } from "../../shared/ui/ActorIdentifiers";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];
import { TaskConditionList } from "./TaskConditionList";
import { isWholeConditionReview, wholeConditionReviewNote } from "./taskReadingPresentation";

type Observation = NonNullable<TaskDetail["observations"]>[number];
const emptyDeliveries: Delivery[] = [];

/** The verified title of each delivered document; a failed read never turns the declared reference into a title. */
function useDeliveryTitles(projectId: string, deliveries: Delivery[]) {
  const targets = deliveries.map(delivery => ({ delivery, target: deliveryTarget(delivery, projectId) }))
    .filter((item): item is { delivery: Delivery; target: Extract<DeliveryTarget, { kind: "document" }> } => item.target.kind === "document");
  const reads = useQueries({ queries: targets.flatMap(({ target }) => [
    { queryKey: queryKeys.project(projectId, "document-detail", target.documentId), queryFn: () => api().document(projectId, target.documentId), retry: false },
    { queryKey: queryKeys.project(projectId, fixedContent, target.documentId, target.revisionId, "revision"),
      queryFn: () => api().documentRevision(projectId, target.documentId, target.revisionId), retry: false, staleTime: Infinity },
  ]) });
  const titles: Record<string, { title: string | null; checked: boolean }> = {};
  targets.forEach(({ delivery, target }, index) => {
    const documentRead = reads[index * 2], revisionRead = reads[index * 2 + 1];
    const document = documentRead?.data as DocumentDetail | undefined, revision = revisionRead?.data as DocumentRevision | undefined;
    const checked = !documentRead?.isPending && !revisionRead?.isPending;
    titles[delivery.id] = { checked, title: document && revision ? verifiedDocumentTitle(delivery, target, projectId, document.document, revision) : null };
  });
  return titles;
}

/** The same recorded read and observation link used by the CLI. Each remains a separate act by the named reader. */
function HumanRelayAction({ context, item, observation, mayLink, onChanged }: {
  context: MutationContext; item: AcceptanceRelayView; observation?: Observation | undefined; mayLink: boolean; onChanged(): void;
}) {
  const [pending, setPending] = React.useState<{
    step: "read" | "observation";
    command: { operationId: string; expectedVersion: number; evidence?: string; observationId?: string };
  }>();
  const [status, setStatus] = React.useState("");
  const busy = React.useRef(false);
  const [sending, setSending] = React.useState(false);
  async function record() {
    if (busy.current) return;
    const step = item.humanReadAt ? "observation" : "read";
    if (step === "observation" && !pending && (!mayLink || !observation)) return;
    const fixed = pending ?? { step, command: { operationId: crypto.randomUUID(), expectedVersion: item.version,
      ...(step === "read" ? { evidence: "指定使用者本人确认已查阅这份固定验收安排。" } : { observationId: observation!.id }) } };
    busy.current = true;
    setSending(true);
    setStatus("");
    try {
      await api().recordHumanAcceptance(context.projectId, item.taskId, item.relayId, fixed.step, fixed.command);
      setPending(undefined);
      setStatus("已登记，正在读取验收安排。");
      onChanged();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        setPending(undefined);
        setStatus(errorText(cause));
        if (cause.status === 403 && fixed.step === "observation") onChanged();
      } else {
        setPending(fixed);
        setStatus("这次接力操作的结果未确认。重试会核对原操作。");
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  }
  if (item.observationId) return null;
  if (item.humanReadAt && !mayLink && pending?.step !== "observation")
    return <Fine>已确认阅读。关联使用观察需要任务写权限。</Fine>;
  if (item.humanReadAt && !observation && !pending) return <Fine>已确认阅读。核对固定成果并登记使用观察后，可在这里关联该条记录。</Fine>;
  return <div className="flex flex-col items-start gap-1">
    <Button variant="secondary" size="compact" disabled={context.blocked || sending} onClick={() => void record()}>
      {item.humanReadAt ? (mayLink ? "关联本次使用观察" : "核对原观察关联") : "确认已读验收安排"}
    </Button>
    {status && <p className="text-caption text-text-secondary" role="status">{status}</p>}
  </div>;
}

/** The delivery a link asked for (?delivery=ID), if any. */
const locatedDelivery = (): string | null => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("delivery");

/** The observation a link asked for (?observation=ID), if any: the return opinion a rework round points to. */
const locatedObservation = (): string | null => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("observation");

export function TaskDeliveryTab({ projectId, detail, active, actionsHref, actorId, convention, context, allowHumanRelay }: {
  projectId: string; detail: TaskDetail; active: boolean; actionsHref: string; actorId?: string;
  /** The work index's acceptance convention for this Task, when read: gives the precondition line. */
  convention?: Parameters<typeof preconditionStatus>[0];
  context?: MutationContext | undefined; allowHumanRelay?: boolean;
}) {
  const deliveries = detail.deliveries ?? emptyDeliveries;
  const latestId = deliveries.at(-1)?.id;
  const titles = useDeliveryTitles(projectId, deliveries);
  // A link from the dynamic view (?tab=delivery&delivery=ID) lands on that delivery: it is scrolled into view and marked, only when this tab is on screen.
  const located = locatedDelivery();
  const locatedOpinion = locatedObservation();
  React.useEffect(() => {
    if (!active || !(located || locatedOpinion)) return;
    const frame = window.requestAnimationFrame(() => {
      // The opinion itself when the link names one and it is on this page, else the delivery.
      const opinion = locatedOpinion ? [...document.querySelectorAll<HTMLElement>("[data-observation]")].find(item => item.dataset.observation === locatedOpinion) : undefined;
      if (opinion) { opinion.scrollIntoView({ block: "center" }); return; }
      const element = [...document.querySelectorAll<HTMLElement>("[data-delivery]")].find(item => item.dataset.delivery === located);
      element?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, located, locatedOpinion, deliveries.length, detail.observations?.length]);
  // The declared source runs are checked only while this tab is on screen: the latest five by themselves, older
  // ones on request.
  const [requested, setRequested] = React.useState<string[]>([]);
  const automatic = recentDeliveryRunIds(deliveries, projectId, detail.task.id);
  const runIds = [...new Set(deliveries.map(delivery => delivery.runId).filter((id): id is string => !!id))];
  const runReads = useQueries({ queries: runIds.map(runId => ({
    queryKey: queryKeys.project(projectId, "runtime", "run", runId),
    queryFn: async () => {
      const run = await runtimeClient("", projectId).run(runId);
      const verified = verifiedDeliveryRun(projectId, detail.task.id, runId, run);
      if (!verified) throw new Error("来源运行与交付登记的项目或任务不符");
      return verified;
    },
    enabled: active && (automatic.includes(runId) || requested.includes(runId)), retry: false,
  })) });
  const runs = Object.fromEntries(runIds.map((id, index) => [id, runReads[index]!]));
  const relays = useProjectQuery(projectId, ["task", detail.task.id, "acceptance-relay"], async () => {
    const value = await api().acceptanceRelay(projectId, detail.task.id);
    if (!Array.isArray(value?.items)) throw new Error("验收安排响应格式不符");
    return value;
  }, { enabled: active });
  // The right column reads the same key without checking the answer's shape; only a list counts here.
  const relayItems = Array.isArray(relays.data?.items) ? relays.data!.items : null;
  const open = detail.task.state === "in_progress";
  const precondition = preconditionStatus(convention, date, actorText);
  const mayReadRelay = allowHumanRelay && !!context && context.principal.identityKind === "human" &&
    isProjectMember(context.principal, projectId) && !precondition?.waiting;
  const mayLinkObservation = relays.data?.canLinkObservation ?? (!!context && hasPermission(context.principal, projectId, "task"));
  return <div className="flex flex-col gap-8">
    <TabSection title="交付记录" meta={deliveries.length ? `${deliveries.length} 次交付` : undefined}
      action={open ? <a href={actionsHref} className="text-label text-primary hover:underline">{precondition?.waiting ? "登记交付" : "登记交付或使用观察"}</a> : undefined}>
      {precondition && <p className={`text-label ${precondition.waiting ? "text-warning" : "text-text-secondary"}`} data-precondition={precondition.waiting ? "waiting" : "met"}>
        {precondition.text}{precondition.waiting ? "；满足并标记之前不能验收" : ""}</p>}
      {precondition?.evidence && <Fine>标记依据：{precondition.evidence}</Fine>}
      {active && deliveries.length > 5 && <Fine>只自动核对最近 5 次交付的来源运行；更早的可以逐条核对。</Fine>}
      {!deliveries.length && <p className="text-label text-text-secondary">还没有交付。任务状态和运行结束都不代替成果与使用记录。</p>}
      <div className="flex flex-col">
        {[...deliveries].reverse().map(delivery => <DeliveryRecord key={delivery.id} projectId={projectId} detail={detail} delivery={delivery}
          timing={relays.data?.timings?.find(t => t.deliveryId === delivery.id)} latest={delivery.id === latestId} title={titles[delivery.id]} run={delivery.runId ? runs[delivery.runId] : undefined}
          active={active} actorId={actorId} onCheckRun={id => setRequested(current => current.includes(id) ? current : [...current, id])} />)}
      </div>
    </TabSection>
    <TabSection title="验收接力">
      <ReadNote read={relays} what="验收安排" />
      {relayItems && (relayItems.length
        ? <ul className="flex flex-col gap-2" aria-label="验收接力">{relayItems.map(item => <li key={item.relayId} className="flex flex-col gap-0.5 border-t border-border px-0 py-3">
          <p className="text-label font-medium text-foreground">{relayStageLabel[item.stage] ?? "验收"} · {relayStateLabel[item.state] ?? "状态未识别"} · {relayRecipient(item)}</p>
          <p className="text-label text-text-secondary">{item.scopeDescription}</p>
          <Fine>{relayProgress(item)}</Fine>
          {context && mayReadRelay && item.mode === "human" && item.recipientActorId === actorId &&
            item.state === "pending" && item.deliveryId === latestId && item.taskRevisionId === detail.revision.id &&
            <HumanRelayAction key={item.version} context={context} item={item} mayLink={mayLinkObservation}
              observation={(detail.observations ?? []).filter(result =>
                result.deliveryId === item.deliveryId && result.observerKind === "human" && result.observer === actorId &&
                result.actorId === actorId && Date.parse(result.createdAt) >= Date.parse(item.createdAt)).at(-1)}
              onChanged={() => { void relays.refetch(); context.onChanged(); }} />}

          {item.blockedReason && <p className="text-caption text-warning">投递受阻，需要处理；原因见完整标识。</p>}
          <FullIdentifiers rows={[{ label: "验收范围", value: item.scopeKey }, { label: "接收者", value: item.recipientActorId },
            { label: "受阻原因", value: item.blockedReason, text: true }, { label: "固定交付", value: item.deliveryId }, { label: "验收安排", value: item.relayId }]} />
        </li>)}</ul>
        : <p className="text-label text-text-secondary">还没有为这项任务安排验收接力。</p>)}
    </TabSection>
    <TabSection title="验收与关闭" meta={detail.closures?.length ? `${detail.closures.length} 次` : undefined}>
      {!(detail.closures ?? []).length ? <p className="text-label text-text-secondary">还没有验收决定；交付和使用记录不等于已验收。</p>
        : <div className="flex flex-col gap-4">{(detail.closures ?? []).map(closure => <article key={closure.id} className="flex flex-col gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
          <h3 className="text-small font-semibold text-foreground">验收决定 · {date(closure.createdAt)}</h3>
          <Fine>{closure.decisionId ? "依据：已结算的判断。只完成本轮判断，不代表来源业务任务完成。" : "依据：本任务的交付。"} 审阅者 {actorText(closure.actorId)}</Fine>
          <EvidenceText label="逐项验收证据" value={closure.acceptanceEvidence} projectId={projectId} />
          <EvidenceText label="理由" value={closure.reason} projectId={projectId} />
          {(closure.sourceTaskId || closure.handoffTaskId) && <p className="flex flex-wrap gap-x-3 text-label">
            {closure.sourceTaskId && <a className="text-primary hover:underline" href={href(projectId, "task", closure.sourceTaskId)}>原业务任务</a>}
            {closure.handoffTaskId && <a className="text-primary hover:underline" href={href(projectId, "task", closure.handoffTaskId)}>交接出的待办任务（仍要独立完成）</a>}
          </p>}
          {closure.waitingInboxId && <Fine>还有待承接的来源事项，原业务责任仍要处理。</Fine>}
          <FullIdentifiers rows={[{ label: "交付", value: closure.deliveryId }, { label: "判断", value: closure.decisionId },
            { label: "来源入站", value: closure.sourceInboxId }, { label: "来源事件", value: closure.sourceEventId },
            { label: "待承接入站", value: closure.waitingInboxId }, { label: "正式子派发", value: closure.handoffDispatchId }, { label: "验收记录", value: closure.id },
            actorRow("审阅者", closure.actorId)]} />
        </article>)}</div>}
    </TabSection>
  </div>;
}

function elapsed(from: string, to: string) {
  const seconds = Math.floor((Date.parse(to) - Date.parse(from)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return "时间待核对";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function DeliveryRecord({ timing, projectId, detail, delivery, latest, title, run, active, onCheckRun, actorId }: {
  timing?: import("@evoloop/contracts/acceptance-relay").DeliveryAcceptanceTiming | undefined;
  projectId: string; detail: TaskDetail; delivery: Delivery; latest: boolean; title?: { title: string | null; checked: boolean };
  run?: { data: RuntimeRunRecord | undefined; error: unknown; isFetching: boolean }; active: boolean; onCheckRun(id: string): void;
  actorId?: string | undefined;
}) {
  const observations = observationsForDelivery(detail.observations ?? [], delivery.id);
  const target = deliveryTarget(delivery, projectId);
  const inScope = delivery.projectId === projectId && delivery.taskId === detail.task.id;
  const current = delivery.taskRevisionId === detail.revision.id;
  return <article className="flex flex-col gap-3 border-t border-border py-5 first:border-t-0 first:pt-0" data-delivery={delivery.id} data-delivery-located={locatedDelivery() === delivery.id ? "" : undefined} aria-label={latest ? "最新交付" : "历史交付"}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-small font-semibold text-foreground">{latest ? "最新交付" : "历史交付"}</h3>
      <StatusTag tone={delivery.technicalResult === "passed" ? "done" : "blocked"} label={delivery.technicalResult === "passed" ? "技术检查通过" : "技术检查未通过"} />
      {/* Only the latest delivery of a task that is still open can be out of date; older deliveries are history by their heading, and a closed task's delivery was accepted as it was. */}
      {latest && !current && (detail.task.state === "todo" || detail.task.state === "in_progress") && <StatusTag tone="history" label="属于旧修订" />}
    </div>
    <Fine>登记于 {date(delivery.createdAt)} · 登记者 {actorText(delivery.actorId)}{delivery.submittedByActorId ? ` · 提交者 ${actorText(delivery.submittedByActorId)}` : ""}</Fine>
    {timing && <Fine>登记至开始验收 · {timing.startedAt ? elapsed(timing.registeredAt,timing.startedAt)
      : timing.queueState === "withdrawn" ? "已撤回" : timing.queueState === "superseded" ? "已失效"
      : timing.queueState === "reconciliation_required" ? "原投递回执待核"
      : !timing.signedAt && (timing.queueState === "waiting" || timing.queueState === "reserved")
        ? "已等待 " + elapsed(timing.registeredAt,new Date().toISOString()) : "缺开始记录"}
      {"　"}登记至签收 · {timing.signedAt ? elapsed(timing.registeredAt,timing.signedAt)
        : observations.some(o => o.result === "used") ? "缺本人签收记录" : "待签收"}</Fine>}
    <div className="flex flex-col gap-1">
      <p className="text-caption text-muted-foreground">固定成果</p>
      {target.kind === "document"
        ? <DocumentLink projectId={projectId} taskId={detail.task.id} documentId={target.documentId} revisionId={target.revisionId} title={title?.title ?? "交付物"} relation="交付物 · 本次交付的固定修订"
          className="text-small font-medium">{title?.title || "交付的文档（标题未核实）"}</DocumentLink>
        : target.href ? <a className="text-small font-medium text-primary hover:underline [overflow-wrap:anywhere]" href={target.href}
          target={appPath(target.href) ? undefined : "_blank"} rel={appPath(target.href) ? undefined : "noopener noreferrer"}>{target.label}</a>
          : <p className="text-small font-medium text-foreground [overflow-wrap:anywhere]">{target.kind === "fallback" ? target.label : "成果入口不可打开"}</p>}
      {target.kind === "document" && title?.checked && !title.title && <Fine>标题或原件校验未通过；请在完整标识里核对原始位置。</Fine>}
      {(target.kind === "knowledge" || target.kind === "evaluation") && <Fine>入口指向{target.kind === "knowledge" ? "知识" : "评价"}的固定修订；产物声明的版本见完整标识。</Fine>}
    </div>
    <p className="text-label text-text-secondary">登记时的任务修订：<a className="text-primary hover:underline" href={taskSectionHref(projectId, delivery.taskId, { revisionId: delivery.taskRevisionId })}>
      {current ? "当前修订" : "打开当时的修订（只读）"}</a></p>
    <div className="text-label text-text-secondary" data-delivery-run="">来源运行：{!delivery.runId ? "未声明来源运行；旧交付不会自动归于任何评价尝试。"
      : !inScope ? "交付来源与当前任务范围不符，不提供运行入口。"
        : run?.data ? <span className="inline-flex flex-wrap gap-x-3">
          <a className="text-primary hover:underline" href={taskSectionHref(projectId, delivery.taskId, { revisionId: run.data.taskRevisionId })}>实际执行的任务修订</a>
          <a className="text-primary hover:underline" href={deliveryRunHref(projectId, delivery.taskId, delivery.runId)}>核对这次运行 →</a>
          <a className="text-primary hover:underline" href={withReturn(`/p/${encodeURIComponent(projectId)}/sessions?session=${encodeURIComponent(`owned:${run.data.sessionId}`)}`,
            actorId ? taskOrigin(projectId, detail.task, actorId) : null)}>查看对应智能体 →</a></span>
          : run?.isFetching ? "正在核对来源运行…"
            : <span>尚未核对。<Button size="compact" variant="ghost" disabled={!active} onClick={() => onCheckRun(delivery.runId!)}>核对来源运行</Button>
              {!!run?.error && <span className="text-destructive"> {errorText(run.error)}</span>}</span>}</div>
    <EvidenceText label="技术检查证据" value={delivery.technicalEvidence} projectId={projectId} />
    <Fine>来源运行由登记者声明；运行结束不代表交付合格，也不证明产物由模型生成。产物修订、摘要和实际内容要分别核对。</Fine>
    <div className="flex flex-col gap-2" aria-label="这次交付的使用观察">
      <h4 className="text-label font-semibold text-foreground">这次交付的使用观察</h4>
      {!observations.length ? <p className="text-label text-text-secondary">尚无这次交付的使用观察。</p>
        : observations.map(item => <ObservationRecord key={item.id} observation={item} projectId={projectId} />)}
    </div>
    <FullIdentifiers summary="核对完整位置、修订与摘要" rows={[{ label: "原始位置", value: delivery.artifactRef },
      ...(target.kind !== "fallback" ? [{ label: "入口固定修订", value: target.revisionId }] : []),
      { label: "产物声明版本", value: delivery.artifactRevision }, { label: "SHA-256", value: delivery.contentHash },
      { label: "来源运行", value: delivery.runId }, { label: "登记时任务修订", value: delivery.taskRevisionId }, { label: "交付", value: delivery.id },
      actorRow("登记者", delivery.actorId), actorRow("提交者", delivery.submittedByActorId)]} />
  </article>;
}

export function ObservationRecord({ observation, projectId }: { observation: Observation; projectId: string }) {
  const located = locatedObservation() === observation.id;
  return <div className={cn("flex flex-col gap-1.5 border-t border-border py-3", located ? "-mx-2 rounded-sm bg-selected px-2" : "px-0")} data-observation={observation.id} data-observation-located={located ? "" : undefined} {...(located ? { "aria-current": "true" } : {})}>
    <p className="text-label font-medium text-foreground">{actorText(observation.observer)} · {observerKindLabel[observation.observerKind]} · {observationResultLabel[observation.result]}</p>
    <Fine>观察登记于 {date(observation.createdAt)} · 登记者 {actorText(observation.actorId)}</Fine>
    {observation.result !== "used" && <h5 className="m-0 text-label font-medium text-foreground">验收原话</h5>}
    <EvidenceText label="使用证据" value={observation.evidence} projectId={projectId} />
    <EvidenceText label="记录理由" value={observation.reason} projectId={projectId} />
    {observation.conditionReview && <details className="text-label text-text-secondary">
      <summary className="w-fit cursor-pointer">{isWholeConditionReview(observation) ? wholeConditionReviewNote : "逐条验收记录"}</summary>
      <TaskConditionList projectId={projectId} identity={`observation-${observation.id}`}
        conditions={observation.conditionReview.results.map(item => item.condition)} results={observation.conditionReview.results} />
    </details>}
    <ActorIdentifiers actors={[["使用者", observation.observer], ["登记者", observation.actorId]]} />
  </div>;
}
