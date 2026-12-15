import { BriefText } from "./TaskActor";
import { plainNames } from "../../shared/actorNames";
import { PersonalHandoff } from "./PersonalHandoff";
import { personalWork } from "./taskExperience";
import { TaskBrief } from "./TaskBrief";
import { TaskAcceptance, TaskReasons, TaskRelay } from "./TaskIntro";
import { latestTaskReview } from "./taskPagePresentation";
import { TaskVisuals } from "./TaskVisuals";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { mayRespondAsHuman, taskOpinionPrompt, type TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Plus } from "lucide-react";
import { Button, ErrorState, LoadingState, Notice, Tabs, TabsContent, TabsList, TabsTrigger, cn } from "@evoloop/ui";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText } from "../../shared/api";
import { queryKeys } from "../../shared/query";
import { date, href } from "../../shared/ui/shared";
import type { MutationContext } from "../../shared/ActionForm";
import { TaskCollaborationThread } from "../discussions";
import { TaskOwner } from "./TaskOwner";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { ContextPanelContent, useContextPanel } from "../../shared/ui/ContextPanel";
import { ReturnLink } from "../../shared/ui/ReturnLink";
import { taskOrigin } from "./taskOrigin";
import { legacyDecisionLabel } from "./taskListPresentation";
import { assignmentRecordSection, personalHandoffSection, navigateTaskTab, scrollToTaskSection, taskSectionHref, taskRunFromHash, taskSectionFromHash, taskSessionReturn, type TaskSection } from "../../shared/taskNavigation";
import { leaderProjectionMatchesTask } from "../../shared/leaderWorkLoad";
import { ResponsibleName, RoleName } from "../../shared/ui/RecordName";
import type { ReadState } from "./taskFactsPresentation";
import { PeekBoundary, TaskDocumentPeek } from "./TaskDocumentPeek";
import { StatusFacts, TaskFacts } from "./TaskFacts";
import { taskGoal, taskMethodCaption, taskType } from "./taskWorkspacePresentation";
import { appLocation, currentPath, onNavigate } from "../../shared/navigation";
import { taskStateLabel } from "./taskCommands";
import { useTaskDocuments } from "./taskDocuments";
import { TaskWriteBlock } from "./TaskForms";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { TaskBasisTab } from "./TaskBasisTab";
import { TaskOpinion } from "./TaskOpinion";
import { TaskDeliveryTab } from "./TaskDeliveryTab";
import { TaskRuntimeTab } from "./TaskRuntimeTab";
import { TaskAssignmentRecord } from "./TaskAssignmentRecord";
import { TaskHistoryTab } from "./TaskHistoryTab";
import { TaskActionsTab } from "./TaskActionsTab";
import { TaskNowLine, TaskRelationBar } from "./TaskNow";
import { TaskFactChips, TaskHandoff, TaskStepCard, TaskTrail } from "./TaskHead";
import { CentreSection, TaskAfterClose, TaskProgressTimeline } from "./TaskProgressParts";
import { signalLabel, TaskArrangementFacts, TaskAttentionSection, useTaskAttention } from "./TaskArrangement";
import { TaskFollowUpSummary } from "./TaskFollowUpSummary";
import { attentionHref, taskAttentionKey } from "./taskAttentionRead";
import { pageLink, pageMuted } from "../../shared/ui/pageBlocks";
import { timingSummary, useTaskTiming } from "./TaskScheduleSection";
import { readerNextText } from "../../shared/workPresentation";
import { currentFollowUpTask } from "./taskFollowUp";
type TaskTab = "overview" | "basis" | "delivery" | "runtime" | "history" | "actions";
const taskTabs: { id: TaskTab; label: string }[] = [
  { id: "overview", label: "当前工作" }, { id: "basis", label: "依据与影响" },
  { id: "delivery", label: "交付与使用" }, { id: "runtime", label: "运行与关联" },
  { id: "history", label: "历史" }, { id: "actions", label: "任务操作" },
];

/** The fields the page dereferences straight off `detail.task`/`detail.revision` with no guard (the title, the tabs'
 * content, the leader-task match below); a response short one of these must say so, not throw where it is read. */
function validTaskDetail(value: TaskDetail, id: string): boolean {
  return !!value && typeof value === "object" && !!value.task && typeof value.task === "object" && value.task.id === id &&
    typeof value.task.version === "number" && typeof value.task.currentRevisionId === "string" &&
    !!value.revision && typeof value.revision === "object" && typeof value.revision.id === "string";
}

/** A link that names a tab, a revision, a run or a section of this task lands inside the closing fold, so the fold opens for it. */
function moreRequested(path: string, projectId: string, taskId: string): boolean {
  const [pathname, query = ""] = path.split("?");
  if (pathname !== taskSectionHref(projectId, taskId)) return false;
  const params = new URLSearchParams(query);
  return params.get("section") !== assignmentRecordSection && params.get("section") !== personalHandoffSection && ["tab", "revision", "run", "section", "observation"].some(key => params.has(key));
}

function assignmentRecordRequested(path: string, projectId: string, taskId: string): boolean {
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  return pathname === taskSectionHref(projectId, taskId) && !params.has("revision") && params.get("section") === assignmentRecordSection;
}

/** The one line the task's text gives its timing; changing it is in 任务操作. */
function TimingLine({ projectId, taskId, onOpen }: { projectId: string; taskId: string; onOpen(): void }) {
  const read = useTaskTiming(projectId, taskId);
  if (!read.data) return read.error ? <p className="text-caption text-muted-foreground">执行时间暂不可读取：{errorText(read.error)}</p> : null;
  return <p className="text-label text-text-secondary">定时任务：{timingSummary(read.data)} · <Button variant="link" onClick={onOpen}>调整定时任务</Button></p>;
}

/** One task in the center (tasks.md 中间, design drawing WorkE): a head of chips, the title, the now line and relation bar, the
 * step bar; then goal → completion conditions as a checklist → what follows its closing → body → progress as a timeline and
 * the discussion, with the evidence, delivery, run, history and write layers one tab away. The right column shows TaskFacts. */
export function TaskPage({ context, token, projectId, id, selectedRevision, refresh, canReview, active, viewSwitch, linkForTab }: {
  context: MutationContext; token: string; projectId: string; id: string; refresh: number;
  selectedRevision?: string;
  canReview: boolean; active: boolean;
  viewSwitch?: ReactNode; linkForTab(tab: TaskSection): string;
}) {
  const sessionReturn = active ? taskSessionReturn(currentPath(), projectId, id, context.principal.actorId) : null;
  const panel = useContextPanel();
  const setPanelOpen = panel?.setOpen;
  const panelOpen = panel?.open;
  const assignmentId = `task-assignment-record-${id}`;
  const [assignmentOpen, setAssignmentOpen] = useState(() => assignmentRecordRequested(currentPath(), projectId, id));
  const assignmentLanding = useRef(false);
  const [assignmentJump, setAssignmentJump] = useState(0);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [leaderTask, setLeaderTask] = useState<LeaderWorkTask | null>(null);
  const [leaderTaskError, setLeaderTaskError] = useState("");
  // What the current-work read allows to conclude: a 404 is "not registered", any other failure is "cannot tell".
  const [leaderState, setLeaderState] = useState<ReadState>("loading");
  const [responsibleName, setResponsibleName] = useState<string | null>(null);
  const landingRef = useRef<TaskTab | null>(null);
  const [landingVersion, setLandingVersion] = useState(0);
  const [tab, setTab] = useState<TaskTab>(() => selectedRevision ? "history" :
    taskSectionFromHash(currentPath(), projectId, id) ?? "overview");
  // The page ends in one line, 任务正文全文、停止条件和排查信息, with the tabs behind it. A link that names a tab, a revision or a section opens it.
  const [more, setMore] = useState(() => !!selectedRevision || moreRequested(currentPath(), projectId, id));
  const openAssignmentRecord = useCallback(() => {
    landingRef.current = null;
    assignmentLanding.current = true;
    setAssignmentOpen(true);
    setAssignmentJump(value => value + 1);
    setMore(false);
    setTab("overview");
  }, []);
  useEffect(() => {
    const onHash = (navigated: boolean) => {
      const path = currentPath();
      if (!selectedRevision && assignmentRecordRequested(path, projectId, id)) {
        openAssignmentRecord();
        return;
      }
      assignmentLanding.current = false;
      const requested = taskSectionFromHash(path, projectId, id);
      if (requested) {
        if (moreRequested(currentPath(), projectId, id)) setMore(true);
        if (navigated || requested !== "overview") {
          landingRef.current = requested;
          setLandingVersion(value => value + 1);
        }
        setTab(requested);
      }
    };
    const onHashChange = () => onHash(true);
    const stopNavigate = onNavigate(onHashChange);
    onHash(false);
    return () => stopNavigate();
  }, [projectId, id, selectedRevision, openAssignmentRecord]);
  const [error, setError] = useState("");
  const [readVersion, setReadVersion] = useState(0);
  // Cached Task pages share the same section names. Only expand the folds in this page.
  const page = useRef<HTMLDivElement>(null);
  const [attentionJump, setAttentionJump] = useState<{ target: "task-attention" | "task-follow-up" } | null>(null);
  function openAttention(target: "task-attention" | "task-follow-up") {
    setMore(true);
    setAttentionJump({ target });
  }
  useEffect(() => {
    if (!attentionJump) return;
    const frame = window.requestAnimationFrame(() => {
      const section = page.current?.querySelector<HTMLElement>("#" + attentionJump.target);
      if (!section || section.closest("[hidden]")) return;
      const diagnostics = section.closest<HTMLDetailsElement>("details[data-task-diagnostics]");
      if (diagnostics) diagnostics.open = true;
      section.scrollIntoView({ block: "start" });
      if (attentionJump.target === "task-follow-up") section.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [attentionJump]);
  const wasActive = useRef(active);
  const [observedAt, setObservedAt] = useState<Date | null>(null);
  const [reading, setReading] = useState(false);
  const leaderRequestRef = useRef(0);
  const mismatchRef = useRef("");
  useEffect(() => {
    setTab(selectedRevision ? "history" : taskSectionFromHash(currentPath(), projectId, id) ?? "overview");
    setMore(!!selectedRevision || moreRequested(currentPath(), projectId, id));
    setAttentionJump(null);
    setAssignmentOpen(assignmentRecordRequested(currentPath(), projectId, id));
    setDetail(null); setLeaderTask(null); setLeaderTaskError(""); setLeaderState("loading"); setResponsibleName(null);
  }, [id, projectId]);
  useEffect(() => {
    if (!active || !detail || detail.task.id !== id || !assignmentOpen || !assignmentLanding.current) return;
    if (panelOpen && window.matchMedia("(max-width: 1099px)").matches) {
      setPanelOpen?.(false);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const record = document.getElementById(assignmentId);
      if (!record) return;
      assignmentLanding.current = false;
      record.scrollIntoView({ block: "start" });
      record.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, detail, id, assignmentOpen, assignmentJump, assignmentId, panelOpen, setPanelOpen]);
  useEffect(() => {
    if (!detail || detail.task.id !== id || landingRef.current !== tab) return;
    const targetRun = tab === "runtime" ? taskRunFromHash(currentPath(), projectId, id) : null;
    if (targetRun && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetRun)) {
      landingRef.current = null;
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      if (scrollToTaskSection(projectId, id, tab, selectedRevision, value => document.getElementById(value))) {
        landingRef.current = null;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detail, id, projectId, selectedRevision, tab, landingVersion]);
  const handoffLanding = useRef<string | null>(null);
  useLayoutEffect(() => {
    const [path, query] = currentPath().split("?");
    const section = new URLSearchParams(query).get("section");
    if (!active || path !== taskSectionHref(projectId, id) || section !== personalHandoffSection) {
      handoffLanding.current = null;
      return;
    }
    if (handoffLanding.current === path || tab !== "overview" || selectedRevision || detail?.task.id !== id) return;
    // The handoff section is in the DOM now. A later read can replace this effect before an animation frame runs.
    const target = page.current?.querySelector<HTMLElement>("[data-personal-handoff]");
    if (!target || target.closest("[hidden]")) return;
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
    if (document.activeElement === target) handoffLanding.current = path;
  }, [active, detail, id, landingVersion, leaderTask, projectId, selectedRevision, tab]);
  useEffect(() => {
    if (!active || !detail || detail.task.id !== id || selectedRevision) return;
    const params = new URLSearchParams(currentPath().split("?")[1] ?? "");
    const section = params.get("section");
    if ((section !== "attention" && section !== "task-schedule") || currentPath().split("?")[0] !== href(projectId, "task", id)) return;
    if (section === "attention" && !leaderTask) return;
    setMore(true);
    if (section === "task-schedule") setTab("actions");
    const frame = window.requestAnimationFrame(() => {
      const target = page.current?.querySelector<HTMLElement>(section === "attention" ? "#task-attention" : "#task-schedule");
      // 当前关注 sits in 排查信息, a second fold inside the first: both open for the link.
      const diagnostics = section === "attention" ? target?.closest<HTMLDetailsElement>("details[data-task-diagnostics]") : null;
      if (diagnostics) diagnostics.open = true;
      target?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, leaderTask, detail, id, projectId, selectedRevision]);
  useEffect(() => {
    let active = true;
    setError(""); setReading(true);
    api(token).task(projectId, id).then(value => {
      if (!active) return;
      if (!validTaskDetail(value, id)) throw new Error("任务记录没读到：响应缺少必要字段");
      setDetail(value); setObservedAt(new Date()); setReading(false);
    }).catch(cause => { if (active) { setError(errorText(cause)); setReading(false); } });
    return () => { active = false; };
  }, [token, projectId, id, refresh, readVersion]);
  useEffect(() => {
    if (!detail || detail.task.id !== id) return;
    const request = ++leaderRequestRef.current;
    let active = true;
    setLeaderTask(previous => previous && leaderProjectionMatchesTask(previous, {
      id, version: detail.task.version, currentRevisionId: detail.task.currentRevisionId,
    }) && previous.personalHandoff?.version === detail.personalHandoff?.version ? previous : null);
    setLeaderTaskError(""); setLeaderState(current => current === "checking" ? "checking" : "loading");
    api(token).leaderTask(projectId, id).then(value => {
      if (!active || request !== leaderRequestRef.current) return;
      if (!leaderProjectionMatchesTask(value, {
        id, version: detail.task.version, currentRevisionId: detail.task.currentRevisionId,
      }) || value.personalHandoff?.version !== detail.personalHandoff?.version) {
        // One automatic recheck per task version; a projection that still lags is reported, not polled forever.
        const seen = `${id}:${detail.task.version}:${detail.task.currentRevisionId}:${detail.personalHandoff?.version ?? 0}`;
        if (mismatchRef.current !== seen) {
          mismatchRef.current = seen;
          setLeaderState("checking");
          setReadVersion(current => current + 1);
        } else {
          setLeaderState("failed");
          setLeaderTaskError("当前工作安排还停在任务的旧版本上，暂不显示；可稍后重新读取当前任务。");
        }
        return;
      }
      setLeaderTask(value); setLeaderState("ready");
    }).catch(cause => {
      if (active && request === leaderRequestRef.current) {
        setLeaderTask(null);
        if (cause instanceof ApiError && cause.status === 404) { setLeaderState("ready"); return; }
        setLeaderState("failed");
        setLeaderTaskError(`当前工作安排暂未读回：${errorText(cause)}`);
      }
    });
    return () => { active = false; };
  }, [token, projectId, id, refresh, readVersion, detail?.task.version, detail?.task.currentRevisionId, detail?.personalHandoff?.version]);
  const queryClient = useQueryClient();
  const revisionId = detail?.task.currentRevisionId;
  useEffect(() => {
    if (!active) return;
    // Follow-ups can advance without a Task revision. Stop even an unfinished first read before refreshing.
    // Mark the exact key stale on departure so re-enabling its observer rereads once, even inside staleTime.
    const refreshAttention = (refetchType: "active" | "none") => {
      if (!revisionId) return;
      const match = { queryKey: queryKeys.project(projectId, ...taskAttentionKey(id, revisionId)), exact: true };
      void queryClient.cancelQueries(match);
      void queryClient.invalidateQueries({ ...match, refetchType });
    };
    const reread = () => {
      if (document.visibilityState !== "visible") return;
      setReadVersion(value => value + 1);
      refreshAttention("active");
    };
    window.addEventListener("focus", reread);
    return () => {
      window.removeEventListener("focus", reread);
      refreshAttention("none");
    };
  }, [active, id, projectId, queryClient, revisionId]);
  useEffect(() => {
    if (active && !wasActive.current) setReadVersion(value => value + 1);
    wasActive.current = active;
  }, [active]);
  // “重新读取当前任务” reads the task again and everything the tabs read about it (assignment, revisions, timing,
  // attention, runs, queues); each read keeps its last answer marked until the new one arrives.
  const rereadTask = () => {
    setReadVersion(value => value + 1);
    for (const key of [["task", id], ["tasks", "timing", id], ["runtime"], ["resident-queues"], ["document-detail"]])
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId, ...key) });
  };
  // A fixed historical revision always opens 历史, where it is read (TaskHistoryTab).
  useEffect(() => { if (selectedRevision) { setTab("history"); setMore(true); } }, [selectedRevision, projectId, id]);
  // One subscription serves the header, human review and the original follow-up forms, even when no item was flagged.
  const attention = useTaskAttention(projectId, id, detail?.task.currentRevisionId ?? "",
    active && detail?.task.id === id && (!!leaderTask || !selectedRevision && detail.task.state === "in_progress" &&
      detail.proposal?.acceptanceMode === "human_required"));
  const documents = useTaskDocuments(projectId, detail && detail.task.id === id ? detail : { task: { contentDocumentId: "" }, basis: null, links: [], impacts: [] });
  if (error && !detail) return <div data-ui="" className="mx-auto w-full max-w-[880px] px-6 pt-6"><ErrorState title="任务读取失败" happened={error} next="可以重新读取；读取失败不代表任务不存在。"
    action={<Button size="compact" onClick={() => setReadVersion(value => value + 1)}>重新读取</Button>} /></div>;
  if (!detail || detail.task.id !== id) return <div data-ui="" className="mx-auto w-full max-w-[880px] px-6 pt-6"><LoadingState lines={6} label="正在读取任务…" /></div>;
  const taskContext = { ...context, blocked: context.blocked || reading || !!error || !!selectedRevision,
    draftScope: `task:${id}`, draftBaseline: detail.revision.id };
  const reader = leaderTask?.reader;
  const currentAttention = !selectedRevision && !error && leaderState === "ready" && leaderTask &&
    leaderProjectionMatchesTask(leaderTask, detail.task) && detail.revision.id === detail.task.currentRevisionId;
  // A denied follow-up is not an empty one. Only an explicit reader can settle responsibility without it.
  const attentionUnavailable = attention.isError || attention.data === null;
  const attentionData = currentAttention && !attentionUnavailable ? attention.data : undefined;
  const toFollow = (attentionData?.items ?? []).filter(item => item.state === "open" && item.taskId === id && item.taskRevisionId === detail.task.currentRevisionId);
  const openTask = detail.task.state === "todo" || detail.task.state === "in_progress";
  const arrangement = openTask && attentionData?.followUp?.taskRevisionId === detail.task.currentRevisionId ? attentionData.followUp : null;
  const followUp = !selectedRevision && leaderState !== "failed"
    ? currentFollowUpTask(detail, reader, attentionUnavailable ? null : attention.data?.followUp) : null;
  const opinionRequested = detail.proposal?.acceptancePurpose === "opinion";
  const opinion = !followUp && opinionRequested ? taskOpinionPrompt(detail.task.content) : null;
  const currentDelivery = detail.deliveries?.at(-1);
  const namedHuman = detail.proposal?.acceptanceMode === "human_required" && detail.proposal.acceptanceTarget === "human"
    ? detail.proposal.consumer : null;
  const missingQuestion = !followUp && !opinion && !selectedRevision && leaderState === "ready" &&
    (reader?.kind === "missing-question" || (reader === undefined && !!namedHuman && opinionRequested && detail.task.state === "in_progress" &&
      !attention.isPending && !attentionUnavailable && currentDelivery?.taskRevisionId === detail.revision.id &&
      !detail.observations?.some(item => item.deliveryId === currentDelivery.id && item.result === "used" &&
        item.observerKind === "human" && item.actorId === namedHuman && item.observer === namedHuman)));
  const opinionStatus = !selectedRevision && detail.task.state === "in_progress" && detail.proposal?.acceptanceMode === "human_required"
    ? leaderState === "failed" || !leaderTask && leaderState === "ready" || reader === undefined && attentionUnavailable
      ? "当前责任暂无法确认，请重新读取任务。"
      : leaderState !== "ready" || reader === undefined && attention.isPending ? "正在核对谁负责下一步…" : ""
    : "";
  const acceptance = !followUp && !selectedRevision && leaderState === "ready" && reader?.kind === "acceptance" ? reader : null;
  const unspecified = !selectedRevision && leaderState === "ready" && reader?.kind === "purpose-unspecified" ? reader : null;
  const readerView = !!(followUp || opinion || missingQuestion || acceptance || unspecified);
  const currentHandoff = followUp?.nextTask;
  const checkDate = currentHandoff?.state === "open" && followUp?.nextCheckAt && date(followUp.nextCheckAt);
  const pending = detail.impacts.filter(i => i.state === "pending");
  // Why the page may not write now; an unconfirmed operation is reported by the form itself.
  const writeBlock = selectedRevision ? "正在查看历史修订；回到当前任务后再提交。" : error ? "当前任务回读失败，不能按旧版本提交；请先重新读取。"
    : reading ? "正在核对当前任务，读回后再提交。" : "";
  const openSchedule = () => { selectTab("actions"); window.requestAnimationFrame(() => page.current?.querySelector("#task-schedule")?.scrollIntoView({ block: "start" })); };
  const instanceId = selectedRevision ?? "current";
  const tabId = (value: TaskTab) => `task-tab-${projectId}-${id}-${instanceId}-${value}`;
  const tabsId = `task-tabs-${projectId}-${id}-${instanceId}`;
  const panelId = (value: TaskTab) => `task-panel-${projectId}-${id}-${instanceId}-${value}`;
  function selectTab(value: TaskTab) {
    setMore(true);
    if (selectedRevision && value === "history") return;
    if (!navigateTaskTab(projectId, id, value, appLocation, context.principal.actorId)) {
      landingRef.current = value;
      setLandingVersion(current => current + 1);
      setTab(value);
    }
  }
  const personal = leaderTask?.personalHandoff?.reviewBy ||
    personalWork({ personalHandoff: detail.personalHandoff ?? undefined, taskState: detail.task.state, currentRevisionId: detail.task.currentRevisionId });
  const personalRecord = <PersonalHandoff key={id} detail={detail} context={taskContext}
    block={writeBlock || (leaderState !== "ready" || !leaderTask || leaderTask.personalHandoff?.version !== detail.personalHandoff?.version ? "请重新核对当前交接。" : "")} />;
  const goal = taskGoal(leaderTask);
  const responsibilityLabel = leaderState === "loading" || leaderState === "checking" ? "正在核对责任…"
    : leaderState === "failed" ? "责任暂无法判断"
      : !leaderTask ? "当前工作安排未登记"
        : <ResponsibleName projectId={projectId} item={leaderTask} />;
  const factChips = <TaskFactChips projectId={projectId} detail={detail} leader={leaderTask} leaderState={leaderState} />;
  const handoff = <TaskHandoff projectId={projectId} detail={detail}
    from={taskOrigin(projectId, detail.task, context.principal.actorId)} me={context.principal.actorId} work={{ state: leaderState, value: leaderTask }} />;
  const linksAndSteps = <>
    <TaskRelationBar projectId={projectId} token={token} detail={detail} leader={leaderTask} leaderState={leaderState}
      actorId={context.principal.actorId} linkForTab={linkForTab} openTab={selectTab} />
    <TaskStepCard projectId={projectId} detail={detail} leader={leaderTask} leaderState={leaderState} />
  </>;
  const sectionOpen = active ? new URLSearchParams(currentPath().split("?")[1] ?? "").get("section") : null;
  const openContent = () => panel?.openInPanel({
    id: `document:${detail.task.contentDocumentId}@${detail.task.contentRevisionId}`, title: "主正文",
    ownerTaskId: id,
    href: href(projectId, "document", detail.task.contentDocumentId, detail.task.contentRevisionId),
    render: () => <PeekBoundary><TaskDocumentPeek projectId={projectId} documentId={detail.task.contentDocumentId} revisionId={detail.task.contentRevisionId} relation="主正文 · 任务固定的修订" /></PeekBoundary>,
  });
  const body = <CentreSection id={`${panelId("overview")}-body`} icon="document" title="正文" data-task-body=""
          meta={panel ? <Button variant="link" className="text-label" onClick={openContent}>在右栏核对固定原件</Button>
            : <a className="text-label text-primary hover:underline" href={href(projectId, "document", detail.task.contentDocumentId, detail.task.contentRevisionId)}>阅读固定原件</a>}>
          {arrangement && Number.isFinite(Date.parse(detail.revision.createdAt)) && <p className={pageMuted} data-task-body-revision="">
            本版任务修订于 <time dateTime={detail.revision.createdAt}>{date(detail.revision.createdAt)}</time>。跟进记录单独更新。
          </p>}
          <MarkdownBody source={detail.task.content} identity={`task-${detail.revision.id}`} projectId={projectId} topHeading={3} refLinks />
          <p className="text-caption text-muted-foreground">正文来自任务固定的主文档修订；修改走“任务操作”里的“更新任务内容”，不从文档页绕过任务。</p>
        </CentreSection>;
  const stopCondition = detail.proposal?.stopCondition?.trim();
  const hasConditionReview = !!latestTaskReview(detail.observations ?? [])?.conditionReview;
  return <TaskWriteBlock.Provider value={writeBlock}><div ref={page} data-ui="" className={cn(
    "flex w-full max-w-[880px] flex-col gap-6 px-10 pb-10 pt-[26px] max-compact:px-4",
    // Let the visible opinion anchor scrolling, not the trail and responsibility text that can wrap above it.
    opinion && "[&>:has(~_[data-task-opinion])]:[overflow-anchor:none]",
  )} data-task-page={id}>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {sessionReturn && <ReturnLink projectId={projectId} href={sessionReturn.href} place={sessionReturn.place} label={sessionReturn.label} />}
      {viewSwitch}
      <span className="flex-1" />
      <span className="text-caption text-muted-foreground">{reading ? "正在核对当前任务…" : observedAt ? `读于 ${date(observedAt.toISOString())}` : "尚未读回"}</span>
      <Button size="compact" variant="ghost" onClick={rereadTask}>重新读取当前任务</Button>
      {/* Below 1100px the right column is a drawer: its facts open from here. */}
      {panel && <Button size="compact" className="min-[1100px]:hidden" onClick={() => panel.setOpen(true)}>任务信息</Button>}
      <Button asChild size="compact" variant="ghost"><a href={href(projectId, "create-task")}><Plus size={15} aria-hidden="true" />新建任务</a></Button>
    </div>
    {selectedRevision && <Notice title={<>正在查看固定历史修订</>}>页首是当前任务；页末“历史”里单独列出当时的正文、验收与依据。<a className="ml-1 text-primary hover:underline" href={href(projectId, "task", id)}>返回当前任务</a></Notice>}
    <header className="flex min-w-0 flex-col gap-2.5" data-task-header="">
      <TaskTrail projectId={projectId} leader={leaderTask} state={leaderState} />
      <h1 tabIndex={-1} className="m-0 text-title font-semibold leading-(--leading-tight) text-foreground outline-none [overflow-wrap:anywhere]">{plainNames(detail.task.title)}</h1>
    </header>
    <TaskBrief projectId={projectId} detail={detail} leader={leaderTask} state={leaderState} reader={followUp ?? reader} me={context.principal.actorId} />
    {toFollow.length > 0 && leaderTask && <p className={cn(pageMuted, "-mt-3 flex flex-wrap gap-x-2")} data-task-attention-hint="">
      <a className={pageLink} href={attentionHref(href(projectId, "task", id))} onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openAttention("task-attention");
      }}>{toFollow.length} 项要跟进</a>
      <span>{[...new Set(toFollow.map(item => signalLabel[item.signal] ?? "其他"))].join("、")}</span>
    </p>}
    {followUp && currentHandoff && <div className="flex flex-col gap-1.5 [overflow-wrap:anywhere]" data-task-now="followed">
      <p data-task-now-text="" className="m-0 text-body font-medium text-foreground"><BriefText projectId={projectId} text={followUp.summary} /></p>
      <p className="m-0 text-label text-text-secondary" data-task-responsible="">
        {currentHandoff.state === "done" ? "回看已完成"
          : currentHandoff.state === "cancelled" ? <>回看取消，负责方待跟进 · <RoleName projectId={projectId} roleId={currentHandoff.owner} /></>
          : <>接下来{currentHandoff.owner && <> · <RoleName projectId={projectId} roleId={currentHandoff.owner} /></>}</>}
        {" · "}<a className="text-primary hover:underline"
          href={currentHandoff.state === "done" ? taskSectionHref(projectId, currentHandoff.id, { tab: "delivery" }) : taskSectionHref(projectId, currentHandoff.id)}>
          {currentHandoff.title}
        </a>
        {checkDate && <> · <time dateTime={followUp.nextCheckAt!} title={followUp.nextCheckAt!}>{checkDate}（当地时间）</time></>}
      </p>
      <a className="w-fit text-label text-primary hover:underline"
        href={taskSectionHref(projectId, followUp.evidence.taskId, { revisionId: followUp.evidence.revisionId })}>核对固定跟进依据</a>
    </div>}
    {(acceptance || unspecified) && <section aria-label={unspecified ? "当前交付" : "本次验收"} className="flex min-w-0 flex-col gap-1.5 [overflow-wrap:anywhere]">
      <h2 className="m-0 text-body font-semibold"><BriefText projectId={projectId} text={readerNextText(acceptance ?? unspecified, context.principal.actorId, mayRespondAsHuman(context.principal, projectId)) ?? ""} /></h2>
      {unspecified && <p className="m-0 text-label text-text-secondary">负责职责 · {responsibilityLabel}</p>}
      <a className="w-fit text-label text-primary hover:underline" href={linkForTab("delivery")}
        onClick={event => { event.preventDefault(); selectTab("delivery"); }}>{unspecified ? "阅读固定成果与使用记录" : "阅读固定成果与验收安排"}</a>
    </section>}
    {(opinion || missingQuestion) && <TaskOpinion key={id + ":" + taskContext.principal.actorId} context={taskContext} detail={detail} prompt={opinion} leader={leaderTask}
      historical={!!selectedRevision} readBlock={writeBlock || opinionStatus} onReread={rereadTask} />}
    {arrangement && <TaskFollowUpSummary followUp={arrangement} href={attentionHref(href(projectId, "task", id))}
      checking={reading || attention.checking} onOpen={() => openAttention("task-follow-up")} />}
    {currentAttention && openTask && attentionUnavailable && <p className={cn(pageMuted, "-mt-3")} role="status" data-task-follow-up-error="">
      {!attention.isError && attention.data === null
        ? "当前身份无权查看跟进安排。" : "跟进安排暂时读不到，请重新读取当前任务。"}
    </p>}
    {leaderTaskError && <Notice tone="error">{leaderTaskError}</Notice>}
    {detail.task.legacyDecision && <Notice tone="waiting" title={legacyDecisionLabel(detail.task.legacyDecision)}
      action={<Button size="compact" onClick={() => selectTab("history")}>查看历史</Button>}>当前状态为“{taskStateLabel[detail.task.state]}”，请先核对旧判断与理由，再决定是否推进。旧判断理由：{detail.task.legacyDecision.reason}</Notice>}
    {error && <Notice tone="error">当前任务回读失败：{error}。页首保留上次读回的内容，不能视为当前状态；编辑草稿仍留在本页。</Notice>}
    {hasConditionReview && <TaskAcceptance projectId={projectId} detail={detail} />}
    {personal ? personalRecord : <TaskRelay projectId={projectId} detail={detail} leader={leaderTask} actorId={context.principal.actorId} reader={followUp ?? reader} />}
    <TaskReasons projectId={projectId} detail={detail} leader={leaderTask} actorId={context.principal.actorId} includeAcceptance={!hasConditionReview} />
    <TaskVisuals projectId={projectId} detail={detail} reads={documents.reads} />
    {!selectedRevision && !personal && <details key={assignmentId} id={assignmentId} data-task-assignment-record="" tabIndex={-1}
      open={assignmentOpen} onToggle={event => setAssignmentOpen(event.currentTarget.open)}
      className="min-w-0 scroll-mt-16 rounded-lg border border-border bg-panel px-4 py-3 outline-none sm:px-5">
      <summary className="w-fit cursor-pointer rounded-sm text-label font-semibold text-foreground outline-none focus-visible:shadow-[var(--focus-ring)]">
        <h2 className="inline text-label font-semibold">接手记录</h2>
      </summary>
      {assignmentOpen && personalRecord}
      {assignmentOpen && <TaskAssignmentRecord context={taskContext} detail={detail} work={{ state: leaderState, value: leaderTask }} runtimeHref={linkForTab("runtime")} />}
    </details>}
    <details data-task-more="" open={more} onToggle={event => setMore(event.currentTarget.open)} className="min-w-0">
      <summary className="w-fit cursor-pointer rounded-sm text-label text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">任务正文全文、停止条件和排查信息</summary>
      <div className="mt-4 flex min-w-0 flex-col gap-4">
        <p className="m-0 text-label text-text-secondary" data-task-stop=""><span className="font-semibold text-foreground">停止条件：</span>{stopCondition
          ? <BriefText projectId={projectId} text={stopCondition} /> : "登记时没有写停止条件。"}</p>
    <Tabs value={tab} onValueChange={value => selectTab(value as TaskTab)}>
      <TabsList id={tabsId} aria-label="任务详情">
        {taskTabs.filter(item => item.id !== "runtime" && item.id !== "history").map(item => <TabsTrigger key={item.id} value={item.id} id={tabId(item.id)} aria-controls={panelId(item.id)}>
          {item.label}{item.id === "basis" && pending.length > 0 && <span className="ml-1 tabular-nums text-warning">{pending.length}</span>}
        </TabsTrigger>)}
      </TabsList>
      <TabsContent value="overview" forceMount hidden={tab !== "overview"} id={panelId("overview")} aria-labelledby={tabId("overview")} className="flex flex-col gap-7 pt-5 outline-none">
        {goal && <CentreSection id={`${panelId("overview")}-goal`} icon="target" title="目标">
          <MarkdownBody source={goal} identity={`task-goal-${detail.revision.id}`} projectId={projectId} topHeading={3} refLinks />
        </CentreSection>}
        <TaskAfterClose id={`${panelId("overview")}-after`} projectId={projectId} taskId={id} closed={detail.task.state === "done" || detail.task.state === "cancelled"} />
        {body}
        <CentreSection id={`${panelId("overview")}-progress`} icon="message" title="进展与讨论" className="gap-3 border-t border-border pt-6" data-task-progress="">
          <TaskProgressTimeline projectId={projectId} detail={detail} leader={leaderTask} leaderState={leaderState} actorId={context.principal.actorId}
            historyHref={linkForTab("history")} openHistory={() => selectTab("history")} currentInHeader={readerView} />
          <TimingLine projectId={projectId} taskId={id} onOpen={openSchedule} />
          <TaskCollaborationThread projectId={projectId} taskId={id} refresh={refresh + readVersion} from={taskOrigin(projectId, detail.task, context.principal.actorId)} />
          <details data-task-owner="" className="border-t border-border pt-3"><summary className="w-fit cursor-pointer text-label font-medium text-primary hover:underline">负责职责与同职责的其他智能体</summary>
            <p className="mt-2 text-caption text-muted-foreground">职责是持续的分工，具体承接看右栏的绑定与接受记录；同职责的其他智能体不代表承接了本任务。</p>
            <div className="mt-2"><TaskOwner projectId={projectId} from={taskOrigin(projectId, detail.task, context.principal.actorId)} owner={detail.task.owner} readKey={`${refresh}:${readVersion}:${detail.revision.id}`} onResolved={setResponsibleName} /></div></details>
        </CentreSection>
      </TabsContent>
      <TabsContent value="basis" forceMount hidden={tab !== "basis"} id={panelId("basis")} aria-labelledby={tabId("basis")} className="pt-5 outline-none">
        <SectionBoundary label="依据与影响"><TaskBasisTab context={taskContext} detail={detail} reads={documents.reads} canReview={canReview} /></SectionBoundary>
      </TabsContent>
      <TabsContent value="delivery" forceMount hidden={tab !== "delivery"} id={panelId("delivery")} aria-labelledby={tabId("delivery")} className="pt-5 outline-none">
        <SectionBoundary label="交付与使用"><TaskDeliveryTab projectId={projectId} actorId={context.principal.actorId} detail={detail} active={active && tab === "delivery"} actionsHref={linkForTab("actions")} convention={leaderTask?.acceptanceConvention ?? null}
          context={taskContext} allowHumanRelay={leaderState === "ready" && !selectedRevision && !opinionStatus && !followUp && !opinionRequested
            && detail.task.state === "in_progress" && currentDelivery?.taskRevisionId === detail.revision.id && currentDelivery.technicalResult === "passed"} /></SectionBoundary>
      </TabsContent>
      <TabsContent value="actions" forceMount hidden={tab !== "actions"} id={panelId("actions")} aria-labelledby={tabId("actions")} className="pt-5 outline-none">
        <SectionBoundary label="任务操作"><TaskActionsTab context={taskContext} detail={detail} leader={leaderTask} leaderState={leaderState} missingOpinionQuestion={missingQuestion} handledByFollowUp={!!followUp} humanReviewBlock={opinionStatus}
          documents={documents.documents} documentsPending={documents.pending} documentsFailed={documents.failed} onRereadDocuments={rereadTask}
          onRereadLeader={() => setReadVersion(value => value + 1)} /></SectionBoundary>
      </TabsContent>
      <details key={id} data-task-diagnostics="" className="mt-6 border-t border-border pt-3"
        open={tab === "runtime" || tab === "history" || sectionOpen === "attention" || sectionOpen === "timing" || undefined}>
        <summary className="w-fit cursor-pointer font-medium text-text-secondary">排查信息</summary>
        <div className="mt-3 flex min-w-0 flex-col gap-4">
          <p className="m-0 text-caption text-muted-foreground" data-task-version="">{taskType(detail.task.kind)} · 第 {detail.task.version} 版{taskMethodCaption(detail.revision?.method)}</p>
          {!personal && factChips}
          <section className="space-y-2">
            <h3 className="text-label font-semibold">状态与对账阶段</h3>
            <StatusFacts context={context} detail={detail} read={{ state: leaderState, value: leaderTask }} linkForTab={linkForTab} />
          </section>
          {!personal && handoff}
          <p className="text-label text-text-secondary" data-task-responsible={readerView ? undefined : ""}>下一责任：{responsibilityLabel}</p>
          {!personal && <TaskNowLine detail={detail} leader={leaderTask} leaderState={leaderState} linkForTab={linkForTab} openTab={selectTab} />}
          {!personal && linksAndSteps}
          {leaderTask && <TaskAttentionSection key={`${projectId}:${id}:${detail.task.currentRevisionId}`} context={taskContext} detail={detail} leader={leaderTask} read={attention} />}
          {leaderTask && <details id="task-timing" className="group border-t border-border pt-3" {...(sectionOpen === "timing" ? { open: true } : {})}>
            <summary className="w-fit cursor-pointer text-label font-medium text-primary hover:underline">阶段区间、计划与来源</summary>
            <div className="mt-3"><TaskArrangementFacts projectId={projectId} detail={detail} leader={leaderTask} actorId={context.principal.actorId} responsibleName={responsibleName} /></div>
          </details>}
          <TabsList aria-label="运行与历史">
            {taskTabs.filter(item => item.id === "runtime" || item.id === "history").map(item =>
              <TabsTrigger key={item.id} value={item.id} id={tabId(item.id)} aria-controls={panelId(item.id)}>{item.label}</TabsTrigger>)}
          </TabsList>
          <TabsContent value="runtime" forceMount hidden={tab !== "runtime"} id={panelId("runtime")} aria-labelledby={tabId("runtime")} className="pt-5 outline-none">
            <SectionBoundary label="运行与关联"><TaskRuntimeTab context={taskContext} detail={detail} active={active && tab === "runtime"} overviewHref={linkForTab("overview")} work={{ state: leaderState, value: leaderTask }} /></SectionBoundary>
          </TabsContent>
          <TabsContent value="history" forceMount hidden={tab !== "history"} id={panelId("history")} aria-labelledby={tabId("history")} className="pt-5 outline-none">
            <SectionBoundary label="历史"><TaskHistoryTab projectId={projectId} detail={detail} selectedRevision={selectedRevision} /></SectionBoundary>
          </TabsContent>
        </div>
      </details>
    </Tabs>
      </div>
    </details>
    <ContextPanelContent><TaskFacts context={context} taskId={id} detail={detail} leader={leaderTask} leaderState={leaderState} linkForTab={linkForTab}
      reopenAssignmentRecord={openAssignmentRecord} /></ContextPanelContent>
  </div></TaskWriteBlock.Provider>;
}
