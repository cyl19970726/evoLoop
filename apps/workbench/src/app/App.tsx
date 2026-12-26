import { useProjectMembers } from "../shared/projectConfiguration";
import { Component, Suspense, useEffect, useMemo, useRef, useState, useLayoutEffect, type ReactNode } from "react";
import type { Operation } from "@evoloop/contracts";
import { ApiError, api, errorText, type Session } from "../shared/api";
import { describeFailure } from "../shared/errorPresentation";
import { authMode, onUnauthorized, scopedPrincipal, signIn, signOut } from "../shared/identity";
import { hubOfflineNotice } from "../shared/hubPresentation";
import type { MutationContext, RecoverableCommand } from "../shared/command/context";
import { clearCommandDrafts } from "../shared/command/drafts";
import { askConfirm, cancelConfirms, confirmHostFailed, currentConfirm, onConfirmRetry, onConfirmUnavailable } from "../shared/confirm";
import { addReceipt, hasProjectReceipt, readReceipts, removeReceipt, visibleReceipts as forPrincipal, writeReceipts, type OperationReceipt } from "./recovery";
import type { CheckedOrigin, OperationItem } from "../features/settings/operationsPresentation";
import { checkedNoticeText } from "./operationNotice";
import { providerHoldReadFailure } from "./providerHoldNotice";
import { useProviderHolds } from "../shared/providerHolds";
import { usePresentSections } from "../shared/emptySections";
import { useKnowledgeConfigured } from "../features/knowledge/knowledgeNav";
import { clearRecoveryIntents, forgetRecoveryIntent, isSpecialOperation, rememberRecoveryIntent, verifyRecoveryOperation } from "./recoveryIntent";

import { readRoute, href, type Route } from "../shared/ui/shared";
import { clearKnowledgeReturnsOnLogin, rememberKnowledgeSource } from "../shared/ui/returnRoute";
import { appHistory, appPath, currentPath, navigate, onNavigate } from "../shared/navigation";
import { leaveProject, projectChanged, useProjectQuery } from "../shared/query";
import { drainNotice } from "./drainPresentation";
import { queryClient } from "./queryClient";
import { sectionLabels } from "./shell/spaces";
import { PageBoundary } from "./PageBoundary";
import { lazyChunk } from "./chunkLoad";
import { PageActive } from "../shared/ui/pageActive";
import { AuthGate } from "./entry/AuthGate";
import { shortAddress } from "../features/jump/jumpAddress";

// Each page is its own chunk: the first load carries login, the shell and shared code only.
// lazy() accepts any component; the props stay typed through M[K].
// A chunk that cannot be fetched (an old tab after a release) is tried again after a retry: see chunkLoad.tsx.
const named = lazyChunk;
const ReferencePanel = named(() => import("../features/references/ReferencePanel"), "ReferencePanel");
const CollaborationPanel = named(() => import("../features/collaboration/CollaborationGate"), "CollaborationRoute");
const KnowledgePanel = named(() => import("../features/knowledge/KnowledgePanel"), "KnowledgePanel");
const EvaluationPage = named(() => import("../features/evaluation/EvaluationPage"), "EvaluationPage");
const TeamWorkspace = named(() => import("../features/team/TeamWorkspace"), "TeamWorkspace");
const SchedulingPanel = named(() => import("../features/scheduling/SchedulingPanel"), "SchedulingPanel");
const JourneyPage = named(() => import("../features/workflow/JourneyPage"), "JourneyPage");
const TaskWorkspace = named(() => import("../features/workflow/TaskWorkspace"), "TaskWorkspace");
const DocumentPage = named(() => import("../features/documents/DocumentPage"), "DocumentPage");
const DocumentIndex = named(() => import("../features/documents/DocumentIndex"), "DocumentIndex");
const CreateTaskPage = named(() => import("../features/workflow/CreateTaskPage"), "CreateTaskPage");
const ProjectSummary = named(() => import("../features/overview/ProjectSummary"), "ProjectSummary");
const ProjectSettings = named(() => import("../features/settings/ProjectSettings"), "ProjectSettings");
const OperationsPage = named(() => import("../features/settings/OperationsPage"), "OperationsPage");
const RepositoryPage = named(() => import("../features/settings/RepositoryPage"), "RepositoryPage");
const SessionWorkspace = named(() => import("../features/sessions/SessionWorkspace"), "SessionWorkspace");
const FlowPage = named(() => import("../features/sessions/flow/FlowPage"), "FlowPage");
const FlowGlance = named(() => import("../features/sessions/flow/FlowGlance"), "FlowGlance");
const ArrangementPage = named(() => import("../features/sessions/ArrangementPage"), "ArrangementPage");
const TeamPage = named(() => import("../features/team/TeamPage"), "TeamPage");
const ArrangementOperations = named(() => import("../features/team/ArrangementOperations"), "ArrangementOperations");
// The execution queue (features/workflow) shown in an agent's right column; passed in so the two features do not import each other.
const ResidentQueuePanel = named(() => import("../features/workflow"), "ResidentQueuePanel");
const ConnectorPage = named(() => import("../features/connectors/ConnectorPage"), "ConnectorPage");
const GroupRosterPage = named(() => import("../features/groups/GroupRosterPage"), "GroupRosterPage");
const ResolveAddress = named(() => import("../features/jump/ResolveAddress"), "ResolveAddress");
const GoPage = named(() => import("../features/jump/ResolveAddress"), "GoPage");
const NotFoundPage = named(() => import("./NotFoundPage"), "NotFoundPage");
// The confirmation dialog (leaving a project or signing out with drafts) loads after login, with the design system.
const loadConfirmHost = () => named(() => import("../shared/ui/ConfirmHost"), "ConfirmHost");
/** If the dialog's code cannot load, the questions waiting for it are cancelled (shared/confirm.ts) instead of hanging. */
class ConfirmHostBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error("确认框没能加载", error); confirmHostFailed(); }
  render() { return this.state.failed ? null : this.props.children; }
}
/**
 * The dialog and its fallback. When the code failed to load, the next question asks for another try (onConfirmRetry): a new lazy component and a
 * fresh boundary, so leaving a project or signing out with a draft is not locked until the page is refreshed.
 */
function ConfirmHostSlot() {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => onConfirmRetry(() => setAttempt(count => count + 1)), []);
  const Host = useMemo(() => loadConfirmHost(), [attempt]);
  return <ConfirmHostBoundary key={attempt}><Suspense fallback={null}><Host /></Suspense></ConfirmHostBoundary>;
}
const historyIndex = (location: { state: unknown }) => (location.state as { __TSR_index?: unknown } | null)?.__TSR_index;
// The frame loads after login; the login gate starts fetching it while the token is typed.
const loadShell = () => import("./shell/AppShell");
const AppShell = named(loadShell, "AppShell");
const ProjectEntryShell = named(loadShell, "ProjectEntryShell");
type ShellNoticeItem = import("./shell/AppShell").ShellNoticeItem;
const prefetchShell = () => { void loadShell(); };
// Shown only after login, so they load with the shell instead of the login page.
const ProjectChooser = named(() => import("./entry/ProjectChooser"), "ProjectChooser");
const OperationCheck = named(() => import("./entry/OperationCheck"), "OperationCheck");

/** Session caches live in the Session page module; if it was never loaded there is nothing to clear. */
function clearSessionSnapshots() {
  void import("../features/sessions/SessionWorkspace").then(module => module.clearSessionSnapshots(), () => undefined);
}

function useRoute(): Route {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const projectOf = (path: string) => path.split("?")[0]!.split("/")[2] ?? null;
    const rememberList = () => {
      const current = readRoute();
      if (current.projectId && ["work", "inbox"].includes(current.section)) {
        try { sessionStorage.setItem(`evoloop:list:${current.projectId}`, currentPath()); } catch { /* memory-only navigation remains available */ }
      }
    };
    rememberList();
    let previousPath = currentPath();
    // Leaving the project with unsaved drafts asks first; Back and Forward are asked too. The navigation is stopped at
    // once (Back and Forward put the address back straight away), then the dialog asks; leaving goes to where the
    // reader was going without asking again. While a question is open every other navigation is stopped, not queued,
    // so the address and the page never part.
    const unblock = appHistory().block({
      blockerFn: ({ currentLocation, nextLocation, action }) => {
        if (currentConfirm()) return true;
        if (projectOf(nextLocation.pathname) === projectOf(currentLocation.pathname) || !document.querySelector('[data-dirty="true"]')) return false;
        const from = historyIndex(currentLocation), to = historyIndex(nextLocation);
        const steps = typeof from === "number" && typeof to === "number" ? to - from : action === "FORWARD" ? 1 : -1;
        void askConfirm({ title: "离开当前项目？", description: "还有未提交的草稿。离开当前项目会清除页面草稿。", confirmLabel: "离开并清除草稿", cancelLabel: "留在当前项目", danger: true })
          .then(leave => {
            if (!leave) return;
            if (action === "PUSH") appHistory().push(nextLocation.href, undefined, { ignoreBlocker: true });
            else if (action === "REPLACE") appHistory().replace(nextLocation.href, undefined, { ignoreBlocker: true });
            else appHistory().go(steps, { ignoreBlocker: true });
          });
        return true;
      },
      enableBeforeUnload: false,
    });
    const stop = onNavigate(() => {
      const nextPath = currentPath();
      if (nextPath === previousPath) return;
      const next = readRoute();
      if (next.projectId !== projectOf(previousPath)) clearCommandDrafts();
      const oldParts = previousPath.split("?")[0]!.split("/");
      if (next.section === "document" && next.projectId && oldParts[2] === next.projectId && !(oldParts[3] === "documents" && oldParts[4])) {
        try { sessionStorage.setItem(`evoloop:document-return:${next.projectId}`, previousPath); } catch { /* optional navigation state */ }
      }
      if (next.section === "knowledge" && next.projectId && oldParts[2] === next.projectId && oldParts[3] !== "knowledge") {
        rememberKnowledgeSource(next.projectId, previousPath, nextPath);
      }
      window.dispatchEvent(new Event("evoloop:will-navigate"));
      previousPath = nextPath;
      rememberList(); setRoute(next);
    });
    return () => { stop(); unblock(); };
  }, []);
  return route;
}

export function App() {
  const route = useRoute();
  const [token, setToken] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [authNotice, setAuthNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [receipts, setReceipts] = useState<OperationReceipt[]>(readReceipts);
  const receiptsRef = useRef(receipts);
  const attemptInFlight = useRef(false);
  const [receiptStorageAvailable, setReceiptStorageAvailable] = useState(true);
  const [operationNotice, setOperationNotice] = useState("");
  // The service's original refusal behind the notice, for 诊断信息 (the notice itself says it in Chinese).
  const [operationDetail, setOperationDetail] = useState<string | null>(null);
  // Where the notice after a confirmed check leads back to (“打开原对象”): the receipt and its card are gone by then.
  const [operationLink, setOperationLink] = useState<{ href: string; label: string } | null>(null);
  const projectId = route.projectId && session?.principal.projectIds.includes(route.projectId) ? route.projectId : null;
  const client = useMemo(() => api(token), [token]);
  const visibleReceipts = session ? forPrincipal(receipts, session.principal.actorId, session.principal.projectIds) : [];
  function replaceReceipts(next: OperationReceipt[]) {
    receiptsRef.current = next;
    setReceipts(next);
    setReceiptStorageAvailable(writeReceipts(next));
  }
  async function beginAttempt(command: RecoverableCommand): Promise<boolean> {
    if (!session || attemptInFlight.current || hasProjectReceipt(forPrincipal(receiptsRef.current, session.principal.actorId, [command.projectId]), command.projectId)) return false;
    attemptInFlight.current = true;
    try {
      const commandHash = await rememberRecoveryIntent(session.principal.actorId, command);
      const next = addReceipt(receiptsRef.current, {
        actorId: session.principal.actorId,
        projectId: command.projectId,
        taskId: command.discussionId ?? command.taskId ?? command.goalId ?? command.stageId ?? command.documentId ?? command.projectId,
        operationId: command.operationId,
        commandType: command.type,
        createdAt: new Date().toISOString(),
        ...(commandHash ? { commandHash } : {}),
      });
      if (!writeReceipts(next)) { forgetRecoveryIntent(command.operationId); setReceiptStorageAvailable(false); return false; }
      receiptsRef.current = next;
      setReceipts(next);
      setReceiptStorageAvailable(true);
      return true;
    } catch { forgetRecoveryIntent(command.operationId); return false; }
    finally { attemptInFlight.current = false; }
  }
  function finishKnown(operationId: string) {
    forgetRecoveryIntent(operationId);
    replaceReceipts(removeReceipt(receiptsRef.current, operationId));
  }
  async function confirmReadBack(operation: Operation): Promise<boolean> {
    const receipt = receiptsRef.current.find(item => item.operationId === operation.id);
    if (!receipt) return true; // Checked and released elsewhere already.
    const verdict = await verifyRecoveryOperation(receipt, operation);
    if (verdict !== "match" && verdict !== "scoped-match") return false;
    finishKnown(operation.id);
    return true;
  }
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!receiptsRef.current.length && !document.querySelector('[data-dirty="true"]')) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  // Behind the Hub the project read also says whether the project's machine is connected; it is read again often enough to show a machine coming back.
  const projectRead = useProjectQuery(projectId ?? "", ["project"], () => client.project(projectId!), {
    enabled: !!session, retry: false, refetchInterval: authMode() === "hub" ? 10_000 : false,
  });
  const projectStatus = projectRead.error instanceof ApiError ? projectRead.error.status : null;
  // Keep the workspace and its drafts during a temporary refresh failure. A missing or forbidden project cannot stay open.
  const projectEntry = projectStatus === 404 ? "missing" : projectStatus === 403 ? "forbidden"
    : projectRead.data ? "ready" : projectRead.isError ? "unavailable" : "reading";
  const projectReady = projectEntry === "ready";
  const members = useProjectMembers(projectId ?? "", { enabled: projectReady }).data;
  // Drain mode: the instance is being emptied for a release; read often while it is.
  const drainRead = useProjectQuery(projectId ?? "", ["instance", "drain"], signal => client.instanceDrain(signal, projectId ?? undefined), { enabled: projectReady, refetchInterval: 15_000, retry: false });
  const drain = drainNotice(drainRead.data, iso => new Date(iso).toLocaleString("zh-CN"));
  const projectTitle = projectRead.data?.title ?? "";
  const holdsRead = useProviderHolds(projectId ?? "", projectReady);
  const presentShared = usePresentSections(projectId ?? "", token, projectReady);
  const knowledgeConfigured = useKnowledgeConfigured(projectId ?? "", projectReady);
  const presentSections = useMemo(() => knowledgeConfigured ? new Set([...presentShared, "knowledge" as const]) : presentShared, [presentShared, knowledgeConfigured]);
  // 待我处理 counts 验收安排, 依据变化 and 等我使用的交付 under the page's own keys; an unknown part is never counted as 0.
  const projectError = projectRead.error ? errorText(projectRead.error) : "";
  const shownProject = useRef<string | null>(null);
  useEffect(() => {
    const previous = shownProject.current;
    shownProject.current = projectId;
    if (previous && previous !== projectId) void leaveProject(queryClient, previous);
  }, [projectId]);
  /** Logout or a lost login: nothing read or drafted under this identity stays in the page. Receipts stay for the same identity. */
  function endSession() {
    cancelConfirms(); clearCommandDrafts(); clearRecoveryIntents(); clearSessionSnapshots(); queryClient.clear(); signOut(); setToken(""); setSession(null);
  }
  // A question that could not be shown was answered "cancel": say so, so leaving or signing out is not silently ignored.
  useEffect(() => onConfirmUnavailable(() => {
    setOperationNotice("确认框没能加载，这次离开或退出已取消，草稿还在。请刷新页面后再试。"); setOperationDetail(null); setOperationLink(null);
  }), []);
  const ended = useRef(endSession);
  ended.current = endSession;
  useEffect(() => onUnauthorized(() => {
    if (!sessionRef.current) return;
    setAuthNotice("登录已失效，页面内容已清除。请重新登录；未确认的操作回执仍保留，用原身份登录后可核对。");
    ended.current();
  }), []);
  // A 403 on the project itself means the grant is gone: reread the identity, and leave the project if it is no longer granted.
  useEffect(() => {
    if (!(projectRead.error instanceof ApiError) || projectRead.error.status !== 403 || !route.projectId) return;
    let active = true;
    void api(token).session().then(next => {
      if (!active) return;
      setSession(next);
      if (!next.principal.projectIds.includes(route.projectId!)) {
        void leaveProject(queryClient, route.projectId!);
        setOperationNotice("你已无权访问该项目，已回到项目列表。"); setOperationDetail(null); setOperationLink(null);
        navigate("/", { replace: true });
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [projectRead.error, route.projectId, token]);
  /** A write applied: pages reread (refresh) and the project's queries go stale. */
  const changed = () => { setRefresh(v => v + 1); if (projectId) void projectChanged(queryClient, projectId); };
  if (!session) return <AuthGate hasReceipts={receipts.length > 0} notice={authNotice} prefetch={prefetchShell} onSuccess={(value, next) => {
    clearKnowledgeReturnsOnLogin(next.principal.projectIds);
    queryClient.clear();
    signIn(value); setAuthNotice("");
    setToken(value); setSession(next);
  }} />;
  const principal = scopedPrincipal(session.principal, projectId);
  const context: MutationContext = { token, projectId: projectId ?? "", principal, blocked: visibleReceipts.some(r => r.projectId === projectId), onAttempt: beginAttempt, onKnown: finishKnown, onReadBack: confirmReadBack, onChanged: changed };
  async function logout() {
    if (document.querySelector('[data-dirty="true"]') && !await askConfirm({ title: "退出并清除草稿？", description: "还有未提交的草稿。退出会清除本页草稿。",
      confirmLabel: "退出并清除草稿", cancelLabel: "先不退出", danger: true })) return;
    if (visibleReceipts.length && !await askConfirm({ title: `仍有 ${visibleReceipts.length} 个结果未确认的操作，确定退出？`,
      description: "回执会留在当前浏览器会话；退出后请用同一身份登录核对。", confirmLabel: "仍要退出", cancelLabel: "先不退出" })) return;
    // Behind the Hub the login is the Hub's cookie: leaving ends it there too, not only in this page.
    if (authMode() === "hub") await api(token).hubLogout();
    endSession();
  }
  /** A check confirmed the operation. `origin` is the original object as 结果未知的操作 found it (none on the project list). */
  function confirmReceipt(receipt: OperationReceipt, result: Operation["result"], origin?: CheckedOrigin) {
    forgetRecoveryIntent(receipt.operationId);
    const scope = isSpecialOperation(receipt.commandType) ? "已核到服务端同身份、同项目、同类型及同 ID 的操作结果；浏览器未核对原提交正文摘要。" : "";
    const refusal = result.status === "applied" ? null : describeFailure(result.message, result.code, 409);
    setOperationNotice(checkedNoticeText({ refusal: refusal?.text ?? null, scope }, origin));
    setOperationDetail(refusal?.detail ?? null);
    setOperationLink(origin?.link ?? null);
    replaceReceipts(removeReceipt(receiptsRef.current, receipt.operationId)); changed();
  }
  const confirmHost = <ConfirmHostSlot />;
  if (!projectId) return <>{confirmHost}<Suspense fallback={<p role="status" className="p-8 text-small">正在打开项目列表…</p>}><ProjectChooser context={context} token={token} principal={principal} receipts={visibleReceipts} operationNotice={operationNotice} operationDetail={operationDetail} onConfirmed={confirmReceipt} onRefreshSession={async () => setSession(await api(token).session())} logout={logout} /></Suspense></>;
  if (projectEntry !== "ready") return <Suspense fallback={<p className={opening} role="status">正在打开工作台…</p>}>
    <ProjectEntryShell state={projectEntry} retrying={projectRead.isFetching} onRetry={() => { void projectRead.refetch(); }} />
  </Suspense>;
  const projectReceipts = visibleReceipts.filter(r => r.projectId === projectId);
  // 结果未知的操作 gets each receipt with its check card. OperationCheck loads on demand; its own boundary keeps a first
  // receipt from suspending the page around it.
  // The page lists the operation ID with the receipt's other identifiers, and hands over the object it found.
  const operationItems: OperationItem[] = projectReceipts.map(receipt => ({ receipt,
    check: origin => <Suspense fallback={null}><OperationCheck receipt={receipt} token={token} identifiers={false} onConfirmed={result => confirmReceipt(receipt, result, origin)} /></Suspense> }));
  // On the agent page a message whose outcome is unknown is a bubble in the conversation with its own 再确认 (the box stays usable, new words wait behind it): the page-top banner would say the opposite.
  const bannerReceipts = route.section === "sessions" ? projectReceipts.filter(receipt => !receipt.commandType.startsWith("session.message.") && !receipt.commandType.startsWith("session.input.")) : projectReceipts;
  const notices: ShellNoticeItem[] = [
    ...route.section !== "operations" && bannerReceipts.length > 0 ? [{ key: "receipts", tone: "error" as const, text: `${bannerReceipts.length} 项操作还没确认结果，新的提交先等一等。`, link: { href: href(projectId, "operations"), label: "去核对" } }] : [],
    ...!receiptStorageAvailable ? [{ key: "storage", tone: "error" as const, text: "浏览器未能暂存操作回执。请保留原操作 ID，并在“结果未知的操作”中查询。" }] : [],
    ...operationNotice ? [{ key: "operation", tone: "info" as const, text: operationNotice, detail: operationDetail, ...operationLink ? { link: operationLink } : {},
      button: { label: "关闭", onClick: () => { setOperationNotice(""); setOperationDetail(null); setOperationLink(null); }, quiet: true } }] : [],
    ...projectId && holdsRead.isError ? [providerHoldReadFailure(holdsRead.error, href(projectId, "sessions"))] : [],
    ...hubOfflineNotice((projectRead.data as { machine?: { name: string; online: boolean; state: string } | null } | undefined)?.machine) ? [hubOfflineNotice((projectRead.data as { machine?: { name: string; online: boolean; state: string } | null }).machine)!] : [],
    ...projectError ? [{ key: "project", tone: "error" as const, text: `项目暂不可读取：${projectError}`, button: { label: "重试读取项目", onClick: context.onChanged } }] : [],
    ...drain ? [{ key: drain.key, tone: drain.tone, text: drain.text, ...(drain.detail ? { detail: drain.detail } : {}) }] : [],
  ];
  return <>{confirmHost}<Suspense fallback={<p className={opening} role="status">正在打开工作台…</p>}><AppShell members={members} route={route} projectId={projectId} projectTitle={projectTitle} principal={principal}
    receiptCount={projectReceipts.length} token={token} logout={logout} notices={notices} providerHolds={holdsRead.data} presentSections={presentSections}>
    <WorkspacePages key={`${principal.actorId}:${projectId}`} route={route} context={context} refresh={refresh} operations={operationItems} />
  </AppShell></Suspense></>;
}

/** What the center shows while a page's code loads. Plain classes: this module is in the first load, without @evoloop/ui. */
const opening = "px-4 py-5 text-small text-muted-foreground compact:px-8 compact:py-7";

function WorkspacePages({ route, context, refresh, operations }: { route: Route; context: MutationContext; refresh: number; operations: OperationItem[] }) {
  // Visited pages stay mounted for this authenticated project. No form text or token is persisted.
  const cache = useRef(new Map<string, Route>());
  const positions = useRef(new Map<string, number>());
  const key = `${route.section}:${route.id ?? ""}:${route.revision ?? ""}:${route.action ?? ""}:${route.session ?? ""}`;
  const positionKey = `evoloop:scroll:${context.principal.actorId}:${context.projectId}:${key}`;
  cache.current.set(key, route);
  const changedKey = useRef(""), changedAt = useRef(0), focusedAt = useRef(0);
  useEffect(() => {
    const seen = (event: FocusEvent) => { if ((event.target as HTMLElement | null)?.id !== "workspace-main") focusedAt.current = event.timeStamp; };
    document.addEventListener("focusin", seen);
    return () => document.removeEventListener("focusin", seen);
  }, []);
  useLayoutEffect(() => {
    let position = positions.current.get(key);
    if (position === undefined) {
      try { position = Number(sessionStorage.getItem(positionKey)) || 0; } catch { position = 0; }
    }
    let cancelled = false, frame = 0, handle = 0;
    let restoredY: number | undefined;
    const stop = () => { cancelled = true; cancelAnimationFrame(handle); };
    const restore = () => {
      if (cancelled) return;
      // The task detail may reveal an opinion link while loading. Leave that link in view.
      // Other pages can shift upward during loading and still need the saved position.
      if (route.section === "task" && restoredY !== undefined && window.scrollY < restoredY - 2 &&
        window.scrollY + window.innerHeight < document.documentElement.scrollHeight - 2) return;
      window.scrollTo(0, position);
      restoredY = window.scrollY;
      if (Math.abs(restoredY - position) > 2 && ++frame < 120) handle = requestAnimationFrame(restore);
    };
    // The landmark takes focus once, a frame after the page changes. If the person (or code) puts focus on something else after the page
    // changed and before that frame, the choice stays (Task 06868d2a: the frame after sign-in took focus from a link just focused). A focus
    // made before the change, such as the rail link that was clicked to get here, does not count: the landmark still takes it.
    if (changedKey.current !== key) { changedKey.current = key; changedAt.current = performance.now(); }
    handle = requestAnimationFrame(() => {
      const now = document.activeElement;
      // A section link may have already landed in the new page before the workspace frame runs.
      if (now?.closest("[data-page-key]")?.getAttribute("data-page-key") === key) return;
      restore();
      if (focusedAt.current > changedAt.current && now && now !== document.body && now.isConnected) return;
      // The landmark stays focusable while page titles may still be loading.
      document.getElementById("workspace-main")?.focus({ preventScroll: true });
    });
    window.addEventListener("wheel", stop, { once: true });
    window.addEventListener("touchstart", stop, { once: true });
    return () => { stop(); window.removeEventListener("wheel", stop); window.removeEventListener("touchstart", stop); };
  }, [key, positionKey, route.section]);
  useEffect(() => {
    const remember = () => {
      positions.current.set(key, window.scrollY);
      try { sessionStorage.setItem(positionKey, String(window.scrollY)); } catch { /* optional position persistence */ }
    };
    let leaving = false;
    const beforeLink = (event: MouseEvent) => {
      const target = event.target;
      const link = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
      const path = link ? appPath(link.getAttribute("href") ?? "") : null;
      if (path && path !== currentPath()) { remember(); leaving = true; }
    };
    const onScroll = () => { if (!leaving) remember(); };
    document.addEventListener("click", beforeLink, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", remember);
    return () => { document.removeEventListener("click", beforeLink, true); window.removeEventListener("scroll", onScroll); window.removeEventListener("pagehide", remember); };
  }, [key, positionKey]);
  const { projectId, token } = context;
  // 统筹安排 (团队 › 统筹安排) is `/arrangement`; `/sessions` with no agent selected shows the same content.
  const arrangementPage = () => <ArrangementPage context={context} refresh={refresh} flow={({ leaderSessionId, active: shown }) => <FlowPage token={token} projectId={projectId} leaderSessionId={leaderSessionId} active={shown} />} operations={<ArrangementOperations context={context} refresh={refresh} />} />;
  function page(r: Route, active: boolean) {
    // An id written short in the address (Task 5eb93990) is looked up before any page reads it; a page in the background looks nothing up.
    const short = shortAddress(r, active ? currentPath() : "");
    if (short) return <ResolveAddress token={token} projectId={projectId} short={short} active={active} />;
    if (r.section === "go" && r.id) return <GoPage token={token} projectId={projectId} text={r.id} active={active} />;
    if (r.section === "not-found") return <NotFoundPage projectId={projectId} path={currentPath()} />;
    if (r.section === "documents") return <DocumentIndex context={context} />;
    if (r.section === "work") return <TaskWorkspace context={context} refresh={refresh} active={active} />;
    // `/inbox` is rewritten to 今天 before any page reads it (shared/routes.ts); nothing is drawn for the moment in between.
    if (r.section === "inbox") return null;
    if (r.section === "create-task") return <CreateTaskPage context={context} active={active} />;
    if (r.section === "journey") return <JourneyPage context={context} active={active} propose={r.action === "propose"} />;
    if (r.section === "task" && r.id) return <TaskWorkspace context={context} refresh={refresh} active={active} taskId={r.id} selectedRevision={r.revision} />;
    if (r.section === "document" && r.id) return <DocumentPage context={context} projectId={projectId} id={r.id} selectedRevision={r.revision} />;
    if (r.section === "knowledge") return <KnowledgePanel context={context} refresh={refresh} />;
    if (r.section === "evaluations") {
      const query = new URLSearchParams(currentPath().split("?")[1] ?? "");
      return <EvaluationPage context={context} evaluationId={r.id} selectedRevision={r.revision} refresh={refresh}
        taskId={query.get("taskId") ?? undefined} knowledgePageId={query.get("knowledgePageId") ?? undefined} />;
    }
    if (r.section === "operations") return <OperationsPage projectId={projectId} items={operations} />;
    if (r.section === "repository") return <RepositoryPage projectId={projectId} reference={<ReferencePanel context={context} />} />;
    if (r.section === "sessions") return r.session
      ? <SessionWorkspace context={context} refresh={refresh} sessionKey={r.session} active={active} queue={queue => <ResidentQueuePanel context={context} titled={false} {...queue} />} />
      : arrangementPage();
    if (r.section === "arrangement") return arrangementPage();
    if (r.section === "team") return <TeamPage context={context} refresh={refresh} active={active} />;
    if (r.section === "groups") return <GroupRosterPage context={context} />;
    if (r.section === "schedules") return <SchedulingPanel context={context} refresh={refresh} />;
    if (r.section === "overview") return <ProjectSummary context={context} receipts={operations.map(item => item.receipt)} refresh={refresh} active={active}
      flowGlance={<Suspense fallback={null}><FlowGlance token={token} projectId={projectId} active={active} /></Suspense>} />;
    if (r.section === "settings") return <ProjectSettings context={context} refresh={refresh} reference={<ReferencePanel context={context} />} />;
    if (r.section === "connectors") return <ConnectorPage context={context} />;
    if (r.section === "collaboration") return <CollaborationPanel context={context} refresh={refresh} />;
    const components = { reviews: <TeamWorkspace context={context} refresh={refresh} section="reviews" />, discussions: <TeamWorkspace context={context} refresh={refresh} section="discussions" />, runtime: r.session?.includes(":") ? <SessionWorkspace context={context} refresh={refresh} sessionKey={r.session} active={active} queue={queue => <ResidentQueuePanel context={context} titled={false} {...queue} />} /> : <TeamWorkspace context={context} refresh={refresh} section="runtime" sessionId={r.session} />, roles: <TeamWorkspace context={context} refresh={refresh} section="roles" />, collaboration: <CollaborationPanel context={context} refresh={refresh} /> };
    if (r.section === "runtime" || r.section === "discussions" || r.section === "reviews" || r.section === "roles") return components[r.section];
    return <div data-ui="" className="mx-auto flex w-full max-w-[980px] flex-col gap-5 px-4 py-5 compact:px-8 compact:py-7">
      <h1 tabIndex={-1} className="text-title font-semibold text-foreground outline-none">{sectionLabels[r.section]}</h1>{components[r.section as keyof typeof components]}</div>;
  }
  return <>{Array.from(cache.current.entries()).map(([pageKey, r]) => <div key={pageKey} data-page-key={pageKey} hidden={pageKey !== key}>
    <PageActive.Provider value={pageKey === key}><PageBoundary active={pageKey === key}><Suspense fallback={<p className={opening} role="status">正在打开页面…</p>}>{page(r, pageKey === key)}</Suspense></PageBoundary></PageActive.Provider></div>)}</>;
}
