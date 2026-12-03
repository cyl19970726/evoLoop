// One agent (Session): the conversation in the center, and in the right column who it is, what it works on (动态),
// what it produced (资料库), its environment and use, and the details and sources behind it. Reads go through
// useProjectQuery: the snapshot polls while a project-run agent is open, an external one checks the change feed, and
// recovery follows each snapshot. A read that is running or failed is never shown as “none”, “idle” or 0; a failed
// reread keeps the last answer and says so. The conversation's own long poll stays in useSessionTimeline.
import { holdCauseLabel } from "../../shared/providerHoldPresentation";
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { RuntimeRunRecord, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import { commandSchema, type Command } from "@evoloop/contracts";
import { AgentAvatar, Button, Chip, CollapsibleRow, Icon, IconButton, Notice, StatusTag, Steps, Tabs, TabsContent, TabsList, TabsTrigger, cn, segmentedTrack } from "@evoloop/ui";
import { ApiError, api, errorText, isUnconfirmed } from "../../shared/api";
import { ActionForm, type MutationContext } from "../../shared/ActionForm";
import { sessionProfileCommand, sessionProfileFields } from "./sessionProfilePresentation";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys, useProjectPages, useProjectQuery } from "../../shared/query";
import { date, href } from "../../shared/ui/shared";
import { staleLabel } from "./arrangementPresentation";
import { messageBudgetText } from "./composerPresentation";
import { runtimeClient } from "../../shared/runtimeClient";
import { sessionClient } from "../../shared/sessionClient";
import { modelLabel } from "../../shared/modelPresentation";
import { timingDuration, timingStageLabel, timingWaitingFor } from "../../shared/taskTiming";
import { ContextPanelContent, useContextPanel } from "../../shared/ui/ContextPanel";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { FactList, mutedText } from "../../shared/ui/PageParts";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { agentDisplayName, agentNameIsGenerated } from "../../shared/agentNamePresentation";
import { currentPath, onNavigate, replaceQuietly } from "../../shared/navigation";
import { useDuties } from "../../shared/duties";
import { returnParams } from "../../shared/returnLink";
import { AllocationBacklinks } from "../discussions";
import { SessionOpenEntry } from "./SessionOpenEntry";
import { nextWork, nowWork, type LineRead, type NextItem, type NowTiming } from "./sessionWorkPresentation";
import { ActivityFeed, clearActivityDetails, type ActivityFilter } from "./ActivityFeed";
import { SessionRecoveryOverview, SessionRecoveryResources } from "./SessionRecoveryObservation";
import { checkedRecoveryView, type RecoveryRead } from "./recoveryPresentation";
import { dispatchLabel } from "./roundPresentation";
import { currentNativeRunId, currentWorkRelationLabel, idleSessionResult, idleDuration, agentHeaderStatus, agentStatus, headerChipKind, replyingPhrase, sessionResultUseLabel, type HeaderFacts } from "./sessionStatusPresentation";
import { agentLook, stateChipOf } from "./agentLook";
import { AgentIdentityBlock, RecentResultsCard, ResultsLibrary, TrialCard, type DutyRead } from "./AgentPanel";
import { layerCaption } from "./agentPanelPresentation";
import { taskStepOf, taskSteps } from "../../shared/taskSteps";
import { panelCard, panelCardHeading } from "./panelCard";
import { shortClassLabel } from "./timelineRounds";
import { NativeSessionPanel } from "./NativeSessionPanel";
import { SessionClosePanel } from "./SessionClosePanel";
import { SessionExecutionFacts } from "./SessionExecutionFacts";
import { RuntimeEnvironmentCard } from "./RuntimeEnvironmentCard";
import { SessionUsagePanel } from "./UsageBudgetPanel";
import { SessionIdentityControl } from "./SessionIdentityControl";
import { nativeInputPresentation } from "./nativeInputPresentation";
import { nativeObservationPresentation } from "./nativeObservationPresentation";
import { observedRunTaskLink } from "./taskRunLink";
import { sessionTaskReturn, sourceParams } from "./sessionReturn";
import { ReturnLink } from "../../shared/ui/ReturnLink";
import { SessionTimeline, clearSessionTimelineViews } from "./SessionTimeline";
import { UsableMaterials } from "./UsableMaterials";
import { SourceLimitations } from "./SourceLimitations";
import { clearSessionTimelineReads } from "./useSessionTimeline";

/** `tab` in the address: activity and queue open 动态 in the right column, results opens 资料库. */
type Tab = "activity" | "queue" | "results";
type PanelTab = "activity" | "results";
const tabNames: Record<Tab, string> = { activity: "活动与对话", queue: "任务与队列", results: "成果" };
const sessionMembership = (value: SessionSnapshot["session"]["membership"]) =>
  value === "current" ? "当前团队" : value === "historical" ? "历史会话" : "待归类";
function tabFromHash(sessionKey: string): Tab {
  const values = new URLSearchParams(currentPath().split("?")[1] ?? "");
  const value = values.get("tab");
  return values.get("session") === sessionKey && value && value in tabNames ? value as Tab : "activity";
}
function viewFromHash(sessionKey: string) {
  const values = new URLSearchParams(currentPath().split("?")[1] ?? "");
  const open = (values.get("open") ?? "").split(",").filter(Boolean).slice(0, 10);
  return values.get("session") === sessionKey ? {
    filter: values.get("filter") === "all" ? "all" as ActivityFilter : "important" as ActivityFilter,
    open, informationOpen: values.get("panel") === "information" || values.get("panel") !== "conversation" && open.length > 0,
  } : { filter: "important" as ActivityFilter, open: [] as string[], informationOpen: false };
}
export function clearSessionSnapshots() { clearActivityDetails(); clearSessionTimelineReads(); clearSessionTimelineViews(); }
const wide = () => typeof window !== "undefined" && window.matchMedia("(min-width: 1100px)").matches;
const shortTime = (value: string | null | undefined) => value ? date(value) : "时间未记录";

/** The project's execution queue for one agent (features/workflow's panel), supplied by the app so features stay apart. */
export type QueueSlot = (props: { sessionId: string; runs: RuntimeRunRecord[]; sessions: RuntimeSessionRecord[] }) => ReactNode;

export function SessionWorkspace({ context, sessionKey, active, refresh, queue }: {
  context: MutationContext; sessionKey: string; active: boolean; refresh: number; queue?: QueueSlot | undefined;
}) {
  const { projectId } = context;
  const owned = sessionKey.startsWith("owned:");
  const ownedId = owned ? sessionKey.slice("owned:".length) : null;
  const [tab, setTab] = useState<Tab>(() => tabFromHash(sessionKey));
  const [filter, setFilter] = useState<ActivityFilter>(() => viewFromHash(sessionKey).filter);
  const [open, setOpen] = useState<string[]>(() => viewFromHash(sessionKey).open);
  const [activitySectionOpen, setActivitySectionOpen] = useState(() => viewFromHash(sessionKey).open.length > 0);
  const [informationOpen, setInformationOpen] = useState(() => viewFromHash(sessionKey).informationOpen);
  const [source, setSource] = useState(() => sessionTaskReturn(currentPath(), projectId, sessionKey, context.principal.actorId));
  const [closeOpen, setCloseOpen] = useState(false);
  // Opening the close panel brings it into view: the right column scrolls, and on a phone it has just opened as a sheet.
  useEffect(() => {
    if (!closeOpen) return;
    const timer = window.setTimeout(() => document.getElementById("session-close-panel")?.scrollIntoView({ block: "nearest" }), 80);
    return () => window.clearTimeout(timer);
  }, [closeOpen]);
  const [readAgain, setReadAgain] = useState(0);
  // The files this conversation's steps read, for 它能用的资料 (reported by the timeline).
  const [readFiles, setReadFiles] = useState<{ path: string; at: string | null }[]>([]);
  const [accessReadAgain, setAccessReadAgain] = useState(0);
  const [changesError, setChangesError] = useState("");
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // A state, not a ref: the right column mounts its content again when it turns into a drawer, and the reveal follows.
  const [activityDetails, setActivityDetails] = useState<HTMLDetailsElement | null>(null);
  const pendingActivityScroll = useRef<string | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  // The agent itself. A project-run agent may show a question or a running turn only in its snapshot, so it polls.
  const snapshotRead = useProjectQuery(projectId, ["session-work", sessionKey], async signal => {
    const result = await sessionClient("", projectId).snapshot(sessionKey, signal);
    if (result.session.key !== sessionKey) throw new Error("会话响应与所选智能体不符");
    return result;
  }, { enabled: active, refetchInterval: active && owned ? 2000 : false, retry: false });
  const snapshot = snapshotRead.data?.session.key === sessionKey ? snapshotRead.data : undefined;
  const snapshotOk = !!snapshot && !snapshotRead.isError;
  const runtimeStatus = useProjectQuery(projectId, ["runtime", "status"], () => runtimeClient("", projectId).status(), { enabled: active && owned, retry: false });
  const recovery = useProjectQuery(projectId, ["runtime", "sessions", ownedId, "recovery"], async signal =>
    checkedRecoveryView(await sessionClient("", projectId).recovery(ownedId!, signal), projectId, ownedId!),
  { enabled: active && !!ownedId && !!snapshot && snapshot.session.target.kind === "owned", retry: false });
  // Recovery and the runtime's availability are read again after every newer snapshot, never before it.
  const lastSnapshotAt = useRef(0);
  useEffect(() => {
    const at = snapshotRead.dataUpdatedAt;
    if (!at || snapshotRead.isError || !owned) return;
    if (lastSnapshotAt.current && at !== lastSnapshotAt.current) { void recovery.refetch(); void runtimeStatus.refetch(); }
    lastSnapshotAt.current = at;
  }, [snapshotRead.dataUpdatedAt]);
  useEffect(() => { lastSnapshotAt.current = 0; setChangesError(""); setHistoryLoaded(false); setCloseOpen(false); setReadFiles([]); }, [sessionKey, projectId]);
  // Coming back to the page reads the agent again at once.
  useEffect(() => {
    if (!active) return;
    const visible = () => { if (document.visibilityState === "visible") void snapshotRead.refetch(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [active, projectId, sessionKey]);
  // An external agent's snapshot is read again only when the change feed names it.
  const cursor = useRef<string | null>(null);
  useEffect(() => { if (snapshot) cursor.current = snapshot.observationCursor; }, [snapshotRead.dataUpdatedAt]);
  const externalInterval = !owned && snapshot?.session.busy === false ? 15000 : 5000;
  useEffect(() => {
    if (!active || owned) return;
    const controller = new AbortController();
    let checking = false;
    const check = async () => {
      if (document.visibilityState === "hidden" || !cursor.current || checking) return;
      checking = true;
      try {
        const client = sessionClient("", projectId);
        const seen = new Set<string>();
        const startedFrom = cursor.current;
        let next: string | null = startedFrom, affected = false;
        for (let batch = 0; batch < 3; batch++) {
          const changes = await client.changes(next!, sessionKey, controller.signal);
          if (changes.resetRequired) { affected = true; next = null; break; }
          if (seen.has(changes.nextCursor)) break;
          seen.add(changes.nextCursor);
          affected ||= changes.items.some(item => !item.sessionKeys.length || item.sessionKeys.includes(sessionKey));
          next = changes.nextCursor;
          if (!changes.hasMore) break;
        }
        if (controller.signal.aborted || cursor.current !== startedFrom) return;
        if (next) cursor.current = next;
        setChangesError("");
        if (affected) await snapshotRead.refetch();
      } catch (cause) { if (!controller.signal.aborted) setChangesError(`变化读取失败：${errorText(cause)}`); }
      finally { checking = false; }
    };
    const timer = window.setInterval(() => void check(), externalInterval);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [active, owned, projectId, sessionKey, externalInterval]);

  const currentTaskId = snapshot?.currentWork?.id, currentTaskRevision = snapshot?.currentWork?.revisionId;
  const timing = useProjectQuery(projectId, ["leader-task", currentTaskId, currentTaskRevision], async () => {
    const value: LeaderWorkTask = await api().leaderTask(projectId, currentTaskId!);
    if (value.taskId !== currentTaskId || value.currentRevisionId !== currentTaskRevision) throw new Error("任务阶段响应与当前任务修订不符");
    return value;
  }, { enabled: active && !!currentTaskId && !!currentTaskRevision, retry: false });

  useEffect(() => {
    const sync = () => {
      if (!active) return;
      setTab(tabFromHash(sessionKey));
      const view = viewFromHash(sessionKey);
      setFilter(view.filter);
      setOpen(view.open);
      setInformationOpen(view.informationOpen);
      setSource(sessionTaskReturn(currentPath(), projectId, sessionKey, context.principal.actorId));
      if (view.open.length) {
        setActivitySectionOpen(true);
        pendingActivityScroll.current = view.open.at(-1) ?? null;
      }
    };
    sync(); return onNavigate(sync);
  }, [sessionKey, active]);
  // The page fills the window below what sits above it, so the composer stays at the bottom and the flow scrolls.
  useLayoutEffect(() => {
    const node = workspaceRef.current;
    if (!node || !active) return;
    const measure = () => node.style.setProperty("--session-top", `${Math.max(0, Math.round(node.getBoundingClientRect().top + window.scrollY))}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [!!snapshot, active]);
  function viewUrl(nextTab = tab, nextFilter = filter, nextOpen = open, nextInformationOpen = informationOpen) {
    const params = new URLSearchParams({ session: sessionKey, tab: nextTab, filter: nextFilter });
    if (nextOpen.length) params.set("open", nextOpen.slice(-10).join(","));
    if (nextInformationOpen || nextOpen.length) params.set("panel", nextInformationOpen ? "information" : "conversation");
    // The way back to the task this page was opened from stays in the address while the page rewrites it.
    if (source) for (const [name, value] of sourceParams(currentPath())) params.set(name, value);
    return `${href(projectId, "sessions")}?${params}`;
  }
  function taskHref(taskId: string) {
    const params = new URLSearchParams({ return: viewUrl(), actor: context.principal.actorId, returnTitle: snapshot ? agentDisplayName(snapshot.session).slice(0, 80) : "智能体" });
    return `${href(projectId, "task", taskId)}?${params}`;
  }
  const panel = useContextPanel();
  // 会话详情 in the header is this page's one switch for the right column; the shell's own 收起右栏 / 展开右栏 step aside.
  const claimSwitch = panel?.claimSwitch;
  useEffect(() => active ? claimSwitch?.() : undefined, [claimSwitch, active]);
  const panelTab: PanelTab = tab === "results" ? "results" : "activity";
  // A link to this agent's queue or results asks for that view: on a wide window the right column opens on it.
  // Below 1100px the column is a drawer and opens only when the reader asks.
  useEffect(() => { if (active && (tab === "queue" || tab === "results") && wide()) panel?.setOpen(true); }, [active, tab]);
  function showPanelTab(next: PanelTab) {
    setTab(next);
    replaceQuietly(viewUrl(next, filter, open, informationOpen));
  }
  function showInformation(next: boolean) {
    if (next) panel?.setOpen(true);
    setInformationOpen(next);
    replaceQuietly(viewUrl(tab, filter, open, next));
  }
  useEffect(() => {
    if (!active || tab !== "activity" || !informationOpen || !open.length) return;
    setActivitySectionOpen(true);
    pendingActivityScroll.current = open.at(-1) ?? null;
  }, [active, tab, sessionKey, informationOpen]);
  useEffect(() => {
    const key = pendingActivityScroll.current;
    const section = activityDetails;
    if (!active || !informationOpen || !key || !activitySectionOpen || !section?.open) return;
    let attempts = 0;
    let frame = 0;
    const reveal = () => {
      const target = [...section.querySelectorAll<HTMLElement>("[data-activity-key]")].find(item => item.dataset.activityKey === key);
      // Only a target on screen is revealed; while the column is a closed drawer the request waits for it to open.
      if (target && target.getClientRects().length) { target.scrollIntoView({ block: "start" }); pendingActivityScroll.current = null; return; }
      if (++attempts < 12) frame = window.requestAnimationFrame(reveal);
    };
    frame = window.requestAnimationFrame(reveal);
    return () => window.cancelAnimationFrame(frame);
  }, [active, informationOpen, activitySectionOpen, open, snapshot, activityDetails]);

  // Earlier activity of this agent, read a page at a time on request; it stays with the project and agent it was read for.
  const history = useProjectPages(projectId, ["session-work", sessionKey, "activities"], async (cursor, signal) => {
    const page = await sessionClient("", projectId).activities(sessionKey, cursor, signal);
    if (page.items.some(item => item.sessionKey !== sessionKey)) throw new Error("活动历史与所选智能体不符");
    return page;
  }, { enabled: active && historyLoaded });
  const historyPages = history.data?.pages ?? [];

  // What comes next (正在做 / 接下来): the agent's Session line (DEC-045), read on its own; a failed read is said, never “没有”.
  const lineRead = useProjectQuery(projectId, ["session-lines"], async signal => {
    try {
      const value = await sessionClient("", projectId).sessionLines(signal);
      if (!value || !Array.isArray(value.lines) || value.lines.some(line => !Array.isArray(line.entries))) throw new Error("队伍响应不完整");
      return { available: true as const, lines: value.lines };
    } catch (cause) {
      // A coordinator without Session lines has nothing to read; that is not the same as an empty line.
      if (cause instanceof ApiError && cause.status === 404) return { available: false as const, lines: [] };
      throw cause;
    }
  }, { enabled: active && owned, refetchInterval: active && owned ? 15000 : false, retry: false });
  const lineEntries = lineRead.data?.lines.find(line => line.sessionId === ownedId)?.entries ?? [];
  // Per Task, from the Leader index: titles the snapshot does not carry (a line entry, a Run whose Task is neither claimed nor
  // assigned) and the phase of each other open assignment (待验收 is handed over, 待返工 is the agent's again).
  const knownTitles = new Map<string, string>();
  if (snapshot) {
    for (const task of [snapshot.currentWork, ...snapshot.assignments.map(item => item.task), ...snapshot.roleTasks]) if (task) knownTitles.set(task.id, task.title);
    for (const item of snapshot.queue) knownTitles.set(item.taskId, item.taskTitle);
    for (const item of snapshot.results) knownTitles.set(item.taskId, item.taskTitle);
  }
  const runTaskId = snapshot && ["requested", "dispatching", "running", "unknown"].includes(snapshot.session.latestBusinessRun?.state ?? "") ? snapshot.session.latestBusinessRun!.taskId : null;
  const otherOpen = (snapshot?.assignments ?? []).filter(item => item.task.id !== snapshot?.currentWork?.id && item.assignment.state !== "released"
    && (item.task.state === "todo" || item.task.state === "in_progress")).map(item => item.task.id);
  const factIds = [...new Set([...lineEntries.map(entry => entry.taskId), ...(runTaskId ? [runTaskId] : [])].filter(id => !knownTitles.has(id))
    .concat(otherOpen))].sort().slice(0, 10);
  const taskFacts = useProjectQuery(projectId, ["task-facts", ...factIds], async () => {
    const settled = await Promise.allSettled(factIds.map(id => api().leaderTask(projectId, id)));
    const facts: Record<string, Pick<LeaderWorkTask, "title" | "phase">> = {};
    settled.forEach((result, index) => { if (result.status === "fulfilled" && result.value.taskId === factIds[index]) facts[factIds[index]!] = { title: result.value.title, phase: result.value.phase }; });
    return facts;
  }, { enabled: active && factIds.length > 0, retry: false, keepPrevious: true });
  const titleOf = (taskId: string) => knownTitles.get(taskId) ?? taskFacts.data?.[taskId]?.title ?? null;
  const phaseOf = (taskId: string) => taskFacts.data?.[taskId]?.phase ?? null;
  // For whom the agent works now (Task f2d82dfe): the sender of the message being answered, and whether its provider is paused.
  // Read before the early return below, from the same native observation the header uses.
  const liveSource = snapshot && snapshot.session.kind === "owned" && snapshot.session.target.kind === "owned"
    ? nativeObservationPresentation(snapshot.nativeObservation, projectId, snapshot.session.target.sessionId).progress?.turn : null;
  const answeringId = liveSource?.status === "inProgress" && liveSource.source?.kind === "message" ? liveSource.source.id : null;
  const answering = useProjectQuery(projectId, ["session-message-sender", answeringId ?? ""], signal => sessionClient("", projectId).message(answeringId!, signal),
    { enabled: active && answeringId !== null, retry: false, keepPrevious: true });
  const holds = useProjectQuery(projectId, ["provider-holds"], () => api().providerHolds(projectId), { enabled: active && owned, retry: false });
  // The project's duties: the colour of this agent's duty and where its trial stands (shared/duties.ts, one read for the team pages).
  const duties = useDuties(projectId, active);
  const queryClient = useQueryClient();

  // Every hook runs before the early return below (a hook after it changes the hook count once the snapshot arrives).
  // The catalog's display names (Codex) in front of the exact IDs; a catalog that cannot be read leaves the IDs as they are.
  const modelCatalog = useProjectQuery(projectId, ["runtime", "models", "catalog"], signal => sessionClient("", projectId).models(signal), { enabled: active && owned, retry: false }).data?.options ?? null;
  // An explicit reread holds answers and closing until it is back; background polls do not interrupt a form being filled.
  const [rereading, setRereading] = useState(false);
  const reread = () => {
    setAccessReadAgain(value => value + 1); setReadAgain(value => value + 1);
    setRereading(true);
    void snapshotRead.refetch().finally(() => setRereading(false));
    if (currentTaskId) void timing.refetch();
    if (owned) void lineRead.refetch();
    // The cards also draw the duties (the trial) and the usage read: an explicit reread covers them too.
    duties.reread();
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId, "runtime", "usage") });
  };
  if (!snapshot) return <div ref={workspaceRef} data-ui="" className="flex flex-col gap-3 p-4 compact:p-6">
    <h1 className="text-title font-semibold">智能体</h1>
    {snapshotRead.isError ? <Notice tone="error" title="智能体暂不可读取" action={<Button size="compact" onClick={() => void snapshotRead.refetch()}>重试</Button>}>{errorText(snapshotRead.error)}。</Notice>
      : <p role="status" className="text-small text-muted-foreground">正在读取智能体…</p>}
  </div>;

  const current = snapshot;
  const session = current.session;
  const name = agentDisplayName(session);
  const work = current.currentWork;
  const readCurrent = snapshotOk && !rereading;
  const nativeReadCurrent = readCurrent;
  const native = session.kind === "owned" && session.target.kind === "owned"
    ? nativeInputPresentation(current.nativeInputRequests, session.target.sessionId) : { questions: [], error: null };
  const observation = session.kind === "owned" && session.target.kind === "owned"
    ? nativeObservationPresentation(current.nativeObservation, projectId, session.target.sessionId) : { progress: null, error: null };
  const runtimeAvailable = runtimeStatus.isError || typeof runtimeStatus.data?.available !== "boolean" ? null : runtimeStatus.data.available;
  const recoveryRead: RecoveryRead = snapshotRead.isError ? { status: "failed", message: "请先重新读取当前会话。" }
    : recovery.data && !recovery.isError ? { status: "ready", view: recovery.data }
      : recovery.isError ? recovery.error instanceof ApiError && recovery.error.status === 404 ? { status: "unavailable", message: "接口或对象不可用；请核对当前智能体与服务记录。" }
        : recovery.error instanceof ApiError && (recovery.error.status === 401 || recovery.error.status === 403) ? { status: "forbidden", message: "请核对项目读取权限。" }
          : recovery.error instanceof ApiError && recovery.error.status === 0 ? { status: "failed", message: "连接中断或超时；无法据此判断恢复状态。" }
            : { status: "failed", message: errorText(recovery.error) }
        : { status: "loading" };
  const discussionQuestionCount = current.questions.filter(question => !question.answered).length;
  const nativeQuestionCount = native.questions.filter(question => question.state === "pending").length;
  const idleResult = idleSessionResult(session, work, current.results);
  async function answerNative(requestId: string, expectedVersion: number, answers: Record<string, string[]>) {
    const request = native.questions.find(item => item.id === requestId && item.version === expectedVersion);
    if (!active || !nativeReadCurrent || native.error || context.blocked || !request?.canReply || request.state !== "pending")
      throw new Error("当前提问不能回复；请先重新读取状态。");
    let command: Command;
    try { command = commandSchema.parse({ type: "session.input.reply", projectId, operationId: crypto.randomUUID(), inputRequestId: requestId, expectedVersion, answers }); }
    catch { throw new Error("回答格式无法确认，请重新读取提问后再填写。"); }
    let recorded = false;
    try { recorded = await context.onAttempt(command); }
    catch { /* A receipt that cannot be saved must not send the answer. */ }
    if (!recorded) throw new Error("浏览器无法保存恢复回执，本次尚未发送。");
    let known = false;
    try {
      const result = await api().command(command);
      context.onKnown(command.operationId); known = true;
      if (result.status === "rejected") { void snapshotRead.refetch(); throw new Error(result.message); }
      void snapshotRead.refetch();
      context.onChanged();
    } catch (cause) {
      if (!known && !isUnconfirmed(cause)) context.onKnown(command.operationId);
      throw cause;
    }
  }
  const limitation = [...new Set([...session.metadata.limitations, ...current.metadata.limitations, ...historyPages.flatMap(page => page.metadata.limitations)])];
  const messageRunning = runtimeAvailable === true && nativeReadCurrent && observation.progress?.freshness === "live" && observation.progress.status === "active" && observation.progress.turn?.status === "inProgress" && observation.progress.turn.source?.kind === "message";
  const answeringMessage = answering.data?.message.id === answeringId ? answering.data.message : null;
  const replyingTo: "me" | string | null = !answeringMessage ? null : answeringMessage.senderActorId === context.principal.actorId ? "me" : shortClassLabel(answeringMessage.senderClass);
  const held = session.runtime ? (holds.data?.items ?? []).find(hold => hold.state === "held" && hold.provider === session.runtime!.provider) : undefined;
  const workedRunTaskId = session.latestBusinessRun?.taskId ?? null;
  const headerFacts: HeaderFacts = { replyingTo, holdReason: held ? holdCauseLabel(held) : null,
    taskTitle: workedRunTaskId ? titleOf(workedRunTaskId) : null,
    dispatch: session.latestBusinessRun?.dispatch !== undefined ? dispatchLabel(session.latestBusinessRun.dispatch, context.principal.actorId) : null,
    idleFor: session.lastProgressAt && Number.isFinite(Date.parse(session.lastProgressAt)) ? idleDuration(Date.now() - Date.parse(session.lastProgressAt)) : null };
  const statusLabel = agentHeaderStatus(session, observation.progress, nativeReadCurrent && !observation.error, runtimeAvailable, headerFacts);
  const relationLabel = work ? currentWorkRelationLabel(work, session, recoveryRead.status === "ready" ? recoveryRead.view.gate?.phase : undefined) : null;
  const currentRunId = currentNativeRunId(session, observation.progress, nativeReadCurrent && !observation.error, runtimeAvailable);
  const recentRunHref = session.latestBusinessRun ? observedRunTaskLink(session.latestBusinessRun, taskHref) : null;
  const failedRun = session.latestBusinessRun && ["failed", "interrupted", "unknown"].includes(session.latestBusinessRun.state) ? session.latestBusinessRun : null;
  const executionProfile = recoveryRead.status === "ready" ? recoveryRead.view.executionProfile : null;
  const configuredModel = executionProfile?.revision.model ?? current.resources.configuredModel.value;
  const actualModel = current.resources.actualModel.value;
  const busyNow = session.busy === true;
  const waitingTurnIds = new Set(native.questions.filter(question => question.state === "pending" && question.turnId).map(question => question.turnId!));
  const activity = [...historyPages.flatMap(page => page.items), ...current.activity].filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
    .sort((a, b) => BigInt(a.sequence) === BigInt(b.sequence) ? 0 : BigInt(a.sequence) > BigInt(b.sequence) ? -1 : 1).slice(0, 300);
  const exactTiming = timing.data && !timing.isError ? timing.data.timing : null;
  // The queue is arrangement (统筹安排); recovery facts are 运行与接入.
  const queueHref = href(projectId, "arrangement"), recoveryHref = href(projectId, "runtime");

  const now = nowWork({ session, work, assignments: current.assignments, relationLabel, messageRunning, replyingPhrase: replyingPhrase(replyingTo), idleResult, titleOf,
    questionCount: discussionQuestionCount + nativeQuestionCount,
    timing: !work ? null : timing.isError
      ? { status: "failed", line: `阶段时间暂不可读：${errorText(timing.error)}${timing.data ? "；上次读回，当前待核对" : ""}` }
      : !exactTiming ? { status: "loading" }
        : { status: "ready", stage: timingStageLabel[exactTiming.current.stage] ?? "阶段未知", stageKey: exactTiming.current.stage,
          line: `已历时 ${timingDuration(exactTiming.current.elapsedMs)} · 等待 ${timingWaitingFor(exactTiming)}` } satisfies NowTiming });
  const line: LineRead = session.kind !== "owned" ? { status: "none", reason: "外部接入的智能体没有队伍" }
    : lineRead.isError ? { status: "failed", message: errorText(lineRead.error) }
      : !lineRead.data ? { status: "loading" }
        : !lineRead.data.available ? { status: "none", reason: "服务还不提供智能体队伍" } : { status: "ready", entries: lineEntries };
  const next = nextWork({ kind: session.kind, currentTaskId: now.task?.id ?? null, line, queue: current.queue, assignments: current.assignments,
    partial: current.metadata.partial, titleOf, phaseOf });
  const cardHeading = "flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1";
  const taskTitle = (taskId: string, title: string | null) => <a className="min-w-0 text-small font-medium text-foreground [overflow-wrap:anywhere] hover:underline" href={taskHref(taskId)}>{title || "任务标题暂不可读"}</a>;
  const nextRow = (item: NextItem) => <li key={item.key} className="flex min-w-0 items-start gap-2">
    {/* The number is the place in its own line or queue; an assignment nothing has ordered gets an empty mark. */}
    <span aria-hidden="true" className="mt-px flex size-5 shrink-0 items-center justify-center rounded-sm bg-line-strong font-numeric text-caption font-semibold text-foreground">{item.order ?? ""}</span>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      {taskTitle(item.taskId, item.title)}
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground [overflow-wrap:anywhere]">{item.caption}
        {item.flag && <StatusTag tone={item.flag.tone} label={item.flag.label} />}{item.flag?.detail && <span className="min-w-0">{item.flag.detail}</span>}</span>
      {/* The server's code and wording behind a paused entry's reason (原始标识放在来源层). */}
      {item.flag?.source && <FullIdentifiers summary="暂停代码与原文" rows={[{ label: "代码", value: item.flag.source.code }, { label: "原文", value: item.flag.source.original, text: true }]} />}
    </span>
  </li>;
  // 接下来: the agent's line in order, then the execution queue, then assignments nothing has ordered yet.
  const nextBlock = <section aria-label="接下来" className="session-next-work flex min-w-0 flex-col gap-1.5 border-t border-border pt-2.5">
    <div className={cardHeading}><h3 className="text-caption font-normal text-muted-foreground">接下来{next.items.length > 0 && <span className="ml-1.5">{next.items.length} 项</span>}</h3>
      <a className="text-caption text-primary hover:underline" href={queueHref}>在统筹安排中查看</a></div>
    {next.items.length ? <ol className="session-task-summary flex min-w-0 flex-col gap-2">{next.items.slice(0, 3).map(nextRow)}</ol>
      : <p className="text-small text-text-secondary">{next.empty}</p>}
    {next.items.length > 3 && <CollapsibleRow summary={`还有 ${next.items.length - 3} 项`}><ol className="flex min-w-0 flex-col gap-2">{next.items.slice(3).map(nextRow)}</ol></CollapsibleRow>}
    {next.note && <p className="text-caption text-text-secondary [overflow-wrap:anywhere]" role={line.status === "failed" ? "alert" : "status"}>{next.note}{line.status === "failed" && <> <Button variant="link" onClick={() => void lineRead.refetch()}>重试</Button></>}</p>}
  </section>;
  // How this agent is drawn here and on the team's other pages (agentLook.ts): the duty's colour, the layer's shape, the state chip.
  const status = agentStatus(session, { holdReason: headerFacts.holdReason ?? null, runtimeAvailable });
  const look = agentLook(session, duties.toneOf);
  // The chip follows the sentence where the native observation and the project record disagree (headerChipKind): never 空闲 beside 待核对.
  const chipKind = headerChipKind(status.kind, statusLabel);
  const stateChip = stateChipOf(chipKind);
  const running = chipKind === "working" || chipKind === "replying";
  const dutyId = session.roles[0]?.id ?? null;
  const dutyRecord = duties.byId(dutyId);
  const duty: DutyRead = duties.failed ? { status: "failed" } : duties.roles ? { status: "ready", role: dutyRecord, stale: duties.stale } : { status: "loading" };
  const ownTone = look.tone && look.tone !== "ink" ? look.tone : undefined;
  const nowAt = Date.now();
  // The duty's page, with the way back to this agent (shared/returnLink.ts).
  const rolesHrefOf = (roleId: string) => `${href(projectId, "roles")}?${new URLSearchParams([["role", roleId], ...returnParams({ href: viewUrl(), actorId: context.principal.actorId, title: name })])}`;
  const rolesHref = dutyId ? rolesHrefOf(dutyId) : null;
  const dutyOf = (roleId: string): DutyRead => duties.failed ? { status: "failed" } : duties.roles ? { status: "ready", role: duties.byId(roleId), stale: duties.stale } : { status: "loading" };
  // Where the Task in hand stands on 承接 → 进行 → 交付 → 验收: its phase in the Leader index, read for the current Task (timing)
  // or with the other Tasks this page names (taskFacts). Not read yet is a bar with no step lit that says so; a cancelled Task has none.
  const nowPhase = !now.task ? null : now.task.id === work?.id ? (timing.data && !timing.isError && timing.data.taskId === work.id ? timing.data.phase : null) : phaseOf(now.task.id);
  const nowStep = now.task ? taskStepOf(nowPhase) : null;
  // 正在做: one Task (or a message, 空闲, or why it cannot be told) with its step bar, how it was taken on and how long it has run;
  // then 接下来 in the same card, as the drawing has it.
  const nowSection = <section aria-label="正在做" className={`session-current-work ${panelCard}`}>
    <div className={cardHeading}><h2 className={panelCardHeading}><Icon name="work" size={16} />正在做</h2><StatusTag tone={now.tone} label={now.badge} /></div>
    {now.task && <a className="min-w-0 text-body font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere] hover:underline" href={taskHref(now.task.id)}>{now.task.title || "任务标题暂不可读"}</a>}
    {nowStep && nowStep.kind !== "none" && <Steps compact steps={taskSteps} current={nowStep.kind === "at" ? nowStep.current : Number.NaN} tone={ownTone ?? "blue"} className="my-1"
      label={nowStep.kind === "unread" ? `进度：${nowPhase === "unknown" ? "阶段结果未知" : "阶段没有读到"}，共 4 步` : undefined} />}
    {nowStep?.kind === "unread" && <p className="text-caption text-muted-foreground">{nowPhase === "unknown" ? "任务阶段结果未知，不标在哪一步" : timing.isLoading || taskFacts.isLoading ? "正在读取任务阶段…" : "任务阶段没有读到，不标在哪一步"}</p>}
    {nowStep?.kind === "none" && <p className="text-caption text-muted-foreground">任务已取消，不再标步骤</p>}
    {!now.task && <p className="flex min-w-0 items-center gap-2 text-small text-text-secondary"><Icon name="circle" size={16} filled={false} className="text-muted-foreground" />{now.summary ?? "没有正在做的任务"}</p>}
    {now.task && now.summary && <p className="text-small text-text-secondary">{now.summary}</p>}
    {now.lines.map(text => <p key={text} className="text-caption text-text-secondary [overflow-wrap:anywhere]">{text}</p>)}
    {now.timing && <p className="session-current-task-timing text-caption text-text-secondary [overflow-wrap:anywhere]">{now.timing}</p>}
    {now.questions && <p className="text-caption font-medium text-warning">{now.questions}</p>}
    {/* 空闲 still says what was handed over last: the Task, its technical result and its use, kept apart. */}
    {now.recent && <div className="flex min-w-0 flex-col gap-0.5 text-caption text-text-secondary [overflow-wrap:anywhere]">
      <p>最近交付：<a className="text-foreground hover:underline" href={taskHref(now.recent.taskId)}>{now.recent.taskTitle || "任务标题未提供"}</a></p>
      <p>技术结果：{now.recent.technicalResult || "未提供"} · {sessionResultUseLabel(now.recent)} · {date(now.recent.submittedAt)}{current.metadata.partial ? " · 已读范围有限" : ""}</p>
    </div>}
    {nextBlock}
  </section>;
  // Under the card, quieter: assignments already handed over, and the project's execution queue for this agent (read when opened).
  const nextExtras = (next.ended.length > 0 || session.kind === "owned" && session.target.kind === "owned") && <div className="flex min-w-0 flex-col gap-0.5 px-1">
    {next.ended.length > 0 && <CollapsibleRow summary={`已交出或已结束的分派 · ${next.ended.length} 项`}>
      <div className="session-ended-assignments flex min-w-0 flex-col gap-1 text-small">{next.ended.map(({ item, label }) => <p key={`${item.task.id}:${item.assignment.version}`} className="min-w-0"><a className="text-foreground hover:underline" href={taskHref(item.task.id)}>{item.task.title}</a><span className="text-caption text-muted-foreground"> · {label}</span></p>)}</div>
    </CollapsibleRow>}
    {session.kind === "owned" && session.target.kind === "owned" && <CollapsibleRow summary="查看并调整执行队列">
      <OwnedQueue context={context} sessionId={session.target.sessionId} enabled={active} queue={queue} />
    </CollapsibleRow>}
  </div>;
  const showLibrary = () => { showPanelTab("results"); };
  const recentCard = <RecentResultsCard results={current.results} partial={current.metadata.partial} projectId={projectId} taskHref={taskHref} sourceUrl={viewUrl()} onShowAll={showLibrary} />;
  const resultsSection = <ResultsLibrary results={current.results} partial={current.metadata.partial} projectId={projectId} taskHref={taskHref} sourceUrl={viewUrl()} />;
  // 试行: only while the duty is on trial and its dates can be read (TrialCard draws nothing otherwise); a duty that is not on trial has no card.
  const trialCard = dutyRecord && rolesHref ? <TrialCard role={dutyRecord} now={nowAt} rolesHref={rolesHref} stale={duties.stale} /> : null;
  // 运行环境 sits below the cards the drawing shows: what the agent runs on, with 调整模型与强度 and 配置记录. Only the presentation
  // moved; the reads are the same as before.
  const environmentCard = <RuntimeEnvironmentCard context={context} session={session} recovery={recoveryRead}
    configuredModel={current.resources.configuredModel.value} actualModel={actualModel} modelLabelOf={model => modelLabel(model, modelCatalog)}
    busy={busyNow} onApplied={() => void snapshotRead.refetch()} />;
  const nativeUsage = observation.progress?.usage ? { inputTokens: observation.progress.usage.total.inputTokens ?? null,
    outputTokens: observation.progress.usage.total.outputTokens ?? null, current: observation.progress.freshness === "live" && nativeReadCurrent } : null;
  const usageCard = session.kind === "owned" && session.target.kind === "owned"
    ? <SessionUsagePanel projectId={projectId} token={context.token} sessionId={session.target.sessionId} nativeUsage={nativeUsage} tone={ownTone} />
    : <section aria-label="上下文与用量" className={`session-usage ${panelCard}`}>
      <h2 className={panelCardHeading}><Icon name="lines" size={16} />上下文与用量</h2>
      <p className="text-small text-text-secondary">外部接入的智能体没有同步上下文和用量，不按 0 计。</p>
    </section>;
  const details = <details ref={undefined} className="session-information group min-w-0 border-t border-border pt-4" id="session-information-panel" open={informationOpen}
    onToggle={event => { if (event.currentTarget.open !== informationOpen) showInformation(event.currentTarget.open); }}>
    <summary className="cursor-pointer text-label font-semibold text-foreground">详情与来源</summary>
    <div className="mt-3 flex min-w-0 flex-col gap-4">
      <details className="session-identity-settings min-w-0 text-caption">
        <summary className="w-fit cursor-pointer text-label font-semibold text-foreground">标识设置</summary>
        <div className="mt-2"><SessionIdentityControl context={context} session={session} onApplied={() => void snapshotRead.refetch()} /></div>
      </details>
      <section aria-label="原聊天入口" className="flex min-w-0 flex-col gap-1.5"><h3 className="text-label font-semibold">原聊天入口</h3><p className={mutedText} data-original-entry="">{/* What this entry is, not what happens to a message (that is the composer's line, from messageOutlook). */}
        {session.kind === "owned" ? "项目受管：这里打开它原来的对话线程。" : "外部接入：原会话在外部宿主里。"}</p><SessionOpenEntry session={session} projectId={projectId} currentRead={active && readCurrent} active={active} /></section>
      <section aria-label="职责与分派" className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-label font-semibold">职责与分派</h3>
        <p className="text-small text-text-secondary">{session.profile?.purpose || "用途尚未登记"}</p>
        {session.roles.map(role => <p key={role.id} className="text-small"><a className="text-primary hover:underline" href={href(projectId, "roles")}>{role.title}</a><span className="text-text-secondary"> · {role.responsibility}</span></p>)}
        <CollapsibleRow summary={`职责范围内的任务 · ${current.roleTasks.length} 项`}><p className={mutedText}>职责负责这些任务，不表示这个智能体已接手。</p><ul className="flex flex-col gap-0.5 text-small">{current.roleTasks.map(task => <li key={task.id}><a className="hover:underline" href={taskHref(task.id)}>{task.title}</a></li>)}</ul></CollapsibleRow>
        {active && informationOpen && <AllocationBacklinks context={context} filter={{ sessionKey }} refresh={refresh + readAgain} />}
        <SessionProfileForm context={context} snapshot={current} onApplied={() => void snapshotRead.refetch()} />
      </section>
      <section aria-label="资源观察" className="flex min-w-0 flex-col gap-2">
        <h3 className="text-label font-semibold">资源观察</h3>
        <p className={mutedText}>配置模型、实际模型和用量分别列出；没有可靠来源时写明原因，不填 0。</p>
        {session.kind === "owned" && session.target.kind === "owned" && <SessionRecoveryResources read={recoveryRead} queueHref={recoveryHref} />}
        <FactList rows={([["configuredModel", "配置模型"], ["actualModel", "实际运行模型"], ["inputTokens", "输入用量（token）"], ["outputTokens", "输出用量（token）"], ["cost", "费用"], ["processMemory", "进程内存"]] as const)
          .map(([key, label]) => { const item = current.resources[key]; return [label, item.value === null ? `不可用 · ${item.unavailableReason ?? "没有可靠观察来源"}` : `${item.value}${item.unit ? ` ${item.unit}` : ""} · ${shortTime(item.observedAt)}`] as [string, ReactNode]; })} />
      </section>
      {session.kind === "owned" && session.target.kind === "owned" && <SessionRecoveryOverview read={recoveryRead} runtimeState={session.runtimeState} queueHref={recoveryHref} />}
      {session.kind === "owned" && session.target.kind === "owned" && <SessionExecutionFacts projectId={projectId} sessionId={session.target.sessionId} progress={observation.progress} currentRead={nativeReadCurrent && !observation.error} refreshKey={`${current.metadata.generatedAt}:${readAgain}`} />}
      {session.kind === "owned" && session.target.kind === "owned" && <NativeSessionPanel projectId={projectId} sessionId={session.target.sessionId} questions={native.questions} progress={observation.progress} progressError={observation.error} progressCurrentRead={nativeReadCurrent && !observation.error} readError={(snapshotRead.isError ? errorText(snapshotRead.error) : "") || native.error} replyBlockedReason={null} onAnswer={answerNative} taskHref={taskHref} section="diagnostics" />}
      {/* The service's word on processing a message, small, in the details (a phone reaches it through 会话详情): how many ordinary replies the grant
          has used, never 0 when not read (a managed agent only: an external one replies to nothing on its own), and when the execution state was read,
          for an external agent too (its state is manual handoff, or blocked once the link is revoked). A reread that failed keeps them and says so,
          as 统筹安排 does. */}
      {(session.kind === "owned" || session.capabilities.ordinaryExecution) && <div className="flex min-w-0 flex-col gap-1" data-execution-facts="">
        {session.kind === "owned" && <p className={mutedText} data-message-budget="">{messageBudgetText(session.capabilities.ordinaryExecution?.messageBudget)}</p>}
        {session.capabilities.ordinaryExecution && <p className={mutedText} data-execution-read="">
          执行状态读于 {date(session.capabilities.ordinaryExecution.observedAt)}{snapshotRead.isError ? ` · ${staleLabel}` : ""}</p>}
      </div>}
      <p className={mutedText}>工作区读于 {date(current.metadata.generatedAt)}。{current.metadata.partial || historyPages.some(page => page.metadata.partial) ? "来源只展示已读范围。" : ""}</p>
      {limitation.length > 0 && <CollapsibleRow summary="来源限制与未确认信息"><SourceLimitations className="text-caption text-muted-foreground" items={limitation} /></CollapsibleRow>}
      <details ref={setActivityDetails} className="session-project-activity min-w-0" open={activitySectionOpen} onToggle={event => setActivitySectionOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-label font-semibold">项目活动与来源记录<span className="ml-1.5 font-normal text-muted-foreground">{activity.length} 项已读</span></summary>
        <div className="mt-2 flex min-w-0 flex-col gap-2">
          <ActivityFeed items={activity} filter={filter} onFilter={value => { setFilter(value); replaceQuietly(viewUrl(tab, value)); }} open={open} onOpen={value => { setOpen(value); replaceQuietly(viewUrl(tab, filter, value)); }} projectId={projectId} sessionKey={sessionKey} token={context.token} taskHref={taskHref} taskTitle={id => id === work?.id ? work.title : current.queue.find(item => item.taskId === id)?.taskTitle ?? current.roleTasks.find(item => item.id === id)?.title ?? null} currentRunId={currentRunId} />
          {history.isError && <Notice tone="error">活动历史暂不可读取：{errorText(history.error)}{historyPages.length ? "；上面是已读到的部分。" : ""}</Notice>}
          {(!historyLoaded || history.hasNextPage || history.isError) && <Button size="compact" variant="ghost" className="self-start" disabled={history.isFetching}
            onClick={() => { if (!historyLoaded) setHistoryLoaded(true); else if (history.isError && !historyPages.length) void history.refetch(); else void history.fetchNextPage(); }}>
            {history.isFetching ? "读取中…" : !historyLoaded || !historyPages.length ? "读取活动历史" : "加载更早活动"}</Button>}
        </div>
      </details>
      <FullIdentifiers rows={[{ label: "智能体标识", value: session.key }, { label: "来源", value: `${session.source.kind}:${session.source.id}` },
        { label: "服务生成的名称", value: agentNameIsGenerated(session) ? session.title : null, text: true }]} />
    </div>
  </details>;
  // The right column (docs/frontend/pages/sessions.md 右栏, the drawing's 智能体信息): the 动态 / 资料库 switch and 重新读取; who
  // this agent is; under 动态 what it does now and next, its context and today's use, its trial and its latest deliveries; under
  // 资料库 what it may use (the duty and what its runtime loads) and everything it delivered. Closing it opens under the identity block, on either tab. Below the cards, for both: what it runs on, and details and sources.
  // The drawing's AgentE column is 340px wide.
  const facts = <ContextPanelContent defaultWidth={340}>
    <Tabs value={panelTab} onValueChange={value => showPanelTab(value as PanelTab)} className="session-panel flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        {/* As AgentE draws it: the track takes the row up to the two buttons, in two equal halves. */}
        <TabsList aria-label="动态与资料库" className={cn(segmentedTrack("panel", true), "min-w-0 flex-1")}>
          <TabsTrigger value="activity">动态</TabsTrigger><TabsTrigger value="results">资料库</TabsTrigger>
        </TabsList>
        {/* Its own name, so it is not confused with the header's 重新读取 when both are on screen. */}
        <IconButton label="重新读取智能体信息" icon={<Icon name="refresh" size={20} spin={snapshotRead.isFetching} />} onClick={reread} disabled={snapshotRead.isFetching && !snapshotRead.isRefetching} />
        {/* The drawing's 收起右栏 at the end of the row (this page took the shell's own switch: 会话详情 in the header opens the column again). Only
            where the column stands beside the page: below 1100px it is a drawer or a sheet with its own close button. */}
        <IconButton label="收起右栏" icon={<Icon name="panel-right" size={20} />} onClick={() => panel?.setOpen(false)} data-panel-close=""
          className="hidden min-[1100px]:inline-flex" />
      </div>
      <AgentIdentityBlock session={session} name={name} look={look} running={running} duty={duty} now={nowAt} status={{ tone: status.tone === "progress" ? "running" : status.tone === "waiting" ? "waiting" : status.tone === "blocked" ? "blocked" : "idle", live: running, label: statusLabel }}
        facts={`${session.kind === "owned" ? "项目受管" : "外部接入"} · ${sessionMembership(session.membership)} · 所在机器待接入`} />
      {/* 关闭受管智能体 / 归档与归类 opens here, under the identity block and above the cards on either tab, and is scrolled into view (the effect on
          `closeOpen`): below the cards a click on the header's button changed nothing the reader could see. */}
      {closeOpen && <div id="session-close-panel" className="scroll-mt-3 rounded-xl border border-line-strong p-3.5"><SectionBoundary label="结束会话"><SessionClosePanel context={context} snapshot={current} currentRead={active && readCurrent} onReadAgain={() => void snapshotRead.refetch()} /></SectionBoundary></div>}
      <TabsContent value="activity" tabIndex={-1} className="flex min-w-0 flex-col gap-3">
        <SectionBoundary label="正在做">{nowSection}</SectionBoundary>
        {nextExtras}
        <SectionBoundary label="上下文与用量">{usageCard}</SectionBoundary>
        {trialCard && <SectionBoundary label="试行">{trialCard}</SectionBoundary>}
        <SectionBoundary label="最近的成果">{recentCard}</SectionBoundary>
        {/* The drawing ends 动态 with what it may use; the runtime is asked only once the card comes into view. */}
        {panelTab === "activity" && <SectionBoundary label="它能用的资料"><UsableMaterials projectId={projectId} session={session} dutyOf={dutyOf} rolesHrefOf={rolesHrefOf}
          enabled={active && (panel?.open ?? true)} readFiles={readFiles} /></SectionBoundary>}
      </TabsContent>
      <TabsContent value="results" tabIndex={-1} className="flex min-w-0 flex-col gap-3">
        {panelTab === "results" && <SectionBoundary label="它能用的资料"><UsableMaterials projectId={projectId} session={session} dutyOf={dutyOf} rolesHrefOf={rolesHrefOf}
          enabled={active && (panel?.open ?? true)} readFiles={readFiles} /></SectionBoundary>}
        <SectionBoundary label="成果与使用">{resultsSection}</SectionBoundary>
      </TabsContent>
      <SectionBoundary label="运行环境">{environmentCard}</SectionBoundary>
      <SectionBoundary label="详情与来源">{details}</SectionBoundary>
    </Tabs>
  </ContextPanelContent>;
  // The header's actions are quiet icon buttons with their names as hover hints; none of them went away.
  const headerButton = (label: string, icon: ReactNode, onClick: () => void, extra: Record<string, unknown> = {}) =>
    <IconButton label={label} icon={icon} onClick={onClick} {...extra} />;
  const headerTask = now.task;
  return <div ref={workspaceRef} data-ui="" className="session-workspace mx-auto flex h-[calc(100dvh-var(--session-top,0px)-0.5rem)] min-h-[420px] w-full min-w-0 max-w-[1480px] flex-col px-3 max-compact:h-[calc(100dvh-var(--session-top,48px)-5rem)] max-compact:min-h-[360px] compact:px-8" data-view={panelTab}>
    {source && <ReturnLink projectId={projectId} href={source.href} place={source.place} label={source.label} className="mb-1 w-fit" />}
    {/* The drawing's header: one band across the whole centre column (its line runs edge to edge, 16px above and below, 32px in), the avatar
        in the duty's colour, the name with its layer under it, then on the same row the state chip, the Task in hand and the actions. The status
        sentence (what it is doing, in words) is the state chip's hover hint and is read with it; the Task chip beside it already names the work.
        It wraps when narrow; the name keeps its room. */}
    <header className="session-detail-header -mx-3 mb-2 flex min-h-11 min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-3 compact:-mx-8 compact:px-8 compact:py-4">
      <div className="session-detail-heading flex min-w-[min(150px,100%)] flex-1 items-center gap-3">
          <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="panel" size={40} />
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="min-w-0 truncate text-heading font-semibold leading-(--leading-tight)" title={name}>{name}</h1>
            <p className="min-w-0 truncate text-caption text-muted-foreground">{layerCaption[look.layer]}</p>
          </div>
      </div>
      {/* On a phone the actions stay on the name's row and the chips take the second line. */}
      <div className="flex min-w-0 max-w-full shrink items-center gap-1.5 max-compact:order-3 max-compact:basis-full">
          <span className="inline-flex shrink-0" title={statusLabel} data-header-status="">
            <Chip tone={stateChip.tone} live={stateChip.live}>{stateChip.label}</Chip>
            <span className="sr-only">，</span><span className="session-status-badge sr-only" data-tone={status.tone}>{statusLabel}</span>
          </span>
          {headerTask && <a href={taskHref(headerTask.id)} className="min-w-0 rounded-(--radius-pill) outline-none focus-visible:shadow-[var(--focus-ring)]" title={headerTask.title ?? undefined}>
            <Chip tone="ink" icon={<Icon name="work" size={16} />} className="max-w-[12rem] hover:text-foreground">{headerTask.title || "任务标题暂不可读"}</Chip>
          </a>}
      </div>
      <div className="session-workspace-actions ml-auto flex shrink-0 items-center gap-0.5 max-compact:order-2">
        {headerButton("重新读取", <Icon name="refresh" className={snapshotRead.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} />, reread, { disabled: snapshotRead.isFetching && !snapshotRead.isRefetching })}
        {headerButton("会话详情", <Info aria-hidden="true" strokeWidth={1.7} />, () => { if (panel?.open) panel.setOpen(false); else showInformation(true); }, { "aria-expanded": !!panel?.open, "aria-controls": "session-information-panel" })}
        {/* The one action that ends something keeps its words where there is room: a bare × reads as "close this page". */}
        <Button variant="ghost" size="compact" aria-label={session.kind === "owned" ? "关闭受管智能体" : "归档与归类"} title={session.kind === "owned" ? "关闭受管智能体" : "归档与归类"}
          aria-expanded={closeOpen} aria-controls="session-close-panel" onClick={() => { panel?.setOpen(true); setCloseOpen(value => !value); }}
          className="gap-1.5 px-2 font-normal text-text-secondary hover:text-foreground">
          {session.kind === "owned" ? <Icon name="x" /> : <Icon name="document" />}
          <span className="hidden min-[1280px]:inline">{session.kind === "owned" ? "关闭受管智能体" : "归档与归类"}</span>
        </Button>
      </div>
    </header>
    <div className="flex shrink-0 flex-col gap-2 empty:hidden">
      {snapshotRead.isError && <Notice tone="error">{errorText(snapshotRead.error)}。下面是上次读回，当前待核对；请重新读取。</Notice>}
      {changesError && <Notice tone="error">{changesError}。下面是上次读回，当前待核对。</Notice>}
      {failedRun && <Notice tone="waiting">最近运行{failedRun.state === "failed" ? "失败" : failedRun.state === "interrupted" ? "已中断" : "结果未知"}；{recentRunHref ? <>请先<a className="text-primary hover:underline" href={recentRunHref}>核对这次运行</a>和当前任务，再决定下一步。</> : "这次运行缺少可核对的任务关联，暂不能直达；请重新读取并核对任务的运行记录。"}</Notice>}
      {(session.runtimeState === "unknown" || session.runtimeState === "closed" || recoveryRead.status === "failed") && session.kind === "owned" &&
        <Notice tone="waiting" action={<Button size="compact" variant="ghost" onClick={() => showInformation(true)}>查看恢复与接入详情</Button>}>{session.runtimeState === "closed" ? "这个受管智能体已关闭。" : "当前执行状态尚待核对。"}</Notice>}
    </div>
    {active && <SessionTimeline key={`${context.principal.actorId}:${projectId}:${session.key}`} context={context} snapshot={current} taskHref={taskHref} titleOf={titleOf}
      refresh={refresh + readAgain} reauthorizeVersion={accessReadAgain} onApplied={() => void snapshotRead.refetch()} progress={observation.progress}
      waitingTurnIds={waitingTurnIds} composerFacts={configuredModel ? [`模型 ${String(configuredModel)}`] : []} holdReason={headerFacts.holdReason ?? null} onReadFiles={setReadFiles}>
      {session.kind === "owned" && session.target.kind === "owned" && (native.questions.some(request => request.state === "pending" || request.state === "response_saved") || native.error) &&
        <NativeSessionPanel projectId={projectId} sessionId={session.target.sessionId} questions={native.questions} progress={observation.progress} progressError={observation.error} progressCurrentRead={nativeReadCurrent && !observation.error}
          readError={(snapshotRead.isError ? errorText(snapshotRead.error) : "") || native.error}
          replyBlockedReason={snapshotRead.isError || native.error ? null : rereading ? "正在重新读取当前状态，请稍候。" : context.blocked ? "当前还有结果未确认的操作；请先按原操作核对，再回答。" : null}
          onAnswer={answerNative} taskHref={taskHref} section="questions" />}
    </SessionTimeline>}
    {facts}
  </div>;
}

/** The project's execution queue as it concerns this agent (#270's panel), with the runs and agents it names. */
function OwnedQueue({ context, sessionId, enabled, queue }: { context: MutationContext; sessionId: string; enabled: boolean; queue: QueueSlot | undefined }) {
  const { projectId } = context;
  const sessions = useProjectQuery(projectId, ["runtime", "sessions"], async () => {
    const items = await runtimeClient("", projectId).sessions();
    if (!Array.isArray(items)) throw new Error("智能体列表响应不完整");
    return items.filter(item => item.projectId === projectId);
  }, { enabled });
  const runs = useProjectQuery(projectId, ["runtime", "runs"], async () => {
    const items = await runtimeClient("", projectId).runs();
    if (!Array.isArray(items)) throw new Error("运行列表响应不完整");
    return items.filter(item => item.projectId === projectId);
  }, { enabled });
  if (!enabled) return null;
  if (!queue) return <p className={mutedText}>这里暂时不能显示执行队列，请在“统筹安排”中查看。</p>;
  return <>
    {(sessions.isError || runs.isError) && <p className={mutedText}>运行或智能体列表没有读回；队列里的运行状态暂无法判断。</p>}
    <Suspense fallback={<p role="status" className={mutedText}>正在打开执行队列…</p>}>{queue({ sessionId, runs: runs.data ?? [], sessions: sessions.data ?? [] })}</Suspense>
  </>;
}

function SessionProfileForm({ context, snapshot, onApplied }: { context: MutationContext; snapshot: SessionSnapshot; onApplied(): void }) {
  const profile = snapshot.session.profile;
  return <ActionForm context={{ ...context, draftScope: `session-profile:${snapshot.session.key}`, draftBaseline: `${profile?.version ?? 0}` }}
    requiredPermissions={["session"]} decision title="设置展示信息"
    fields={sessionProfileFields(snapshot)} build={v => sessionProfileCommand(snapshot, v)} onApplied={onApplied} />;
}
