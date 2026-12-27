// One agent (Session): the conversation in the center, and in the right column who it is, what it works on (动态),
// what it produced (资料库), its environment and use, and the details and sources behind it. Reads go through
// useProjectQuery: the snapshot polls while a project-run agent is open, an external one checks the change feed, and
// recovery follows each snapshot. A read that is running or failed is never shown as “none”, “idle” or 0; a failed
// reread keeps the last answer and says so. The conversation's own long poll stays in useSessionTimeline.
import { usePinnedDecisions } from "./PinnedDecisions";
import { holdCauseLabel } from "../../shared/providerHoldPresentation";
import { BellDot, CircleCheck, Coins, Info, ListTodo, MessageCircle } from "lucide-react";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { RuntimeRunRecord, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import { commandSchema, type Command } from "@evoloop/contracts";
import { Button, CollapsibleRow, Dialog, DialogContent, DialogDescription, DialogTitle, Notice, Tabs, TabsContent, TabsList, TabsTrigger, cn, segmentedTrack } from "@evoloop/ui";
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
import { GroupSessionBanner, GroupSessionRail } from "../groups";
import { FactList, mutedText } from "../../shared/ui/PageParts";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { agentDisplayName, agentNameIsGenerated } from "../../shared/agentNamePresentation";
import { currentPath, onNavigate, replaceQuietly } from "../../shared/navigation";
import { clearChatDrafts } from "./chatDraft";
import { clearSeen } from "./seenAgents";
import { useDuties } from "../../shared/duties";
import { returnParams } from "../../shared/returnLink";
import { AllocationBacklinks } from "../discussions";
import { SessionOpenEntry } from "./SessionOpenEntry";
import { nextWork, nowWork, type LineRead, type NowTiming } from "./sessionWorkPresentation";
import { ActivityFeed, clearActivityDetails, type ActivityFilter } from "./ActivityFeed";
import { SessionRecoveryOverview, SessionRecoveryResources } from "./SessionRecoveryObservation";
import { checkedRecoveryView, type RecoveryRead } from "./recoveryPresentation";
import { dispatchLabel } from "./roundPresentation";
import { currentNativeRunId, currentWorkRelationLabel, idleSessionResult, idleDuration, agentHeaderStatus, agentStatus, headerChipKind, replyingPhrase, type HeaderFacts } from "./sessionStatusPresentation";
import { agentLook, stateChipOf } from "./agentLook";
import { ResultsLibrary, TrialCard, type DutyRead } from "./AgentPanel";
import { taskStepOf, taskSteps } from "../../shared/taskSteps";
import { shortClassLabel } from "./timelineRounds";
import { NativeSessionPanel } from "./NativeSessionPanel";
import { SessionClosePanel } from "./SessionClosePanel";
import { SessionExecutionFacts } from "./SessionExecutionFacts";
import { RuntimeEnvironmentCard } from "./RuntimeEnvironmentCard";
import { SessionIdentityControl } from "./SessionIdentityControl";
import { nativeInputPresentation } from "./nativeInputPresentation";
import { nativeObservationPresentation } from "./nativeObservationPresentation";
import { observedRunTaskLink } from "./taskRunLink";
import { sessionTaskReturn, sourceParams } from "./sessionReturn";
import { ReturnLink } from "../../shared/ui/ReturnLink";
import { SessionTimeline, clearSessionTimelineViews } from "./SessionTimeline";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { useUsageRead } from "./UsageBudgetPanel";
import { contextPercent } from "./usagePresentation";
import { readerName } from "../../shared/readerNames";
import { agoText, shortTime as clockTime, spanText } from "../../shared/shanghaiTime";
import { agentSpend, amountText } from "../../shared/spendPresentation";
import { afterStep, sinceActivity, doneTag, isStuck, waitWho, type ComposerSummary, type RoundStats } from "./agentPagePresentation";
import { ActionsCard, AgentHeader, AgentStateLine, DoneCard, HandsCard, NowCard, PhoneTiles, SpendCard,
  type ActionRow, type DoneRow, type HandRow, type HeadChip, type HeaderMenuAction, type NowCardView, type SpendView } from "./AgentPageParts";
import { UsableMaterials } from "./UsableMaterials";
import { DiagnosticsBody } from "./DiagnosticsBody";
import { SourceLimitations } from "./SourceLimitations";
import { clearSessionTimelineReads } from "./useSessionTimeline";
import { shownTaskTitle } from "../../shared/taskTitle";
import { isLeaderSession } from "./arrangementModel";
import { sessionHref } from "./SessionNavigation";
import { ReaderContext, type ReaderDoor } from "../../shared/ui/readerContext";
import { useSidebarFold } from "../../shared/ui/sidebarFold";
import { ReaderFrame, ReaderPane, ReaderSwitch, RailStrip, type RailMark } from "./ReaderPane";
import { closeTab, closedReader, openItem, readSavedWidth, saveWidth, withMode, type GivenItem, type ReaderMode, type ReaderQuote, type ReaderState } from "./readerModel";

/** `tab` in the address: activity and queue open 动态 in the right column, results opens 资料库. */
type Tab = "activity" | "queue" | "results";
type PanelTab = "activity" | "results";
type PhoneTab = "talk" | "hands" | "done" | "spend";
const tabNames: Record<Tab, string> = { activity: "活动与对话", queue: "任务与队列", results: "成果" };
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
// Signing out also takes the words people had written to agents but not sent (kept on this device) with it.
export function clearSessionSnapshots() { clearActivityDetails(); clearSessionTimelineReads(); clearSessionTimelineViews(); clearChatDrafts(); clearSeen(); }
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
  const [readAgain, setReadAgain] = useState(0);
  // The files this conversation's steps read, for 它能用的资料 (reported by the timeline).
  const [readFiles, setReadFiles] = useState<{ path: string; at: string | null }[]>([]);
  const [accessReadAgain, setAccessReadAgain] = useState(0);
  const [changesError, setChangesError] = useState("");
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // A state, not a ref: the right column mounts its content again when it turns into a drawer, and the reveal follows.
  const [activityDetails, setActivityDetails] = useState<HTMLDetailsElement | null>(null);
  const pendingActivityScroll = useRef<string | null>(null);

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
  // Not left open over the page gone Back to, nor open again on the way back.
  useEffect(() => { if (!active) setCloseOpen(false); }, [active]);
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
  // The rail holds the page's four cards: where it stands beside the page (1100px and up) it opens when the page does. The shell's own
  // 收起右栏 still closes it.
  const panelSetOpen = panel?.setOpen;
  useEffect(() => { if (active && wide()) panelSetOpen?.(true); }, [active, sessionKey]);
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
  // The agent page's own reads (drawing of 2026-12-15): the layout switch, today's use for 花了多少, the team for the seat count, and what
  // the conversation and the composer report up for the 现在 card and 你能对它做什么.
  const wideLayout = useMediaQuery("(min-width: 1100px)");
  const compactUp = useMediaQuery("(min-width: 760px)");
  const usage = useUsageRead(projectId, context.token);
  const team = useProjectQuery(projectId, ["session-work", "directory", "current"], async signal => {
    const page = await sessionClient("", projectId).directory({ membership: "current" }, signal);
    if (!Array.isArray(page.items)) throw new Error("智能体目录响应不完整");
    return page;
  }, { enabled: active && owned, retry: false });
  const [round, setRound] = useState<RoundStats | null>(null);
  const [reach, setReach] = useState<ComposerSummary | null>(null);
  // The 现在 card folds to one line while the conversation is read down.
  const [nowFolded, setNowFolded] = useState(false);
  const [stopRequest, setStopRequest] = useState(0);
  useEffect(() => { setNowFolded(false); }, [sessionKey]);
  const [phoneTab, setPhoneTab] = useState<PhoneTab>("talk");
  // On a phone the conversation stays mounted under the other tabs (its draft and its reading place are kept: the timeline puts its place back
  // when it shows again). The page itself scrolls on a phone; its offset is put back first, before the timeline measures where it was.
  const pageRef = useRef<HTMLDivElement | null>(null);
  const pageScroll = useRef<{ page: number; talk: number } | null>(null);
  const talkScroller = () => pageRef.current?.querySelector<HTMLElement>(".session-conversation-scroll") ?? null;
  const choosePhoneTab = (next: PhoneTab) => {
    if (phoneTab === "talk" && next !== "talk" && pageRef.current) pageScroll.current = { page: pageRef.current.scrollTop, talk: talkScroller()?.scrollTop ?? 0 };
    setPhoneTab(next);
  };
  useLayoutEffect(() => {
    const saved = pageScroll.current;
    if (phoneTab !== "talk" || !saved || !pageRef.current) return;
    pageRef.current.scrollTop = saved.page;
    // After the timeline's own restore (it runs once the conversation has a size again), the exact place wins: nothing changed meanwhile.
    const frame = window.requestAnimationFrame(() => { const node = talkScroller(); if (node) node.scrollTop = saved.talk; pageScroll.current = null; });
    return () => window.cancelAnimationFrame(frame);
  }, [phoneTab]);
  useEffect(() => { setRound(null); setReach(null); setPhoneTab("talk"); }, [sessionKey, projectId]);
  // Below 1100 the page scrolls as one, and the conversation (with the composer at its foot) takes the rest of the first screen under the
  // header, the tiles and the tabs (at least 440px, and 260px for the conversation itself): so the composer is on the first screen and
  // nothing covers the newest lines. Where that does not fit, the page scrolls just enough to show the whole composer, until the reader scrolls
  // or opens ···: that menu hangs from the header and holds the scrolling, so a page that moved then would take it off the screen for good.
  const hasSnapshot = !!snapshot;
  const pageTaken = useRef(false), menuOpen = useRef(false);
  useEffect(() => {
    const page = pageRef.current;
    if (wideLayout || phoneTab !== "talk" || !page || typeof ResizeObserver === "undefined") return;
    let seen: HTMLElement | null = null;
    // A window made narrower begins anew; not under a menu that is open.
    pageTaken.current = menuOpen.current;
    const fit = () => {
      const talk = page.querySelector<HTMLElement>("[data-talk-panel]"), composer = talk?.querySelector<HTMLElement>(".session-composer-host");
      if (!talk || !composer) return;
      // The composer mounts after the page (its parts load on their own): watch its size once it is there.
      if (composer !== seen) { seen = composer; watch.observe(composer); added.disconnect(); }
      const frame = page.getBoundingClientRect();
      const top = talk.getBoundingClientRect().top - frame.top + page.scrollTop;
      // At least 440px, and at least 260px for the conversation itself beside everything else in the panel (the composer, which grows with a
      // queue or a to-do list, and any notice above it).
      const flow = talk.querySelector<HTMLElement>(".workspace-timeline-scroll");
      const rest = talk.getBoundingClientRect().height - (flow?.clientHeight ?? 0);
      const height = `${Math.max(440, Math.ceil(rest) + 260, Math.floor(frame.height - top - 8))}px`;
      if (talk.style.height !== height) talk.style.height = height;
      if (pageTaken.current) return;
      const box = composer.getBoundingClientRect();
      const short = Math.min(box.bottom - frame.bottom, box.top - frame.top - 8);
      if (short > 1) page.scrollTop += Math.ceil(short);
    };
    // The reader taking the page: a wheel, a touch or a scrolling key (a click that brings something into view is not).
    const stop = () => { pageTaken.current = true; };
    const key = (event: KeyboardEvent) => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key) && event.target === page) stop(); };
    const watch = new ResizeObserver(fit);
    watch.observe(page);
    for (const child of Array.from(page.children)) watch.observe(child);
    const added = new MutationObserver(fit);
    added.observe(page, { childList: true, subtree: true });
    page.addEventListener("keydown", key);
    page.addEventListener("wheel", stop, { passive: true });
    page.addEventListener("touchstart", stop, { passive: true });
    return () => {
      watch.disconnect(); added.disconnect();
      const talk = page.querySelector<HTMLElement>("[data-talk-panel]"); if (talk) talk.style.height = "";
      page.removeEventListener("keydown", key); page.removeEventListener("wheel", stop); page.removeEventListener("touchstart", stop);
    };
  }, [sessionKey, wideLayout, phoneTab, hasSnapshot]);
  // What this agent asked the reader and is waiting for (对话与确认): pinned above the composer, and 等你 at the top of the rail.
  const asks = usePinnedDecisions(context, ownedId, active);
  // The reading column beside the conversation (canvas row 6). It starts closed on every agent and opens only from what the reader presses.
  const [reader, setReader] = useState<ReaderState>(closedReader);
  const [readerSaved, setReaderSaved] = useState<number | null>(readSavedWidth);
  const [given, setGiven] = useState<{ items: GivenItem[]; replies: number }>({ items: [], replies: 0 });
  const [quote, setQuote] = useState<ReaderQuote | null>(null);
  const [repliesAtRead, setRepliesAtRead] = useState(0);
  const [chatNarrow, setChatNarrow] = useState(false);
  // Opened by hand in a narrow conversation, the 现在 card stays open until the conversation widens again.
  const [narrowNowOpen, setNarrowNowOpen] = useState(false);
  useEffect(() => { if (!chatNarrow) setNarrowNowOpen(false); }, [chatNarrow]);
  const floatAt = useRef<string | null>(null);
  useEffect(() => { setReader(closedReader); setQuote(null); }, [sessionKey]);
  const reading = active && reader.mode !== "chat";
  const roomyReading = useMediaQuery("(min-width: 1600px)");
  // While reading, the info rail folds to its strip (wide) and, below 1600, the left sidebar to its icons; both come back when it closes.
  const claimFold = panel?.claimFold;
  useEffect(() => reading && wideLayout && claimFold ? claimFold() : undefined, [reading, wideLayout, claimFold]);
  useSidebarFold(reading && wideLayout && !roomyReading);
  const readerMode = useCallback((mode: ReaderMode) => setReader(state => withMode(state, mode)), []);
  useEffect(() => { if (reader.mode === "read") setRepliesAtRead(given.replies); }, [reader.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const door = useMemo<ReaderDoor>(() => ({
    open: item => setReader(state => openItem(state, item)),
    showing: key => reader.mode !== "chat" && reader.active === key,
    quote: next => setQuote(next),
  }), [reader.mode, reader.active]);
  if (!snapshot) return <div data-ui="" className="flex flex-col gap-3 p-4 compact:p-6">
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
  const queueHref = href(projectId, "team"), recoveryHref = href(projectId, "runtime");
  const leaderSeatKey = team.data?.items.find(item => isLeaderSession(item) && item.key !== sessionKey)?.key ?? null;
  const leaderHref = leaderSeatKey ? sessionHref(projectId, leaderSeatKey) : null;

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
  // How this agent is drawn here and on the team's other pages (agentLook.ts): the duty's colour, the layer's shape, the state chip.
  const status = agentStatus(session, { holdReason: headerFacts.holdReason ?? null, runtimeAvailable });
  const look = agentLook(session, duties.toneOf);
  // The chip follows the sentence where the native observation and the project record disagree (headerChipKind): never 空闲 beside 待核对.
  const chipKind = headerChipKind(status.kind, statusLabel);
  const stateChip = stateChipOf(chipKind);
  const running = chipKind === "working" || chipKind === "replying";
  const dutyId = session.roles[0]?.id ?? null;
  const dutyRecord = duties.byId(dutyId);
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
  const resultsSection = <ResultsLibrary results={current.results} partial={current.metadata.partial} projectId={projectId} taskHref={taskHref} sourceUrl={viewUrl()} />;
  // 试行: only while the duty is on trial and its dates can be read (TrialCard draws nothing otherwise); a duty that is not on trial has no card.
  const trialCard = dutyRecord && rolesHref ? <TrialCard role={dutyRecord} now={nowAt} rolesHref={rolesHref} stale={duties.stale} /> : null;
  // 运行环境 sits below the cards the drawing shows: what the agent runs on, with 调整模型与强度 and 配置记录. Only the presentation
  // moved; the reads are the same as before.
  const environmentCard = <RuntimeEnvironmentCard context={context} session={session} recovery={recoveryRead}
    configuredModel={current.resources.configuredModel.value} actualModel={actualModel} modelLabelOf={model => modelLabel(model, modelCatalog)}
    busy={busyNow} onApplied={() => void snapshotRead.refetch()} />;
  // The deepest layer of 运行环境与诊断: settings, the original entry, duty and assignments, resources, recovery, execution facts, the
  // project activity and the full identifiers. Nothing here moved out of reach; it only folded away.
  const records = <div className="session-information flex min-w-0 flex-col gap-4">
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
      <p className={mutedText}>工作区读于 {date(current.metadata.generatedAt)}。{current.metadata.partial || historyPages.some(page => page.metadata.partial) ? "更早的来源这次没读到。" : ""}</p>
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
  </div>;
  // ------------------------------------------------------------------------------------------------ the agent page (drawing of 2026-12-15)
  const selfId = session.target.kind === "owned" ? session.target.sessionId : null;
  const ownedSessionId = selfId;
  const firstRole = session.roles[0] ?? null;
  const seatsInDuty = dutyId && team.data ? team.data.items.filter(item => item.roles[0]?.id === dutyId).length : null;
  const dutyPhrase = session.kind !== "owned" ? "外部接入的智能体"
    : !firstRole ? "还没分职责"
      : firstRole.roleClass === "system" ? `系统职责「${readerName(firstRole.title)}」`
        : `业务职责「${firstRole.title}」${seatsInDuty && seatsInDuty > 1 ? ` ${seatsInDuty} 人之一` : ""}`;
  const headerLine = [session.profile?.purpose?.trim() || null, dutyPhrase].filter(Boolean).join(" · ");
  // One clock for the stage: its own start, read against now (the header, the 现在 card and 手上的活 say the same); the service's elapsed only
  // where the start is not given.
  const stageStart = exactTiming?.current.startedAt && Number.isFinite(Date.parse(exactTiming.current.startedAt)) ? Date.parse(exactTiming.current.startedAt) : null;
  const elapsedMs = stageStart !== null ? Math.max(0, nowAt - stageStart)
    : exactTiming && typeof exactTiming.current.elapsedMs === "number" && Number.isFinite(exactTiming.current.elapsedMs) ? exactTiming.current.elapsedMs : null;
  const progressAt = session.lastProgressAt && Number.isFinite(Date.parse(session.lastProgressAt)) ? Date.parse(session.lastProgressAt) : null;
  // While it works the last sign is now; otherwise it is never older than the stage's start.
  const sinceProgress = sinceActivity(progressAt !== null ? Math.max(0, nowAt - progressAt) : null, elapsedMs);
  const deliveredSinceStage = stageStart !== null && current.results.some(result => Date.parse(result.submittedAt) >= stageStart);
  const stuck = isStuck({ hasTask: !!now.task, working: running, elapsedMs, sinceActivityMs: sinceProgress, deliveredSinceStage });
  const waitingText = exactTiming ? waitWho(exactTiming.current.waitingFor, selfId, () => null) : null;
  const closedSeat = session.kind === "owned" && session.runtimeState === "closed";
  const headChip: HeadChip = closedSeat ? { tone: "idle" as const, live: false, label: "已关闭", title: statusLabel, statusTone: status.tone, inHeader: compactUp }
    : stuck ? { tone: "waiting" as const, live: false, label: `卡住 · ${spanText(elapsedMs)}`, title: statusLabel, statusTone: status.tone, inHeader: compactUp }
    : now.task && running && chipKind === "working" ? { tone: stateChip.tone, live: stateChip.live, label: `在做${elapsedMs !== null ? ` · ${spanText(elapsedMs)}` : ""}`, title: statusLabel, statusTone: status.tone, inHeader: compactUp }
      : chipKind === "replying" ? { tone: stateChip.tone, live: stateChip.live, label: "在回消息", title: statusLabel, statusTone: status.tone, inHeader: compactUp }
        : chipKind === "idle" ? { tone: stateChip.tone, live: false, label: `闲着${sinceProgress !== null ? ` · ${spanText(sinceProgress)}` : ""}`, title: statusLabel, statusTone: status.tone, inHeader: compactUp }
          : { tone: stateChip.tone, live: stateChip.live, label: stateChip.label, title: statusLabel, statusTone: status.tone, inHeader: compactUp };
  const stepIndex = nowStep?.kind === "at" ? nowStep.current : null;
  const roundView = round && round.total > 0 ? { total: round.total, failed: round.failed, marks: round.marks, running: round.running } : null;
  const lastSign = { label: "上次动静", value: agoText(sinceProgress) };
  // An idle seat that still holds a Task (a standing one, say) is not doing it: the card names it as work in hand and does not count hours spent.
  const holding = !!now.task && !running && chipKind === "idle";
  const latestResult = [...current.results].sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))[0] ?? null;
  const nowView: NowCardView = now.task && stuck ? {
    kind: "stuck", label: `卡住了 · ${spanText(elapsedMs)}没有进展`, taskTitle: (shownTaskTitle(now.task.title) || "任务标题没读到"), taskHref: taskHref(now.task.id), step: stepIndex,
    stuckAt: `${exactTiming ? timingStageLabel[exactTiming.current.stage] ?? "阶段没读到" : "阶段没读到"}${stepIndex !== null ? `（第 ${stepIndex + 1} 步「${taskSteps[stepIndex]!.label}」）` : ""}`,
    waitingFor: waitingText ?? "没读到在等谁", since: `已经 ${spanText(elapsedMs)}没有变化`,
    // The drawing's two ways out: read the record of what it is stuck on (the task's own page), and tell 统筹 (its conversation), or the team
    // page where no 统筹 seat is read.
    actions: [{ label: "看卡住的原文", href: taskHref(now.task.id), primary: true }, leaderHref ? { label: "提醒统筹", href: leaderHref } : { label: "去团队页改派", href: queueHref }],
  } : now.task && running && replyingTo !== null ? {
    // Answering a message while a Task is in hand: the card says what it is doing right now, as the header does, and keeps the Task as a fact.
    kind: "message", label: "现在在回消息", summary: replyingPhrase(replyingTo),
    facts: [lastSign, { label: "手上的任务", value: (shownTaskTitle(now.task.title) || "任务标题没读到") }], round: roundView,
  } : now.task ? {
    kind: "task", label: `${holding ? "手上挂着的活" : "现在在做"}${headerFacts.dispatch ? ` · ${headerFacts.dispatch}` : ""}`, taskTitle: (shownTaskTitle(now.task.title) || "任务标题没读到"), taskHref: taskHref(now.task.id),
    step: stepIndex, tone: ownTone ?? "blue",
    stepNote: nowStep?.kind === "none" ? "任务已取消，不再标步骤" : nowStep?.kind === "unread" ? (timing.isLoading || taskFacts.isLoading ? "正在读任务走到哪一步…" : "没读到任务走到哪一步") : null,
    facts: [...(holding ? [] : [{ label: "已做", value: elapsedMs !== null ? spanText(elapsedMs) : "没读到" }]), lastSign,
      ...(waitingText && !waitingText.startsWith("它自己") ? [{ label: "在等", value: waitingText }] : [])],
    flag: now.questions, round: roundView, after: afterStep(stepIndex),
  } : chipKind === "replying" || messageRunning ? {
    kind: "message", label: "现在在回消息", summary: replyingPhrase(replyingTo), facts: [lastSign], round: roundView,
  } : chipKind === "idle" ? {
    kind: "idle", summary: sinceProgress !== null ? `闲着，${spanText(sinceProgress)}没有新的活` : "闲着，没有在做的活",
    last: latestResult ? { title: (shownTaskTitle(latestResult.taskTitle) || "任务标题没读到"), href: taskHref(latestResult.taskId), at: latestResult.submittedAt } : null, note: now.questions,
    facts: [...(sinceProgress !== null ? [lastSign] : []), { label: "手上", value: next.items.length > 0 ? `${next.items.length} 项排着` : "没有排着的活" }],
  } : { kind: "unknown", summary: now.summary ?? statusLabel };

  // 手上的活: the Task in hand first, then its line in order; assignments nothing has ordered are counted apart (统筹 has to place them).
  const ordered = next.items.filter(item => item.order !== null);
  const handRows: HandRow[] = [
    ...(now.task ? [{ key: `now:${now.task.id}`, order: 1, title: (shownTaskTitle(now.task.title) || "任务标题没读到"), href: taskHref(now.task.id), now: true,
      caption: stuck ? `卡住 · ${spanText(elapsedMs)}` : holding ? "挂着，没在做" : `正在做${elapsedMs !== null ? ` · ${spanText(elapsedMs)}` : ""}` }] : []),
    ...ordered.map((item, index) => ({ key: item.key, order: (now.task ? 2 : 1) + index, title: shownTaskTitle(item.title) || "任务标题没读到", href: taskHref(item.taskId),
      caption: `${index === 0 ? "下一件 · " : ""}${item.caption}`, flag: item.flag ? { tone: item.flag.tone, label: item.flag.label } : null })),
  ];
  const unorderedRows: HandRow[] = next.items.filter(item => item.order === null).map(item => ({ key: item.key, order: null, title: shownTaskTitle(item.title) || "任务标题没读到",
    href: taskHref(item.taskId), caption: item.caption, flag: item.flag ? { tone: item.flag.tone, label: item.flag.label } : null }));
  const handsCard = <HandsCard rows={handRows} unordered={unorderedRows} empty={handRows.length || unorderedRows.length ? null : next.empty ?? "手上没有活"}
    note={next.note} teamHref={queueHref} onRetry={line.status === "failed" ? () => void lineRead.refetch() : undefined} compactList={!wideLayout} />;

  // 最近做完: the latest three deliveries with what became of each; 看全部 opens everything it delivered.
  const weekAgo = nowAt - 7 * 86_400_000;
  const doneRows: DoneRow[] = [...current.results].sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt)).slice(0, 3).map(result => ({
    key: `${result.taskId}:${result.submittedAt}`, tag: doneTag(result), title: shownTaskTitle(result.taskTitle) || "任务标题没读到", at: result.submittedAt,
    href: taskHref(result.taskId), linkLabel: "看交付" }));
  const doneCard = <DoneCard rows={doneRows} weekCount={current.results.filter(result => Date.parse(result.submittedAt) >= weekAgo).length} onShowAll={showLibrary} />;

  // 花了多少: the team page's definitions (shared/spendPresentation.ts). No money: the agent-page drawing says 没接账单，暂不能折算, and the team
  // spend drawing counts usage without converting it (reports/spend-1215/notes.md), so no estimate from public unit prices is shown.
  const usageRow = selfId && usage.data ? usage.data.sessions.find(item => item.sessionId === selfId) ?? null : null;
  const nativeWindow = observation.progress?.usage && observation.progress.usage.modelContextWindow
    ? (observation.progress.usage.last.inputTokens ?? 0) / observation.progress.usage.modelContextWindow * 100 : null;
  const ringPercent = contextPercent(usageRow?.context) ?? (nativeWindow !== null && Number.isFinite(nativeWindow) ? nativeWindow : null);
  const ringTone = ringPercent === null ? (ownTone ?? "blue") : ringPercent >= 90 ? "blocked" as const : ringPercent >= 75 ? "waiting" as const : (ownTone ?? "blue");
  const priceModel = actualModel ?? configuredModel ?? null;
  const spendView: SpendView = session.kind !== "owned" || !selfId ? { status: "none", message: "外部接入的智能体没有同步用量，不按 0 算。" }
    : usage.isError && !usage.data ? { status: "failed", message: errorText(usage.error) }
      : !usage.data ? { status: "loading" }
        : (() => {
          const spend = agentSpend(usage.data, selfId);
          return { status: "ready", today: spend.today, team: spend.team, share: spend.share, rank: spend.rank, reread: spend.reread, week: spend.week.map(day => day.use),
            money: { usd: null, note: "没接账单，暂不能折算" },
            context: { percent: ringPercent, tone: ringTone,
              text: usageRow?.context.configured ? "到线会换新会话" : contextPercent(usageRow?.context) === null && nativeWindow !== null ? "按模型上限算" : "没设换新会话的线" } };
        })();
  const spendCard = <SpendCard view={spendView} tone={ownTone ?? "blue"} />;

  // 你能对它做什么: what the composer says about each way to reach it now, and closing (which lives in ···).
  const closeConsequence = session.kind === "owned" ? "会退出团队，不再接新活；手上还有没做完的活时关不了，要先交出或改派" : "外部接入的会话只在这里归档，原来的宿主不受影响";
  // Each row that can be done now is a way in: 写一句 puts the caret in the box (on a phone, on the 对话 tab), 停止… and 关闭… open their confirmations.
  const write = () => {
    if (!wideLayout) choosePhoneTab("talk");
    window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".session-composer-host textarea")?.focus());
  };
  const actionRows: ActionRow[] = [
    { key: "send", label: "发消息", state: reach ? (reach.send.ok ? "ok" : "off") : "off", text: reach?.send.text ?? "正在读能不能发…", act: reach?.send.ok ? { label: "写一句", run: write } : undefined },
    { key: "steer", label: "插话", state: reach ? (reach.steer.ok ? "ok" : "off") : "off", text: reach?.steer.text ?? "正在读能不能插话…", act: reach?.steer.ok ? { label: "插一句", run: write } : undefined },
    { key: "stop", label: "停止这一轮", state: reach ? (reach.stop.ok ? "ok" : "off") : "off", text: reach?.stop.text ?? "会中断当前命令；已做的改动不会撤回",
      act: reach?.stop.ok ? { label: "停止…", run: () => { if (!wideLayout) choosePhoneTab("talk"); setStopRequest(value => value + 1); } } : undefined },
    closedSeat ? { key: "close", label: "已关闭", state: "off", text: "它已经关闭：不再接新活，也不会处理新消息" }
      : { key: "close", label: session.kind === "owned" ? "关闭它" : "归档它", state: "danger", text: closeConsequence,
        act: { label: session.kind === "owned" ? "关闭…" : "归档…", run: () => setCloseOpen(true) } },
  ];

  // 运行环境与诊断: one line folded at the foot of the rail; opened, it holds the layers (what it runs on and may use, the queue, records).
  const providerName = session.runtime?.provider ? ({ codex: "Codex", claude: "Claude" } as Record<string, string>)[session.runtime.provider] ?? session.runtime.provider : null;
  const environmentLine = [providerName, priceModel ? modelLabel(String(priceModel), modelCatalog) : null].filter(Boolean).join(" · ") || "运行环境没读到";
  const diagnostics = <div id="session-information-panel" className="scroll-mt-3 border-t border-border pt-3" data-agent-diagnostics="">
    <CollapsibleRow open={informationOpen} onOpenChange={showInformation} triggerClassName="text-small"
      summary={<span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-semibold text-foreground">运行环境与诊断</span> · {environmentLine}</span>}>
      <DiagnosticsBody projectId={projectId} session={session} recoveryRead={recoveryRead.status !== "loading"} dutiesRead={!!duties.roles || duties.failed}
        environment={environmentCard} trial={trialCard}
        materials={ready => <UsableMaterials key={sessionKey} projectId={projectId} session={session} dutyOf={dutyOf} rolesHrefOf={rolesHrefOf}
          ready={ready} enabled={active && informationOpen} readFiles={readFiles} />}
        below={<>
          {nextExtras}
          <CollapsibleRow summary="记录、来源与原始标识">{records}</CollapsibleRow>
        </>} />
    </CollapsibleRow>
  </div>;
  const openDiagnostics = () => {
    showInformation(true);
    window.setTimeout(() => document.getElementById("session-information-panel")?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 120);
  };
  const menu: HeaderMenuAction[] = [
    { key: "reread", label: "重新读取", detail: snapshotRead.dataUpdatedAt ? `读于 ${clockTime(new Date(snapshotRead.dataUpdatedAt).toISOString())}` : undefined, onSelect: reread, disabled: snapshotRead.isFetching && !snapshotRead.isRefetching },
    { key: "diagnose", label: "运行环境与诊断", onSelect: openDiagnostics },
    { key: "close", label: session.kind === "owned" ? "关闭这个智能体…" : "归档与归类…", danger: true, onSelect: () => setCloseOpen(true) },
  ];

  const timelineView = active && <SessionTimeline pinned={asks.pinned} key={`${context.principal.actorId}:${projectId}:${session.key}`} context={context} snapshot={current} taskHref={taskHref} titleOf={titleOf}
    refresh={refresh + readAgain} reauthorizeVersion={accessReadAgain} onApplied={() => void snapshotRead.refetch()} progress={observation.progress}
    waitingTurnIds={waitingTurnIds} holdReason={headerFacts.holdReason ?? null} onReadFiles={setReadFiles} onRound={setRound} onReach={setReach} onReadingDown={setNowFolded} stopRequest={stopRequest}
    onGiven={setGiven} quote={quote} onQuote={setQuote} onQuoteClear={() => setQuote(null)}>
    {session.kind === "owned" && session.target.kind === "owned" && (native.questions.some(request => request.state === "pending" || request.state === "response_saved") || native.error) &&
      <NativeSessionPanel projectId={projectId} sessionId={session.target.sessionId} questions={native.questions} progress={observation.progress} progressError={observation.error} progressCurrentRead={nativeReadCurrent && !observation.error}
        readError={(snapshotRead.isError ? errorText(snapshotRead.error) : "") || native.error}
        replyBlockedReason={snapshotRead.isError || native.error ? null : rereading ? "正在重新读取当前状态，请稍候。" : context.blocked ? "当前还有结果未确认的操作；请先按原操作核对，再回答。" : null}
        onAnswer={answerNative} taskHref={taskHref} section="questions" />}
  </SessionTimeline>;
  // The rail (340px, as the drawing): the four cards, the group this seat serves when it serves one, then the diagnostics line. Below 1100px
  // the cards move into the page's tabs and the drawer keeps only the diagnostics.
  const railCards = <>
    {asks.waiting && <div data-rail-card="asks" className="scroll-mt-12"><SectionBoundary label="等你">{asks.waiting}</SectionBoundary></div>}
    <div data-rail-card="hands" className="scroll-mt-12"><SectionBoundary label="手上的活">{handsCard}</SectionBoundary></div>
    <div data-rail-card="done" className="scroll-mt-12"><SectionBoundary label="最近做完">{doneCard}</SectionBoundary></div>
    <div data-rail-card="spend" className="scroll-mt-12"><SectionBoundary label="花了多少">{spendCard}</SectionBoundary></div>
    <SectionBoundary label="你能对它做什么"><ActionsCard rows={actionRows} /></SectionBoundary>
  </>;
  const rail = <ContextPanelContent defaultWidth={340}>
    <div className="agent-rail session-panel flex min-w-0 flex-col gap-3">
      {wideLayout && railCards}
      {ownedSessionId && <SectionBoundary label="这个群"><GroupSessionRail context={context} sessionId={ownedSessionId} /></SectionBoundary>}
      <div data-rail-card="diagnostics" className="scroll-mt-12"><SectionBoundary label="运行环境与诊断">{diagnostics}</SectionBoundary></div>
    </div>
  </ContextPanelContent>;
  const handsCount = handRows.length + unorderedRows.length;
  const spendFigure = spendView.status === "ready" && spendView.today !== null && spendView.today !== undefined ? `${amountText(spendView.today)}` : spendView.status === "loading" ? "读取中" : "没有记录";
  // The info rail's strip while reading (ReaderStates 2): each card's icon and number; a press floats the rail out on that card.
  const spendShare = spendView.status === "ready" && spendView.share !== null && spendView.share !== undefined ? `${Math.max(1, Math.round(spendView.share))}%` : null;
  const railMarks: RailMark[] = [
    ...(asks.count > 0 ? [{ key: "asks", label: "等你", icon: <BellDot aria-hidden="true" />, count: String(asks.count), tone: "waiting" as const }] : []),
    { key: "hands", label: "手上的活", icon: <ListTodo aria-hidden="true" />, count: String(handsCount) },
    { key: "done", label: "最近做完", icon: <CircleCheck aria-hidden="true" />, count: String(current.results.length), tone: "done" },
    { key: "spend", label: "花了多少", icon: <Coins aria-hidden="true" />, count: spendShare, tone: "spend" },
    { key: "diagnostics", label: "运行环境与诊断", icon: <Info aria-hidden="true" />, count: null },
  ];
  const pickRail = (key: string) => {
    if (panel?.floating && floatAt.current === key) { panel.setFloating(false); floatAt.current = null; return; }
    floatAt.current = key;
    panel?.setFloating(true);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => document.querySelector(`[data-panel-floating] [data-rail-card="${key}"]`)
      ?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })));
  };
  const newReplies = reader.mode === "read" ? Math.max(0, given.replies - repliesAtRead) : 0;
  const pane = <>
    <ReaderPane quoting={quote !== null} projectId={projectId} state={reader} given={given.items} narrow={!wideLayout}
      onMode={readerMode} onActivate={key => setReader(state => ({ ...state, active: key }))} onClose={key => setReader(state => closeTab(state, key))}
      onOpen={item => setReader(state => openItem(state, item))}
      onQuote={next => { setQuote(next); setReader(state => withMode(state, wideLayout ? "split" : "chat")); }} />
    {/* Reading alone, the conversation is one press away (ReaderStates 7): 对它说… at the column's foot, with the replies it wrote since. */}
    {reader.mode === "read" && wideLayout && <Button variant="secondary" size="compact" onClick={() => readerMode("split")} data-reader-talk=""
      className="absolute bottom-5 right-16 z-20 shadow-(--shadow-popover) animate-in fade-in-0 slide-in-from-bottom-2 duration-(--duration-base) motion-reduce:animate-none">
      <MessageCircle aria-hidden="true" />对它说…{newReplies > 0 && <span className="ml-0.5 rounded-full bg-primary px-1.5 text-caption tabular-nums text-primary-foreground" data-reader-new={newReplies}>{newReplies}</span>}</Button>}
  </>;
  const strip = <RailStrip marks={railMarks} picked={panel?.floating ? floatAt.current : null} onPick={pickRail} />;
  const switcher = active ? <ReaderSwitch mode={reader.mode} onMode={readerMode} narrow={!wideLayout} /> : null;
  const chat = <div ref={pageRef} data-ui="" className={cn("session-workspace agent-page mx-auto flex min-h-0 w-full min-w-0 max-w-[1480px] flex-1 flex-col px-3 compact:px-8 compact:pb-2", !wideLayout && "overflow-y-auto",
    reading && wideLayout && "max-w-none compact:px-5")}>
    {source && <ReturnLink projectId={projectId} href={source.href} place={source.place} label={source.label} className="mb-1 w-fit" />}
    <AgentHeader name={name} look={look} line={headerLine} chip={headChip} menu={menu} onMenu={open => { menuOpen.current = open; if (open) pageTaken.current = true; }} switcher={switcher} />
    <div className="flex min-w-0 shrink-0 flex-col gap-2.5 pt-3">
      <AgentStateLine chip={headChip} />
      {/* Which group it serves and what waits on the group's owner (canvas board GroupAgent); nothing for a session that serves none. */}
      {ownedSessionId && <SectionBoundary label="这个群"><GroupSessionBanner context={context} sessionId={ownedSessionId} /></SectionBoundary>}
      {snapshotRead.isError && <Notice tone="error">{errorText(snapshotRead.error)}。下面是上次读到的，现在可能已经变了；请重新读取。</Notice>}
      {changesError && <Notice tone="error">{changesError}。下面是上次读到的，现在可能已经变了。</Notice>}
      {failedRun && <Notice tone="waiting">最近一次运行{failedRun.state === "failed" ? "失败了" : failedRun.state === "interrupted" ? "被中断了" : "结果没读到"}；{recentRunHref ? <>先<a className="text-primary hover:underline" href={recentRunHref}>看看这次运行</a>和手上的任务，再决定下一步。</> : "这次运行没有关联到任务，请重新读取后在任务里看运行记录。"}</Notice>}
      {(session.runtimeState === "unknown" || session.runtimeState === "closed" || recoveryRead.status === "failed") && session.kind === "owned" &&
        <Notice tone="waiting" action={<Button size="compact" variant="ghost" onClick={openDiagnostics}>看运行环境与诊断</Button>}>{session.runtimeState === "closed" ? "这个智能体已经关闭。" : "现在没读清它在不在运行。"}</Notice>}
      <SectionBoundary label="现在在做"><NowCard view={nowView} collapsed={nowFolded || (reading && chatNarrow && !narrowNowOpen)} onExpand={() => { setNowFolded(false); setNarrowNowOpen(true); }} /></SectionBoundary>
      {/* On a phone, reading down the conversation folds the two tiles with the 现在 card, so the conversation gets the room (item 1); their
          facts stay under the 手上 and 花费 tabs. The rows ease shut; reduced motion just hides them. */}
      {!wideLayout && <div aria-hidden={nowFolded || undefined} inert={nowFolded || undefined} data-phone-tiles-fold={nowFolded ? "folded" : "open"}
        className={cn("-mt-2.5 grid transition-[grid-template-rows,opacity] duration-(--duration-base) ease-out motion-reduce:transition-none", nowFolded ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}>
        <div className="min-h-0 overflow-hidden pt-2.5"><PhoneTiles hands={{ count: handsCount, caption: unorderedRows.length ? `${unorderedRows.length} 项没排进队` : now.task ? "1 项在做" : "没有在做的" }}
        spend={{ figure: spendFigure, caption: spendView.status === "ready" && spendView.share !== null && spendView.share !== undefined ? `占团队 ${Math.max(1, Math.round(spendView.share))}%` : "" }}
        onHands={() => choosePhoneTab("hands")} onSpend={() => choosePhoneTab("spend")} /></div></div>}
    </div>
    {wideLayout ? timelineView : <Tabs value={phoneTab} onValueChange={value => choosePhoneTab(value as PhoneTab)} className="agent-phone-tabs mt-3 flex flex-none flex-col gap-3">
      <TabsList aria-label="这个智能体的内容" className={cn(segmentedTrack("panel", true), "sticky top-0 z-10 w-full shadow-[0_-12px_0_var(--color-background)]")}>
        <TabsTrigger value="talk">对话</TabsTrigger><TabsTrigger value="hands">手上{handsCount > 0 && <span className="ml-1 text-muted-foreground">{handsCount}</span>}</TabsTrigger><TabsTrigger value="done">做完{current.results.length > 0 && <span className="ml-1 text-muted-foreground">{current.results.length}</span>}</TabsTrigger><TabsTrigger value="spend">花费</TabsTrigger>
      </TabsList>
      {/* The conversation stays mounted under the other tabs, so its draft and its place are kept. The page scrolls as one (the 390 drawing);
          the conversation takes the rest of the first screen (set where it is measured, above). */}
      <TabsContent value="talk" forceMount tabIndex={-1} data-talk-panel="" className="flex h-[calc(100dvh-8rem)] min-h-[440px] flex-none flex-col data-[state=inactive]:hidden">{timelineView}</TabsContent>
      <TabsContent value="hands" tabIndex={-1}>{handsCard}</TabsContent>
      <TabsContent value="done" tabIndex={-1}>{doneCard}</TabsContent>
      <TabsContent value="spend" tabIndex={-1} className="flex flex-col gap-3">{spendCard}<ActionsCard rows={actionRows} /></TabsContent>
    </Tabs>}
    {rail}
    {/* 关闭这个智能体: what it does first, then the existing close panel (it refuses while work is in hand and says why). */}
    <Dialog open={closeOpen && active} onOpenChange={setCloseOpen}>
      <DialogContent aria-describedby="agent-close-description" className="w-[min(520px,calc(100vw-32px))]">
        <DialogTitle>{session.kind === "owned" ? `关闭「${name}」？` : `归档「${name}」？`}</DialogTitle>
        <DialogDescription id="agent-close-description">{closeConsequence}。</DialogDescription>
        <SectionBoundary label="结束会话"><SessionClosePanel context={context} snapshot={current} currentRead={active && readCurrent} onReadAgain={() => void snapshotRead.refetch()} /></SectionBoundary>
      </DialogContent>
    </Dialog>
    {/* Everything it delivered (the address's tab=results opens it, as before). */}
    <Dialog open={tab === "results"} onOpenChange={value => { if (!value) showPanelTab("activity"); }}>
      <DialogContent aria-describedby="agent-library-description" className="max-h-[85dvh] w-[min(640px,calc(100vw-32px))] overflow-y-auto">
        <DialogTitle>{name} 做完的全部</DialogTitle>
        <DialogDescription id="agent-library-description">每一件交付和后来有没有用上。</DialogDescription>
        <SectionBoundary label="成果与使用">{resultsSection}</SectionBoundary>
      </DialogContent>
    </Dialog>
  </div>;
  return <ReaderContext.Provider value={door}>
    <ReaderFrame state={active ? reader : closedReader} narrow={!wideLayout} phone={!compactUp} chat={chat} pane={pane} strip={strip}
      savedWidth={readerSaved} onWidth={width => { setReaderSaved(width); saveWidth(width); }} onMode={readerMode} onChatNarrow={setChatNarrow} />
  </ReaderContext.Provider>;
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
