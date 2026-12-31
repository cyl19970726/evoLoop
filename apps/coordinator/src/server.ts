import { faultCode } from "./fault-log.js";
import { closeConnectionsPromptly } from "./prompt-close.js";
import type { SessionStallVisibility } from "./session-attention/pump.js";
import type { DecisionRequestView, DecisionRequestsWaitingAt, DecisionRequestsWaitingQuery, DecisionsForMe, SessionStallAttention } from "@evoloop/contracts/decision-requests";
import type { OutsideTrouble } from "@evoloop/contracts/routine-health";
import { registerWorkBoardRoutes, type WorkBoardRouteDeps } from "./work-board/routes.js";
import { registerProjectEventRoutes, type ProjectEventRouteDeps } from "./project-events/routes.js";
import { registerSceneRoutes } from "./scene/routes.js";
import type { SceneService } from "./scene/service.js";
import { clientRenderErrorSchema } from "./client-errors/index.js";
import { registerReferenceRoutes, type ReferenceRouteOptions } from "./references/routes.js";
import { statfs } from "node:fs/promises";
import { STATUS_CODES } from "node:http";
import { relative, sep } from "node:path";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import staticPlugin from "@fastify/static";
import { commandSchema, minimumFreeBytes, capabilities, hasAnyDecisionAuthority, hasDecisionAuthority, hasPermission, isProjectMember,
  mayAccessSession, idSchema, documentKindSchema, documentListKindSchema, documentStatusSchema, type Command, type HostDiskSpace, type Principal, type RuntimeSessionRecord } from "@evoloop/contracts";
import type { StaffingBypassCode } from "@evoloop/contracts/staffing";
import { DomainError } from "@evoloop/contracts/ports";
import { sessionPreparationHints } from "@evoloop/contracts/session-preparation";
import type { WorkflowService } from "@evoloop/core";
import { authenticate, authConfigSchema, type AuthConfig } from "./auth.js";
import { ConfigurationSectionClosed, configurationUnknown, orWithout, type ConfigurationState } from "./configuration-sections.js";
import { HUB_IDENTITY_HEADER, type ProjectReading } from "@evoloop/contracts";
import { isManifestCommand, manifestCommandSchema } from "@evoloop/contracts/manifests";
import { HubIdentityError, type HubIdentityVerifier } from "./hub/identity.js";
import { z } from "zod";
import { stageProjectionQuerySchema } from "@evoloop/contracts/stage-projection";
import type { RuntimeRunner } from "./runtime/runner.js";
import { runInputPage } from "./runtime/input-read.js";
import type { NativeInputBridge } from "./runtime/native-input.js";
import type { EngineTroubles } from "./runtime/engine-troubles.js";
import type { MoreHealth } from "./health.js";
import { publicNativeObservationView, type NativeObservationBridge } from "./runtime/native-observation.js";
import type { UsageService } from "@evoloop/core/usage";
import type { ContextBudgetConfig, UsageBudgetConfig } from "@evoloop/contracts";
import type { SessionObservationService } from "@evoloop/core/session-observation";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { USABILITY_UNKNOWN } from "./runtime/session-usability.js";
import type { OrdinaryMessageExecutionCapability } from "@evoloop/contracts/session-work";
import { registerSessionWorkRoutes } from "./session-work/routes.js";
import type { AllocationRelationsService } from "@evoloop/core/allocation-relations";
import { registerAllocationRelationRoutes } from "./allocation-relations/routes.js";
import type { SessionMessageService } from "@evoloop/core/session-messages";
import { registerSessionMessageRoutes } from "./session-messages/routes.js";
import { registerDirectInputRoutes } from "./direct-input/routes.js";
import { registerSeatRoutes } from "./seats/routes.js";
import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { refuseSaidForHelpers } from "./own-sessions/helpers-done.js";
import type { OwnSessionQuestionService } from "./own-sessions/questions.js";
import type { OwnSessionReviewService } from "./own-sessions/reviews.js";
import type { PullRequestFixes } from "./own-sessions/pull-request-fixes.js";
import { registerOwnSessionRoutes } from "./own-sessions/routes.js";
import type { OwnSessionService } from "./own-sessions/service.js";
import type { SeatService } from "./seats/service.js";
import { registerChatMediaRoutes, type ChatMediaRoutes } from "./chat-media/routes.js";
import type { DirectInputService } from "./direct-input/service.js";
import { registerConnectorRouteReads, type ConnectorRouteReader, type ConnectorDeliveryReader,
  type ConnectorSourceReader } from "./message-connectors/routes.js";
import type { VersionedConnectorRoute } from "@evoloop/contracts/message-connectors";
import type { ManualStopPreview } from "./session-messages/manual-stop.js";
import type { SessionMessageManualStopPreflight } from "@evoloop/contracts/session-messages";
import type { SessionTimelineService } from "./session-timeline/index.js";
import { registerSessionTimelineRoutes } from "./session-timeline/routes.js";
import { runtimeReconcileSchema, runtimeCompactionIntentSchema, preTurnContinueSchema, messagePreTurnContinueSchema, runtimeProviderSchema, sessionProvider } from "@evoloop/contracts/runtime";
import type { CompactionMaintenance } from "./runtime/compaction.js";
import { grantAllowsModel, grantModels, type RuntimeGrant } from "./configuration.js";
import { registerDocumentRoutes, type DocumentRouteOptions } from "./documents/routes.js";
import { registerTaskMaterialRoutes } from "./documents/task-materials.js";
import { registerCollaborationRoutes } from "./collaboration/routes.js";
import type { CollaborationRunner } from "./collaboration/runner.js";
import type { DeliveryStore } from "@evoloop/contracts/delivery";
import type { ScheduleGrant, SchedulingPump } from "./scheduling/pump.js";
import { registerKnowledgeRoutes, type KnowledgeRouteOptions } from "./knowledge/routes.js";
import { registerWorkManagementRoutes } from "./work-management/routes.js";
import { type AcceptanceQueueRoutes, currentAcceptancePrincipal, registerAcceptanceRelayRoutes } from "./acceptance-relay/routes.js";
import { registerMilestoneRoutes } from "./milestones/index.js";
import { registerDrainRoutes } from "./drain/routes.js";
import type { DrainControl } from "./drain/service.js";
import type { AcceptanceRelayService } from "./acceptance-relay/service.js";
import type { LeaderWorkIndexReader } from "./work-management/work-index.js";
import { registerLeaderNoticeRoutes, type LeaderNoticeReader } from "./work-management/leader-notice-routes.js";
import { registerTaskAttentionRoutes } from "./task-attention/routes.js";
import { registerNumbersRoute, type NumbersRouteDeps } from "./numbers/routes.js";
import { registerSquadDayRoute } from "./squad-day/routes.js";
import type { SquadDayDeps } from "./squad-day/service.js";
import { registerKindsOfWorkRoute } from "./kinds-of-work/routes.js";
import type { KindsOfWorkDeps } from "./kinds-of-work/service.js";
import { NOBODY_FINDS, registerGroupHarnessRoutes, type FindAccess, type GateSettingsOf, type SendGateModeOf } from "./group-harness/routes.js";
import { registerDecisionAnswerRoutes } from "./group-harness/decision-answers.js";
import { registerGroupAddRoutes } from "./group-add/routes.js";
import { registerGroupNoticeRoutes } from "./group-notices/routes.js";
import { attachTerminalUpgrades, registerTerminalRoutes } from "./terminal/routes.js";
import { recordSeatSender, registerTaskOriginRoutes } from "./group-harness/origin-routes.js";
import { registerObjectJumpRoutes } from "./object-jump/routes.js";
import { registerGoalMapRoutes } from "./goal-map/routes.js";
import { registerCapabilityRoutes } from "./capability-trial/routes.js";
import type { CapabilityTrialService } from "./capability-trial/service.js";
import type { Pool } from "pg";
import { registerEvaluationRoutes, type ReadEvaluationPacket } from "./evaluation/routes.js";
import { OrchestrationError } from "@evoloop/core/orchestration";
import { takesNewWork } from "@evoloop/core/roles";
import { registerOrchestrationDisabledRoutes, registerOrchestrationRoutes, registerPlanningSourcesRoute, registerWorkStatusRoute,
  type WorkStatusesReader, type OrchestrationRouteOptions,
  type PlanningSourcesReader } from "./orchestration/routes.js";
import { registerOwnSessionGate } from "./own-sessions/gate.js";
import { authorizeWorkerRequest, type WorkerGuardFacts } from "./workers/guard.js";
import type { WorkerIdentity } from "./workers/types.js";
import { registerOrdinaryRunSubmissionRoutes, type OrdinaryRunSubmissionRoutes } from "./ordinary-run-submission/routes.js";
import { registerProjectConfigurationRoutes, type ProjectConfigurationSource } from "./project-configuration/routes.js";

declare module "fastify" { interface FastifyRequest { principal: Principal | null; workerIdentity: WorkerIdentity | null } }
const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: idSchema.optional() });
const CANNOT_WRITE_NOW = "服务现在只能看，不能写。正在自己恢复，过一会儿再试。";
const DATABASE_IS_NEWER = "数据库比这个服务新，服务只能看，不能写。等着不会好，要装上新的那一版。";
const errorStatus = (code: string) => code === "FORBIDDEN" ? 403 : code === "NOT_FOUND" ? 404 : 409;
/**
 * The one answer a browser may keep. The workbench build names every file it writes into assets/ after the file's content (name-<8 characters>.ext),
 * and a release carries older files forward without ever replacing one (scripts/release/carry-assets.mjs), so such a name never comes back with
 * other bytes. A browser keeps these for a year and does not ask again; `private` keeps them out of any cache between the browser and this service
 * (an instance may sit behind a tunnel or a proxy), where nothing has ever been kept. Everything else stays `no-store`: the page, the unhashed
 * files beside it, every API answer, every error (one sent in place of such a file included), and the answer for a script that is no longer on
 * disk. A release is therefore picked up by the next page load, which names the new files.
 */
export const HASHED_ASSET_CACHE = "private, max-age=31536000, immutable";
const hashedAssetName = /^[A-Za-z0-9][A-Za-z0-9._-]*-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
/** True for a file directly in the web root's assets/ whose name carries a content hash. `file` is the path the static plugin is about to send. */
export function isHashedAsset(webRoot: string, file: string): boolean {
  const [directory, name, ...deeper] = relative(webRoot, file).split(sep);
  return directory === "assets" && name !== undefined && deeper.length === 0 && hashedAssetName.test(name);
}
/**
 * What an old tab receives for a page file the server no longer has: a notice on the page, and a failed import whose message matches what the
 * workbench's own load-failure page looks for (apps/workbench/src/app/chunkLoad.tsx), so newer tabs show their page, older ones the notice.
 */
export const staleChunkModule = `(() => {
  if (typeof document !== "undefined" && !document.getElementById("evoloop-stale-chunk")) {
    const box = document.createElement("div");
    box.id = "evoloop-stale-chunk"; box.setAttribute("role", "alert");
    box.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;max-width:min(560px,calc(100vw - 32px));padding:12px 16px;border-radius:12px;background:#fde9e9;color:#1c1714;font:14px/1.5 sans-serif;box-shadow:0 4px 24px rgba(0,0,0,.25)";
    box.textContent = "工作台已经更新到新版本，这一页的文件已不在服务器上。请刷新页面后再打开（刷新后需要重新输入访问令牌）。";
    const button = document.createElement("button");
    button.type = "button"; button.textContent = "刷新页面"; button.style.cssText = "margin-left:12px;padding:4px 12px;border-radius:999px;border:0;background:#1c1714;color:#fcfbf8;cursor:pointer";
    button.addEventListener("click", () => location.reload());
    box.append(button); document.body.append(box);
  }
  throw new Error("Failed to fetch dynamically imported module: this file is no longer on the server (the workbench has been updated)");
})();
`;

type BuildServerOptionsUsability = (projectId: string, sessionIds: string[]) => Promise<Map<string, { usable: boolean; reasons: Array<{ code: string; reason: string }> }>>;
/** Adds `usable` / `unusable` to each item; a judgement that fails (or leaves an item out) marks it unusable with USABILITY_UNKNOWN. Without a judge the items are unchanged. */
export async function withSessionDispatch<T>(judge: BuildServerOptionsUsability | undefined, projectId: string, items: T[], idOf: (item: T) => string,
  apply: (item: T, judged: { usable: boolean; unusable?: Array<{ code: string; reason: string }> }) => T): Promise<T[]> {
  if (!judge || !items.length) return items;
  const map = await judge(projectId, items.map(idOf)).catch(() => null);
  return items.map(item => {
    const found = map?.get(idOf(item));
    return apply(item, found ? (found.usable ? { usable: true } : { usable: false, unusable: found.reasons }) : { usable: false, unusable: [{ ...USABILITY_UNKNOWN }] });
  });
}

/** The owned Sessions of an observed list get `dispatch` (can a Run start here now); external ones have no Run to start and are left as they are. */
async function dispatchOfSessions(judge: BuildServerOptionsUsability | undefined, projectId: string, sessions: ObservedSession[]): Promise<ObservedSession[]> {
  if (!judge) return sessions;
  const owned = sessions.filter(session => session.target.kind === "owned");
  const judged = await withSessionDispatch(judge, projectId, owned, session => (session.target as { sessionId: string }).sessionId,
    (session, result) => ({ ...session, dispatch: { usable: result.usable, reasons: result.unusable ?? [] } }));
  const byKey = new Map(judged.map(session => [session.key, session]));
  return sessions.map(session => byKey.get(session.key) ?? session);
}

export async function buildServer(options: {
  observeAcceptanceIdentity?(challenge: string, principal: Principal): void;
  service: WorkflowService; credentials: AuthConfig; webRoot?: string; canWrite?: () => boolean;
  /** Migrations the database has and this code does not know: then it only reads, as long as it runs. */
  newerMigrations?: string[];
  runtime?: RuntimeRunner; allowedRuntimeCwds?: (projectId: string) => string[];
  compaction?: CompactionMaintenance;
  sessionWork?: SessionObservationService;
  allocationRelations?: AllocationRelationsService;
  sessionMessages?: SessionMessageService;
  /** Who sent a message, as the receiving Session is told: the page shows the same class (Task bedd0ef3). */
  senderClassResolver?: () => Promise<(from: import("./session-messages/sender.js").SenderFrom) => import("./session-messages/sender.js").SenderClass>;
  directInput?: DirectInputService;
  seats?: SeatService;
  ownSessions?: OwnSessionService;
  ownSessionQuestions?: OwnSessionQuestionService;
  ownSessionReviews?: OwnSessionReviewService;
  pullRequestFixes?: PullRequestFixes;
  /** Images, uploads, file read, per-Turn diffs, PR status and published pages (docs/architecture/chat-media-diff-preview.md). */
  chatMedia?: ChatMediaRoutes;
  scene?: SceneService;
  /** Origin (scheme://host:port) of the published-pages listener; the workbench may frame it and nothing else besides itself. */
  pagesOrigin?: string | null;
  connectorRoutes?: ConnectorRouteReader;
  connectorDeliveries?: ConnectorDeliveryReader;
  connectorBlockage?: Parameters<typeof registerConnectorRouteReads>[7];
  connectorSources?: ConnectorSourceReader;
  canActivateConnectorRoute?: (route:VersionedConnectorRoute)=>Promise<boolean>;
  sessionTimeline?: SessionTimelineService;
  nativeInputs?: NativeInputBridge;
  nativeObservation?: NativeObservationBridge;
  engineTroubles?: Pick<EngineTroubles, "of" | "counts">;
  /** Which sections of the private configuration are wrong, for /health. */
  configurationState?: () => Promise<ConfigurationState>;
  moreHealth?: () => Promise<MoreHealth>;
  usage?: UsageService;
  usageBudget?: () => Promise<UsageBudgetConfig | null>;
  contextBudget?: () => Promise<ContextBudgetConfig | null>;
  /** Read-only, snapshot-only projection. Must not initialize native processes or perform dispatch. */
  messageExecution?: (principal: Principal, projectId: string, session: ObservedSession) => Promise<OrdinaryMessageExecutionCapability>;
  allowedRuntimeCwd?: (projectId: string, cwd: string) => Promise<boolean>;
  hasRuntimeGrant?: (scope: RuntimeGrant) => boolean | Promise<boolean>;
  isDynamicSession?: (projectId: string, sessionId: string) => Promise<boolean>;
  /** The team growth rules (DEC-038, DEC-055): throws a refusal or returns the codes actually bypassed by this reservation. */
  staffingGate?: (principal: Principal, command: Extract<Command,{type:"runtime.session.reserve"}>, isReplay: () => Promise<boolean>) => Promise<StaffingBypassCode[]>;
  /** The idle threshold and the Sessions left out of the staffing check; absent: the defaults, nothing left out. */
  staffingRead?: import("./work-management/routes.js").StaffingReadOptions;
  authorizeDynamicSession?: (principal: Principal, command: Extract<Command,{type:"runtime.session.reserve"}>) => Promise<boolean>;
  authorizeDynamicRun?: (principal: Principal, command: Extract<Command,{type:"runtime.run.reserve"}>, session: RuntimeSessionRecord) => Promise<boolean>;
  /** Refuses a Run reservation whose fixed recipient the preflight would reject later; must not write. */
  requireRunRecipient?: (principal: Principal, command: Extract<Command,{type:"runtime.run.reserve"}>, session: RuntimeSessionRecord) => Promise<void>;
  authorizeDynamicMessageRecovery?: (principal: Principal, session: RuntimeSessionRecord) => Promise<boolean>;
  manualStop?: {
    execute(principal:Principal,command:Extract<Command,{type:"session.message.manualStop"}>):ReturnType<WorkflowService["execute"]>;
    preview(session: RuntimeSessionRecord, turnId: string): Promise<ManualStopPreview>;
    verify(command: Extract<Command,{type:"session.message.manualStop"}>, session: RuntimeSessionRecord,
      preview: ManualStopPreview,preflight:SessionMessageManualStopPreflight): Promise<void>;
  };
  runtimeGrants?: (projectId: string, actorId: string) => RuntimeGrant[];
  /** Live runtime binding and skills of a Role; absent when this coordinator cannot read them. */
  roleRuntimeView?: (principal: Principal, projectId: string, roleId: string) => Promise<import("@evoloop/contracts/role-skills").RoleRuntimeView>;
  /** The skills given to each Role, from the files. */
  teamSkills?: (principal: Principal, projectId: string) => Promise<import("@evoloop/contracts/role-skills").TeamSkillsView>;
  mergeReviewFacts?: (projectId: string, repository: string, pr: number) => ReturnType<typeof import("./merge-review.js").mergeReviewFacts>;
  roleStanding?: (principal: Principal, projectId: string, roleId: string, days: number) => Promise<import("@evoloop/contracts/role-skills").RoleStanding>;
  /** Model choices of one driven runtime; absent provider means the default runtime. */
  listRuntimeModels?: (provider?: import("@evoloop/contracts/runtime").RuntimeProvider) => Promise<{status:"available"|"empty"|"unavailable";models:string[];
    options?:Array<{model:string;supportedReasoningEfforts:string[];defaultReasoningEffort:string|null}>;
    error:string|null;observedAtUtc:string}>;
  /** Send-time check of the ordinary-message grant for a post to this owned Session; null when the sender may send. */
  messageSendAuthority?: (principal: Principal, projectId: string, sessionId: string, taskId?: string) => Promise<{ code: string; message: string } | null>;
  sessionPreparation?: (input:{projectId:string;sessionId:string;roleId:string;sessionActorId:string;
    cwd:string;authorizationScope:string;model:string|null}) => Promise<{runtimeAvailable:boolean;grantReady:boolean;
    cwdReady:boolean;materialCli:{actorId:string;command:string;ready:boolean;exact?:boolean;writer?:boolean}|null;roleActorId:string|null;
    roleActorState?:import("@evoloop/contracts/session-preparation").RoleActorState;roleActorConfiguredId?:string|null;
    skills:Array<{path:string;commit:string;contentHash:string;readSubcommand:string}>}>;
  /** The method skills a Task may name, read at the service's current source commit. */
  taskMethods?: (projectId: string) => Promise<import("./task-methods/index.js").TaskMethodReference[]>;
  /** The rules the project keeps as documents (docs/architecture/contracts.md, 规矩当文档存). */
  workRules?: (projectId: string) => Promise<import("@evoloop/contracts/work-rules").RuleView[]>;
  readRoleSkill?: (projectId:string,roleId:string,name:string,commit:string,hash:string) =>
    Promise<{path:string;commit:string;contentHash:string;body:string;
      references:Array<{path:string;commit:string;contentHash:string;readSubcommand:string}>}|null>;
  readRoleSkillSource?: (projectId:string,roleId:string,name:string,path:string,via:string,commit:string,hash:string) =>
    Promise<{path:string;commit:string;contentHash:string;body:string;
      references:Array<{path:string;commit:string;contentHash:string;readSubcommand:string}>;
      cycleReferencesOmitted:number;referenceLimitReached:boolean}|null>;
  references?: ReferenceRouteOptions;
  scheduling?: SchedulingPump;
  schedulingGrants?: (projectId: string, actorId: string) => ScheduleGrant[];
  collaboration?: {runner: CollaborationRunner; store: DeliveryStore; consumerId: string; hasGrant(projectId:string,actorId:string):boolean};
  documents?: Omit<DocumentRouteOptions, "workflow">;
  knowledge?: Omit<KnowledgeRouteOptions, "workflow">;
  readEvaluationPacket?: ReadEvaluationPacket;
  orchestration?: OrchestrationRouteOptions;
  workStatuses?: WorkStatusesReader;
  workIndex?: LeaderWorkIndexReader;
  /** The work board and the scheduling event stream (DEC-045 Q2). */
  workBoard?: Omit<WorkBoardRouteDeps, "service">;
  /** The project event stream the desktop client connects to (DEC-076). */
  projectEvents?: Omit<ProjectEventRouteDeps, "service">;
  /** Pages the workbench could not render, posted by its page boundary and listed back (Task c3a8e5d1). */
  leaderRecipientAlert?: (projectId: string) => Promise<import("@evoloop/contracts/leader-notices").LeaderRecipientAlert | null>;
  /** Writes the service log line of a 503 RESULT_UNCONFIRMED (default: the error log). */
  faultLine?(line: string): void;
  clientErrors?: import("./client-errors/index.js").ClientErrorStore;
  /** Where each repeated-cause attention item went (delivered, blocked with its reason, skipped for lack of a requirements Session). */
  sessionAttention?: (projectId: string, visibility?: SessionStallVisibility) => Promise<unknown>;
  /** Whether each Session can start work now: shown on `list sessions`, the Session directory and snapshot, and the work board. Without it nothing is judged and nothing claims usable. */
  sessionUsability?: (projectId: string, sessionIds: string[]) => Promise<Map<string, { usable: boolean; reasons: Array<{ code: string; reason: string }> }>>;
  acceptanceQueue?: AcceptanceQueueRoutes;
  acceptanceRelay?: AcceptanceRelayService;
  acceptanceRelayCredentials?: () => Promise<AuthConfig>;
  /** The deployed checkout: serves GET /api/version (public) and the project version and ladder reads from its build-info.json. */
  milestones?: { repoRoot: string; startedAt?: string; repositories?: () => ReadonlyArray<{ projectId: string; root: string }> };
  /** Drain mode (docs/architecture/deployment.md §2): the control and who counts as an instance maintainer. */
  drain?: { control: DrainControl; isMaintainer(principal: Principal): Promise<boolean> };
  leaderNotices?: LeaderNoticeReader;
  ownerSessionAttention?: (projectId: string, sessionIds?: readonly string[]) => Promise<SessionStallAttention[]>;
  isSessionAttentionOwner?: (projectId: string, actorId: string) => Promise<boolean>;
  /** What runs outside the service, matters most and has been wrong for an hour (docs/architecture/outside-schedules.md). */
  outsideTroubles?: (projectId: string) => Promise<OutsideTrouble[] | undefined>;
  /** 待我决定: what waits for the caller to decide (Role and stage proposals, named questions, decision requests addressed to them). */
  decisionsForMe?: (projectId: string, principal: Principal, canDecide: boolean) => Promise<DecisionsForMe>;
  /** One decision request and what became of its answer (who was told, when, when the Session started the Turn that handles it). Null: not there, or not for this caller. */
  decisionRequest?: (projectId: string, principal: Principal, requestId: string) => Promise<DecisionRequestView | null>;
  decisionRequestsWaitingAt?: (projectId: string, principal: Principal, query: DecisionRequestsWaitingQuery) => Promise<DecisionRequestsWaitingAt | null>;
  /** Called after a command was applied, so a background loop can act on it now instead of at its next poll. Must not throw. */
  onCommandApplied?: (command: Command, principal: Principal) => void;
  /**
   * Called after a command was applied, before the answer: records the caller's Session for a sent message and the origin of a created task
   * (docs/architecture/group-assistant-harness.md §5.7). A failure is logged and never fails the command.
   */
  recordCommandOrigin?: (command: Command, principal: Principal, headers: import("node:http").IncomingHttpHeaders) => Promise<void>;
  /** The task-origin read and set routes (§5.7). */
  taskOrigins?: (projectId: string) => import("./group-harness/origin-routes.js").TaskOriginStore;
  /** 群名册: every group an assistant serves that is not retired (any project member may read it). */
  messageGroups?: (projectId: string) => Promise<unknown>;
  /** 群助手, adding a group in a few lines (group-add/routes.ts). */
  groupAdd?: Omit<import("./group-add/routes.js").GroupAddDeps, "service">;
  taskAttentionPool?: Pool;
  /** 群助手 harness reads (problem cards and the later blocks). */
  groupHarnessPool?: Pool;
  /** How often something happened before a change and after it (numbers/). */
  numbers?: NumbersRouteDeps;
  /** What one day was in each squad (squad-day/). */
  squadDay?: Omit<SquadDayDeps, "timeZone">;
  /** What the project does again and again (kinds-of-work/). */
  kindsOfWork?: Omit<KindsOfWorkDeps, "ownSessionsOfOthers">;
  /** 群里作答: the group's bound senders and the decision subjects of an identity, for settling an answer given in a group (needs groupHarnessPool). */
  groupAnswers?: Omit<import("./group-harness/decision-answers.js").GroupAnswerDeps, "store">;
  /** One notice to several groups (§5.8 of the harness design): write, read, deliver again. */
  groupNotices?: { store(projectId: string): import("./group-notices/routes.js").GroupNoticeRouteStore; retry: import("./group-notices/routes.js").GroupNoticeRetry };
  /** The owner's terminals and the preview tunnel (terminal/routes.ts): REST here, the WebSocket upgrades on the same server. */
  terminals?: import("./terminal/routes.js").TerminalRouteDeps;
  /** The send gate's mode per project (observe unless the enabled groupHarness entry says enforce). */
  groupHarnessSendGate?: SendGateModeOf;
  /** The send gate's thresholds and each group's owners, from the enabled groupHarness entry. */
  groupHarnessGateSettings?: GateSettingsOf;
  /** 按词找: who may look for a word in the groups of a project. Absent: nobody. */
  groupHarnessFind?: FindAccess;
  /** Enables `GET /api/projects/:projectId/jump` (Task 5eb93990). */
  objectJumpPool?: Pool;
  goalMapPool?: Pool;
  /** Who is a person: a delivery that names one and only an agent may sign for waits for nobody. Absent: not looked at. */
  personsOf?: import("./auth.js").PersonsOf;
  /** The time zone a project lives by; null when none is written for it. */
  projectTimeZone?: import("./project-time-zone.js").ProjectTimeZone;
  /** What runs on a timer of the computer (docs/architecture/outside-schedules.md); without it `routine-health` says nothing of it. */
  outsideSchedules?: Pick<import("./outside-schedules/service.js").OutsideSchedules, "read">;
  /** How much of each subscription was used today (docs/architecture/subscriptions-today.md). */
  subscriptions?: Pick<import("./subscriptions/service.js").Subscriptions, "read">;
  /** Trying what a Role can do; null when this service drives no runtime. Absent: the routes are not there. */
  capabilityTrials?: CapabilityTrialService | null;
  planningSources?: PlanningSourcesReader;
  workers?: { authenticate(header: string | undefined): Promise<WorkerIdentity | null>; facts(identity: WorkerIdentity): WorkerGuardFacts };
  ordinarySubmissions?: OrdinaryRunSubmissionRoutes;
  sourceConfiguration?(principal: Principal | null): {git: boolean; wiki: boolean};
  /** This project's repositories, capabilities and members; a part left out answers `unavailable`. */
  projectConfiguration?: ProjectConfigurationSource;
  /** Accepts the identity the Hub signs for a forwarded request (only on a machine that joined a Hub). */
  hubIdentity?: { verifier: HubIdentityVerifier; onRejected?(reason: string): void; onAccepted?(identity: import("./hub/identity.js").HubIdentity): void };
}) {
  const credentials = authConfigSchema.parse(options.credentials);
  const app = Fastify({ logger: false, bodyLimit: 128 * 1024 });
  const cannotWrite = options.newerMigrations?.length ? DATABASE_IS_NEWER : CANNOT_WRITE_NOW;
  closeConnectionsPromptly(app);
  app.decorateRequest("principal", null);
  app.decorateRequest("workerIdentity", null);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Content-Security-Policy", `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data:; frame-src 'self' blob:${options.pagesOrigin ? ` ${options.pagesOrigin}` : ""}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`);
    if (!request.url.startsWith("/api/")) return;
    // The version is as public as /health: the commit, the build time and the start time only.
    if (options.milestones && request.method === "GET" && request.url.split("?")[0] === "/api/version") return;
    const hubHeader = request.headers[HUB_IDENTITY_HEADER];
    if (hubHeader !== undefined) {
      // A request the Hub forwarded. It carries a signed identity and nothing else: an Authorization header next to it is ambiguous, so neither is trusted.
      const value = Array.isArray(hubHeader) ? hubHeader[0] : hubHeader;
      const rejected = (reason: string) => { options.hubIdentity?.onRejected?.(reason); return reply.code(401).send({ code: "UNAUTHENTICATED", message: "转发身份未被接受。" }); };
      if (!options.hubIdentity || !value || request.headers.authorization !== undefined) return rejected("hub identity not usable here");
      try {
        const accepted = await options.hubIdentity.verifier.verify(value, { method: request.method, url: request.url });
        request.principal = accepted.principal;
        options.hubIdentity.onAccepted?.(accepted.identity);
      } catch (error) {
        return rejected(error instanceof HubIdentityError ? error.reason : "verification failed");
      }
      if (request.method !== "GET" && request.method !== "HEAD" && options.canWrite && !options.canWrite())
        return reply.code(503).send({ code: "UNAVAILABLE", message: cannotWrite });
      return;
    }
    request.principal = authenticate(request.headers.authorization, credentials);
    if (!request.principal && options.workers) {
      request.workerIdentity = await options.workers.authenticate(request.headers.authorization);
      request.principal = request.workerIdentity?.principal ?? null;
    }
    if (!request.principal) return reply.code(401).send({ code: "UNAUTHENTICATED", message: "需要有效的本机访问令牌。" });
    if (request.method !== "GET" && request.method !== "HEAD" && options.canWrite && !options.canWrite()) {
      return reply.code(503).send({ code: "UNAVAILABLE", message: cannotWrite });
    }
  });
  // An own Session is read by who opened it. To anybody else every address of it, by Session or by seat, answers as if there were none.
  // Workers are held to their own Sessions by their routes.
  const ownSessions = options.ownSessions;
  if (ownSessions) registerOwnSessionGate(app, (projectId, ids, actorId) => ownSessions.hidden(projectId, ids, actorId));
  // Body-aware scope authorization applies to every worker API request, including plugin routes.
  app.addHook("preValidation", async (request, reply) => {
    if (request.workerIdentity && (!options.workers || !await authorizeWorkerRequest(request.workerIdentity,
      {method: request.method, path: request.url, body: request.body}, options.workers.facts(request.workerIdentity))))
      return reply.code(403).send({code: "FORBIDDEN", message: "当前执行身份没有此对象或操作的授权。"});
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      // Routes whose input errors reach people mark the error: their messages are complete sentences already.
      if ((error as { plain?: boolean }).plain) return reply.code(400).send({ code: "INVALID_INPUT",
        message: `${[...new Set(error.issues.map(x => x.message))].slice(0, 10).join("；")}。`,
        issues: error.issues.map(x => ({ path: x.path, code: x.code, message: x.message })) });
      // The field's own message carries the accepted form and an example (e.g. executeAtUtc); without it the caller cannot fix the input.
      const first = error.issues.slice(0, 10).map(x => `${x.path.join(".") || "(根)"}：${x.message}`).join("；");
      return reply.code(400).send({ code: "INVALID_INPUT", message: `输入不符合当前接口合同。${first}`,
        issues: error.issues.map(x => ({ path: x.path, code: x.code, message: x.message })) });
    }
    if (error instanceof DomainError) return reply.code(errorStatus(error.code)).send({ code: error.code, message: error.message, ...(error.currentVersion === undefined ? {} : { currentVersion: error.currentVersion }) });
    if (error instanceof OrchestrationError) return reply.code(errorStatus(error.code)).send({ code: error.code, message: error.message, ...(error.currentVersion === undefined ? {} : { currentVersion: error.currentVersion }) });
    if (error instanceof ConfigurationSectionClosed) return reply.code(503).send({ code: "CONFIGURATION_SECTION_CLOSED",
      message: `实例的私有配置里“${error.section}”这一段写错了，改对之前先关着，要用到它的事做不了。请实例管理员改好再试；服务启动时它就写错的，改好以后还要重启。` });
    if (typeof error === "object" && error !== null && "statusCode" in error) {
      if (error.statusCode === 413) return reply.code(413).send({ code: "TOO_LARGE", message: "请求超过本片大小限制。" });
      if (error.statusCode === 400) return reply.code(400).send({ code: "INVALID_INPUT", message: "请求格式不合法。" });
    }
    // A failed connection/response is not proof that the database commit failed.
    // The caller only gets requestId, so the original code has to be findable by it. The route is its pattern: no IDs, query, body or parameters.
    // A request ID starts over with every service start; the time tells two of them apart.
    (options.faultLine ?? (line => console.error(line)))(`Request unconfirmed: requestId=${request.id} code=${faultCode(error)} route=${request.method} ${request.routeOptions.url ?? "unmatched"} at=${new Date().toISOString()}`);
    // Read, there is no operation to keep and nothing whose outcome is open: asking again does no harm.
    const read = request.method === "GET" || request.method === "HEAD";
    return reply.code(503).send({ code: "RESULT_UNCONFIRMED", message: read ? "这次没读出来，过一会儿再试。" : "暂时无法确认结果。写操作请保留原操作 ID 并查询记录。", requestId: request.id });
  });
  const who = (p: Principal | null) => { if (!p) throw new DomainError("FORBIDDEN", "未认证"); return p; };
  const messageRecoverySession = async (principal:Principal,projectId:string,sessionId:string,
    allowInactive=false) => {
    if (!hasDecisionAuthority(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "普通消息恢复需要本项目 Session 决定权限。");
    const session = await options.service.getRuntimeSession(principal, projectId, sessionId);
    const dynamic = await options.isDynamicSession?.(projectId, sessionId);
    const granted = dynamic ? await options.authorizeDynamicMessageRecovery?.(principal, session) :
      await options.hasRuntimeGrant?.({ projectId, actorId:principal.actorId, roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,
        model:session.model,approvalPolicy:session.approvalPolicy });
    if ((!allowInactive && session.state !== "ready") || !granted)
      throw new DomainError("FORBIDDEN", "当前身份没有此原会话的精确执行恢复授权。");
    return session;
  };
  const params = (value: unknown) => z.record(z.string(), idSchema).parse(value);
  const callerGrants = (projectId:string,actorId:string) => (options.runtimeGrants?.(projectId,actorId) ?? []).filter(g=>g.projectId===projectId && g.actorId===actorId);
  const catalog = async (provider?: import("@evoloop/contracts/runtime").RuntimeProvider) => {
    if (!options.runtime?.status().available || !options.listRuntimeModels) return {status:"unavailable" as const,models:[] as string[],error:"模型目录暂不可读取",observedAtUtc:new Date().toISOString()};
    try { return await options.listRuntimeModels(provider); }
    catch { return {status:"unavailable" as const,models:[] as string[],error:"模型目录读取失败或超时",observedAtUtc:new Date().toISOString()}; }
  };
  const requireActiveModel = async (model:string|null, provider:import("@evoloop/contracts/runtime").RuntimeProvider, effort?:string) => {
    const current=await catalog(provider);
    if(current.status==="unavailable")throw new DomainError("MODEL_CATALOG_UNAVAILABLE","模型目录读取失败或超时，未创建会话或运行。请稍后重试。");
    if(current.status==="empty")throw new DomainError("MODEL_CATALOG_EMPTY","当前模型目录为空，未创建会话或运行。");
    const efforts=current.options?.find(entry=>entry.model===model)?.supportedReasoningEfforts;
    if(effort&&!efforts?.includes(effort))throw new DomainError("REASONING_EFFORT_UNSUPPORTED","模型不支持所选初始思考强度。");
    if(model && !current.models.includes(model))throw new DomainError("MODEL_NOT_ACTIVE",`模型 ${model} 当前不在 App Server 可用目录中，未创建会话或运行。`);
  };
  const callerSchedulingGrants = (projectId: string, actorId: string) =>
    (options.schedulingGrants?.(projectId, actorId) ?? []).filter(g => g.projectId === projectId && g.actorId === actorId);
  const currentCapabilities = (principal: Principal | null = null) => ({ ...capabilities,
    ...(options.sourceConfiguration?.(principal) ?? {}), goalWorkflow: true, organizationReviewDocuments: true, html: !!options.documents,
    documentOriginals: !!options.documents, knowledge: !!options.knowledge, runtime: options.runtime?.status().available ?? false,
    sourceConfiguration: options.sourceConfiguration?.(principal) ?? {git: false, wiki: false},
  });
  app.get("/health", async (_request, reply) => {
    const writable = options.canWrite?.() !== false;
    // By the status: whoever watches from outside reads that, and not the text.
    // Open to everyone: how many Sessions, and never which or with what model; for the rest see ./health.ts.
    // Of the configuration the names of the sections that are wrong: a part that does not run is seen here, and the service still works.
    return reply.code(writable ? 200 : 503).send({ status: writable ? "ok" : "unavailable", capabilities: currentCapabilities(),
      ...(options.newerMigrations?.length ? { readOnly: { reason: "database_is_newer", migrations: options.newerMigrations } } : {}),
      ...(options.configurationState ? { configuration: await options.configurationState() } : {}),
      ...(options.engineTroubles ? { sessionTroubles: options.engineTroubles.counts() } : {}),
      ...(options.moreHealth ? await options.moreHealth() : {}) });
  });
  app.get<{ Querystring: { acceptanceChallenge?: string } }>("/api/session", async request => {
    const principal = who(request.principal);
    if (options.observeAcceptanceIdentity && typeof request.query.acceptanceChallenge === "string" && !request.workerIdentity) {
      const current = await currentAcceptancePrincipal(request,options.acceptanceRelayCredentials);
      if (current) options.observeAcceptanceIdentity(request.query.acceptanceChallenge, current);
    }
    return { principal, capabilities: currentCapabilities(principal) };
  });
  app.post("/api/commands", async (request, reply) => {
    const command = isManifestCommand(request.body) ? manifestCommandSchema.parse(request.body) : commandSchema.parse(request.body);
    if (command.type === "session.message.post") refuseSaidForHelpers(command);
    let bypassedStaffingChecks: StaffingBypassCode[] = [];
    if (command.type === "runtime.session.reserve" && !command.model) {
      const principal = who(request.principal);
      if (!hasDecisionAuthority(principal, command.projectId, "session"))
        throw new DomainError("FORBIDDEN", "执行操作需要本项目 Session 决定权限。");
      // An already recorded legacy intent must reach core's actor/hash guarded idempotency path.
      // A missing operation remains a new request and goes through the exact-model requirement below.
      if (await options.service.getOperation(principal, command.projectId, command.operationId)) {
        const result = await options.service.execute(principal, command);
        return reply.code(result.status === "applied" ? 200 : errorStatus(result.code)).send(result);
      }
    }
    if (command.type === "session.message.post" && command.target.kind === "owned" && options.messageSendAuthority) {
      const principal = who(request.principal);
      // A replay of an operation already journaled goes through execute's own actor/hash check.
      if (!await options.service.getOperation(principal, command.projectId, command.operationId)) {
        const problem = await options.messageSendAuthority(principal, command.projectId, command.target.sessionId, command.context?.taskId);
        if (problem) throw new DomainError(problem.code, problem.message);
      }
    }
    if (command.type === "session.input.reply") {
      const principal = who(request.principal);
      // Exact same-ID recovery still goes through execute's actor/hash journal check, even after RPC cleanup.
      if (!await options.service.getOperation(principal, command.projectId, command.operationId)) {
        if (!options.nativeInputs) throw new DomainError("NATIVE_INPUT_UNAVAILABLE", "此服务尚未启用原生提问回复。");
        await options.nativeInputs.requireReply(principal, command.projectId, command.inputRequestId);
      }
    }
    if (command.type === "session.message.reconcile" || command.type === "session.message.interrupt" ||
      command.type === "session.message.manualStop") {
      const principal = who(request.principal);
      // A replay of the original journalled intent remains readable after grant drift;
      // a new control decision must match the current exact Session environment.
      if (!await options.service.getOperation(principal, command.projectId, command.operationId)) {
        const session = await messageRecoverySession(principal,command.projectId,command.sessionId);
        if (command.type === "session.message.manualStop") {
          if (!options.manualStop || !options.sessionMessages)
            throw new DomainError("MANUAL_STOP_UNAVAILABLE", "当前 owner 未提供首次维护交接核验入口。");
          const detail = await options.sessionMessages.detail(command.projectId,command.messageId);
          const preflight = await options.sessionMessages.manualStopPreflight(command.projectId,command.messageId);
          if (!preflight) throw new DomainError("MANUAL_STOP_PREFLIGHT_MISSING", "停前原 owner 身份锚点不存在。");
          if (detail.message.target.kind !== "owned" || detail.message.target.sessionId !== command.sessionId ||
            detail.processing?.id !== command.processingId || detail.processing.nativeTurnId !== command.nativeTurnId ||
            detail.message.version !== command.expectedMessageVersion ||
            detail.processing.version !== command.expectedProcessingVersion)
            throw new DomainError("MANUAL_STOP_BINDING_CHANGED", "原消息、processing 或版本已变化；请重新预览。");
          const preview = await options.manualStop.preview(session,command.nativeTurnId);
          await options.manualStop.verify(command,session,preview,preflight);
        }
      }
    }
    if (command.type.startsWith("runtime.")) {
      if (command.type !== "runtime.handoff.record" && command.type !== "runtime.run.abandonReadOnly" &&
        command.type !== "runtime.session.executionProfile.revise" && command.type !== "runtime.session.recovery.resume" && command.type !== "runtime.run.stop" && command.type !== "runtime.providerHold.release" &&
        !options.runtime?.status().available) throw new DomainError("RUNTIME_UNAVAILABLE", "Codex 执行服务尚未配置或当前不可用；本次未登记派发。");
      const principal = who(request.principal);
      if (command.type === "runtime.handoff.record" ? !hasPermission(principal, command.projectId, "session") :
        !hasDecisionAuthority(principal, command.projectId, "session")) {
        throw new DomainError("FORBIDDEN", "执行操作需要本项目 Session 权限。");
      }
      if (command.type === "runtime.run.stop") {
        // review permission (checked above) plus this Session's exact execution grant, as for message recovery. A stop needs no live
        // runtime: a Run that never dispatched is stopped in the database, and a running one is interrupted by the runner afterwards.
        // A replay of the original journalled stop stays readable after grant drift; a new stop must match the current grant.
        if (!await options.service.getOperation(principal, command.projectId, command.operationId)) {
          const run = await options.service.getRuntimeRun(principal, command.projectId, command.runId);
          await messageRecoverySession(principal, command.projectId, run.sessionId, true);
        }
      }
      if (command.type === "runtime.session.reserve") {
        // Only the service makes an own Session (own-sessions/service.ts); its authorizations are not for others to use.
        if (isOwnSessionScope(command.authorizationScope))
          throw new DomainError("FORBIDDEN", "自己开的会话只能从“你的会话”里开。");
        const dynamic = await options.isDynamicSession?.(command.projectId,command.sessionId);
        if (!dynamic && !command.model)
          throw new DomainError("MODEL_SELECTION_REQUIRED","新建会话必须指定此环境明确授权的精确模型 slug。先用 models --project 查询；若无可选模型，请在 runtime.grants 的 model 或 models 中配置授权。");
        const sameEnvironment=callerGrants(command.projectId,principal.actorId).filter(g=>g.roleId===command.roleId&&
          g.authorizationScope===command.authorizationScope&&g.cwd===command.cwd&&g.sandbox===command.sandbox&&
          (g.approvalPolicy??(g.sandbox==="danger-full-access"?"never":"on-request"))===command.approvalPolicy);
        if(!dynamic&&sameEnvironment.length&&!sameEnvironment.some(g=>grantAllowsModel(g,command.model??null)))
          throw new DomainError("MODEL_NOT_AUTHORIZED",`模型 ${command.model??"默认模型"} 未获此环境授权，未创建会话。`);
        if (dynamic ? !await options.authorizeDynamicSession?.(principal,command) :
          !await options.hasRuntimeGrant?.({ projectId: command.projectId, actorId: principal.actorId,
          roleId: command.roleId, authorizationScope: command.authorizationScope, cwd: command.cwd,
          sandbox: command.sandbox, model: command.model ?? null, approvalPolicy: command.approvalPolicy }) ||
          !await options.allowedRuntimeCwd?.(command.projectId, command.cwd)) {
          throw new DomainError("FORBIDDEN", "执行职责、范围、目录与权限须与项目授权完全一致。");
        }
        if(command.reasoningEffort){
          if(!await options.service.getOperation(principal,command.projectId,command.operationId))
            await requireActiveModel(command.model ?? null,await options.service.roleRuntimeProvider(principal,command.projectId,command.roleId),command.reasoningEffort);
        }else if(!dynamic){
          await requireActiveModel(command.model!,await options.service.roleRuntimeProvider(principal,command.projectId,command.roleId));
        }
        // Judged last, after authorization, and only for a new request: a replay of a journalled reservation was decided when it was first made.
        // The gate asks about the replay only once it knows the rules are on, so with no staffing section this path reads nothing more than before.
        if(!dynamic&&options.staffingGate)
          bypassedStaffingChecks = await options.staffingGate(principal,command,async()=>Boolean(await options.service.getOperation(principal,command.projectId,command.operationId)));
      }
      // Closing is a reviewer request; the runner archives under the original Session grant.
      if (command.type === "runtime.session.executionProfile.revise" &&
        !await options.service.getOperation(principal,command.projectId,command.operationId)) {
        const session=await options.service.getRuntimeSession(principal,command.projectId,command.sessionId);
        if(command.reasoningEffort || session.executionProfile?.revision.model!==command.model){
          if(!options.runtime)throw new DomainError("RUNTIME_READ_UNAVAILABLE","原生执行服务不可读，未保存新配置；请恢复连接后重试。");
          await options.runtime.preflightExecutionProfileRevision(principal,command);
        }
        if(command.reasoningEffort){
          const current=await catalog(sessionProvider(session));
          const listed=current.status==="available"?current.options?.find(option=>option.model===command.model):undefined;
          if(listed&&listed.supportedReasoningEfforts.length&&!listed.supportedReasoningEfforts.includes(command.reasoningEffort))
            throw new DomainError("REASONING_EFFORT_UNSUPPORTED","该模型当前未列出所选思考强度，未保存新配置。");
        }
      }
      if (command.type === "runtime.run.reserve") {
        const session = await options.service.getRuntimeSession(principal, command.projectId, command.sessionId);
        const dynamic = await options.isDynamicSession?.(command.projectId,command.sessionId);
        if (dynamic ? !await options.authorizeDynamicRun?.(principal,command,session) :
          !await options.hasRuntimeGrant?.({ projectId: command.projectId, actorId: principal.actorId,
          roleId: session.roleId, authorizationScope: session.authorizationScope, cwd: session.cwd,
          sandbox: session.sandbox, model: session.executionProfile?.revision.model??session.model,
          approvalPolicy: session.approvalPolicy })) {
          if (!await options.authorizeDynamicRun?.(principal, command, session))
          throw new DomainError("FORBIDDEN", "当前请求者未获该职责和范围的执行授权。");
        }
        if(!dynamic)await requireActiveModel(session.executionProfile?.revision.model??session.model,sessionProvider(session));
        try {
          await options.requireRunRecipient?.(principal, command, session);
        } catch (error) {
          // A stale assignment must not mask the shared delivery guard. Let the command
          // re-check it after the guard's exact continuation/rework allowances.
          if (!(error instanceof DomainError && error.code === "ASSIGNMENT_STALE")) throw error;
        }
      }
    }
    if (command.type === "schedule.create" || (command.type === "schedule.revise" && command.state === "active")) {
      const principal = who(request.principal);
      if (!hasPermission(principal, command.projectId, "management") ||
        !callerSchedulingGrants(command.projectId, principal.actorId).some(grant =>
          grant.scopeId === command.authorization.scopeId && grant.roleId === command.authorization.roleId)) {
        throw new DomainError("FORBIDDEN", "当前身份没有此项目、范围和职责的日程授权。");
      }
    }
    await options.service.checkRequiredLines?.(command); // optional: unit-test doubles of the service do not implement it
    const result = command.type === "session.message.manualStop"
      ? await options.manualStop!.execute(who(request.principal),command)
      : await options.service.execute(who(request.principal), command, bypassedStaffingChecks, undefined, undefined, true);
    if (result.status === "applied") try { options.onCommandApplied?.(command, who(request.principal)); } catch { /* a nudge never fails the command */ }
    if (result.status === "applied" && options.recordCommandOrigin) {
      try { await options.recordCommandOrigin(command, who(request.principal), request.headers); }
      catch (error) { request.log.warn({ code: "TASK_ORIGIN_NOT_RECORDED", err: error instanceof Error ? error.message.slice(0, 200) : String(error) }, "origin not recorded"); }
    }
    return reply.code(result.status === "applied" ? 200 : errorStatus(result.code)).send(result);
  });
  app.get("/api/projects/:projectId", async (request): Promise<ProjectReading> => {
    const projectId = params(request.params).projectId!, project = await options.service.getProject(who(request.principal), projectId);
    return { ...project, timeZone: await options.projectTimeZone?.(projectId) ?? null };
  });
  app.get("/api/projects/:projectId/team", request =>
    options.service.getTeam(who(request.principal), params(request.params).projectId!));
  app.get("/api/projects/:projectId/flows", request =>
    options.service.getFlows(who(request.principal), params(request.params).projectId!));
  app.get("/api/projects/:projectId/role-settings", request =>
    options.service.getRoleSettings(who(request.principal), params(request.params).projectId!));
  const handoffLimit = z.coerce.number().int().min(1).max(100).default(50);
  app.get("/api/projects/:projectId/handoffs/inbox", request => {
    const { cursor, limit } = z.strictObject({ cursor: idSchema.optional(), limit: handoffLimit }).parse(request.query);
    return options.service.listPersonalHandoffs(who(request.principal), params(request.params).projectId!, cursor ?? null, limit);
  });
  app.get("/api/projects/:projectId/tasks/:id/handoffs", request => {
    const { projectId, id } = z.strictObject({ projectId: idSchema, id: idSchema }).parse(request.params);
    const { cursor, limit } = z.strictObject({ cursor: z.coerce.number().int().positive().optional(), limit: handoffLimit }).parse(request.query);
    return options.service.getHandoffHistory(who(request.principal), projectId, id, cursor ?? null, limit);
  });
  // Session lines (DEC-045 Q1): each line with its waiting entries, and the ordered line events for the scheduling board.
  app.get("/api/projects/:projectId/session-lines", async request => {
    const p = z.strictObject({ projectId: idSchema }).parse(request.params);
    const q = z.strictObject({ includeEnded: z.enum(["true", "false"]).optional() }).parse(request.query);
    const principal = who(request.principal);
    const lines = await options.service.listSessionLines(principal, p.projectId);
    return { lines: await Promise.all(lines.map(async line => ({ ...line,
      entries: await options.service.listSessionLineEntries(principal, p.projectId, line.sessionId, q.includeEnded === "true") }))) };
  });
  app.get("/api/projects/:projectId/session-lines/events", async request => {
    const p = z.strictObject({ projectId: idSchema }).parse(request.params);
    const q = z.strictObject({ after: z.coerce.number().int().nonnegative().default(0), limit: z.coerce.number().int().min(1).max(500).default(100),
      sessionId: idSchema.optional() }).parse(request.query);
    const events = await options.service.listSessionLineEvents(who(request.principal), p.projectId, q.after, q.limit, q.sessionId);
    return { events, nextAfter: events.at(-1)?.seq ?? q.after };
  });
  const sessionStallVisibility = async (principal: Principal, projectId: string): Promise<SessionStallVisibility | undefined> => {
    if (principal.identityKind === "human" && hasPermission(principal, projectId, "session") &&
        await options.isSessionAttentionOwner?.(projectId, principal.actorId)) {
      return { sessionIds: principal.sessionIds };
    }
    return undefined;
  };
  if (options.decisionsForMe) app.get("/api/projects/:projectId/decisions-for-me", async request => {
    const p = z.strictObject({ projectId: idSchema }).parse(request.params);
    const principal = who(request.principal);
    await options.service.getProject(principal, p.projectId);
    const decisions = await options.decisionsForMe!(p.projectId, principal, hasAnyDecisionAuthority(principal, p.projectId));
    // A Turn waiting on a question is blocked until it is answered; answering uses session.input.reply, as on the Session's own page.
    const asked = options.nativeInputs ? await options.nativeInputs.sessionQuestions(principal, p.projectId) : [];
    // A list carries no ID for the gate to exchange: questions of a Session somebody else opened are left out here.
    const others = new Set(asked.length ? await ownSessions?.hidden(p.projectId, asked.map(item => item.sessionId), principal.actorId) : []);
    const waiting = asked.filter(item => !others.has(item.sessionId));
    // What waits for the person is given whether or not it can be read who that is, and what is wrong outside: without it, it is not known.
    const troublesForOwner = async () => principal.identityKind === "human" && await options.isSessionAttentionOwner?.(p.projectId, principal.actorId) ? options.outsideTroubles!(p.projectId) : undefined;
    const outsideTroubles = options.outsideTroubles ? await troublesForOwner().catch(() => undefined) : undefined;
    const withQuestions = { ...decisions, ...(waiting.length ? { sessionQuestions: waiting } : {}), ...(outsideTroubles ? { outsideTroubles } : {}) };
    const visibility = await sessionStallVisibility(principal, p.projectId);
    if (visibility && options.ownerSessionAttention) {
      return { ...withQuestions, sessionAttention: await options.ownerSessionAttention(p.projectId, visibility.sessionIds) };
    }
    return withQuestions;
  });
  // Everything handed over and waiting for real use (DEC-073): one read for "what should be used by now".
  app.get("/api/projects/:projectId/live-use", async request => {
    const { projectId } = z.strictObject({ projectId: idSchema }).parse(request.params);
    return options.service.liveUseWaiting(who(request.principal), projectId);
  });
  if (options.decisionRequestsWaitingAt) app.get("/api/projects/:projectId/decision-requests/waiting-at", async request => {
    const { projectId } = z.strictObject({ projectId: idSchema }).parse(request.params);
    const query = z.strictObject({ asOf: z.iso.datetime({ offset: true }), requestedBy: z.string().trim().min(1).max(240),
      requestedFrom: z.string().trim().min(1).max(240), after: idSchema.optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(request.query);
    const principal = who(request.principal);
    await options.service.getProject(principal, projectId);
    if (Date.parse(query.asOf) > Date.now()) throw new DomainError("INVALID_WINDOW", "The cutoff must have passed");
    const { after, ...window } = query;
    const found = await options.decisionRequestsWaitingAt!(projectId, principal, { ...window, ...(after ? { after } : {}) });
    if (!found) throw new DomainError("NOT_FOUND", "Decision requests were not found");
    return found;
  });
  if (options.decisionRequest) app.get("/api/projects/:projectId/decision-requests/:requestId", async request => {
    const p = z.strictObject({ projectId: idSchema, requestId: idSchema }).parse(request.params);
    const principal = who(request.principal);
    await options.service.getProject(principal, p.projectId);
    const found = await options.decisionRequest!(p.projectId, principal, p.requestId);
    if (!found) throw new DomainError("NOT_FOUND", "Decision request was not found");
    return found;
  });
  if (options.messageGroups) app.get("/api/projects/:projectId/message-groups", async request => {
    const p = z.strictObject({ projectId: idSchema }).parse(request.params);
    await options.service.getProject(who(request.principal), p.projectId);
    return options.messageGroups!(p.projectId);
  });
  app.get("/api/projects/:projectId/session-preparation/:sessionId", async request => {
    const p=z.strictObject({projectId:z.uuid(),sessionId:z.uuid()}).parse(request.params);
    const q=z.strictObject({roleId:z.uuid(),cwd:z.string().optional(),authorizationScope:z.string().optional(),
      model:z.string().optional()}).parse(request.query);
    const principal=who(request.principal);
    if(!hasDecisionAuthority(principal,p.projectId,"session"))throw new DomainError("FORBIDDEN","Session preparation requires Session decision authority");
    await options.service.getProject(principal,p.projectId);
    const role=await options.service.getRole(principal,p.projectId,q.roleId);
    const roleStands=await takesNewWork(role,{getLastStandingRevision:id=>options.service.getLastStandingRoleRevision(principal,p.projectId,id)});
    let session:RuntimeSessionRecord|null=null;
    try { session=await options.service.getRuntimeSession(principal,p.projectId,p.sessionId); }
    catch(error){ if(!(error instanceof DomainError && error.code==="NOT_FOUND"))throw error; }
    if(session && (session.roleId!==q.roleId||session.actorId!==principal.actorId))
      throw new DomainError("SESSION_SCOPE_MISMATCH","Existing Session belongs to another Role or requester");
    const cwd=session?.cwd??q.cwd,authorizationScope=session?.authorizationScope??q.authorizationScope;
    if(!cwd||!authorizationScope)throw new DomainError("PREPARATION_PROFILE_REQUIRED","New Session needs cwd and authorizationScope");
    const config=await options.sessionPreparation?.({projectId:p.projectId,sessionId:p.sessionId,roleId:q.roleId,
      sessionActorId:principal.actorId,cwd,authorizationScope,model:session?.model??q.model??null});
    if(!config)throw new DomainError("PREPARATION_UNAVAILABLE","Session preparation is unavailable");
    const selectedModel=session?.model??q.model??null;
    const matchingEnvironment=callerGrants(p.projectId,principal.actorId).filter(g=>g.roleId===q.roleId&&
      g.authorizationScope===authorizationScope&&g.cwd===cwd&&g.sandbox==="danger-full-access"&&
      (g.approvalPolicy??"never")==="never");
    const modelAuthorized=!matchingEnvironment.length||matchingEnvironment.some(g=>grantAllowsModel(g,selectedModel));
    const runtimeProvider=session?sessionProvider(session):await options.service.roleRuntimeProvider(principal,p.projectId,q.roleId);
    const modelCatalog=await catalog(runtimeProvider);
    const bindings=await options.service.listRoleSessionBindings(principal,p.projectId,q.roleId);
    const bound=bindings.some(value=>value.sessionId===p.sessionId);
    const profile=session?await options.service.getRuntimeSessionProfile(principal,p.projectId,p.sessionId):null;
    let recovery:Awaited<ReturnType<WorkflowService["getSessionRecovery"]>>|null=null;
    let recoveryUnavailable=false;
    if(session)try {recovery=await options.service.getSessionRecovery(principal,p.projectId,p.sessionId);}
    catch(error){if(error instanceof DomainError&&error.code==="RECOVERY_UNAVAILABLE")recoveryUnavailable=true;else throw error;}
    const executionProfile=session?.executionProfile??recovery?.executionProfile??null;
    const actualFull=!!session&&session.sandbox==="danger-full-access"&&session.approvalPolicy==="never";
    const activationReady=!executionProfile||executionProfile.activationState==="active"&&
      executionProfile.activeRevisionId===executionProfile.revision.revisionId&&
      executionProfile.revision.sandbox==="danger-full-access"&&executionProfile.revision.approvalPolicy==="never"&&
      executionProfile.revision.cwd===session?.cwd&&
      executionProfile.revision.authorizationScope===session.authorizationScope&&
      executionProfile.revision.model===session.model;
    const recoveryReady=!!recovery&&!recovery.partial&&recovery.gate?.phase==="open";
    const missing=[...(!config.runtimeAvailable?["runtime_unavailable"]:[]),
      ...(!session&&!selectedModel?["model_selection_required"]:[]),
      ...(!config.grantReady?[modelAuthorized?"runtime_grant":"model_not_authorized"]:[]),...(!config.cwdReady?["cwd"]:[]),
      ...(!session&&modelCatalog.status==="unavailable"?["model_catalog_unavailable"]:[]),
      ...(!session&&modelCatalog.status==="empty"?["model_catalog_empty"]:[]),
      ...(!session&&selectedModel&&modelCatalog.status==="available"&&!modelCatalog.models.includes(selectedModel)?["model_not_active"]:[]),
      ...(!config.roleActorId?["role_actor"]:[]),...(!config.materialCli?["material_cli"]:
        !config.materialCli.ready?["material_cli_incompatible"]:[]),
      // A Session's own materialCli entry names who signs for that Session and wins over the Role's actor (resolveLineRecipient): the
      // Role-level equality only applies when the Session has no entry of its own, and an exact entry must name a current project writer.
      ...(config.materialCli&&!config.materialCli.exact&&config.roleActorId&&config.materialCli.actorId!==config.roleActorId?["material_cli_actor_mismatch"]:[]),
      ...(config.materialCli?.exact&&config.materialCli.writer===false?["material_cli_actor_not_writer"]:[]),
      ...(!config.skills.length?["role_skill"]:[]),
      // A Session it already has goes on by what was accepted last; one more is bound only to a Role with nothing left to decide (role.bindSession).
      ...(!roleStands||!bound&&role.state!=="trial"&&role.state!=="active"?["role_inactive"]:[]),
      ...(session&&!actualFull?["session_execution_profile_restricted"]:[]),
      ...(session&&!activationReady?[`execution_profile_${executionProfile!.activationState}`]:[]),
      ...(session&&!recoveryReady?[recoveryUnavailable||!recovery?.gate?"recovery_unavailable":
        recovery.partial?"recovery_partial":`recovery_${recovery.gate.phase}`]:[]),
      ...(session?.state==="unknown"?["session_unknown"]:[]),
      ...(session&&session.state==="ready"&&!bound?["role_binding"]:[]),
      ...(session&&session.state==="ready"&&!profile?.displayName?.trim()?["display_profile"]:[])];
    return {projectId:p.projectId,sessionId:p.sessionId,roleId:q.roleId,roleVersion:role.version,roleRevisionId:role.currentRevisionId,runtimeProvider,
      roleState:role.state,responsibility:{goal:role.proposal.goal,independentResponsibility:role.proposal.independentResponsibility,
        workflow:role.proposal.workflow,handoffBoundary:role.proposal.handoffBoundary},
      session:session?{state:session.state,version:session.version,actorId:session.actorId,cwd:session.cwd,
        authorizationScope:session.authorizationScope,model:session.model,observedModel:session.observedModel??null,
        observedProvider:session.observedProvider??null,sandbox:session.sandbox,
        approvalPolicy:session.approvalPolicy,nativeThreadId:session.nativeThreadId,nativeSessionId:session.nativeSessionId,
        operationId:session.operationId}:null,
      profile:profile?{version:profile.version,displayName:profile.displayName,purpose:profile.purpose}:null,
      bound,config,modelCatalog:{status:modelCatalog.status,error:modelCatalog.error,observedAtUtc:modelCatalog.observedAtUtc},
      missing,
      /** For each code in `missing`: the private-configuration key, a fix to copy, and whether a restart is needed. */
      missingDetails:sessionPreparationHints(missing,{projectId:p.projectId,roleId:q.roleId,sessionActorId:principal.actorId,
        authorizationScope,cwd,model:selectedModel,roleActorState:config.roleActorState??(config.roleActorId?"ready":"no_entry"),
        roleActorConfiguredId:config.roleActorConfiguredId??config.roleActorId,materialCliActorId:config.materialCli?.actorId??null,
        roleActorId:config.roleActorId}),
      recovery:recovery?{gate:recovery.gate,partial:recovery.partial,nextAction:recovery.nextAction}:null,
      executionProfile:executionProfile?{revision:executionProfile.revision,activationState:executionProfile.activationState,
        activeRevisionId:executionProfile.activeRevisionId,activationOperationId:executionProfile.activationOperationId}:null,
      readyForTasks:!!session&&session.state==="ready"&&bound&&!!profile?.displayName?.trim()&&missing.length===0,
      communication:{taskDiscussion:"available",nativeLeadMessage:"unverified",nextAction:"Use the Task discussion and confirm native communication in the actual host"},
      nameSync:"Saved profile is visible; native Thread name requires the runner's independent sync check",
      emptyThreadVisibility:"Native Desktop list may filter Threads without a first message; no message is created by preparation"};
  });
  app.get("/api/projects/:projectId/roles/:roleId/runtime", async request => {
    const p=z.strictObject({projectId:z.uuid(),roleId:z.uuid()}).parse(request.params);
    if(!options.roleRuntimeView)throw new DomainError("CAPABILITY_UNAVAILABLE","Role runtime view is unavailable");
    return options.roleRuntimeView(who(request.principal),p.projectId,p.roleId.toLowerCase());
  });
  app.get("/api/projects/:projectId/role-skills", async request => {
    const { projectId } = z.strictObject({ projectId: z.uuid() }).parse(request.params);
    if (!options.teamSkills) throw new DomainError("CAPABILITY_UNAVAILABLE", "Role skills are unavailable");
    return options.teamSkills(who(request.principal), projectId);
  });
  app.get("/api/projects/:projectId/merge-review", async request => {
    const { projectId } = z.strictObject({ projectId:z.uuid() }).parse(request.params);
    const { repository, pr } = z.strictObject({ repository:z.string().regex(/^[\w.-]+\/[\w.-]+$/), pr:z.coerce.number().int().positive() }).parse(request.query);
    await options.service.getProject(who(request.principal), projectId);
    if (!options.mergeReviewFacts) throw new DomainError("CAPABILITY_UNAVAILABLE", "Merge review records are unavailable");
    return options.mergeReviewFacts(projectId, repository.toLowerCase(), pr);
  });
  app.get("/api/projects/:projectId/roles/:roleId/standing", async request => {
    const p=z.strictObject({projectId:z.uuid(),roleId:z.uuid()}).parse(request.params);
    const q=z.strictObject({days:z.coerce.number().int().min(1).max(90).default(7)}).parse(request.query);
    if(!options.roleStanding)throw new DomainError("CAPABILITY_UNAVAILABLE","Role standing is unavailable");
    return options.roleStanding(who(request.principal),p.projectId,p.roleId.toLowerCase(),q.days);
  });
  app.get("/api/projects/:projectId/task-methods", async request => {
    const p=z.strictObject({projectId:z.uuid()}).parse(request.params);
    if(!isProjectMember(who(request.principal),p.projectId))throw new DomainError("FORBIDDEN","Project membership is required");
    let items:Awaited<ReturnType<NonNullable<typeof options.taskMethods>>>=[],rules,itemsUnread=false;
    // The code's own pages come from its source, the project's rules from its documents: one that cannot be read does not take the other along.
    try {items=await options.taskMethods?.(p.projectId)??[];} catch (error) {if(configurationUnknown(error))throw error;itemsUnread=true;}
    try {rules=await options.workRules?.(p.projectId)??[];}
    catch (error) {if(configurationUnknown(error))throw error;throw new DomainError("FIXED_SOURCE_UNAVAILABLE","The project's rules could not be read");}
    return {items,...(itemsUnread?{itemsUnread:true}:{}),...(rules.length?{rules}:{})};
  });
  app.get("/api/projects/:projectId/roles/:roleId/skills/:name", async request => {
    const p=z.strictObject({projectId:z.uuid(),roleId:z.uuid(),name:z.string().regex(/^[A-Za-z0-9_-]+$/)}).parse(request.params);
    const q=z.strictObject({commit:z.string().regex(/^[a-f0-9]{40}$/),hash:z.string().regex(/^[a-f0-9]{64}$/)}).parse(request.query);
    const principal=who(request.principal);
    await options.service.getRole(principal,p.projectId,p.roleId);
    let skill;
    try {skill=await options.readRoleSkill?.(p.projectId,p.roleId,p.name,q.commit,q.hash);}
    catch {throw new DomainError("FIXED_SOURCE_UNAVAILABLE","Fixed Role skill or its linked source is unavailable");}
    if(!skill)throw new DomainError("NOT_FOUND","Role skill is not configured");
    return skill;
  });
  app.get("/api/projects/:projectId/roles/:roleId/skills/:name/source",async request=>{
    const p=z.strictObject({projectId:z.uuid(),roleId:z.uuid(),name:z.string().regex(/^[A-Za-z0-9_-]+$/)}).parse(request.params);
    const q=z.strictObject({path:z.string().min(1).max(512),via:z.string().min(1).max(4096),
      commit:z.string().regex(/^[a-f0-9]{40}$/),
      hash:z.string().regex(/^[a-f0-9]{64}$/)}).parse(request.query);
    const principal=who(request.principal);
    await options.service.getRole(principal,p.projectId,p.roleId);
    let source;
    try {source=await options.readRoleSkillSource?.(p.projectId,p.roleId,p.name,q.path,q.via,q.commit,q.hash);}
    catch {throw new DomainError("FIXED_SOURCE_UNAVAILABLE","Fixed linked source or its source trail is unavailable");}
    if(!source)throw new DomainError("NOT_FOUND","Role skill source is not configured");
    return source;
  });
  app.get("/api/projects/:projectId/scheduling/status", async request => {
    const projectId = params(request.params).projectId!;
    const principal = who(request.principal);
    await options.service.getProject(principal, projectId);
    const status = options.scheduling?.status() ?? { state: "disabled", lastTickAt: null, lastError: null, lastCreated: 0 };
    return { ...status, grants: status.state === "disabled" ? [] : callerSchedulingGrants(projectId, principal.actorId) };
  });
  app.get("/api/projects/:projectId/runtime", async request => {
    const projectId = params(request.params).projectId!;
    const principal = who(request.principal);
    await options.service.getProject(principal, projectId);
    // The state of the engine is told while that section is wrong; whoever asks to do something is told that it is.
    const grants = orWithout(() => callerGrants(projectId, principal.actorId), []);
    return { ...(options.runtime?.status(projectId) ?? { available: false, error: "尚未配置 Codex 执行服务", faults: [] }),
      configured: !!options.runtime, allowedCwds: [...new Set(grants.map(grant => grant.cwd))], grants };
  });
  app.get("/api/projects/:projectId/runtime/models", async request => {
    const projectId=params(request.params).projectId!,principal=who(request.principal);
    const query=z.strictObject({provider:runtimeProviderSchema.optional()}).parse(request.query);
    await options.service.getProject(principal,projectId);
    const provider=query.provider??options.service.runtimeProviderSettings().defaultProvider;
    const current=await catalog(provider);
    const fullGrants=callerGrants(projectId,principal.actorId).filter(g=>g.sandbox==="danger-full-access"&&
      (g.approvalPolicy??"never")==="never"&&g.networkAccess!==false);
    const allowed=new Set(fullGrants.flatMap(grantModels));
    // The engine goes by the exact name: with `codex/x` in its catalog it does not know `x`. Without a catalog nobody can say.
    let inUseNotListed:string[]|null=null;
    if(provider==="codex"&&current.status==="available"){
      const using=(await options.service.listRuntimeSessions(principal,projectId)).filter(s=>
        s.state==="ready"&&sessionProvider(s)===provider&&s.actualModel&&!current.models.includes(s.actualModel));
      const hidden=new Set(using.length?await ownSessions?.hidden(projectId,using.map(s=>s.id),principal.actorId):[]);
      inUseNotListed=[...new Set(using.filter(s=>!hidden.has(s.id)).map(s=>s.actualModel!))].sort();
    }
    return {...current,...(inUseNotListed?{inUseNotListed}:{}),provider,models:current.status==="available"?current.models:[],
      options:current.status==="available"?current.options?.filter(option=>allowed.has(option.model))??[]:[],
      authorizedModels:[...allowed],
      modelStatus:current.status==="available"?current.models.map(model=>({model,authorized:allowed.has(model)})):[],
      environments:fullGrants.map(g=>({roleId:g.roleId,authorizationScope:g.authorizationScope,
        cwd:g.cwd,configuredModel:g.model??null,models:current.status==="available"?
          current.models.filter(model=>grantAllowsModel(g,model)):[]}))};
  });
  app.get("/api/projects/:projectId/runtime/provider-holds", async request =>
    options.service.listProviderHolds(who(request.principal), params(request.params).projectId!));
  app.get("/api/projects/:projectId/runtime/leader-recipient-alert", async request => {
    const projectId = params(request.params).projectId!;
    await options.service.getProject(who(request.principal), projectId);
    return { alert: await options.leaderRecipientAlert?.(projectId) ?? null };
  });
  app.get("/api/projects/:projectId/runtime/disk-space", async request => {
    await options.service.getProject(who(request.principal), params(request.params).projectId!);
    const minimumBytes = minimumFreeBytes(process.env.EVOLOOP_MIN_FREE_GIB);
    const availableBytes = await statfs(process.cwd()).then(({ bavail, bsize }) => bavail * bsize, () => null);
    return { availableBytes, minimumBytes } satisfies HostDiskSpace;
  });
  if (options.clientErrors) {
    // Any caller who may read the project may leave and read these: the page that broke may be a read-only viewer's. The body is strict, bounded and redacted before it is stored.
    app.post("/api/projects/:projectId/client-errors", async request => {
      const projectId = params(request.params).projectId!;
      await options.service.getProject(who(request.principal), projectId);
      const result = await options.clientErrors!.record(projectId, who(request.principal).actorId, clientRenderErrorSchema.parse(request.body));
      return { id: result.record.id, recordedAt: result.record.recordedAt, duplicate: result.duplicate };
    });
    app.get("/api/projects/:projectId/client-errors", async request => {
      const projectId = params(request.params).projectId!;
      await options.service.getProject(who(request.principal), projectId);
      const limit = z.strictObject({ limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(request.query).limit;
      return { items: await options.clientErrors!.list(projectId, limit) };
    });
  }
  if (options.sessionAttention) app.get("/api/projects/:projectId/session-attention", async request => {
    const projectId = params(request.params).projectId!;
    const principal = who(request.principal);
    await options.service.getProject(principal, projectId);
    return options.sessionAttention!(projectId, await sessionStallVisibility(principal, projectId));
  });
  app.get("/api/projects/:projectId/runtime/sessions", async request => {
    const projectId = params(request.params).projectId!;
    // The owner's own Sessions are listed by the own-sessions routes, not among the team's.
    const sessions = (await options.service.listRuntimeSessions(who(request.principal), projectId))
      .filter(session => !isOwnSessionScope(session.authorizationScope));
    return withSessionDispatch(options.sessionUsability, projectId, sessions, session => session.id, (session, judged) => ({ ...session, ...judged }));
  });
  app.get("/api/projects/:projectId/runtime/sessions/:id", async request => {
    const p = params(request.params);
    return options.service.getRuntimeSession(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/runtime/usage", async request => {
    const p = params(request.params);
    const query = z.strictObject({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(request.query);
    if (!options.usage) throw new DomainError("USAGE_UNAVAILABLE", "Usage accounting is unavailable");
    const config = await options.usageBudget?.() ?? null;
    const contextConfig = await options.contextBudget?.() ?? null;
    const principal = who(request.principal);
    const overview = await options.usage.overview(principal, p.projectId!, query.from, query.to,
      config?.timeZone ?? "UTC", config, contextConfig);
    // Somebody else's own Session is counted in the totals above, and not listed.
    const hidden = new Set(await ownSessions?.hidden(p.projectId!, overview.sessions.map(session => session.sessionId), principal.actorId));
    return hidden.size ? { ...overview, sessions: overview.sessions.filter(session => !hidden.has(session.sessionId)) } : overview;
  });
  app.get("/api/projects/:projectId/subscriptions/today", async request => {
    if (!options.subscriptions) throw new DomainError("CAPABILITY_UNAVAILABLE", "The subscriptions are not read here");
    return options.subscriptions.read(who(request.principal), z.uuid().parse(params(request.params).projectId));
  });
  app.get("/api/projects/:projectId/runtime/sessions/:id/recovery", async request => {
    const p=params(request.params), principal=who(request.principal);
    const view=await options.service.getSessionRecovery(principal,p.projectId!,p.id!);
    // Whether this reader's interrupt would be taken: the check the command itself passes. A client offers no stop to who would be refused.
    // The reading itself never fails for it: what could not be told is left unsaid.
    const mayInterrupt=await messageRecoverySession(principal,p.projectId!,p.id!,true).then(()=>true,error=>error instanceof DomainError?false:undefined);
    return mayInterrupt===undefined?view:{...view,mayInterrupt};
  });
  app.post("/api/projects/:projectId/runtime/sessions/:id/compactions", async request => {
    const p=z.strictObject({projectId:z.uuid(),id:z.uuid()}).parse(request.params);
    if(!options.compaction)throw new DomainError('CAPABILITY_UNAVAILABLE','Compaction maintenance is unavailable');
    return options.compaction.start(who(request.principal),p.projectId,p.id,runtimeCompactionIntentSchema.parse(request.body));
  });
  app.get("/api/projects/:projectId/runtime/compactions/:id", async request => {
    const p=z.strictObject({projectId:z.uuid(),id:z.uuid()}).parse(request.params);
    if(!options.compaction)throw new DomainError('CAPABILITY_UNAVAILABLE','Compaction maintenance is unavailable');
    return options.compaction.read(who(request.principal),p.projectId,p.id);
  });
  app.post("/api/projects/:projectId/runtime/compactions/:id/reconcile", async request => {
    const p=z.strictObject({projectId:z.uuid(),id:z.uuid()}).parse(request.params);
    z.strictObject({}).parse(request.body??{});
    if(!options.compaction)throw new DomainError('CAPABILITY_UNAVAILABLE','Compaction maintenance is unavailable');
    return options.compaction.reconcile(who(request.principal),p.projectId,p.id);
  });
  if (options.allocationRelations) registerAllocationRelationRoutes(app, options.allocationRelations);
  const troublesOf = (projectId: string, target: ObservedSession["target"]): Pick<ObservedSession, "troubles"> => {
    const troubles = target.kind === "owned" ? options.engineTroubles?.of(projectId, target.sessionId) : null;
    return troubles?.length ? { troubles } : {};
  };
  if (options.sessionWork) registerSessionWorkRoutes(app, options.sessionWork, (principal, projectId, session) => ({
    ...session, ...troublesOf(projectId, session.target), capabilities: { ...session.capabilities,
      send: options.sessionMessages && session.target.kind === "owned" &&
        mayAccessSession(principal, projectId, session.target.sessionId) ? session.capabilities.send : {
        available: false, mode: "unavailable", reason: session.target.kind === "owned" &&
          !mayAccessSession(principal, projectId, session.target.sessionId)
          ? "当前身份只有读取权限，不能保存消息。" : "此服务尚未启用消息持久化入口。",
      } },
  }), async (principal, projectId, session) => ({
    ...session, capabilities: { ...session.capabilities,
      ordinaryExecution: options.messageExecution
        ? await options.messageExecution(principal, projectId, session)
        : { state: "unknown", reasonCode: "EXECUTION_STATUS_UNAVAILABLE",
          reason: "此服务未提供普通消息执行状态；可保存不代表能够自动回复。", observedAt: new Date().toISOString() },
    },
  }), async (principal, projectId, snapshot) => {
    const nativeObservation = options.nativeObservation && snapshot.session.target.kind === "owned"
      ? publicNativeObservationView(await options.nativeObservation.get(projectId, snapshot.session.target.sessionId),
        mayAccessSession(principal, projectId, snapshot.session.target.sessionId)) : null;
    const usage = nativeObservation?.usage;
    const metric = (name: "inputTokens" | "outputTokens") => ({ ...snapshot.resources[name],
      value: usage!.total[name], source: "owned-native-event:thread/tokenUsage/updated", unit: "tokens", scope: "session" as const,
      observedAt: usage!.observedAt, interval: null,
      unavailableReason: usage!.total[name] === null ? "原生未提供该用量。" :
        nativeObservation!.freshness === "stale" ? "原生观察已过期，保留最后累计读数。" : null });
    return { ...snapshot,
    ...(options.nativeObservation ? { nativeObservation } : {}),
    ...(usage ? { resources: { ...snapshot.resources, inputTokens: metric("inputTokens"), outputTokens: metric("outputTokens") } } : {}),
    ...(options.nativeInputs && snapshot.session.target.kind === "owned" ? {
      nativeInputRequests: await options.nativeInputs.views(principal, projectId, snapshot.session.target.sessionId),
    } : {}),
    session: (await dispatchOfSessions(options.sessionUsability, projectId, [snapshot.session]))[0]!,
    };
  }, (projectId, sessions) => dispatchOfSessions(options.sessionUsability, projectId, sessions));
  if (options.sessionWork && options.sessionMessages) registerSessionMessageRoutes(app, {
    workflow: options.service, observation: options.sessionWork, messages: options.sessionMessages,
    ...(options.senderClassResolver ? { senderClassResolver: options.senderClassResolver } : {}), readOnly: !!options.newerMigrations?.length,
  });
  if (options.directInput) registerDirectInputRoutes(app, options.directInput);
  if (options.seats) registerSeatRoutes(app, options.seats, options.taskOrigins
    ? (principal, projectId, messageId, headers) => recordSeatSender(principal, projectId, messageId, headers, options.taskOrigins!(projectId), new Date().toISOString())
    : undefined);
  if (options.ownSessions) registerOwnSessionRoutes(app, options.ownSessions, options.ownSessionQuestions, options.ownSessionReviews, options.pullRequestFixes);
  if (options.chatMedia) registerChatMediaRoutes(app, options.chatMedia);
  if (options.scene) registerSceneRoutes(app, options.scene);
  if (options.connectorRoutes) registerConnectorRouteReads(app, options.service, options.connectorRoutes,
    options.canWrite ?? (() => true), options.connectorDeliveries, options.connectorSources,
    options.canActivateConnectorRoute, options.connectorBlockage);
  app.get("/api/projects/:projectId/session-messages/:id/manual-stop-preview", async request => {
    const {projectId,id}=z.strictObject({projectId:z.uuid(),id:z.uuid()}).parse(request.params);
    const principal=who(request.principal);
    if (!hasDecisionAuthority(principal, projectId, "session"))
      throw new DomainError("FORBIDDEN", "普通消息恢复需要本项目 Session 决定权限。");
    if (!options.manualStop || !options.sessionMessages)
      throw new DomainError("MANUAL_STOP_UNAVAILABLE", "当前 owner 未提供首次维护交接核验入口。");
    const detail=await options.sessionMessages.detail(projectId,id);
    if (detail.message.target.kind!=="owned" || !detail.processing?.nativeTurnId)
      throw new DomainError("MANUAL_STOP_BINDING_CHANGED", "原消息未精确绑定可读取的原生 Turn。");
    const session=await messageRecoverySession(principal,projectId,detail.message.target.sessionId);
    return {messageId:id,messageVersion:detail.message.version,processingId:detail.processing.id,
      processingVersion:detail.processing.version,
      preview:await options.manualStop.preview(session,detail.processing.nativeTurnId)};
  });
  if (options.sessionTimeline) registerSessionTimelineRoutes(app,options.sessionTimeline,options.runtime);
  app.get("/api/projects/:projectId/runtime/sessions/:id/inputs", async request => {
    const p = z.strictObject({ projectId: z.uuid(), id: z.uuid() }).parse(request.params);
    const principal = who(request.principal);
    await options.service.getRuntimeSession(principal, p.projectId, p.id);
    if (!options.nativeInputs) throw new DomainError("NATIVE_INPUT_UNAVAILABLE", "此服务尚未启用原生提问观察。");
    return { items: await options.nativeInputs.views(principal, p.projectId, p.id), limit: 20 };
  });
  app.get("/api/projects/:projectId/runtime/sessions/:id/observation", async request => {
    const p = z.strictObject({ projectId: z.uuid(), id: z.uuid() }).parse(request.params);
    const principal=who(request.principal);
    await options.service.getRuntimeSession(principal, p.projectId, p.id);
    if (!options.nativeObservation) throw new DomainError("NATIVE_OBSERVATION_UNAVAILABLE", "此服务尚未启用原生进度观察。");
    return publicNativeObservationView(await options.nativeObservation.get(p.projectId, p.id),
      mayAccessSession(principal, p.projectId, p.id));
  });
  app.get("/api/projects/:projectId/session-inputs/:id", async request => {
    const p = z.strictObject({ projectId: z.uuid(), id: z.uuid() }).parse(request.params);
    const principal = who(request.principal);
    await options.service.getProject(principal, p.projectId);
    if (!options.nativeInputs) throw new DomainError("NATIVE_INPUT_UNAVAILABLE", "此服务尚未启用原生提问观察。");
    return options.nativeInputs.one(principal, p.projectId, p.id);
  });
  app.get("/api/projects/:projectId/runtime/sessions/:id/history", async request => {
    const p = params(request.params);
    if (!options.runtime?.status().available) throw new DomainError("RUNTIME_UNAVAILABLE", "执行服务不可用，无法声称历史完整。");
    return options.runtime.history(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/runtime/sessions/:id/events", async request => {
    const p = params(request.params); return options.service.listRuntimeSessionEvents(who(request.principal), p.projectId!, p.id!);
  });
  app.post("/api/projects/:projectId/runtime/recover", async request => {
    const projectId = params(request.params).projectId!;
    const principal = who(request.principal);
    if (!hasDecisionAuthority(principal, projectId, "session")) throw new DomainError("FORBIDDEN", "恢复执行服务需要本项目 Session 决定权限。");
    await options.service.getProject(principal, projectId);
    if (!options.runtime) throw new DomainError("RUNTIME_UNAVAILABLE", "执行服务尚未配置。");
    if (!callerGrants(projectId, principal.actorId).length) throw new DomainError("FORBIDDEN", "当前身份没有本项目的执行恢复授权。");
    if (options.runtime.status().available) return options.runtime.status(projectId);
    await options.runtime.recover();
    return options.runtime.status(projectId);
  });
  app.get("/api/projects/:projectId/runtime/runs", async request => {
    const projectId = params(request.params).projectId!;
    const query = z.object({ taskId: idSchema.optional() }).parse(request.query);
    return options.service.listRuntimeRuns(who(request.principal), projectId, query.taskId);
  });
  app.get("/api/projects/:projectId/runtime/runs/:id", async request => {
    const p = params(request.params), principal = who(request.principal);
    if (request.workerIdentity && p.id !== request.workerIdentity.scope.runId) {
      const gap = await options.workers?.facts(request.workerIdentity).recoveryGap?.();
      if (gap && gap.projectId === p.projectId && gap.loopId === request.workerIdentity.scope.loopId && gap.runId === p.id)
        return options.service.getRuntimeRun(principal, p.projectId!, p.id!);
      if (!options.runtime?.workerFixedRunMetadata) throw new DomainError("FORBIDDEN", "受管固定运行读取不可用。");
      return options.runtime.workerFixedRunMetadata(principal, p.projectId!, p.id!, request.workerIdentity);
    }
    return options.service.getRuntimeRun(principal, p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/runtime/runs/:id/input", async request => {
    const p = params(request.params), principal = who(request.principal);
    const { cursor, limit } = z.strictObject({ cursor: z.coerce.number().int().safe().min(0).optional(),
      limit: z.coerce.number().int().min(1).max(8192).optional() }).parse(request.query);
    const run = await options.service.getRuntimeRun(principal, p.projectId!, p.id!);
    return runInputPage(run, cursor, limit);
  });
  app.get("/api/projects/:projectId/runtime/runs/:id/events", async request => {
    const p = params(request.params); return options.service.listRuntimeEvents(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/runtime/runs/:id/result", async request => {
    const p = params(request.params);
    if (!options.runtime?.status().available) throw new DomainError("RUNTIME_UNAVAILABLE", "执行服务不可用；已保存的运行状态仍可读取。");
    return options.runtime.result(who(request.principal), p.projectId!, p.id!);
  });
  app.post("/api/projects/:projectId/runtime/runs/:id/pre-turn-continue",async request=>{
    const p=params(request.params),principal=who(request.principal);
    const body=preTurnContinueSchema.parse(request.body);
    const session=await options.service.getRuntimeSession(principal,p.projectId!,body.sessionId);
    if(!hasDecisionAuthority(principal,p.projectId!,"session")||
      !await options.hasRuntimeGrant?.({projectId:p.projectId!,actorId:principal.actorId,roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,
        model:session.model,approvalPolicy:session.approvalPolicy}))
      throw new DomainError("FORBIDDEN","exact Session execution review grant required");
    const prior=await options.runtime?.readPreTurnContinuationDecision(p.projectId!,p.id!,principal,body);
    if(prior)return prior;
    if(!options.runtime?.nativeStartsAvailable())throw new DomainError("RUNTIME_UNAVAILABLE","native owner unavailable");
    return options.runtime.approvePreTurnContinuation(p.projectId!,p.id!,principal,body);
  });
  app.post("/api/projects/:projectId/session-messages/:id/pre-turn-continue",async request=>{
    const p=params(request.params),principal=who(request.principal);
    const body=messagePreTurnContinueSchema.parse(request.body);
    if(!options.sessionMessages)
      throw new DomainError("RUNTIME_UNAVAILABLE","message service unavailable");
    await messageRecoverySession(principal,p.projectId!,body.sessionId,true);
    const prior=await options.sessionMessages.readPreTurnContinuationDecision(p.projectId!,p.id!,principal,body);
    if(prior)return prior;
    if(!options.runtime?.nativeStartsAvailable())
      throw new DomainError("RUNTIME_UNAVAILABLE","native owner unavailable");
    await messageRecoverySession(principal,p.projectId!,body.sessionId);
    return options.sessionMessages.approvePreTurnContinuation(p.projectId!,p.id!,principal,body);
  });
  app.get("/api/projects/:projectId/runtime/runs/:id/trace", async request => {
    const p = params(request.params);
    const principal = who(request.principal);
    if (!request.workerIdentity) {
      const run = await options.service.getRuntimeRun(principal, p.projectId!, p.id!);
      if (!mayAccessSession(principal, p.projectId!, run.sessionId))
        throw new DomainError("FORBIDDEN", "读取完整原生工作轨迹需要此 Session 的 Session 权限。");
    }
    if (!options.runtime?.status().available) throw new DomainError("RUNTIME_UNAVAILABLE", "执行服务不可用，无法读取原生工作轨迹。");
    const query = z.object({ cursor: z.string().min(1).max(2048).optional(), turnCursor: z.string().min(1).max(2048).optional() }).parse(request.query);
    return options.runtime.trace(principal, p.projectId!, p.id!, query.cursor, request.workerIdentity ?? undefined, query.turnCursor);
  });
  app.post("/api/projects/:projectId/runtime/runs/:id/reconcile", async request => {
    const p = params(request.params);
    const principal = who(request.principal);
    if (!hasDecisionAuthority(principal, p.projectId!, "session")) {
      throw new DomainError("FORBIDDEN", "重新核对运行需要本项目 Session 决定权限。");
    }
    if (!options.runtime?.status().available) throw new DomainError("RUNTIME_UNAVAILABLE", "执行服务不可用，无法重新读取原生运行。");
    const body = runtimeReconcileSchema.parse(request.body);
    const run = await options.service.getRuntimeRun(principal, p.projectId!, p.id!);
    const session = await options.service.getRuntimeSession(principal, p.projectId!, run.sessionId);
    if (!callerGrants(p.projectId!, principal.actorId).some(grant => grant.roleId === session.roleId &&
      grant.authorizationScope === session.authorizationScope && grant.cwd === session.cwd && grant.sandbox === session.sandbox)) {
      throw new DomainError("FORBIDDEN", "当前身份没有此运行所属会话的执行授权。");
    }
    return options.runtime.reconcile(principal, p.projectId!, p.id!, body.expectedVersion, body.reason, body.turnCursor);
  });
  app.get("/api/projects/:projectId/goals", async request => {
    const p = params(request.params); const q = pageSchema.parse(request.query);
    return options.service.listGoals(who(request.principal), p.projectId!, q.limit, q.cursor);
  });
  app.get("/api/projects/:projectId/goals/:id", async request => {
    const p = params(request.params); return options.service.getGoal(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/goals/:id/revisions", async request => {
    const p = params(request.params); return options.service.listGoalRevisions(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/stages/:id/revisions", async request => {
    const p = params(request.params); return options.service.listStageRevisions(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/stages", async request => options.service.listStages(who(request.principal), params(request.params).projectId!));
  // The stages as milestones (docs/frontend/milestones-design.md §2). A static path, so it is never read as a stage id.
  app.get("/api/projects/:projectId/stages/milestones", async request => {
    const query = stageProjectionQuerySchema.parse(request.query ?? {}), projectId = params(request.params).projectId!;
    return options.service.getStageProjection(who(request.principal), projectId, query.timeZone ?? await options.projectTimeZone?.(projectId) ?? undefined);
  });
  app.get("/api/projects/:projectId/stages/:id", async request => {
    const p = params(request.params); return options.service.getStage(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/stages/:id/milestone", async request => {
    const p = params(request.params); return options.service.getStageMilestone(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/tasks/:id/stage", async request => {
    const p = params(request.params); return options.service.getTaskStage(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/stages/:id/reviews", async request => {
    const p = params(request.params); return options.service.listStageReviews(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/tasks/:id/revisions", async request => {
    const p = params(request.params); return options.service.listTaskRevisions(who(request.principal), p.projectId!, p.id!);
  });
  // Metadata only, newest first; bodies stay behind the fixed single-revision reads. Workers are refused by the guard.
  app.get("/api/projects/:projectId/documents/:id/revisions", async request => {
    const p = params(request.params);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50),
      cursor: z.string().min(1).max(512).optional() }).parse(request.query);
    return options.service.listDocumentRevisions(who(request.principal), p.projectId!, p.id!, q.limit, q.cursor);
  });
  app.get("/api/projects/:projectId/discussions", async request => {
    const p = params(request.params);
    const q = pageSchema.extend({ kind: z.enum(["allocation", "direction", "task_collaboration"]).optional() }).parse(request.query);
    return options.service.listDiscussions(who(request.principal), p.projectId!, q.limit, q.cursor, q.kind);
  });
  app.get("/api/projects/:projectId/discussions/:id", async request => {
    const p = params(request.params); return options.service.getDiscussion(who(request.principal), p.projectId!, p.id!);
  });
  app.get("/api/projects/:projectId/discussions/:id/events", async request => {
    const p = params(request.params); return options.service.listDiscussionEvents(who(request.principal), p.projectId!, p.id!);
  });
  for (const entity of ["documents", "tasks"] as const) {
    app.get(`/api/projects/:projectId/${entity}`, async request => {
      const p = params(request.params);
      // A document list's cursor is the opaque (time, id) position the server itself issued, not a UUID; the Task list's is a Task id.
      const q = (entity === "documents" ? pageSchema.extend({ cursor: z.string().min(1).max(512).optional() }) : pageSchema).parse(request.query);
      const filter = entity === "documents" ? z.object({
        kind: documentListKindSchema.optional(),
        status: z.union([documentStatusSchema, z.literal("active")]).optional(),
        search: z.string().trim().max(200).optional(),
      }).parse(request.query) : null;
      return entity === "documents"
        ? options.service.listDocuments(who(request.principal), p.projectId!, q.limit, q.cursor, filter!.kind, filter!.status, filter!.search || undefined)
        : options.service.listTasks(who(request.principal), p.projectId!, q.limit, q.cursor);
    });
    app.get(`/api/projects/:projectId/${entity}/:id`, async request => {
      const p = params(request.params);
      return entity === "documents" ? options.service.getDocument(who(request.principal), p.projectId!, p.id!) : options.service.getTask(who(request.principal), p.projectId!, p.id!);
    });
    app.get(`/api/projects/:projectId/${entity}/:id/revisions/:revisionId`, async request => {
      const p = params(request.params);
      return entity === "documents" ? options.service.getDocumentRevision(who(request.principal), p.projectId!, p.id!, p.revisionId!) : options.service.getTaskRevision(who(request.principal), p.projectId!, p.id!, p.revisionId!);
    });
  }
  app.get("/api/projects/:projectId/impacts", async request => options.service.listImpacts(who(request.principal), params(request.params).projectId!));
  app.get("/api/projects/:projectId/operations/:id", async (request, reply) => {
    const p = params(request.params);
    const operation = await options.service.getOperation(who(request.principal), p.projectId!, p.id!);
    return operation ?? reply.code(404).send({ code: "OPERATION_NOT_FOUND", message: "尚无已确认记录；这不能证明仍在进行的请求未提交。" });
  });
  if (options.references) registerReferenceRoutes(app, options.references);
  if (options.orchestration) registerOrchestrationRoutes(app, options.orchestration);
  else registerOrchestrationDisabledRoutes(app, (principal, projectId) => options.service.getProject(principal, projectId));
  if (options.ordinarySubmissions) registerOrdinaryRunSubmissionRoutes(app, options.ordinarySubmissions);
  const workStatuses = options.workStatuses ?? options.orchestration?.workStatuses;
  if (workStatuses) registerWorkStatusRoute(app, workStatuses);
  if (options.planningSources) registerPlanningSourcesRoute(app, options.planningSources);
  if (options.collaboration) registerCollaborationRoutes(app, { ...options.collaboration, workflow: options.service });
  await registerWorkManagementRoutes(app, options.service, options.workIndex, options.staffingRead, options.outsideSchedules);
  if (options.workBoard) registerWorkBoardRoutes(app, { service: options.service, ...options.workBoard });
  if (options.projectEvents) registerProjectEventRoutes(app, { service: options.service, ...options.projectEvents });
  if (options.drain) registerDrainRoutes(app, { ...options.drain, projectAccess: (principal, projectId) => options.service.getProject(principal, projectId) });
  if (options.acceptanceRelay) registerAcceptanceRelayRoutes(app, options.service, options.acceptanceRelay,
    options.workIndex, options.acceptanceRelayCredentials, options.acceptanceQueue);
  if (options.milestones) registerMilestoneRoutes(app, { service: options.service, ...options.milestones });
  if (options.leaderNotices) registerLeaderNoticeRoutes(app, options.service, options.leaderNotices);
  if (options.taskAttentionPool) registerTaskAttentionRoutes(app, options.service, options.taskAttentionPool);
  if (options.groupAdd) registerGroupAddRoutes(app, { ...options.groupAdd, service: options.service });
  if (options.groupNotices) registerGroupNoticeRoutes(app, options.service, options.groupNotices.store, options.groupNotices.retry);
  if (options.taskOrigins) registerTaskOriginRoutes(app, options.service, options.taskOrigins);
  const ownSessionsOfOthers = async (projectId: string, ids: string[], actorId: string) => await ownSessions?.hidden(projectId, ids, actorId) ?? [];
  if (options.squadDay) registerSquadDayRoute(app, options.service, { ...options.squadDay, timeZone: async projectId => await options.projectTimeZone?.(projectId) ?? null });
  if (options.kindsOfWork) registerKindsOfWorkRoute(app, options.service, options.kindsOfWork, ownSessionsOfOthers);
  if (options.numbers) registerNumbersRoute(app, options.service, options.numbers, ownSessionsOfOthers);
  if (options.groupHarnessPool) registerGroupHarnessRoutes(app, options.service, options.groupHarnessPool, undefined, options.groupHarnessSendGate, options.groupHarnessGateSettings,
    { ...options.groupHarnessFind ?? NOBODY_FINDS, ownSessionsOfOthers });
  if (options.groupHarnessPool && options.groupAnswers) registerDecisionAnswerRoutes(app, options.service, options.groupHarnessPool, options.groupAnswers);
  if (options.objectJumpPool) registerObjectJumpRoutes(app, options.service, options.objectJumpPool);
  if (options.goalMapPool) registerGoalMapRoutes(app, options.service, options.goalMapPool, options.personsOf, options.projectTimeZone);
  if (options.capabilityTrials !== undefined) registerCapabilityRoutes(app, options.capabilityTrials);
  registerEvaluationRoutes(app, options.service, options.readEvaluationPacket);
  registerProjectConfigurationRoutes(app, options.service, options.projectConfiguration);
  if (options.knowledge) registerKnowledgeRoutes(app, { workflow: options.service, ...options.knowledge });
  if (options.documents) {
    registerDocumentRoutes(app, { workflow: options.service, ...options.documents });
    registerTaskMaterialRoutes(app, { workflow: options.service, documents: options.documents.uow,
      ...(options.references ? { references: options.references.uow } : {}) });
  }
  if (options.webRoot) {
    const webRoot = options.webRoot;
    const notFound = (request: FastifyRequest, reply: FastifyReply) =>
      reply.code(404).send({ message: `Route ${request.method}:${request.raw.url} not found`, error: "Not Found", statusCode: 404 });
    await app.register(async workbench => {
      // Keep static read errors separate from API errors that can leave a write unconfirmed.
      workbench.setErrorHandler((error, request, reply) => {
        const status = error instanceof Error && "statusCode" in error ? error.statusCode : undefined;
        if (status === 400 || status === 403 || status === 404) return notFound(request, reply);
        if (status === 412 || status === 416) {
          const range = (error as { headers?: { "Content-Range"?: string } }).headers?.["Content-Range"];
          if (status === 416 && range) reply.header("Content-Range", range);
          return reply.code(status).send({ statusCode: status, error: STATUS_CODES[status], message: STATUS_CODES[status] });
        }
        return reply.code(503).type("application/json; charset=utf-8")
          .send({ code: "WORKBENCH_UNAVAILABLE", message: "工作台文件暂不可读取。" });
      });
      // setHeaders marks a file that was found. Only a successful transfer or cache validation may keep it.
      const contentNamed = new WeakSet<object>();
      workbench.addHook("onSend", async (_request, reply, payload) => {
        if (contentNamed.has(reply)) reply.header("Cache-Control", [200, 206, 304].includes(reply.statusCode) ? HASHED_ASSET_CACHE : "no-store");
        return payload;
      });
      await workbench.register(staticPlugin, { root: webRoot, index: "index.html", wildcard: true, cacheControl: false,
        setHeaders: (reply, file) => { if (isHashedAsset(webRoot, file)) contentNamed.add(reply); } });
      // Send Safari's undeclared icon probes to the one real icon.
      for (const path of ["/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"])
        workbench.get(path, (_request, reply) => reply.redirect("/favicon.svg"));
      // The workbench routes these page addresses in the browser.
      workbench.get("/p/*", (_request, reply) => reply.sendFile("index.html"));
      workbench.get("/ui", (_request, reply) => reply.sendFile("index.html"));
    });
    // A page chunk that is no longer on disk (a tab opened before a release that is older than the carried files, defect 581441ad). A tab from before the
    // "workbench has been updated" page (#396) shows only a generic error for the failed import. The answer to a missing script under /assets/ is
    // therefore a small module that says what happened and where to go, then fails the import with the message newer tabs already recognise.
    // Other missing files keep their own 404, and so does everything outside /assets/.
    app.setNotFoundHandler((request, reply) => {
      const path = request.raw.url?.split("?")[0] ?? "";
      if (request.method === "GET" && /^\/assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(path))
        return reply.code(200).header("Content-Type", "text/javascript; charset=utf-8").header("Cache-Control", "no-store").send(staleChunkModule);
      return notFound(request, reply);
    });
  }
  if (options.terminals) {
    registerTerminalRoutes(app, options.terminals);
    const detach = attachTerminalUpgrades(app.server, options.terminals);
    app.addHook("onClose", async () => { detach(); });
  }
  return app;
}
