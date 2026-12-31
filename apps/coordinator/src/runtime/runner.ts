import { ProviderRoutedRuntime, runtimeForBinding, runtimeForProvider, runtimeProvidersOf } from "./routed.js";
import { createHash, randomUUID } from "node:crypto";
import { hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession,
  type BasisSet, type Command, type EvaluationFixedRef, type Principal, type RuntimeRunRecord,
  type RuntimeSessionRecord, type TaskRevision } from "@evoloop/contracts";
import type { CapabilityTrialTurn, CapabilityTrialTurnResult, ProviderProbeResult, RuntimeBinding, RuntimeEvent, RuntimeCapabilityListing, RuntimeCompactionObservation, RuntimeObservedCapabilities, RuntimePage, RuntimePort, RuntimeSessionSpec, RuntimeTurn, EvaluationPacketBinding, RuntimeWorkTrace, RuntimeReconcilePartial } from "@evoloop/contracts/runtime";
import type { NativeWorkspacePage, NativeWorkspaceReadOptions, WorkspaceRuntimeUpdate } from "@evoloop/contracts/session-timeline";
import type { BlobStore } from "@evoloop/contracts/sources";
import { DomainError } from "@evoloop/contracts/ports";
import { nativeChildDiagnosticSchema, ownerOf, providerOfOwner, sessionProvider, RuntimeNotSentError, RuntimeProfileRefusedError, RuntimeProtocolError, RuntimeServerError, RuntimeUnknownError,
  type NativeChildDiagnosticRecord as NativeChildDiagnostic, type RuntimeProvider } from "@evoloop/contracts/runtime";
import type { WorkflowService } from "@evoloop/core";
import { INTERFACE_TASK_METHOD, onlyModelOrEffort } from "@evoloop/core";
import { asGiven, readsPrototypePage } from "../task-methods/index.js";
import type { GivenPage } from "@evoloop/contracts/work-rules";
import type { SessionProfileRecord } from "@evoloop/contracts/session-assignments";
import type { RuntimeWorkflowService } from "@evoloop/core/runtime";
import type { RuntimeGrant } from "../configuration.js";
import { configurationUnknown } from "../configuration-sections.js";
import type { WorkerIdentity } from "../workers/types.js";
import { fixedDocumentMaterial, fixedDocumentSummary } from "./materials.js";
import { buildLightweightInput, type CliBootstrap, type RoleContextReference } from "./lightweight-input.js";
import { TASK_IMAGES_FAILED, materializeTaskImages, selectTaskImages, taskImagePath, taskImagesSection } from "./task-images.js";
import type { DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { ContinuationInputChange, PreTurnProof, RuntimeCapabilities, TaskInputPictures } from "@evoloop/contracts/runtime";
import type { SessionSteerLock } from "./session-steer-lock.js";
import { errorCode, redact } from "../session-messages/error-line.js";
import { PreflightError, safePreflightReport } from "./preflight-report.js";
import type { NativeInputBridge } from "./native-input.js";
import type { EngineTroubles } from "./engine-troubles.js";
import type { NativeObservationBridge } from "./native-observation.js";
import { lookupKnownTurn } from "./turn-lookup.js";
import type { ReadDocumentOriginal } from "./materials.js";
import { buildEvaluationPacket, canonicalEvaluationJson, evaluationPacketBlobId, evaluationPacketBlobPayload, evaluationPacketMediaType,
  uniqueEvaluationSources, verifyEvaluationPacket, type ReadEvaluationMaterial } from "./evaluation-materials.js";

interface TaskInputMaterial { input: string; sources: EvaluationFixedRef[]; revision: TaskRevision; basis: BasisSet }
type RuntimeFaultPhase = "project_scan" | "session_create" | "session_name_sync" | "session_close" | "profile_activation" | "run_preflight" | "business_profile_restore" | "run_start" | "run_bind" | "run_reconcile" | "approval_receipt" | "task_images";
/** Limits of automatic recovery of a lost Codex child. `delaysMs` is the wait before each attempt, so its length is the attempts allowed inside `windowMs`. */
export interface AutoRecoverPolicy { enabled: boolean; delaysMs: number[]; windowMs: number; exitEvidenceWaitMs: number }
/** Off unless the service turns it on (the coordinator does, apps/coordinator/src/main.ts): a runner built by a test or a tool never starts a child by itself. */
export const defaultAutoRecoverPolicy: AutoRecoverPolicy = { enabled: false, delaysMs: [5_000, 30_000, 120_000], windowMs: 30 * 60_000, exitEvidenceWaitMs: 30_000 };
export interface AutoRecoverView {
  state: "disabled" | "idle" | "waiting_for_exit" | "scheduled" | "recovering" | "exhausted" | "no_exit_evidence";
  attempts: number; maxAttempts: number; nextAttemptAtUtc: string | null; lastError: string | null; reason: string | null;
}
type RuntimeFaultCategory = "authorization" | "native_rejected" | "verification" | "unavailable" | "unknown_outcome";
export interface RuntimeFault { projectId: string; sessionId: string | null; runId: string | null;
  phase: RuntimeFaultPhase; category: RuntimeFaultCategory; message: string; observedAtUtc: string;
  nativeMethod?: "thread/archive" | "thread/resume" | "turn/start"; nativeCode?: number;
  nativeCategory?: RuntimeServerError["category"] }
const faultMessage: Record<RuntimeFaultPhase, string> = {
  project_scan: "项目运行状态暂不可读取；新派发须等待恢复。",
  session_create: "会话创建结果尚未核实；保留原会话 ID，不自动重试。",
  session_name_sync: "原生会话名称尚未核对一致；业务名称已保存，请核对原 Thread 或等待连接恢复。",
  session_close: "会话归档尚未核实；保留原关闭意图，只读对账等待恢复。",
  profile_activation: "模型配置的原生生效尚未核实；同一会话的后续启动保持阻止。",
  run_preflight: "运行前置校验未通过；请核对原 Run 的持久状态。",
  business_profile_restore: "业务配置恢复未完成；本执行者尚未发送任务 Turn，请核对原 Run 的恢复记录。",
  run_start: "原生启动结果尚未核实；保留原 Run ID，不自动重试。",
  run_bind: "原生已返回 Turn，但运行绑定尚未保存；保留原 Run ID，只读核对原操作。",
  run_reconcile: "运行暂不可对账；保留原 Run ID 与未知状态。",
  approval_receipt: "审批拒绝回执尚未保存；请核对原会话或运行。",
  task_images: "任务的界面对照图没能准备好，这个 Run 只发了文字并写明了图没带上；请核对附件存储和磁盘空间。",
};
const faultCategory = (error: unknown): RuntimeFaultCategory => error instanceof RuntimeServerError ?
  error.category === "permission_denied" ? "authorization" : "native_rejected" :
  error instanceof DomainError ? error.code === "FORBIDDEN" ? "authorization" : "verification" : "unavailable";
/** The native side (or the adapter, before sending) explicitly refused this settings change, so the old profile still applies. */
const profileChangeRejected = (error: unknown): boolean => error instanceof RuntimeProfileRefusedError ||
  error instanceof RuntimeServerError && (error.method === "thread/resume" || error.method === "thread/settings/update" && error.category === "invalid_params");
// Native messages can contain private paths or task material. Persist only bounded protocol facts.
const dispatchFailureDetail = (error: unknown): string => {
  const method = error instanceof RuntimeServerError || error instanceof RuntimeUnknownError ? error.method : null;
  const safeMethod = method === "thread/resume" || method === "turn/start" ? method : "unavailable";
  if (error instanceof RuntimeServerError)
    return `native_rejected; method=${safeMethod}; category=${error.category}; code=${error.code}`;
  if (error instanceof RuntimeNotSentError) return "native_not_sent";
  if (error instanceof RuntimeUnknownError) return `native_outcome_unknown; method=${safeMethod}`;
  if (error instanceof RuntimeProtocolError || error instanceof DomainError) return "local_verification_failed";
  return "unclassified_failure";
};

/** An engine nothing may be started on: older than `needs`, or its version could not be read (null). */
export interface UnfitEngine { name: string; version: string | null; needs: string }
export type ManagedRuntime = RuntimePort & { open(): Promise<void>; registerBinding(binding: RuntimeBinding): Promise<void>;
  isReady(): boolean; onDisconnect(listener: (reason: string) => void): () => void;
  listChildDiagnostics?(): NativeChildDiagnostic[];
  onChildDiagnostic?(listener:(diagnostic:NativeChildDiagnostic)=>void|Promise<void>):()=>void;
  flushChildDiagnostics?():Promise<void>;
  hasFreshStartProof?(binding:RuntimeBinding):boolean;
  /** True when this runtime cannot change effort on a live Thread, so effort travels with each turn/start. */
  appliesEffortWithNextTurn?(binding:RuntimeBinding):boolean;
  /** The effort levels this runtime accepts at all (a model's own list is narrower and checked separately). */
  allowedReasoningEfforts?(binding:RuntimeBinding):readonly string[]|null;
  /** One smallest request to the provider, outside every Session (automatic recovery of a spent quota). */
  probeModel?(spec:{model:string|null;cwd:string}):Promise<ProviderProbeResult>;
  /** The engine version Turns run on. */
  engineVersion?():Promise<string>;
  /** What keeps its engine from being started on now; null, or no such method: nothing does. */
  unfitEngine?():Promise<UnfitEngine|null>;
  /** One whole Turn outside every Session, to try what the engine can do. */
  trialTurn?(spec:CapabilityTrialTurn):Promise<CapabilityTrialTurnResult>;
  startConversationTurn?(binding:RuntimeBinding,input:string,operationId:string):Promise<RuntimeTurn>;
  /** Writes a new native conversation so that it is still there after a restart, before any Turn. */
  persistThread?(binding:RuntimeBinding):Promise<void>;
  qualifyConversationThread?(binding:RuntimeBinding):Promise<{available:boolean;reason:string;fingerprint:string|null;busy?:boolean}>;
  activateExecutionProfile?(current:RuntimeBinding,target:RuntimeSessionSpec,revisionId:string,operationId:string):Promise<RuntimeBinding>;
  inspectExecutionProfileActivation?(current:RuntimeBinding,target:RuntimeSessionSpec,revisionId:string,operationId:string):Promise<RuntimeBinding|null>;
  /** Repeat an activation whose outcome stayed unknown; null while a Turn is running. Never starts a Turn. */
  reapplyExecutionProfile?(current:RuntimeBinding,target:RuntimeSessionSpec,revisionId:string,operationId:string):Promise<RuntimeBinding|null> };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const marker = (operationId: string) => `[evoloop-run-operation:${operationId}]`;
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const textOf = (value: unknown): string => {
  const item = object(value);
  if (!item) return "";
  if (typeof item.text === "string") return item.text;
  if (Array.isArray(item.content)) return item.content.map(part => object(part)?.text).filter((part): part is string => typeof part === "string").join("\n");
  return "";
};
export function finalMessages(items: unknown[]): string[] {
  const messages = items.filter(item=>object(item)?.type==="agentMessage");
  const terminal = messages.filter(item=>object(item)?.phase==="final_answer");
  return (terminal.length ? terminal : messages.filter(item=>object(item)?.phase!=="commentary")).map(textOf).filter(Boolean);
}
export function bindingOf(session: RuntimeSessionRecord): RuntimeBinding {
  if (!session.nativeThreadId || !session.nativeSessionId) throw new Error("Owned native binding is not available");
  return { sessionId: session.id, roleId: session.roleId, projectId: session.projectId, cwd: session.cwd,
    authorizationScope: session.authorizationScope, nativeThreadId: session.nativeThreadId,
    nativeSessionId: session.nativeSessionId, owner: ownerOf(sessionProvider(session)),
    resumeProfile:{actorId:session.actorId,
      model:session.executionProfile?.activationState==='active'?session.model:
        session.executionProfile?.activeModel??session.model,
      ...(session.executionProfile?.activationState==='active'&&session.executionProfile.revision.reasoningEffort?
        {reasoningEffort:session.executionProfile.revision.reasoningEffort}:
        session.executionProfile?.activeReasoningEffort?
          {reasoningEffort:session.executionProfile.activeReasoningEffort}:{}),
      sandbox:session.sandbox,approvalPolicy:session.approvalPolicy,
      ...(session.executionProfile?{executionProfileRevisionId:session.executionProfile.activeRevisionId??session.executionProfile.revision.revisionId}:{}),
      ...(session.executionProfile?.earlierModels?{earlierModels:session.executionProfile.earlierModels}:{})} };
}
function specOf(session: RuntimeSessionRecord): RuntimeSessionSpec {
  return { actorId: session.actorId, sessionId: session.id, roleId: session.roleId, projectId: session.projectId,
    provider: sessionProvider(session),
    cwd: session.cwd, authorizationScope: session.authorizationScope, sandbox: session.sandbox,
    approvalPolicy: session.approvalPolicy,
    ...((session.executionProfile?.revision.model??session.model)?{model:(session.executionProfile?.revision.model??session.model)!}:{}),
    ...(session.executionProfile?.revision.reasoningEffort?
      {reasoningEffort:session.executionProfile.revision.reasoningEffort}:{}),
    ...(session.executionProfile?{executionProfileRevisionId:session.executionProfile.revision.revisionId}:{}) };
}
async function collect<T>(load: (cursor?: string) => Promise<RuntimePage<T>>, maxPages: number): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; n < maxPages; n++) {
    const page = await load(cursor); items.push(...page.data);
    if (!page.nextCursor) return items;
    if (seen.has(page.nextCursor)) throw new Error("Runtime history cursor repeated");
    seen.add(page.nextCursor); cursor = page.nextCursor;
  }
  throw new Error("Runtime history exceeds the bounded recovery window");
}

/** The durable reservation is authoritative; this runner never repeats an uncertain external start. */
export class RuntimeRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private stopped = false;
  private registered = new Set<string>();
  private checkedNames = new Map<string, number>();
  /** Waits between failed repeats of one unresolved profile activation, by revision. */
  private profileReapplies = new Map<string, { failures: number; nextAt: number }>();
  private interruptAttempted = new Set<string>();
  private approvalQueue: { id: string | number; projectId?: string; sessionId?: string; threadId?: string; turnId?: string; method: string }[] = [];
  private approvalFlush: Promise<void> | null = null;
  private serviceError: string | null = null;
  private faults = new Map<string, RuntimeFault>();
  private available = false;
  private runtime: ManagedRuntime;
  /** Keep the previous native child's bounded diagnostics when recover replaces its adapter. */
  private priorNativeChildDiagnostics: NativeChildDiagnostic[] = [];
  private recovering: Promise<void> | null = null;
  private replacing = false;
  private autoLoop: Promise<void> | null = null;
  private autoWake: (() => void) | null = null;
  private autoAttempts: number[] = [];
  private autoState: AutoRecoverView = { state: "idle", attempts: 0, maxAttempts: 0, nextAttemptAtUtc: null, lastError: null, reason: null };
  private readonly autoPolicy: AutoRecoverPolicy;
  private unsubscribeDisconnect: (() => void) | null = null;
  private unsubscribeChildDiagnostic: (() => void) | null = null;
  private unsubscribeApproval: (() => void) | null = null;
  private workspaceRuntime: ManagedRuntime | null = null;
  private unsubscribeWorkspaceUpdate: (() => void) | null = null;
  private unsubscribeRuntimeEvent: (() => void) | null = null;
  private readonly runtimeEvents = new Set<(event: RuntimeEvent) => void>();
  private readonly workspaceUpdates = new Set<(event: WorkspaceRuntimeUpdate) => void>();
  private readonly helperListeners = new Set<(session: { projectId: string; sessionId: string }) => void>();
  private unsubscribeHelpers: (() => void) | null = null;
  private readonly workspaceDisconnects = new Set<(reason: string) => void>();

  constructor(private readonly deps: {
    readExternalMaterials?(principal:Principal,projectId:string,taskId:string,taskRevisionId:string):Promise<string>;
    runtimeFactory(): ManagedRuntime; workflow: WorkflowService; trusted: RuntimeWorkflowService;
    nativeInputs?: NativeInputBridge;
    /** One line per failed or recovered profile activation, already redacted; the key groups repeats for throttling. */
    logProfileActivation?: (key: string, line: string) => void;
    nativeObservation?: NativeObservationBridge; engineTroubles?: EngineTroubles;
    /** True as soon as this service may write; false when it will not any more (it stops). */
    whenWritable?(): Promise<boolean>;
    principals: Principal[]; canWrite(): boolean; allowedCwd(projectId: string, cwd: string): Promise<boolean>;
    hasGrant(scope: RuntimeGrant, session?: RuntimeSessionRecord): boolean | Promise<boolean>;
    /** Exact persisted dynamic Session/Run ownership for read-only reconciliation and one-shot settlement. */
    canSettleOwned?(session: RuntimeSessionRecord, run?: RuntimeRunRecord): Promise<boolean>;
    ownedCwd?(projectId: string, cwd: string): Promise<boolean>;
    /** Trusted database check of the reader Run's frozen, reviewed Run-reference snapshot. */
    workerTraceAuthority?(identity: WorkerIdentity, targetRunId: string): Promise<boolean>;
    /** Optional admission checks for managed loops. A false answer waits without changing durable state. */
    mayCreateSession?(session: RuntimeSessionRecord): Promise<boolean>;
    mayDispatchRun?(run: RuntimeRunRecord): Promise<boolean>;
    /** Durable absence of static start authority, distinct from a temporarily closed admission. */
    requesterAuthorityMissing?(run: RuntimeRunRecord, session: RuntimeSessionRecord): Promise<boolean>;
    /** Trusted, exact Session/actor/Task CLI entry; never inferred from Task or Run prose. */
    cliEntryForRun?(session: RuntimeSessionRecord | null, run: RuntimeRunRecord): Promise<CliBootstrap | null>;
    roleContextForRun?(session: RuntimeSessionRecord, run: RuntimeRunRecord): Promise<RoleContextReference | null>;
    /** The Task revision's method as a handoff states it; absent: handoffs say nothing about methods. */
    /** `was`: the version of it that this Run was given before. */
    taskMethodForHandoff?(name: string | null | undefined, projectId: string, was?: GivenPage | null): Promise<import("../task-methods/index.js").TaskMethodForHandoff | null>;
    readDocumentOriginal?: ReadDocumentOriginal;
    profileForSession?(principal: Principal, session: RuntimeSessionRecord): Promise<SessionProfileRecord | null>;
    readEvaluationMaterial?: ReadEvaluationMaterial;
    blobsForPrincipal?: (principal: Principal) => BlobStore | Promise<BlobStore>;
    /** Absolute folder for the pictures a Task Run's first message carries (`<root>/<project>/<run>/`); absent: Task Runs carry text only. */
    taskImageRoot?: string;
    /** Shared with direct input and the ordinary-message pump; a busy Session defers this Run to its next poll. */
    steerLock?: SessionSteerLock;
    /** Automatic recovery of a lost Codex child (defect 5766e9e3); off unless enabled here, limits in `defaultAutoRecoverPolicy`. */
    autoRecover?: Partial<AutoRecoverPolicy>;
  }) {
    this.runtime = deps.runtimeFactory();
    this.autoPolicy = { ...defaultAutoRecoverPolicy, ...deps.autoRecover };
    this.autoState.maxAttempts = this.autoPolicy.delaysMs.length;
    if (!this.autoPolicy.enabled) this.autoState.state = "disabled";
  }
  /**
   * The coordinator's runtime; with a binding, the runtime that drives that Session. A routed composite answers for
   * every provider at once, and a single runtime answers only for its own provider.
   */
  nativeAdapter(binding?:Pick<RuntimeBinding,"owner">):ManagedRuntime {
    if(!binding)return this.runtime;
    const provider=providerOfOwner(binding.owner);
    if(!provider)throw new DomainError("RUNTIME_OWNER_UNKNOWN","binding owner is not a runtime this service knows");
    const native=runtimeForProvider(this.runtime,provider);
    if(!native)throw new DomainError("RUNTIME_PROVIDER_UNAVAILABLE",`本服务未启用 ${provider} 运行时`);
    return native;
  }
  /** The runtimes this coordinator drives; Sessions of any other runtime are left untouched. */
  providers():RuntimeProvider[] { return runtimeProvidersOf(this.runtime); }
  /** Model choices of one driven runtime; null when this coordinator does not drive it. */
  async listModelsFor(provider:RuntimeProvider){
    const native=runtimeForProvider(this.runtime,provider);
    return native?.listModels ? native.listModels() : null;
  }
  /** Whether no helper the Session's engine opened is at work any more; each is asked to stop. `besideTurn`: also while a Turn of its own runs. */
  async stopHelpers(session:RuntimeSessionRecord,besideTurn=false):Promise<boolean>{
    const native=runtimeForProvider(this.runtime,sessionProvider(session));
    return !session.nativeThreadId||(await native?.stopHelpers?.(session.nativeThreadId,undefined,besideTurn)??true);
  }
  /** Whether one is at work now; not told of a Session whose engine does not say so. */
  helpersAtWork(sessionId:string):boolean { return this.runtime.helpersAtWork?.(sessionId)??false; }
  helpers(sessionId:string) { return this.runtime.helpers?.(sessionId)??[]; }
  onHelpers(listener:(session:{projectId:string;sessionId:string})=>void):()=>void {
    this.helperListeners.add(listener); return () => { this.helperListeners.delete(listener); };
  }
  /** When the commands of those helpers ran. */
  helperCommands(session:RuntimeSessionRecord):Array<[number,number|null]>{
    return session.nativeThreadId?runtimeForProvider(this.runtime,sessionProvider(session))?.helperCommands?.(session.nativeThreadId)??[]:[];
  }
  /** One smallest request to one driven runtime; null when this coordinator does not drive it or it cannot be probed. */
  async probeModelFor(provider:RuntimeProvider,spec:{model:string|null;cwd:string}):Promise<ProviderProbeResult|null>{
    const native=runtimeForProvider(this.runtime,provider);
    return native?.probeModel ? native.probeModel(spec) : null;
  }
  /** The version one driven runtime runs on; null when this coordinator does not drive it or it cannot be tried. */
  async engineVersionFor(provider:RuntimeProvider):Promise<string|null>{
    const native=runtimeForProvider(this.runtime,provider);
    return native?.trialTurn && native.engineVersion ? native.engineVersion() : null;
  }
  async trialTurnFor(provider:RuntimeProvider,spec:CapabilityTrialTurn):Promise<CapabilityTrialTurnResult|null>{
    const native=runtimeForProvider(this.runtime,provider);
    return native?.trialTurn ? native.trialTurn(spec) : null;
  }
  /** One driven runtime's own skill, plugin and MCP lists for a directory; null when it cannot list them. */
  async listCapabilitiesFor(provider:RuntimeProvider, cwd:string):Promise<RuntimeCapabilityListing|null>{
    const native=runtimeForProvider(this.runtime,provider);
    return native?.listCapabilities ? native.listCapabilities(cwd) : null;
  }
  /** What the Session's newest reporting Turn loaded (first history page only); null when none reported. */
  async latestObservedCapabilities(session:RuntimeSessionRecord):Promise<RuntimeObservedCapabilities|null>{
    if(!session.nativeThreadId||!session.nativeSessionId||!this.providers().includes(sessionProvider(session)))return null;
    const binding=await this.readBinding(session);
    const page=await this.runtime.listTurns(binding);
    return page.data.find(turn=>turn.observedCapabilities)?.observedCapabilities??null;
  }
  /** Whether the engine kept anything of a Turn but the words it was asked with: a thought, a command, an answer. */
  async answeredIn(session:RuntimeSessionRecord,nativeTurnId:string):Promise<boolean>{
    const page=await this.runtime.listItems(await this.readBinding(session),nativeTurnId);
    return page.data.some(item=>!["userMessage","contextCompaction"].includes(String(object(item)?.type)));
  }
  /** The last thing the agent said in a Turn; empty when it said nothing. */
  async lastSaidIn(session:RuntimeSessionRecord,nativeTurnId:string):Promise<string>{
    const binding=await this.readBinding(session);
    let said="",cursor:string|undefined;
    for(let pages=0;pages<20;pages+=1){
      const page=await this.runtime.listItems(binding,nativeTurnId,cursor);
      for(const entry of page.data){const item=object(entry);if(item?.type==="agentMessage"&&typeof item.text==="string"&&item.text.trim())said=item.text;}
      if(!page.nextCursor)break;
      cursor=page.nextCursor;
    }
    return said;
  }
  /**
   * The commands of a Turn whose words `wanted` takes, in the order they ran, with all they wrote: the last twelve of them. `all` is false when there may
   * have been others: more than that, one that cannot be read, or something done by a tool that is no command.
   */
  async commandsIn(session:RuntimeSessionRecord,nativeTurnId:string,wanted:(text:string)=>boolean):Promise<{commands:Array<{text:string;output:string;exitCode:number|null}>;all:boolean}>{
    const read=this.runtime.readWorkspaceHistory?.bind(this.runtime),commands:Array<{text:string;output:string;exitCode:number|null}>=[];
    if(!read)return {commands,all:false};
    const binding=await this.readBinding(session);
    let all=true,cursor:string|undefined,looked=0;
    // The newest page comes first, and what stands in one is in the order it ran.
    for(let pages=0;pages<10;pages+=1){
      const page=await read(binding,{turnId:nativeTurnId,limit:50,...(cursor?{cursor}:{})});
      for(const entry of page.entries.reverse()){
        if(entry.kind!=="tool"||!entry.nativeItemId)continue;
        // A helper runs commands of its own, and none of them is in this Turn.
        if(entry.nativeKind!=="commandExecution"){if(entry.nativeKind==="collabAgentToolCall"||/github|^(?:Agent|Task)$/i.test(entry.name))all=false;continue;}
        const preview=entry.preview??"";
        // One that was cut may go on with it.
        if(!wanted(preview)&&!preview.includes("…"))continue;
        if(commands.length>=12||looked>=40){all=false;break;}
        looked+=1;
        const whole=(await read(binding,{turnId:nativeTurnId,itemId:entry.nativeItemId,detail:true}).catch(()=>null))?.entries[0];
        const detail=whole?.kind==="tool"?whole.detail:undefined;
        if(!detail?.input){all=false;continue;}
        if(wanted(detail.input))commands.unshift({text:detail.input,output:[detail.output,detail.error].filter(Boolean).join("\n"),exitCode:entry.exitCode??null});
      }
      if(!page.nextCursor)return {commands,all};
      if(commands.length>=12||looked>=40)break;
      cursor=page.nextCursor;
    }
    return {commands,all:false};
  }
  async compactionBinding(principal:Principal, projectId:string, sessionId:string,
    expectedVersion:number, threadId:string):Promise<RuntimeBinding>{
    if(!hasDecisionAuthority(principal,projectId,'session')||!mayAccessSession(principal,projectId,sessionId)||
      principal.actorId.startsWith('worker-'))
      throw new DomainError('FORBIDDEN','Compaction requires a project maintenance reviewer');
    if(!this.nativeStartsAvailable()||!this.runtime.isReady())
      throw new DomainError('RUNTIME_UNAVAILABLE','Original owner connection is unavailable');
    const session=await this.deps.workflow.getRuntimeSession(principal,projectId,sessionId);
    if(session.version!==expectedVersion)throw new DomainError('VERSION_CONFLICT','Session changed',session.version);
    if(session.state!=='ready'||session.nativeThreadId!==threadId||!session.nativeSessionId||
      session.executionProfile?.activationState!=='active'||
      session.executionProfile.activeRevisionId!==session.executionProfile.revision.revisionId||
      !session.executionProfile.revision.reasoningEffort||
      session.sandbox!=='danger-full-access'||session.approvalPolicy!=='never')
      throw new DomainError('COMPACTION_PROFILE_UNVERIFIED','Exact active full owner profile is required');
    // Historical dynamic settlement is not current start authority. Static
    // Sessions have no Dispatch to settle; hasGrant checks their current grant
    // and denies a dynamic origin when its current admission has expired.
    if(!await this.deps.allowedCwd(projectId,session.cwd)||
      !await this.deps.hasGrant({projectId,actorId:principal.actorId,roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,
        model:session.model,approvalPolicy:session.approvalPolicy},session))
      throw new DomainError('FORBIDDEN','Current maintainer lacks the exact Session grant');
    const binding=bindingOf(session);
    await this.runtime.registerBinding(binding);
    return binding;
  }
  async observeCompaction(binding:RuntimeBinding,targetTurnId?:string):Promise<RuntimeCompactionObservation>{
    if(!this.runtime.observeCompaction)throw new DomainError('CAPABILITY_UNAVAILABLE','Native compaction observation unsupported');
    return this.runtime.observeCompaction(binding,targetTurnId);
  }
  async compactionTurnsAfter(binding:RuntimeBinding,baselineTurnId:string):Promise<string[]|null>{
    const successors:string[]=[];
    const cursors=new Set<string>();
    let cursor:string|undefined;
    for(let pageNumber=0;pageNumber<5;pageNumber++){
      const page=await this.runtime.listTurns(binding,cursor);
      for(const turn of page.data){
        if(turn.id===baselineTurnId)return successors;
        successors.push(turn.id);
        if(successors.length>1)return null;
      }
      if(!page.nextCursor||cursors.has(page.nextCursor))return null;
      cursors.add(page.nextCursor);
      cursor=page.nextCursor;
    }
    return null;
  }
  async compactThread(binding:RuntimeBinding,baselineTurnId:string,beforeSend:(requestId:number)=>Promise<void>,
    afterAccepted?:(connectionId:string)=>Promise<void>):Promise<string|null>{
    if(!this.runtime.compactThread)throw new DomainError('CAPABILITY_UNAVAILABLE','Native compaction unsupported');
    return this.runtime.compactThread(binding,baselineTurnId,beforeSend,afterAccepted);
  }
  compactionConnectionId():string|null{
    return this.runtime.nativeInputConnectionId?.()??null;
  }
  /** Whether another model or effort for this Session (`onlyModelOrEffort`) needs no native activation: the next Turn carries both. */
  effortAppliesNextTurn(session:RuntimeSessionRecord):boolean {
    if(!session.nativeThreadId||!session.nativeSessionId)return false;
    try{return this.runtime.appliesEffortWithNextTurn?.(bindingOf(session))===true;}catch{return false;}
  }
  /** The effort levels this Session's runtime accepts; null when it cannot say. */
  allowedReasoningEfforts(session:RuntimeSessionRecord):readonly string[]|null {
    if(!session.nativeThreadId||!session.nativeSessionId)return null;
    try{return this.runtime.allowedReasoningEfforts?.(bindingOf(session))??null;}catch{return null;}
  }
  /** Read-only capability check, never a replacement for execute's transactional authorization/version checks. */
  async preflightExecutionProfileRevision(principal:Principal,
    command:Extract<Command,{type:"runtime.session.executionProfile.revise"}>):Promise<void> {
    if(!hasDecisionAuthority(principal,command.projectId,"session")||
      !mayAccessSession(principal,command.projectId,command.sessionId)||principal.actorId.startsWith("worker-"))
      throw new DomainError("FORBIDDEN","执行配置修订需要本项目复核者的写入与复核权限。");
    const session=await this.deps.workflow.getRuntimeSession(principal,command.projectId,command.sessionId);
    if(session.projectId!==command.projectId||session.id!==command.sessionId)
      throw new DomainError("FORBIDDEN","执行配置修订与原 Session 绑定不符。");
    if(session.version!==command.expectedVersion)
      throw new DomainError("VERSION_CONFLICT","Session changed",session.version);
    if(session.executionProfile?.revision.revisionId!==command.expectedExecutionProfileRevisionId)
      throw new DomainError("EXECUTION_PROFILE_CONFLICT","Execution profile changed");
    if(session.state!=="ready"||!session.nativeThreadId||!session.nativeSessionId)
      throw new DomainError("SESSION_NOT_READY","Only a bound ready Session can recover");
    if(!await this.authorized({...session,model:command.model,sandbox:command.sandbox,approvalPolicy:command.approvalPolicy})||
      !await this.deps.allowedCwd(session.projectId,session.cwd))
      throw new DomainError("FORBIDDEN","原 Session 的目标配置或目录没有当前精确授权。");
    const head=session.executionProfile.revision;
    if(command.reasoningEffort===undefined&&head.model===command.model)return;
    if(!this.runtime.isReady())throw new DomainError("RUNTIME_READ_UNAVAILABLE","原生执行服务不可读，未保存新配置；请恢复连接后重试。");
    // Nothing is told to the Thread before the next Turn here, and that Turn also clears the error a failed one left: a Session whose model has run out
    // of quota is the one that needs another most.
    const nextTurn=this.effortAppliesNextTurn(session)&&
      await onlyModelOrEffort(session.executionProfile,command,id=>this.deps.trusted.getExecutionProfileRevision(session.projectId,session.id,id));
    try {
      const binding=bindingOf(session);
      await this.runtime.registerBinding(binding);
      const result=object(await this.runtime.inspect(binding));
      const thread=object(result?.thread);
      if(thread?.id!==binding.nativeThreadId||thread?.sessionId!==binding.nativeSessionId||
        thread?.cwd!==binding.cwd)
        throw new DomainError("RUNTIME_READ_UNAVAILABLE","原生 Thread 与当前 Session 绑定不符，未保存新配置。");
      const status=object(thread.status)?.type;
      if(status!=="notLoaded"&&status!=="idle"&&status!=="active"&&!(nextTurn&&status==="systemError"))
        throw new DomainError("RUNTIME_READ_UNAVAILABLE","原生 Thread 状态不可判定，未保存新配置。");
      // Nothing is told to the Thread, whatever Turns it has had: its next one carries what stands by then, and that may be its first.
      // Nor could they be asked for at any time: Codex 0.170 does not list them while the first one runs.
      if(nextTurn)return;
      const unsupported=()=>new DomainError("EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED",
        "原 Thread 尚无可读取的 Turn，当前原生服务不支持在此状态修订模型与思考强度。未保存新配置，旧 active 配置保留；请先使用原配置完成一次已授权的正常对话，再重试修订，或按目标配置新建 Session。");
      // The same owner connection that accepted thread/start knows whether its
      // one first-Turn proof is still unused. This proves a fresh zero-Turn
      // Thread even when the native history RPC rejects with an opaque -32600.
      if((status==="idle"||status==="notLoaded")&&this.runtime.hasFreshStartProof?.(binding))
        throw unsupported();
      try {
        let cursor:string|undefined;
        const seen=new Set<string>();
        for(;;){
          const page=await this.runtime.listTurns(binding,cursor);
          if(page.data.some(turn=>turn.status==="completed"))break;
          if(!page.nextCursor)throw unsupported();
          if(seen.has(page.nextCursor))throw new DomainError("RUNTIME_READ_UNAVAILABLE","原生回合分页重复，无法核实首轮。");
          seen.add(page.nextCursor);
          cursor=page.nextCursor;
        }
      }
      catch(error) {
        // Even an idle new Thread can have no rollout. Checking history for
        // every effort revision prevents a disconnect from turning a saved
        // target into an unusable zero-Turn activation.
        if(error instanceof RuntimeServerError&&error.method==="thread/turns/list"&&error.code===-32600&&
          error.category==="rollout_not_found")throw unsupported();
        throw error;
      }
    } catch(error) { throw this.readFailure(error); }
  }
  onWorkspaceUpdate(listener:(event:WorkspaceRuntimeUpdate)=>void):()=>void {
    this.workspaceUpdates.add(listener); return () => { this.workspaceUpdates.delete(listener); };
  }
  /** Raw native events (image views, finished replies, Turn diffs) for the media and diff recorders; observers cannot affect the transport. */
  onRuntimeEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.runtimeEvents.add(listener); return () => { this.runtimeEvents.delete(listener); };
  }
  onWorkspaceDisconnect(listener:(reason:string)=>void):()=>void {
    this.workspaceDisconnects.add(listener); return () => { this.workspaceDisconnects.delete(listener); };
  }
  private workspaceDisconnected(reason:string):void {
    for(const listener of this.workspaceDisconnects)try{listener(reason)}catch{/* observers cannot break recovery */}
  }
  private detachWorkspaceRuntime():void {
    this.workspaceRuntime=null;
    this.unsubscribeWorkspaceUpdate?.();this.unsubscribeWorkspaceUpdate=null;
    this.unsubscribeRuntimeEvent?.();this.unsubscribeRuntimeEvent=null;
  }
  async workspaceBinding(principal:Principal,projectId:string,sessionId:string):Promise<RuntimeBinding>{
    const session=await this.deps.workflow.getRuntimeSession(principal,projectId,sessionId);
    if(session.projectId!==projectId||session.id!==sessionId||!session.nativeThreadId||!session.nativeSessionId||
        !(await this.authorized(session)&&await this.deps.allowedCwd(projectId,session.cwd)||await this.owned(session)))
      throw new DomainError("FORBIDDEN","此会话没有当前可读的原生绑定。");
    return bindingOf(session);
  }
  async workspaceHistory(principal:Principal,projectId:string,sessionId:string,
    options:NativeWorkspaceReadOptions):Promise<NativeWorkspacePage>{
    const session=await this.deps.workflow.getRuntimeSession(principal,projectId,sessionId);
    this.requireFullSessionRead(principal, session);
    if(session.projectId!==projectId||session.id!==sessionId||!session.nativeThreadId||!session.nativeSessionId)
      throw new DomainError("RUNTIME_READ_UNAVAILABLE","此会话没有可验证的原生历史绑定。");
    if(!this.runtime.readWorkspaceHistory)
      throw new DomainError("RUNTIME_READ_UNAVAILABLE","当前执行适配器不支持会话时间线读取。");
    try { return await this.runtime.readWorkspaceHistory(await this.readBinding(session),options); }
    catch(error){
      if(error instanceof RuntimeServerError&&error.category==='permission_denied')
        throw new DomainError('FORBIDDEN','Native history access was denied');
      throw this.readFailure(error);
    }
  }
  nativeStartsAvailable():boolean { return this.available && !this.recovering && !this.stopped && this.deps.canWrite(); }
  approvePreTurnContinuation(projectId:string,runId:string,principal:Principal,
    command:Parameters<RuntimeWorkflowService['approvePreTurnContinuation']>[3]){
    return this.deps.trusted.approvePreTurnContinuation(projectId,runId,principal,command);
  }
  readPreTurnContinuationDecision(projectId:string,runId:string,principal:Principal,
    command:Parameters<RuntimeWorkflowService['approvePreTurnContinuation']>[3]){
    return this.deps.trusted.readPreTurnContinuationDecision(projectId,runId,principal,command);
  }
  status(projectId?: string) {
    const faults = projectId ? [...this.faults.values()].filter(fault => fault.projectId === projectId) : [];
    const diagnostics = new Map<string, NativeChildDiagnostic>();
    for (const candidate of [...this.priorNativeChildDiagnostics,...(this.runtime.listChildDiagnostics?.() ?? [])]){
      const validated=nativeChildDiagnosticSchema.safeParse(candidate);
      if(!validated.success)continue;
      const item=validated.data as NativeChildDiagnostic;
      const prior=diagnostics.get(item.startId);
      // A child exit is terminal evidence. Loss and exit snapshots may share the
      // first loss timestamp, and projects can persist only one of the two.
      if(!prior||
        (item.exitObserved&&!prior.exitObserved)||
        (item.exitObserved===prior.exitObserved&&item.observedAtUtc>prior.observedAtUtc))
        diagnostics.set(item.startId,item);
    }
    return { available: this.available && this.runtime.isReady(),
      error: this.serviceError ?? faults.at(-1)?.message ?? null, faults,
      autoRecover: { ...this.autoState },
      nativeChildDiagnostics: [...diagnostics.values()]
        .sort((a,b)=>b.observedAtUtc.localeCompare(a.observedAtUtc)).slice(0,16) };
  }
  private faultKey(projectId: string, phase: RuntimeFaultPhase, sessionId?: string, runId?: string) {
    return `${projectId}:${runId ? `run:${runId}` : sessionId ? `session:${sessionId}` : "project"}:${phase}`;
  }
  private recordFault(projectId: string, phase: RuntimeFaultPhase, error: unknown,
    sessionId?: string, runId?: string, category = faultCategory(error), message = faultMessage[phase]) {
    const fault: RuntimeFault = {projectId,sessionId:sessionId??null,runId:runId??null,
      phase,category,message,observedAtUtc:new Date().toISOString()};
    if ((error instanceof RuntimeServerError || error instanceof RuntimeUnknownError) &&
      (error.method === "thread/archive" || error.method === "thread/resume" || error.method === "turn/start")) fault.nativeMethod = error.method;
    if (error instanceof RuntimeServerError) {
      fault.nativeCode = error.code;
      fault.nativeCategory = error.category;
    }
    const key=this.faultKey(projectId,phase,sessionId,runId);
    this.faults.delete(key);this.faults.set(key,fault);
  }
  private clearFault(projectId: string, sessionId?: string, runId?: string, phase?: RuntimeFaultPhase,
    preservePhase?: RuntimeFaultPhase) {
    for (const [key,fault] of this.faults) {
      if (fault.projectId === projectId && fault.sessionId === (sessionId ?? null) && fault.runId === (runId ?? null) &&
          (phase ? fault.phase === phase : fault.phase !== "approval_receipt" && fault.phase !== preservePhase)) this.faults.delete(key);
    }
  }
  private principal(projectId: string): Principal {
    const principal = this.deps.principals.find(p => hasPermission(p, projectId, "session"));
    if (!principal) throw new Error("Project authority is unavailable");
    return principal;
  }
  private async authorized(session: RuntimeSessionRecord, actorId = session.actorId): Promise<boolean> {
    return this.deps.principals.some(p => p.actorId === actorId &&
      hasDecisionAuthority(p, session.projectId, "session") && mayAccessSession(p, session.projectId, session.id)) &&
      await this.deps.hasGrant({ projectId: session.projectId, actorId, roleId: session.roleId,
        authorizationScope: session.authorizationScope, cwd: session.cwd, sandbox: session.sandbox,
        model: session.model, approvalPolicy: session.approvalPolicy }, session);
  }
  private async owned(session: RuntimeSessionRecord, run?: RuntimeRunRecord): Promise<boolean> {
    return !!this.deps.canSettleOwned && !!await this.deps.canSettleOwned(session, run) &&
      !!await this.deps.ownedCwd?.(session.projectId, session.cwd);
  }
  async start(): Promise<void> {
    if (this.stopped) throw new Error("Runner has stopped");
    for(const projectId of this.projects()){
      for(const item of await this.deps.trusted.recentNativeChildDiagnostics?.(projectId)??[]){
        try{
          const diagnostic=nativeChildDiagnosticSchema.safeParse(JSON.parse(item.detail));
          if(diagnostic.success)this.priorNativeChildDiagnostics.push(diagnostic.data as NativeChildDiagnostic);
        }catch{/* Older host events are not diagnostic snapshots. */}
      }
    }
    this.priorNativeChildDiagnostics=this.status().nativeChildDiagnostics;
    this.attachRuntime();
    await this.runtime.open();
    await Promise.all([this.deps.nativeInputs?.opened(), this.deps.nativeObservation?.opened()]);
    await this.writable();
    if (this.stopped || !this.deps.canWrite()) throw new Error("The service stops, or may not write any more");
    for (const projectId of this.projects()) await this.deps.trusted.recoverDispatching(projectId, this.providers());
    this.available = true;
    await this.pump();
    this.ensureTimer();
  }
  /** The lock may be lost again after a wait for it was over. That is no fault of the engine that was just opened: wait once more. */
  private async writable(): Promise<void> { if (!this.deps.canWrite()) await this.deps.whenWritable?.(); }
  /**
   * Saves how an engine ended as soon as this service may write, once more when the database went away on the way, and then gives it up:
   * a record that failed would keep that engine from ever being replaced.
   */
  private async kept(engine: string, save: () => Promise<unknown>): Promise<void> {
    for (let failed = 0; failed < 2;) {
      if (await this.deps.whenWritable?.() === false) return;
      try { await save(); return; }
      catch (error) {
        // The writer's lock went with the same database: that is waited for, and is not the record's fault.
        if (!this.deps.whenWritable || this.deps.canWrite()) failed++;
        if (failed === 2) console.warn(`How the engine ${engine} ended could not be saved: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`);
      }
    }
  }
  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.pump(); }, 2000);
    this.timer.unref();
  }
  private attachRuntime(): void {
    this.deps.nativeInputs?.attach(this.runtime);
    this.deps.nativeObservation?.attach(this.runtime);
    this.deps.engineTroubles?.attach(this.runtime);
    const runtime=this.runtime;
    this.unsubscribeChildDiagnostic=runtime.onChildDiagnostic?.(async diagnostic=>{
      for(const projectId of this.projects())
        await this.kept(`${diagnostic.startId} (pid ${diagnostic.pid})`,async()=>this.deps.trusted.recordNativeChildDiagnostic?.(projectId,diagnostic));
    })??null;
    this.workspaceRuntime=runtime;
    this.unsubscribeWorkspaceUpdate=runtime.onWorkspaceUpdate?.(event=>{
      if(this.workspaceRuntime!==runtime||this.stopped||!this.available)return;
      for(const listener of this.workspaceUpdates)try{listener(event)}catch{/* observers cannot break transport */}
    })??null;
    this.unsubscribeHelpers=runtime.onHelpers?.(session=>{ for(const listener of this.helperListeners)try{listener(session)}catch{/* observers cannot break transport */} })??null;
    this.unsubscribeRuntimeEvent=runtime.onEvent?.(event=>{
      if(this.workspaceRuntime!==runtime||this.stopped)return;
      for(const listener of this.runtimeEvents)try{listener(event)}catch{/* observers cannot break transport */}
    })??null;
    this.unsubscribeDisconnect = runtime.onDisconnect(reason => {
      if (this.stopped||this.workspaceRuntime!==runtime) return;
      this.available = false;
      this.serviceError = "Codex 执行连接已断开；需要显式恢复。";
      this.workspaceDisconnected(reason);
      this.beginAutoRecover();
    });
    this.unsubscribeApproval = this.runtime.onApprovalRequest(async request => {
      const approval = { id: request.id, method: request.method,
        ...(request.projectId ? { projectId: request.projectId } : {}),
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.threadId ? { threadId: request.threadId } : {}),
        ...(request.turnId ? { turnId: request.turnId } : {}) };
      this.approvalQueue.push(approval);
      try {
        await this.flushApprovals(approval);
        if (this.approvalQueue.includes(approval)) throw new Error("Owned approval could not be correlated");
      }
      catch (error) {
        if (approval.projectId) this.recordFault(approval.projectId,"approval_receipt",error,approval.sessionId);
        this.available = false;
        this.serviceError = "审批拒绝回执未能保存；需要显式恢复。";
        throw new Error("Approval evidence unavailable");
      }
    });
  }
  /**
   * A lost Codex child is replaced by itself, but only on proof and within limits (defect 5766e9e3):
   * - only when everything that is not ready is the Codex runtime, and only after its child's exit was actually observed (not just a closed stdout),
   *   so a child that may still be alive is never replaced behind its back;
   * - after 5 s, then 30 s, then 2 min, at most three times inside 30 minutes; after that it stops, says why in `status().error`, and waits for an explicit
   *   `runtime.recover`, as it always did;
   * - `reopen` replaces only the runtimes that lost readiness, so a Claude Turn that is running keeps going.
   * What happens to a message Turn that was in flight is unchanged: the original native Turn is read back, settled if it ended, and otherwise it is unknown and the
   * Session's recovery gate closes for a person. Nothing is replayed.
   */
  private beginAutoRecover(): void {
    if (!this.autoPolicy.enabled || this.stopped || this.autoLoop) return;
    this.autoLoop = this.runAutoRecover().catch(() => undefined).finally(() => { this.autoLoop = null; });
  }
  private autoSleep(ms: number): Promise<void> {
    return new Promise(resolveSleep => {
      const timer = setTimeout(() => { this.autoWake = null; resolveSleep(); }, ms);
      timer.unref();
      this.autoWake = () => { clearTimeout(timer); this.autoWake = null; resolveSleep(); };
    });
  }
  private autoRecoverable(): boolean {
    const routed = this.runtime instanceof ProviderRoutedRuntime && this.runtime.canReplace() ? this.runtime : null;
    const lost = routed ? routed.unreadyProviders() : this.providers();
    return lost.length > 0 && lost.every(provider => provider === "codex");
  }
  private lostChildExitProven(): boolean {
    const latest = this.status().nativeChildDiagnostics[0];
    return !!latest && latest.exitObserved && latest.stopReason !== "adapter_closed";
  }
  private autoSettled(): boolean { return this.stopped || (this.available && this.runtime.isReady()); }
  private setAuto(patch: Partial<AutoRecoverView>): void { this.autoState = { ...this.autoState, ...patch }; }
  private async runAutoRecover(): Promise<void> {
    const policy = this.autoPolicy;
    if (!this.autoRecoverable()) { this.setAuto({ state: "idle", reason: "not a Codex child loss; explicit recovery only" }); return; }
    const deadline = Date.now() + policy.exitEvidenceWaitMs;
    this.setAuto({ state: "waiting_for_exit", reason: "waiting for proof that the lost Codex child exited", nextAttemptAtUtc: null });
    while (!this.lostChildExitProven()) {
      if (this.autoSettled()) { this.setAuto({ state: "idle", reason: null }); return; }
      if (Date.now() >= deadline) {
        this.serviceError = "Codex 执行连接已断开，且没有观察到旧子进程已退出；不自动恢复，需要核对后显式恢复。";
        this.setAuto({ state: "no_exit_evidence", reason: "the lost child's exit was not observed in time; not replacing a child that may still be alive" });
        return;
      }
      await this.autoSleep(250);
    }
    for (;;) {
      if (this.autoSettled()) { this.setAuto({ state: "idle", reason: null, nextAttemptAtUtc: null }); return; }
      const now = Date.now();
      this.autoAttempts = this.autoAttempts.filter(at => now - at < policy.windowMs);
      if (this.autoAttempts.length >= policy.delaysMs.length) {
        this.serviceError = `Codex 执行连接已断开；自动恢复已尝试 ${this.autoAttempts.length} 次仍未成功，已停止，需要检查后显式恢复。`;
        this.setAuto({ state: "exhausted", attempts: this.autoAttempts.length, nextAttemptAtUtc: null,
          reason: `automatic recovery stopped after ${this.autoAttempts.length} attempts within ${Math.round(policy.windowMs / 60000)} minutes` });
        return;
      }
      const delay = policy.delaysMs[this.autoAttempts.length]!;
      this.serviceError = `Codex 执行连接已断开；${Math.round(delay / 1000)} 秒后自动恢复（第 ${this.autoAttempts.length + 1}/${policy.delaysMs.length} 次）。`;
      this.setAuto({ state: "scheduled", attempts: this.autoAttempts.length, nextAttemptAtUtc: new Date(now + delay).toISOString(), reason: "the lost child's exit was observed" });
      await this.autoSleep(delay);
      if (this.autoSettled()) { this.setAuto({ state: "idle", reason: null, nextAttemptAtUtc: null }); return; }
      // A coordinator that cannot write now is not an attempt: wait for it to be able to, then go on.
      if (!this.deps.canWrite()) { await this.autoSleep(5000); continue; }
      this.autoAttempts.push(Date.now());
      this.setAuto({ state: "recovering", attempts: this.autoAttempts.length, nextAttemptAtUtc: null });
      try {
        await this.recover();
        // It may have ended again while it was put to use. Its loss was told while this loop was at work, so nobody else sees to it.
        if (!this.autoSettled()) throw new Error("The new connection ended while it was put to use");
        this.setAuto({ state: "idle", reason: null, lastError: null });
        return;
      } catch (error) {
        this.setAuto({ lastError: error instanceof Error ? error.message.slice(0, 200) : "recovery failed" });
      }
    }
  }
  async recover(): Promise<void> {
    if (this.stopped || !this.deps.canWrite()) throw new Error("Coordinator cannot recover runtime now");
    if (this.available && this.runtime.isReady()) return;
    if (this.recovering) return this.recovering;
    this.recovering = this.reopen().finally(() => { this.recovering = null; });
    return this.recovering;
  }
  /**
   * Replaces one provider's runtime although it still reports ready (defect 548712ac: a Codex child that is alive but refuses `thread/resume` for a loaded Thread).
   * Only when the host says nothing else is running on it, because replacing the child ends every Turn that child is running. Answers whether it was replaced.
   */
  async replaceProvider(provider: RuntimeProvider, workInFlight: () => Promise<boolean>): Promise<boolean> {
    if (this.stopped || !this.available || !this.deps.canWrite() || this.recovering || this.replacing || !this.providers().includes(provider)) return false;
    // Held across the inspection too, so two requests never overlap.
    this.replacing = true;
    try {
      if (await workInFlight()) return false;
      if (this.stopped || !this.available || this.recovering) return false;
      this.recovering = this.reopen([provider]).finally(() => { this.recovering = null; });
      await this.recovering;
      return true;
    } finally { this.replacing = false; }
  }
  private async reopen(force: readonly RuntimeProvider[] = []): Promise<void> {
    this.available = false;
    if (this.busy) await this.busy;
    this.detachWorkspaceRuntime();
    this.workspaceDisconnected('Native runtime is being replaced');
    this.unsubscribeDisconnect?.(); this.unsubscribeApproval?.();
    try {
      // Several runtimes: replace only those that lost readiness, so a Turn another runtime is running keeps going.
      // With every runtime ready the fault is not a lost connection, and everything is replaced as before.
      const routed = this.runtime instanceof ProviderRoutedRuntime && this.runtime.canReplace() &&
        (this.runtime.unreadyProviders().length || force.length) ? this.runtime : null;
      // A replacement must wait for proof that the previous owned child exited.
      let replaced: RuntimeProvider[];
      if (routed) replaced = await routed.closeProviders([...new Set([...routed.unreadyProviders(), ...force])]);
      else { replaced = this.providers(); await this.runtime.close(); }
      await this.runtime.flushChildDiagnostics?.();
      await this.deps.nativeInputs?.drain();
      await this.deps.nativeObservation?.drain();
      this.priorNativeChildDiagnostics=this.status().nativeChildDiagnostics;
      this.unsubscribeChildDiagnostic?.(); this.unsubscribeChildDiagnostic=null;
      // Only now: that the helpers went with their engine is told while it closes.
      this.unsubscribeHelpers?.(); this.unsubscribeHelpers=null;
      // Stopped while the old child was being closed: do not start another one.
      if (this.stopped) throw new Error("Runtime runner stopped during recovery");
      if (routed) routed.rebuild(replaced);
      else this.runtime = this.deps.runtimeFactory();
      this.registered.clear(); this.checkedNames.clear(); this.interruptAttempted.clear();
      this.attachRuntime();
      if (routed) await routed.openProviders(replaced);
      else { await this.runtime.open(); replaced = this.providers(); }
      // Together: each waits until this service may write, and what the new connection says is listened to from the start.
      await Promise.all([this.deps.nativeInputs?.opened(), this.deps.nativeObservation?.opened()]);
      await this.writable();
      // Meanwhile this service may have begun to stop, and the new connection may be gone too: then this was no recovery, and the next attempt is due.
      if (this.stopped || !this.deps.canWrite() || !this.runtime.isReady()) throw new Error("The new connection ended, or this service may not write any more");
      for (const projectId of this.projects()) await this.deps.trusted.recoverDispatching(projectId, replaced);
      this.serviceError = null;
      this.available = true;
      await this.pump();
      this.ensureTimer();
    } catch (error) {
      this.available = false;
      this.serviceError = "执行连接恢复失败；需要检查原运行状态。";
      throw error;
    }
  }
  private projects(): string[] { return [...new Set(this.deps.principals.flatMap(p => p.projectIds))]; }
  async pump(): Promise<void> {
    if (this.stopped || !this.available || !this.deps.canWrite()) return;
    if (this.busy) return this.busy;
    this.busy = this.cycle().finally(() => { this.busy = null; });
    return this.busy;
  }
  private async cycle(): Promise<void> {
    for (const projectId of this.projects()) {
      if (!this.deps.canWrite() || this.stopped) return;
      try {
        const principal = this.principal(projectId);
        // Uncreated authorized project scopes are normal, and have no runtime work.
        try { await this.deps.workflow.getProject(principal, projectId); }
        catch (error) {
          if (error instanceof DomainError && error.code === "NOT_FOUND") continue;
          this.recordFault(projectId,"project_scan",error);
          continue;
        }
        // A Session belongs to the provider it was created with; never drive it through another adapter.
        const providers = new Set(this.providers());
        const allSessions = await this.deps.workflow.listRuntimeSessions(principal, projectId);
        const sessions = allSessions.filter(session => providers.has(sessionProvider(session)));
        const ownSessionIds = new Set(sessions.map(session => session.id));
        const runs = (await this.deps.workflow.listRuntimeRuns(principal, projectId)).filter(run => ownSessionIds.has(run.sessionId));
        for (const session of sessions) {
          if (session.state === "ready") this.clearFault(projectId, session.id, undefined, undefined, "session_name_sync");
          if (session.state === "closed") this.clearFault(projectId, session.id);
          if (session.state === "reserved") {
            try { await this.create(session); }
            catch (error) { this.recordFault(projectId,"session_create",error,session.id); }
          }
          if (session.state === "ready" && session.executionProfile &&
              ["pending","attempting","unknown"].includes(session.executionProfile.activationState) &&
              !runs.some(run=>run.sessionId===session.id&&["requested","dispatching","running","unknown"].includes(run.state))) {
            try {
              if(await this.authorized(session) && await this.deps.allowedCwd(session.projectId,session.cwd))
                await this.executionBinding(session);
            } catch(error) { this.recordFault(projectId,"profile_activation",error,session.id); }
          }
          if (session.state === "ready" && this.deps.profileForSession) {
            try { await this.syncSessionName(principal, session); }
            catch (error) { this.recordFault(projectId,"session_name_sync",error,session.id); }
          }
          if (session.state === "closing") {
            try { if (await this.closeSession(session)) this.clearFault(projectId,session.id); }
            catch (error) { this.recordFault(projectId,"session_close",error,session.id); }
          }
        }
        for (const run of runs) {
          if (["completed","failed","interrupted"].includes(run.state)) { this.clearFault(projectId,run.sessionId,run.id);continue; }
          try { if (await this.process(principal, run)) this.clearFault(projectId,run.sessionId,run.id); }
          catch (error) { this.recordFault(projectId,"run_reconcile",error,run.sessionId,run.id); }
        }
        await this.flushApprovals();
        // Native user input and workspace observation are Codex connection features.
        const codexSessions = sessions.filter(session => sessionProvider(session) === "codex");
        await this.deps.nativeInputs?.pump(projectId, codexSessions);
        await this.deps.nativeObservation?.pump(projectId, codexSessions);
        await this.deps.engineTroubles?.pump(projectId, codexSessions);
        this.clearFault(projectId);
      } catch (error) { this.recordFault(projectId,"project_scan",error); }
    }
  }
  /**
   * True only when a live native process itself answered the thread read with "cannot read or load this thread" (a server rejection, never a
   * timeout, a lost connection or a local error) AND the thread is in neither native listing (the archived one was just read by the caller,
   * the unarchived one is read here). A thread that is listed but unreadable, or any listing that cannot be read, is not absent.
   */
  private async nativeThreadAbsent(binding: RuntimeBinding, readError: unknown): Promise<boolean> {
    if (!(readError instanceof RuntimeServerError) || readError.method !== "thread/read" ||
      (readError.category !== "thread_unavailable" && readError.category !== "rollout_not_found")) return false;
    if (typeof this.runtime.isThreadListed !== "function") return false;
    try { return (await this.runtime.isThreadListed(binding)) === false; }
    catch { return false; }
  }
  private async closeSession(session: RuntimeSessionRecord): Promise<boolean> {
    if (!session.closeOperationId || !(await this.authorized(session) && await this.deps.allowedCwd(session.projectId, session.cwd) || await this.owned(session)))
      throw new Error("Session close authority or intent is unavailable");
    if (!this.runtime.isThreadArchived) throw new Error("Native archive verification unsupported");
    const binding = bindingOf(session);
    await this.runtime.registerBinding(binding);
    // Readback comes before any write, including after a restart or lost acknowledgement.
    const retainUnverifiedAttempt = () => {
      const prior = this.faults.get(this.faultKey(session.projectId,"session_close",session.id));
      if (prior?.category !== "native_rejected" && prior?.category !== "authorization")
        this.recordFault(session.projectId,"session_close",null,session.id,undefined,"unknown_outcome");
    };
    let archivedBefore: boolean;
    try { archivedBefore = await this.runtime.isThreadArchived(binding); }
    catch (error) {
      // Before an attempt, a failed precheck must stop archive; after one, its outcome stays unknown.
      if (!session.closeAttemptedAt) throw error;
      retainUnverifiedAttempt();
      return false;
    }
    if (archivedBefore) {
      await this.deps.trusted.confirmSessionClosed(session.projectId, binding, session.closeOperationId);
      return true;
    }
    if (session.closeAttemptedAt) {
      retainUnverifiedAttempt();
      return false;
    }
    if (!this.runtime.archiveThread) throw new Error("Native archive unsupported");
    // Native source is a UI classification, not proof of who created the thread.
    // inspect validates the exact persisted thread/session/cwd binding before archive.
    try { await this.runtime.inspect(binding); }
    catch (error) {
      if (await this.nativeThreadAbsent(binding, error)) {
        await this.deps.trusted.confirmSessionNativeAbsent(session.projectId, binding, session.closeOperationId);
        return true;
      }
      throw error;
    }
    await this.deps.trusted.markSessionArchiveAttempt(session.projectId, session.id, session.closeOperationId);
    let archiveError: RuntimeServerError | null = null;
    try { await this.runtime.archiveThread(binding); }
    catch (error) {
      // Only an explicit native rejection is classifiable; lost replies remain unknown.
      if (error instanceof RuntimeServerError) archiveError = error;
    }
    let archivedAfter: boolean;
    try { archivedAfter = await this.runtime.isThreadArchived(binding); }
    catch {
      // The archive may have happened even when verification itself fails.
      this.recordFault(session.projectId,"session_close",archiveError,session.id,undefined,
        archiveError ? faultCategory(archiveError) : "unknown_outcome");
      return false;
    }
    if (archivedAfter) {
      await this.deps.trusted.confirmSessionClosed(session.projectId, binding, session.closeOperationId);
      return true;
    }
    this.recordFault(session.projectId,"session_close",archiveError,session.id,undefined,
      archiveError ? faultCategory(archiveError) : "unknown_outcome");
    return false;
  }
  /**
   * Whether nothing may be started on this Session's engine. Asked before anything is written down about a start: the Session or the Run stays as it
   * was, the fault says why, and the next poll asks again.
   */
  private async engineUnfit(session: RuntimeSessionRecord, phase: RuntimeFaultPhase, runId?: string): Promise<boolean> {
    const unfit = await runtimeForProvider(this.runtime, sessionProvider(session))?.unfitEngine?.();
    if (unfit) this.recordFault(session.projectId, phase, null, session.id, runId, "unavailable", unfit.version
      ? `${unfit.name} ${unfit.version} 太旧，要 ${unfit.needs} 或更新。还没开始，换好以后自动接着做。`
      : `读不出 ${unfit.name} 的版本，不知道能不能用。还没开始，读得出来以后自动接着做。`);
    else {
      // What this said is over now, not when the Run ends.
      const key = this.faultKey(session.projectId, phase, session.id, runId);
      if (this.saidUnfit(key)) this.faults.delete(key);
    }
    return !!unfit;
  }
  /** What `engineUnfit` said and still stands; a fault in the phase's own words is about something else. */
  private saidUnfit(key: string): string | null {
    const fault = this.faults.get(key);
    return fault && fault.message !== faultMessage[fault.phase] ? fault.message : null;
  }
  /** Why a Session that was asked for is not being made yet; null when nothing keeps it waiting. */
  notCreatedYet(projectId: string, sessionId: string): string | null { return this.saidUnfit(this.faultKey(projectId, "session_create", sessionId)); }
  /** The Runs that are not started because their engine will not do: it is too old, or does not say which it is. Not those that wait for their place. */
  runsNotStarted(): string[] { return [...this.faults].flatMap(([key, fault]) => fault.runId && this.saidUnfit(key) ? [fault.runId] : []); }
  private async create(session: RuntimeSessionRecord): Promise<void> {
    if (!await this.authorized(session) || !await this.deps.allowedCwd(session.projectId, session.cwd)) return;
    if (this.deps.mayCreateSession && !await this.deps.mayCreateSession(session)) return;
    if (await this.engineUnfit(session, "session_create")) return;
    await this.deps.trusted.beginSessionCreate(session.projectId, session.id);
    try {
      const binding = await this.runtime.create(specOf(session));
      // Before the Session counts as usable: words said into one that no restart can read back stay queued for ever.
      await this.persist(binding);
      await this.deps.trusted.bindSession(session.projectId, session.id, binding);
      this.registered.add(session.id);
      this.clearFault(session.projectId,session.id);
    } catch (error) {
      await this.deps.trusted.markSessionUnknown(session.projectId, session.id, "Thread creation acknowledgement unavailable; no automatic retry");
      this.recordFault(session.projectId,"session_create",error,session.id,undefined,"unknown_outcome");
    }
  }
  /** A failure leaves the Session as it was before this step existed; it is not a failure to create it. */
  private async persist(binding: RuntimeBinding): Promise<void> {
    if (runtimeForBinding(this.runtime, binding).capabilities?.().naming === false) return;
    try { await this.runtime.persistThread?.(binding); }
    catch (error) { console.warn(`A new native conversation could not be written to disk: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); }
  }
  private async syncSessionName(principal: Principal, session: RuntimeSessionRecord): Promise<void> {
    const profile = await this.deps.profileForSession!(principal, session);
    if (!profile?.displayName || profile.projectId !== session.projectId || profile.target.kind !== "owned" ||
        profile.target.sessionId !== session.id) return;
    if (this.checkedNames.get(session.id) === profile.version) return;
    if (!await this.authorized(session) || !await this.deps.allowedCwd(session.projectId, session.cwd)) return;
    const binding = bindingOf(session);
    // A runtime without native titles keeps the name in evoLoop's own profile only.
    if (runtimeForBinding(this.runtime, binding).capabilities?.().naming === false) { this.checkedNames.set(session.id, profile.version); return; }
    if (!this.runtime.readThreadName || !this.runtime.setThreadName) throw new Error("Native Thread naming unavailable");
    await this.runtime.registerBinding(binding);
    const currentName = await this.runtime.readThreadName(binding);
    if (currentName === profile.displayName) {
      this.checkedNames.set(session.id, profile.version);
      this.clearFault(session.projectId, session.id, undefined, "session_name_sync");
      return;
    }
    // A profile change during native I/O wins; the next cycle reads its new version.
    const latest = await this.deps.profileForSession!(principal, session);
    if (!latest || latest.version !== profile.version || latest.displayName !== profile.displayName) return;
    // One native attempt per profile revision. A lost reply is read back, never replayed
    // in this connection; reconnect or a newer business name makes a fresh comparison.
    this.checkedNames.set(session.id, profile.version);
    let failure: unknown = null;
    try { await this.runtime.setThreadName(binding, profile.displayName); }
    catch (error) { failure = error; }
    try {
      if (await this.runtime.readThreadName(binding) === profile.displayName) {
        this.clearFault(session.projectId, session.id, undefined, "session_name_sync");
        return;
      }
    } catch (error) { failure ??= error; }
    throw failure ?? new Error("Native Thread name does not match the saved profile");
  }
  private async resumeForRun(session: RuntimeSessionRecord): Promise<RuntimeBinding> {
    if (!await this.authorized(session) || !await this.deps.allowedCwd(session.projectId, session.cwd)) throw new Error("Session authority is no longer available");
    const binding = bindingOf(session);
    if (!this.registered.has(session.id)) {
      await this.runtime.registerBinding(binding);
      await this.runtime.resume(binding, specOf(session));
      this.registered.add(session.id);
    }
    return binding;
  }
  /** An adopted revision is its own durable activation intent. A lost reply is read back, never resent. */
  private async executionBinding(session:RuntimeSessionRecord,run?:RuntimeRunRecord):Promise<RuntimeBinding|null>{
    const profile=session.executionProfile;
    if(!profile)return this.readBinding(session);
    if(run && (!run.executionProfile||run.executionProfile.revisionId!==profile.revision.revisionId||
      run.executionProfile.model!==profile.revision.model||run.executionProfile.sandbox!==session.sandbox||
      (run.executionProfile.reasoningEffort??null)!==(profile.revision.reasoningEffort??null)||
      run.executionProfile.approvalPolicy!==session.approvalPolicy||run.executionProfile.cwd!==session.cwd||
      run.executionProfile.authorizationScope!==session.authorizationScope))
      throw new DomainError("EXECUTION_PROFILE_MISMATCH","Run's fixed launch profile differs from its Session revision");
    if(profile.activationState==='active')return this.readBinding(session);
    if(profile.activationState==='rejected'){
      // The native operation was explicitly rejected before any Turn was sent. Keep the
      // immutable Run as a terminal failed attempt so a later revision requires a new Run.
      if(run)await this.deps.trusted.rejectDispatch(run.projectId,run.id,
        'Native Thread rejected this execution profile before Turn start');
      return null;
    }
    if(!this.runtime.activateExecutionProfile||!this.runtime.inspectExecutionProfileActivation)
      throw new DomainError("CAPABILITY_UNAVAILABLE","native execution profile activation is unavailable");
    const previousId=profile.activeRevisionId;
    if(!previousId)throw new DomainError("EXECUTION_PROFILE_MISSING","last confirmed execution profile revision is unavailable");
    const previous=await this.deps.trusted.getExecutionProfileRevision(session.projectId,session.id,previousId);
    if(previous.projectId!==session.projectId||previous.sessionId!==session.id||
      previous.cwd!==session.cwd||previous.authorizationScope!==session.authorizationScope)
      throw new DomainError("EXECUTION_PROFILE_MISMATCH","previous execution profile changed immutable Session identity");
    const prior=bindingOf(session);
    prior.resumeProfile={...prior.resumeProfile!,model:previous.model,reasoningEffort:previous.reasoningEffort??null,sandbox:previous.sandbox,
      approvalPolicy:previous.approvalPolicy,executionProfileRevisionId:previous.revisionId};
    const target=specOf(session),revisionId=profile.revision.revisionId,operationId=profile.revision.operationId;
    if(profile.activationState==='pending'){
      const permit=await this.deps.trusted.beginExecutionProfileActivation(session.projectId,session.id,revisionId,operationId);
      if(permit){
        try{
          const revised=await this.runtime.activateExecutionProfile(prior,target,revisionId,operationId);
          await this.deps.trusted.settleExecutionProfileActivation(session.projectId,session.id,revisionId,
            'active','Exact original Thread and complete execution profile confirmed by thread/resume');
          this.registered.add(session.id);
          return revised;
        }catch(error){
          // This stable adapter marker is emitted only before revision authorization
          // or fresh-proof consumption. Other protocol errors still have unknown outcomes.
          const safeZeroTurnRejection=error instanceof RuntimeProtocolError&&
            error.message.startsWith("EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED");
          const refused=error instanceof RuntimeProfileRefusedError;
          const state=safeZeroTurnRejection||profileChangeRejected(error)?'rejected':'unknown';
          this.logProfileFailure('activate',session,revisionId,state,error);
          await this.deps.trusted.settleExecutionProfileActivation(session.projectId,session.id,revisionId,state,
            state==='rejected'?(safeZeroTurnRejection?'Native read-only zero-Turn guard rejected the profile before activation':
              refused?'Refused before any native settings request; the last confirmed profile still applies':
              'Native thread/resume explicitly rejected the chosen profile'):
              'Native profile activation outcome is uncertain; original Thread requires readback');
          this.recordFault(session.projectId,'profile_activation',error,session.id,run?.id,
            state==='unknown'?'unknown_outcome':safeZeroTurnRejection||refused?'native_rejected':faultCategory(error));
          if(state==='rejected'&&run)await this.deps.trusted.rejectDispatch(run.projectId,run.id,
            'Native Thread rejected this execution profile before Turn start');
          return null;
        }
      }
    }
    let reapplied=false;
    try{
      let revised=await this.runtime.inspectExecutionProfileActivation(prior,target,revisionId,operationId);
      if(!revised){
        // The Thread does not run the target. Where the request never took effect no later read can confirm it, so the
        // same revision is applied again; the adapter sends nothing unless the Thread is vacant and still has its old settings.
        if(profile.activationState==='pending'||!this.runtime.reapplyExecutionProfile||!this.reapplyDue(revisionId))return null;
        reapplied=true;
        revised=await this.runtime.reapplyExecutionProfile(prior,target,revisionId,operationId);
        if(!revised)return null;
      }
      await this.deps.trusted.settleExecutionProfileActivation(session.projectId,session.id,revisionId,
        'active',reapplied?'Original Thread was vacant with its previous profile; the same revision was applied again and read back':
          'Exact original Thread and full configured execution profile independently confirmed');
      this.profileReapplies.delete(revisionId);
      if(reapplied)this.deps.logProfileActivation?.(`${revisionId}:recovered`,
        `Execution profile activation recovered: session=${session.id} revision=${revisionId}; the same revision was applied again and read back.`);
      this.registered.add(session.id);
      return revised;
    }catch(error){
      // Another process may hold the Thread for a moment after a restart: that is a wait, not a refusal of the profile.
      const rejected=reapplied&&profileChangeRejected(error)&&!(error instanceof RuntimeServerError&&error.category==='writer_conflict');
      this.logProfileFailure(reapplied?'reapply':'readback',session,revisionId,rejected?'rejected':'unknown',error);
      this.recordFault(session.projectId,'profile_activation',error,session.id,run?.id,rejected?'native_rejected':'verification');
      if(rejected){
        await this.deps.trusted.settleExecutionProfileActivation(session.projectId,session.id,revisionId,'rejected',
          'The repeated profile change was explicitly refused; the last confirmed profile still applies');
        this.profileReapplies.delete(revisionId);
      }else if(reapplied)this.reapplyLater(revisionId);
      return null;
    }
  }
  /** Failed repeats only; a busy Thread costs one read per cycle and is not counted. */
  private reapplyDue(revisionId:string):boolean{return Date.now()>=(this.profileReapplies.get(revisionId)?.nextAt??0);}
  private reapplyLater(revisionId:string):void{
    const failures=(this.profileReapplies.get(revisionId)?.failures??0)+1;
    this.profileReapplies.set(revisionId,{failures,nextAt:Date.now()+Math.min(600_000,15_000*2**(failures-1))});
  }
  /** The fault list keeps a fixed sentence and only until the next cycle; the log keeps what the native side actually said, redacted. */
  private logProfileFailure(stage:'activate'|'readback'|'reapply',session:RuntimeSessionRecord,revisionId:string,
    outcome:'unknown'|'rejected',error:unknown):void{
    const native=error instanceof RuntimeServerError?error.privateNative?.message:undefined;
    const text=error instanceof Error?[error.message,native].filter(Boolean).join('; native: '):'not an Error';
    this.deps.logProfileActivation?.(`${revisionId}:${stage}:${outcome}:${errorCode(error)}`,
      `Execution profile activation failed: stage=${stage} outcome=${outcome} session=${session.id} revision=${revisionId} `+
      `code=${errorCode(error)} error=${redact(text.replace(/\s+/g,' ').slice(0,4000)).slice(0,400)}`);
  }
  /** Register provenance and inspect metadata for reads without opening another native writer. */
  private async readBinding(session: RuntimeSessionRecord): Promise<RuntimeBinding> {
    if (!(await this.readAuthorized(session) && await this.deps.allowedCwd(session.projectId, session.cwd) || await this.owned(session)))
      throw new DomainError("FORBIDDEN", "当前会话授权或工作目录已失效，无法读取原生历史。");
    const binding = bindingOf(session);
    await this.runtime.registerBinding(binding);
    await this.runtime.inspect(binding);
    return binding;
  }
  private async readAuthorized(session: RuntimeSessionRecord, actorId = session.actorId): Promise<boolean> {
    return this.deps.principals.some(p => p.actorId === actorId &&
      hasPermission(p, session.projectId, "session") && mayAccessSession(p, session.projectId, session.id)) &&
      await this.deps.hasGrant({ projectId: session.projectId, actorId, roleId: session.roleId,
        authorizationScope: session.authorizationScope, cwd: session.cwd, sandbox: session.sandbox,
        model: session.model, approvalPolicy: session.approvalPolicy }, session);
  }
  private requireFullSessionRead(principal: Principal, session: RuntimeSessionRecord): void {
    if (!hasPermission(principal, session.projectId, "session") ||
        !mayAccessSession(principal, session.projectId, session.id))
      throw new DomainError("FORBIDDEN", "读取完整原生记录需要对此 Session 的 Session 权限。");
  }
  private readFailure(error: unknown): DomainError {
    if (error instanceof DomainError) return error;
    const detail = error instanceof RuntimeServerError ? `原生读取 ${error.method} 被拒绝（${error.category}，代码 ${error.code}）` :
      "原生读取或归属校验失败";
    return new DomainError("RUNTIME_READ_UNAVAILABLE", `${detail}。已保存的运行状态仍可读；请检查执行连接后重试读取，不要重发运行。`);
  }
  async history(principal: Principal, projectId: string, sessionId: string) {
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, sessionId);
    this.requireFullSessionRead(principal, session);
    try {
      const binding = await this.readBinding(session);
      const turns: RuntimeTurn[] = [];
      let turnCursor: string | undefined, nextTurnCursor: string | null = null;
      const seen = new Set<string>();
      for (let pageNumber = 0; pageNumber < 2; pageNumber++) {
        const page = await this.runtime.listTurns(binding, turnCursor);
        turns.push(...page.data);
        nextTurnCursor = page.nextCursor;
        if (turns.length >= 20 || !nextTurnCursor) break;
        if (seen.has(nextTurnCursor)) throw new Error("Runtime turn cursor repeated");
        seen.add(nextTurnCursor); turnCursor = nextTurnCursor;
      }
      const result = [];
      for (const turn of turns.slice(0,20)) {
        const items = await collect(cursor => this.runtime.listItems(binding, turn.id, cursor), 100);
        result.push({ id: turn.id, status: turn.status, messages: items.filter(item => ["userMessage", "agentMessage"].includes(String(object(item)?.type))).map(item => ({type:String(object(item)?.type),text:textOf(item)})) });
      }
      return { turns: result, truncated: !!nextTurnCursor || turns.length > 20, observedAt: new Date().toISOString() };
    } catch (error) {
      throw this.readFailure(error);
    }
  }
  private async input(principal: Principal, run: RuntimeRunRecord): Promise<TaskInputMaterial> {
    const fixed = await this.deps.workflow.getTaskRevision(principal, run.projectId, run.taskId, run.taskRevisionId);
    const current = await this.deps.workflow.getTask(principal, run.projectId, run.taskId);
    if (!fixed.basis || fixed.basis.id !== run.basisSetId || current.impacts.some(i => i.state === "pending")) throw new Error("Fixed basis needs review");
    await this.deps.workflow.validateTaskRevisionBasis(principal, run.projectId, run.taskId,
      run.taskRevisionId, run.basisSetId);
    const materials: string[] = [];
    const sources: EvaluationFixedRef[] = [];
    const primary = await this.deps.workflow.getDocumentPayloadRevision(principal, run.projectId,
      fixed.revision.contentDocumentId, fixed.revision.contentRevisionId);
    if (primary.projectId !== run.projectId || primary.documentId !== fixed.revision.contentDocumentId ||
      primary.id !== fixed.revision.contentRevisionId || primary.format !== "markdown" || primary.body !== fixed.revision.content)
      throw new Error("Fixed Task content differs from its pinned primary Document revision");
    materials.push(await fixedDocumentMaterial(principal, primary, this.deps.readDocumentOriginal));
    sources.push({ kind: "document", id: primary.documentId, revision: primary.id, contentHash: primary.contentHash });
    for (const member of fixed.basis.members) {
      if (member.documentId === fixed.revision.contentDocumentId && member.revisionId === fixed.revision.contentRevisionId) continue;
      const revision = await this.deps.workflow.getDocumentPayloadRevision(principal, run.projectId, member.documentId, member.revisionId);
      if (revision.projectId !== run.projectId || revision.documentId !== member.documentId || revision.id !== member.revisionId)
        throw new Error("Fixed document revision scope differs from the accepted basis");
      materials.push(await fixedDocumentMaterial(principal, revision, this.deps.readDocumentOriginal));
      sources.push({ kind: "document", id: revision.documentId, revision: revision.id, contentHash: revision.contentHash });
    }
    if (this.deps.readExternalMaterials) {
      const external = await this.deps.readExternalMaterials(principal, run.projectId, run.taskId, run.taskRevisionId);
      if (external) materials.push(external);
    }
    const input = `${marker(run.operationId)}\nProject task: ${fixed.revision.title}\nContent: ${fixed.revision.content}\nAcceptance: ${fixed.revision.acceptance}\nTask revision: ${fixed.revision.id}\nBasis set: ${fixed.basis.id}\n\n${materials.join("\n\n---\n\n")}\n\nAuthorized task input:\n${run.input}\n\nReport actual files, checks and limits. Native turn completion is not task acceptance or consumer use.`;
    if (Buffer.byteLength(input, "utf8") > 256 * 1024) throw new Error("Complete required context exceeds the first-version input limit");
    return { input, sources: uniqueEvaluationSources(sources), revision: fixed.revision, basis: fixed.basis };
  }

  /** The Task's own text for this Run, from its fixed revision and sources: everything the first message says except its pictures. */
  private async taskBody(principal: Principal, run: RuntimeRunRecord, session: RuntimeSessionRecord | null) {
    const fixed = await this.deps.workflow.getTaskRevision(principal, run.projectId, run.taskId, run.taskRevisionId);
    const current = await this.deps.workflow.getTask(principal, run.projectId, run.taskId);
    if (!fixed.basis || fixed.basis.id !== run.basisSetId || current.impacts.some(i => i.state === "pending"))
      throw new PreflightError("FIXED_SOURCE_INVALID", { kind: "task", id: run.taskId, revisionId: run.taskRevisionId });
    await this.deps.workflow.validateTaskRevisionBasis(principal, run.projectId, run.taskId,
      run.taskRevisionId, run.basisSetId);
    const refs = [{ documentId: fixed.revision.contentDocumentId, revisionId: fixed.revision.contentRevisionId },
      ...fixed.basis.members.filter(member => member.documentId !== fixed.revision.contentDocumentId ||
        member.revisionId !== fixed.revision.contentRevisionId)];
    const documents = [];
    const fixedRevisions: DocumentPayloadRevision[] = [];
    for (const ref of refs) {
      const source = { kind: "document" as const, id: ref.documentId, revisionId: ref.revisionId };
      let revision;
      try { revision = await this.deps.workflow.getDocumentPayloadRevision(principal, run.projectId, ref.documentId, ref.revisionId); }
      catch (error) {
        if (error instanceof DomainError && error.code === "FORBIDDEN") throw error;
        throw new PreflightError("FIXED_SOURCE_UNAVAILABLE", source);
      }
      if (revision.projectId !== run.projectId || revision.documentId !== ref.documentId || revision.id !== ref.revisionId ||
          (ref.documentId === fixed.revision.contentDocumentId && ref.revisionId === fixed.revision.contentRevisionId &&
            (revision.format !== "markdown" || revision.body !== fixed.revision.content)))
        throw new PreflightError("FIXED_SOURCE_INVALID", source);
      try { documents.push(fixedDocumentSummary(revision)); }
      catch { throw new PreflightError("FIXED_SOURCE_INVALID", source); }
      fixedRevisions.push(revision);
    }
    const cliEntry = await this.deps.cliEntryForRun?.(session, run) ?? null;
    const roleContext = session && cliEntry ? await this.deps.roleContextForRun?.(session,run) ?? null : null;
    // A Run that is sent out again is given the same version of a page as the first time.
    const was = this.deps.taskMethodForHandoff ? await this.deps.trusted.methodPages(run.projectId, run.id) : null, given = (name: string) => was?.find(page => page.name === name) ?? null;
    const taskMethod = await this.deps.taskMethodForHandoff?.(fixed.revision.method, run.projectId, given(fixed.revision.method ?? "")) ?? null;
    const proposal = current.revision?.id === run.taskRevisionId ? current.proposal ?? null : null;
    const prototypePage = readsPrototypePage(fixed.revision.method, fixed.revision.visualEvidence?.affectsInterface, proposal?.parts)
      ? await this.deps.taskMethodForHandoff?.(INTERFACE_TASK_METHOD, run.projectId, given(INTERFACE_TASK_METHOD)) ?? null : null;
    const built = buildLightweightInput(run, fixed.revision, fixed.basis, documents, cliEntry, roleContext, proposal, taskMethod, prototypePage);
    return { protocol: built.protocol, body: built.input, revision: fixed.revision, fixedRevisions,
      pages: was ? [] : [taskMethod, prototypePage].flatMap(page => page?.state === "skill" ? [asGiven(page.method)] : []) };
  }

  private async lightweightInput(principal: Principal, run: RuntimeRunRecord, session: RuntimeSessionRecord | null = null, takesImages = false) {
    const task = await this.taskBody(principal, run, session);
    const pictures = await this.taskImages(principal, run, task.revision, task.fixedRevisions, takesImages);
    // The Task's own text, then the pictures part, which always says what this message really carries: the pictures attached, their files
    // named for a runtime that takes no images, or that they could not be prepared. The hash of the whole is the input's identity; its two
    // parts are kept apart so a reviewed continuation can repeat the approved Task text exactly while saying truly what its pictures are now.
    const input = task.body + pictures.section;
    return { protocol: task.protocol, input, pages: task.pages, contentHash: digest(input), byteLength: Buffer.byteLength(input, "utf8"), images: pictures.paths,
      parts: { bodyHash: digest(task.body), pictures: { hash: digest(pictures.section), kind: pictures.kind, count: pictures.count } } };
  }

  /** For what is said to this Session; null while its engine has not told yet: before it is connected it only says what it may turn out to take. */
  imageInputOf(session: RuntimeSessionRecord): boolean | null {
    try { return this.imageInputFor(bindingOf(session)); } catch { return null; }
  }
  /** The same for a Session that this engine is only going to have. */
  imageInputFor(binding: Pick<RuntimeBinding, "owner">): boolean | null {
    try { return this.takesImages(binding) || (this.nativeAdapter(binding).isReady() ? false : null); } catch { return null; }
  }
  private takesImages(binding: Pick<RuntimeBinding, "owner">): boolean {
    try {
      const runtime = this.runtime as ManagedRuntime & { capabilitiesFor?(binding: Pick<RuntimeBinding, "owner">): RuntimeCapabilities };
      return (runtime.capabilitiesFor?.(binding) ?? runtime.capabilities?.())?.delivery.imageInput === true;
    } catch { return false; }
  }

  /**
   * The current and target pictures of an interface Task's fixed visual evidence, kept as local files: attached to the Run's first message
   * where the runtime takes images, named by path either way. Optional: any failure here sends the Run as text with a fixed note and records
   * a `task_images` fault; it never refuses the dispatch.
   */
  private async taskImages(principal: Principal, run: RuntimeRunRecord, revision: TaskRevision, fixedRevisions: DocumentPayloadRevision[],
    takesImages: boolean): Promise<{ paths: string[]; section: string; kind: TaskInputPictures["kind"]; count: number }> {
    const root = this.deps.taskImageRoot;
    if (!root || !this.deps.blobsForPrincipal || revision.visualEvidence?.affectsInterface !== true || !revision.visualEvidence.documents.length)
      return { paths: [], section: "", kind: "none", count: 0 };
    try {
      const visual: DocumentPayloadRevision[] = [];
      for (const ref of revision.visualEvidence.documents)
        visual.push(fixedRevisions.find(item => item.documentId === ref.documentId && item.id === ref.revisionId) ??
          await this.deps.workflow.getDocumentPayloadRevision(principal, run.projectId, ref.documentId, ref.revisionId));
      const selected = selectTaskImages(revision, visual);
      if (!selected.length) return { paths: [], section: "", kind: "none", count: 0 };
      const named = selected.map(image => taskImagePath(root, run.projectId, image.asset));
      const paths = await materializeTaskImages(root, run.projectId, selected, await this.deps.blobsForPrincipal(principal));
      return { paths: takesImages ? paths : [], section: taskImagesSection(selected, named, takesImages),
        kind: takesImages ? "attached" : "named", count: paths.length };
    } catch (error) {
      this.recordFault(run.projectId, "task_images", error, run.sessionId, run.id);
      return { paths: [], section: TASK_IMAGES_FAILED, kind: "failed", count: 0 };
    }
  }

  private async evaluationSources(principal: Principal, session: RuntimeSessionRecord, run: RuntimeRunRecord,
    taskInput: TaskInputMaterial): Promise<{ evaluation: Awaited<ReturnType<WorkflowService["getEvaluation"]>>; sources: EvaluationFixedRef[] }> {
    const binding = run.evaluationBinding;
    if (!binding) throw new Error("Evaluation binding is missing");
    const evaluation = await this.deps.workflow.getEvaluation(principal, run.projectId, binding.evaluationId, binding.revisionId);
    const definition = evaluation.definition;
    const condition = definition.conditions.find(item => item.id === binding.conditionId);
    if (evaluation.projectId !== run.projectId || evaluation.id !== binding.revisionId ||
        definition.case.id !== binding.caseId || definition.case.taskId !== run.taskId ||
        definition.case.sourceTaskRevisionId !== binding.sourceTaskRevisionId ||
        run.taskRevisionId !== binding.actualTaskRevisionId || run.input !== definition.case.commonInput || !condition)
      throw new Error("Evaluation binding no longer matches its frozen case, condition or Run input");
    if (!session.model || session.model !== condition.model || session.cwd !== condition.environment.cwd ||
        session.authorizationScope !== condition.environment.authorizationScope || session.sandbox !== condition.environment.sandbox ||
        session.approvalPolicy !== condition.environment.approvalPolicy)
      throw new Error("Owned session no longer matches the frozen evaluation condition");

    const signature = definition.case.sourceSignature;
    const revision = taskInput.revision;
    if (revision.projectId !== run.projectId || revision.taskId !== run.taskId || revision.id !== run.taskRevisionId ||
        revision.title !== signature.title || revision.contentDocumentId !== signature.contentDocumentId ||
        revision.contentRevisionId !== signature.contentRevisionId || revision.acceptance !== signature.acceptance ||
        revision.owner !== signature.owner || (revision.kind ?? "unclassified") !== signature.kind)
      throw new Error("Actual Task revision differs from the frozen evaluation business signature");
    const primary = taskInput.sources.find(source => source.kind === "document" &&
      source.id === signature.contentDocumentId && source.revision === signature.contentRevisionId);
    if (!primary) throw new Error("Frozen Task primary content is missing from the verified Task input");
    const signatureDocuments = uniqueEvaluationSources([
      primary,
      ...signature.basis.map(source => ({ kind: "document" as const, id: source.documentId,
        revision: source.revisionId, contentHash: source.contentHash })),
    ]);
    const actualDocuments = taskInput.sources.filter(source => source.kind === "document");
    if (canonicalEvaluationJson(signatureDocuments) !== canonicalEvaluationJson(actualDocuments))
      throw new Error("Actual Task basis differs from the frozen evaluation source signature");
    if (signature.external.length && !this.deps.readExternalMaterials)
      throw new Error("Frozen Task external references cannot be loaded; evaluation input is incomplete");
    if (signature.external.some(source => source.kind === "run"))
      throw new Error("Evaluation packet cannot treat a Run input hash as a transcript original");

    const staticMaterials = [definition.protocol, ...definition.case.materials];
    if (staticMaterials.some(source => source.kind !== "document" && source.kind !== "git"))
      throw new Error("Evaluation protocol and common materials must be fixed Document or Git sources");
    if (condition.wikiRefs !== null && condition.wikiRefs?.some(source => source.kind !== "wiki"))
      throw new Error("Evaluation Wiki condition contains a non-Wiki source");
    const external = signature.external.filter((source): source is typeof source & { kind: "git" | "wiki" } => source.kind !== "run").map(source => ({ kind: source.kind, id: source.referenceId,
      revision: source.revision, contentHash: source.contentHash }));
    return { evaluation, sources: uniqueEvaluationSources([...taskInput.sources, ...external, ...staticMaterials, ...(condition.wikiRefs ?? [])]) };
  }

  private async loadEvaluationPacket(principal: Principal, run: RuntimeRunRecord, expectedTaskInput: string) {
    const packet = run.evaluationPacket;
    if (!packet || !this.deps.readEvaluationMaterial || !this.deps.blobsForPrincipal)
      throw new Error("Verified evaluation packet storage or fixed-source reader is unavailable");
    const payload = evaluationPacketBlobPayload(packet.payloadRef, run.projectId, packet.contentHash);
    const stored = await (await this.deps.blobsForPrincipal(principal)).read(payload);
    if (stored.status !== "available" || stored.payload.id !== payload.id || stored.payload.projectId !== run.projectId ||
        stored.payload.contentHash !== packet.contentHash || stored.payload.size !== payload.size || stored.payload.mediaType !== payload.mediaType)
      throw new Error("Stored evaluation packet Blob is unavailable or mismatched");
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stored.bytes); }
    catch { throw new Error("Stored evaluation packet is not valid UTF-8"); }
    const verified = await verifyEvaluationPacket(principal, run, content, this.deps.readEvaluationMaterial, expectedTaskInput);
    if (verified.manifestHash !== packet.manifestHash || verified.builderVersion !== packet.builderVersion ||
        canonicalEvaluationJson(verified.sources) !== canonicalEvaluationJson(uniqueEvaluationSources(packet.sources)))
      throw new Error("Stored evaluation packet does not match its attached Run manifest");
    return { content, contentHash: packet.contentHash, manifestHash: verified.manifestHash,
      builderVersion: verified.builderVersion, sources: verified.sources };
  }

  private async prepareEvaluationInput(principal: Principal, session: RuntimeSessionRecord, run: RuntimeRunRecord): Promise<{ run: RuntimeRunRecord; input: string }> {
    if (!this.deps.readEvaluationMaterial || !this.deps.blobsForPrincipal)
      throw new Error("Evaluation packet storage or fixed-source reader is unavailable");
    const taskInput = await this.input(principal, run);
    const { sources } = await this.evaluationSources(principal, session, run, taskInput);
    let attached = run;
    if (!attached.evaluationPacket) {
      const built = await buildEvaluationPacket(principal, run, taskInput.input, sources, this.deps.readEvaluationMaterial);
      const bytes = Buffer.from(built.content, "utf8");
      const payload = { id: evaluationPacketBlobId(bytes.length, randomUUID()), projectId: run.projectId,
        contentHash: built.contentHash, size: bytes.length, mediaType: evaluationPacketMediaType };
      const blobs = await this.deps.blobsForPrincipal(principal);
      const prepared = await blobs.prepare(payload, bytes);
      if (!(await blobs.verify(prepared))) throw new Error("Evaluation packet Blob preparation failed verification");
      await blobs.publish(prepared);
      const binding: EvaluationPacketBinding = { payloadRef: payload.id, contentHash: built.contentHash,
        manifestHash: built.manifestHash, builderVersion: built.builderVersion, sources: built.sources };
      attached = await this.deps.trusted.attachEvaluationPacket(run.projectId, run.id, run.version, binding);
      if (attached.version !== run.version + 1 || !attached.evaluationPacket ||
          attached.evaluationPacket.payloadRef !== payload.id || attached.evaluationPacket.contentHash !== built.contentHash)
        throw new Error("Evaluation packet attachment acknowledgement does not match the persisted Run");
    }
    if (canonicalEvaluationJson(uniqueEvaluationSources(attached.evaluationPacket?.sources ?? [])) !== canonicalEvaluationJson(sources))
      throw new Error("Attached evaluation packet references differ from the required fixed source set");
    // Read the attached Blob back and recheck all source permissions/hashes before native dispatch.
    const packet = await this.loadEvaluationPacket(principal, attached, taskInput.input);
    return { run: attached, input: packet.content };
  }

  async readEvaluationPacket(principal: Principal, projectId: string, runId: string) {
    if (!isProjectMember(principal, projectId))
      throw new Error("Project read authority is unavailable for evaluation packet");
    const run = await this.deps.workflow.getRuntimeRun(principal, projectId, runId);
    if (run.projectId !== projectId || !run.evaluationBinding || !run.evaluationPacket)
      throw new Error("Run has no attached evaluation packet");
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
    if (!(await this.authorized(session, run.actorId) && await this.deps.allowedCwd(projectId, session.cwd) || await this.owned(session, run)))
      throw new Error("Runtime session authority is no longer available");
    const taskInput = await this.input(principal, run);
    const { sources } = await this.evaluationSources(principal, session, run, taskInput);
    if (canonicalEvaluationJson(sources) !== canonicalEvaluationJson(uniqueEvaluationSources(run.evaluationPacket.sources)))
      throw new Error("Packet manifest no longer matches the frozen Task and Evaluation sources");
    return this.loadEvaluationPacket(principal, run, taskInput.input);
  }

  /** Settle only a durable static-authority loss; transient admission denials remain requested. */
  private async rejectIfRequesterAuthorityMissing(principal: Principal, run: RuntimeRunRecord): Promise<void> {
    if (run.state !== "requested" || run.nativeTurnId) return;
    try {
      const session = await this.deps.workflow.getRuntimeSession(principal, run.projectId, run.sessionId);
      if (session.state !== "ready") return;
      if (!this.deps.requesterAuthorityMissing || !await this.deps.requesterAuthorityMissing(run, session)) return;
      await this.deps.trusted.rejectDispatch(run.projectId, run.id, "Run requester authority is no longer configured");
    } catch {
      // A read or configuration failure is not proof of permanent missing authority. Keep the Run requested.
    }
  }

  private async process(principal: Principal, original: RuntimeRunRecord): Promise<boolean> {
    if (!["requested", "running", "unknown"].includes(original.state)) return false;
    if (original.state === "requested" && !original.nativeTurnId && this.deps.mayDispatchRun &&
      !await this.deps.mayDispatchRun(original)) {
      await this.rejectIfRequesterAuthorityMissing(principal, original);
      return false;
    }
    const session = await this.deps.workflow.getRuntimeSession(principal, original.projectId, original.sessionId);
    if (session.state !== "ready") return false;
    const currentAuthority = await this.authorized(session, original.actorId);
    if (!currentAuthority && !await this.owned(session, original)) {
      if (original.state === "requested") await this.deps.trusted.rejectDispatch(original.projectId, original.id, "Run requester authority is no longer configured");
      return false;
    }
    if (!currentAuthority && original.state === "requested" && !original.nativeTurnId) {
      await this.deps.trusted.rejectDispatch(original.projectId, original.id, "Current authorization is unavailable for a new Turn");
      return false;
    }
    const unstarted=original.state==="requested"&&!original.nativeTurnId;
    const continuation=original.state==="unknown"&&!original.nativeTurnId&&original.preTurnProof?.status==="approved";
    const canStart=unstarted&&this.deps.trusted.canStartRecoveredRun ?
      await this.deps.trusted.canStartRecoveredRun(original.projectId,original.sessionId,original.id) : true;
    // A blocked gate may still need read-only reconciliation of a lost activation
    // reply, or durable closure of an explicit rejection. Neither starts a Turn.
    const activation=session.executionProfile?.activationState;
    if(unstarted&&!canStart&&!['attempting','unknown','rejected'].includes(activation??''))return false;
    const binding = unstarted ? await this.executionBinding(session,original) : await this.readBinding(session);
    if(!binding||unstarted&&!canStart)return false;
    let run = original;
    if ((run.state === "requested" || continuation) && !run.nativeTurnId) {
      if (await this.engineUnfit(session, "run_start", run.id)) return false;
      let input: string;
      let images: string[] = [];
      let inputReceipt: { protocol: string; contentHash: string; byteLength: number } | undefined;
      let inputParts: PreTurnProof["inputParts"];
      let pages: Awaited<ReturnType<RuntimeRunner["taskBody"]>>["pages"] = [];
      let sentInput: ContinuationInputChange | undefined;
      let sameTask = true;
      try {
        if (run.evaluationBinding) {
          const prepared = await this.prepareEvaluationInput(principal, session, run);
          run = prepared.run; input = prepared.input;
          inputReceipt = { protocol: run.evaluationPacket?.builderVersion ?? "evaluation-packet", contentHash: digest(input), byteLength: Buffer.byteLength(input, "utf8") };
          sameTask = !continuation || inputReceipt.contentHash === run.preTurnProof?.inputHash;
        } else {
          const prepared = await this.lightweightInput(principal, run, session, this.takesImages(binding));
          input = prepared.input; images = prepared.images ?? []; inputParts = prepared.parts; pages = prepared.pages;
          inputReceipt = { protocol: prepared.protocol, contentHash: prepared.contentHash, byteLength: prepared.byteLength };
          const proof = run.preTurnProof;
          if (continuation && proof) {
            // The Task's own text must be the approved one; a proof from before pictures were sent had no pictures part, so its whole
            // input was that text. The pictures part is prepared afresh and says what this message carries; if that changed since the
            // approval, the input sent differs from the approved one only there, and the claim records both hashes and why.
            sameTask = (prepared.parts?.bodyHash ?? prepared.contentHash) === (proof.inputParts?.bodyHash ?? proof.inputHash);
            if (sameTask && prepared.contentHash !== proof.inputHash && prepared.parts)
              sentInput = { approvedInputHash: proof.inputHash!, inputHash: prepared.contentHash, pictures: prepared.parts.pictures,
                reason: `批准时图那一段是“${picturesInWords(proof.inputParts?.pictures)}”，这次是“${picturesInWords(prepared.parts.pictures)}”；任务正文与批准时相同，只有图那一段不同。` };
          }
        }
      }
      // What a configuration that is wrong would give is not known: the Run waits until it is corrected.
      catch (error) { if(unstarted&&!configurationUnknown(error))await this.deps.trusted.rejectDispatch(run.projectId, run.id, safePreflightReport(error).summary);
        this.recordFault(run.projectId,"run_preflight",error,run.sessionId,run.id);return false; }
      if(continuation&&!sameTask){
        this.recordFault(run.projectId,"run_preflight",null,run.sessionId,run.id,"verification");return false;
      }
      // Recheck after preflight, immediately before recording the external-start intent.
      if (!run.nativeTurnId && this.deps.mayDispatchRun && !await this.deps.mayDispatchRun(run)) return false;
      // One admission for starting a Turn: a direct idle start or a later notification steer must not interleave
      // between dispatch and the native turn/start. A local conflict changes nothing durable; the next poll retries.
      const release=this.deps.steerLock?.tryAcquire(run.projectId,run.sessionId);
      if(this.deps.steerLock&&!release)return false;
      try{
        if(continuation){
          const claimed=await this.deps.trusted.claimPreTurnContinuation(run.projectId,run.id,sentInput);
          if(!claimed)return false;
          run=claimed;
        }else{
          try{await this.deps.trusted.beginDispatch(run.projectId, run.id, inputReceipt, pages);}
          catch(error){
            // A held provider starts nothing: the Run stays requested with nothing saved against it and is dispatched after the release.
            if(error instanceof DomainError&&error.code==="PROVIDER_HELD")return false;
            throw error;
          }
        }
        let startBinding: RuntimeBinding;
        try {
          // Persist the original intent before resuming the same full-permission Thread
          // and starting its Turn. An uncertain resume is never retried.
          startBinding = await this.resumeForRun(session);
        } catch (error) {
          if (error instanceof RuntimeServerError && error.method === "thread/resume") {
            if (error.preTurnWriterConflict) {
              await this.deps.trusted.markRunUnknown(run.projectId, run.id,
                `Original Task turn/start was not called: native writer conflict on thread/resume; preserve operation ${run.operationId} for exact reconciliation and authorized handoff`,
                {threadId:error.rejectedThreadId!,operationId:run.operationId,requestId:error.requestId,
                  code:-32600,inputHash:inputReceipt?.contentHash??null,...(inputParts?{inputParts}:{})});
              this.recordFault(run.projectId,"business_profile_restore",error,run.sessionId,run.id,"unavailable");
            } else {
              if(continuation)await this.deps.trusted.markRunUnknown(run.projectId,run.id,
                "Reviewed continuation received a different native resume rejection; no turn/start was called");
              else await this.deps.trusted.rejectDispatch(run.projectId, run.id,
                "Native business-profile resume was explicitly rejected before Task turn/start", {
                  kind: "native_resume_rejected", operationId: run.operationId, code: error.code,
                  category:error.category==='writer_conflict'?'server_rejected':error.category,
                });
              this.recordFault(run.projectId,"business_profile_restore",error,run.sessionId,run.id);
            }
          } else {
            await this.deps.trusted.markRunUnknown(run.projectId, run.id,
              `Business profile restoration was not confirmed; this coordinator did not call Task turn/start; ${dispatchFailureDetail(error)}; reconcile the original operation without replay`);
            this.recordFault(run.projectId,"business_profile_restore",error,run.sessionId,run.id,"unknown_outcome");
          }
          return false;
        }
        let turn: RuntimeTurn;
        try {
          // Pictures are prepared only for a runtime that declares image input, and the text says so; one that refuses them anyway
          // reports not sent rather than dropping them.
          turn = await this.runtime.startTurn(startBinding, input, run.operationId,run.executionProfile,
            images.length ? { images } : undefined);
        } catch (error) {
          // Only an adapter-proven unsent start may return to requested. A reviewed continuation has
          // already consumed its one attempt grant, so it stays on the unknown path.
          if (error instanceof RuntimeNotSentError && !continuation) {
            await this.deps.trusted.withdrawDispatch(run.projectId, run.id, dispatchFailureDetail(error));
            this.recordFault(run.projectId,"run_start",error,run.sessionId,run.id,"unavailable");
            return false;
          }
          await this.deps.trusted.markRunUnknown(run.projectId, run.id,
            `Task turn/start outcome was not confirmed; ${dispatchFailureDetail(error)}; reconcile owned history before any retry`);
          this.recordFault(run.projectId,"run_start",error,run.sessionId,run.id,"unknown_outcome");
          return false;
        }
        try {
          run = await this.deps.trusted.bindTurn(run.projectId, run.id, turn, { kind: "startReply", operationId: run.operationId, inputReceipt });
        } catch (error) {
          await this.deps.trusted.markRunUnknown(run.projectId, run.id,
            "Task turn/start returned a Turn but its binding receipt was not saved; reconcile the original operation without starting another Turn");
          this.recordFault(run.projectId,"run_bind",error,run.sessionId,run.id,"unknown_outcome");
          return false;
        }
      }finally{release?.();}
    }
    const turns = run.nativeTurnId ? [] : (await this.runtime.listTurns(binding)).data.slice(0, 20);
    if (!run.nativeTurnId) {
      const matches: RuntimeTurn[] = [];
      // A native request ID is not an idempotency promise. Correlate the durable marker in owned user input.
      for (const turn of turns.slice(0, 20)) {
        const items = await collect(cursor => this.runtime.listItems(binding, turn.id, cursor), 10);
        if (items.some(item => object(item)?.type === "userMessage" && textOf(item).startsWith(marker(run.operationId)))) matches.push(turn);
      }
      if (matches.length !== 1) {
        this.recordFault(run.projectId,"run_reconcile",null,run.sessionId,run.id,"verification");
        return false;
      }
      run = await this.deps.trusted.bindTurn(run.projectId, run.id, matches[0]!, { kind: "historyMarker", operationId: run.operationId });
    }
    const lookup = await lookupKnownTurn(this.runtime.listTurns.bind(this.runtime), binding, run.nativeTurnId!);
    if (lookup.status !== "found") {
      if (lookup.status === "not_found") this.recordFault(run.projectId,"run_reconcile",null,run.sessionId,run.id,"verification");
      return false;
    }
    const turn = lookup.turn;
    if (run.interruptRequested && !this.interruptAttempted.has(run.id)) {
      const events = await this.deps.workflow.listRuntimeEvents(principal, run.projectId, run.id);
      if (!events.some(e => e.kind === "run.interruptResult")) {
        this.interruptAttempted.add(run.id);
        // Record the intent before external I/O; a restart cannot blindly repeat an uncertain interruption.
        await this.deps.trusted.recordInterruptResult(run.projectId, run.id, "unknown", "External interrupt attempt begins; final Turn status remains authoritative");
        try {
          await this.runtime.interruptTurn(binding, turn.id);
          await this.deps.trusted.recordInterruptResult(run.projectId, run.id, "acknowledged", "Interrupt request acknowledged; awaiting terminal history");
        } catch { /* The durable unknown receipt remains available. */ }
      }
    }
    // The native history list can transiently project an active turn as "interrupted".
    // Only a settled native timestamp proves a terminal observation.
    if (original.state === "running" && run.state === "running" && run.nativeTurnId === original.nativeTurnId &&
        !run.interruptRequested && turn.status === "inProgress") {
      // Exact readback heals a transient history failure, but does not settle a durable unknown Run.
      this.clearFault(run.projectId,run.sessionId,run.id,"run_reconcile");
      return false;
    }
    if (!["completed", "failed", "interrupted"].includes(turn.status) || !turn.completedAtUtc) return false;
    const items = await collect(cursor => this.runtime.listItems(binding, turn.id, cursor), 100);
    const messages = finalMessages(items);
    if (turn.error) messages.push(`Native failure: ${turn.error.summary}; category=${turn.error.category}; HTTP=${turn.error.httpStatus ?? "unknown"}; providerCode=${turn.error.providerCode ?? "unknown"}`);
    // The start-time readback of the Thread's effort and model can be missed (the history store was not attached yet, or the Turn was not yet the
    // latest): the Run then settles with 'unread'. One more read now, while this Turn is still the Thread's latest, fills what is missing.
    let late: { reasoningEffort: string | null; model: string | null } | null = null;
    if ((!run.actual?.reasoningEffort || !run.actual?.model) && this.runtime.observeTurnEffort) {
      try { late = await this.runtime.observeTurnEffort(binding, turn.id); } catch { late = null; }
    }
    await this.deps.trusted.recordTurn(run.projectId, run.id, turn.id, turn.status as "completed" | "failed" | "interrupted",
      messages.join("\n\n"), { itemsDigest: digest(JSON.stringify(items)), completedAtUtc: turn.completedAtUtc,
        ...(turn.usage ? { usage: turn.usage } : {}), ...(turn.costUsd != null ? { costUsd: turn.costUsd } : {}),
        ...(turn.observedModel !== undefined ? { observedModel: turn.observedModel } : late?.model ? { observedModel: late.model } : {}), ...(turn.subagentModels?.length ? { subagentModels: turn.subagentModels } : {}),
        ...(late?.reasoningEffort && !run.actual?.reasoningEffort ? { observedReasoningEffort: late.reasoningEffort } : {}),
        ...(turn.error?.category ? { failureCategory: turn.error.category, quotaResetAt: turn.error.quotaResetAt ?? null, quotaResetText: turn.error.quotaResetText ?? null } : {}) });
    return true;
  }
  private async flushApprovals(target?: typeof this.approvalQueue[number]): Promise<void> {
    if (this.approvalFlush) {
      await this.approvalFlush;
      if (!target || !this.approvalQueue.includes(target)) return;
    }
    this.approvalFlush = this.writeApprovalReceipts().finally(() => { this.approvalFlush = null; });
    return this.approvalFlush;
  }
  private async writeApprovalReceipts(): Promise<void> {
    for (const approval of [...this.approvalQueue]) {
      if (!approval.threadId) continue;
      if (approval.projectId && approval.sessionId) {
        const principal = this.principal(approval.projectId);
        const session = await this.deps.workflow.getRuntimeSession(principal, approval.projectId, approval.sessionId);
        if (["creating", "unknown"].includes(session.state) && !session.nativeThreadId) {
          await this.deps.trusted.recordSessionApprovalDeclined(approval.projectId, session.id, approval.threadId,
            approval.turnId ?? null, `Approval declined by policy: ${approval.method}; request ${approval.id}; unbound request observed during create; native identity not yet verified`);
          this.approvalQueue.splice(this.approvalQueue.indexOf(approval), 1);
          this.clearFault(approval.projectId,session.id,undefined,"approval_receipt");
          continue;
        }
      }
      let matched = false;
      for (const projectId of this.projects()) {
        let principal: Principal;
        try { principal = this.principal(projectId); } catch { continue; }
        let sessions: RuntimeSessionRecord[];
        try { sessions = await this.deps.workflow.listRuntimeSessions(principal, projectId); }
        catch { continue; }
        const session = sessions.find(s => s.nativeThreadId === approval.threadId && s.state === "ready");
        if (!session) continue;
        const runs = await this.deps.workflow.listRuntimeRuns(principal, projectId);
        const run = runs.find(r => r.sessionId === session.id && r.nativeTurnId && r.nativeTurnId === approval.turnId);
        const detail = `Approval declined by policy: ${approval.method}; request ${approval.id}`;
        if (run && approval.turnId) await this.deps.trusted.recordApprovalDeclined(projectId, run.id, approval.turnId, detail);
        else await this.deps.trusted.recordSessionApprovalDeclined(projectId, session.id, approval.threadId, approval.turnId ?? null, detail);
        matched = true;
        break;
      }
      if (matched) {
        this.approvalQueue.splice(this.approvalQueue.indexOf(approval), 1);
        if (approval.projectId) this.clearFault(approval.projectId,approval.sessionId,undefined,"approval_receipt");
      }
    }
  }
  async result(principal: Principal, projectId: string, runId: string): Promise<{ messages: string[]; source: "owned-native-history"; finalPhaseConfirmed: boolean; observedAt: string }> {
    const run = await this.deps.workflow.getRuntimeRun(principal, projectId, runId);
    if (!run.nativeTurnId) throw new DomainError("RUNTIME_READ_UNAVAILABLE", "此运行尚未绑定原生 Turn，没有可确认的原生答复；请先阅读运行回执。");
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
    this.requireFullSessionRead(principal, session);
    try {
      const binding = await this.readBinding(session);
      // The persisted owned binding and exact Turn ID identify the result.
      // Item pagination does not require scanning unrelated Thread history first.
      const items = await collect(cursor => this.runtime.listItems(binding, run.nativeTurnId!, cursor), 100);
      return { messages: finalMessages(items), source: "owned-native-history",
        finalPhaseConfirmed: items.some(item => object(item)?.type === "agentMessage" && object(item)?.phase === "final_answer"),
        observedAt: new Date().toISOString() };
    } catch (error) { throw this.readFailure(error); }
  }
  /** Metadata for one frozen source Run, using the same current authority as worker trace. No native read. */
  async workerFixedRunMetadata(principal: Principal, projectId: string, runId: string,
    identity: WorkerIdentity): Promise<Pick<RuntimeRunRecord,
      "projectId" | "id" | "taskId" | "taskRevisionId" | "inputHash" | "state" | "nativeTurnId">> {
    const scope = identity.scope;
    if (identity.principal.actorId !== principal.actorId || scope.projectId !== projectId ||
        !isProjectMember(principal, projectId) ||
        !this.deps.workerTraceAuthority)
      throw new DomainError("FORBIDDEN", "受管读取者身份或固定引用不可用。");
    const reader = await this.deps.workflow.getRuntimeRun(principal, projectId, scope.runId);
    const readerSession = await this.deps.workflow.getRuntimeSession(principal, projectId, scope.sessionId);
    if (reader.taskId !== scope.taskId || reader.sessionId !== scope.sessionId || !reader.nativeTurnId ||
        readerSession.roleId !== scope.roleId || readerSession.state !== "ready" ||
        !await this.authorized(readerSession, reader.actorId) ||
        !await this.deps.workerTraceAuthority(identity, runId))
      throw new DomainError("FORBIDDEN", "目标运行未被本次受管运行的固定依据采纳。");
    const run = await this.deps.workflow.getRuntimeRun(principal, projectId, runId);
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
    if (!run.nativeTurnId || !["completed","failed","interrupted"].includes(run.state) ||
        session.projectId !== projectId || session.id !== run.sessionId || session.state !== "ready" ||
        !await this.authorized(session, run.actorId))
      throw new DomainError("FORBIDDEN", "此运行所属会话的授权已失效。");
    return {projectId:run.projectId,id:run.id,taskId:run.taskId,taskRevisionId:run.taskRevisionId,
      inputHash:run.inputHash,state:run.state,nativeTurnId:run.nativeTurnId};
  }
  async trace(principal: Principal, projectId: string, runId: string, initialCursor?: string,
    workerIdentity?: WorkerIdentity, turnCursor?: string): Promise<RuntimeWorkTrace> {
    const run = await this.deps.workflow.getRuntimeRun(principal, projectId, runId);
    if (workerIdentity) await this.workerFixedRunMetadata(principal, projectId, runId, workerIdentity);
    else {
      const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
      this.requireFullSessionRead(principal, session);
      if (!this.deps.principals.some(p => p.actorId === principal.actorId &&
          hasPermission(p, projectId, "session") && mayAccessSession(p, projectId, run.sessionId)))
        throw new DomainError("FORBIDDEN", "读取工作轨迹需要本 Session 的 Session 权限。");
    }
    if (!this.runtime.readWorkPage) throw new DomainError("RUNTIME_READ_UNAVAILABLE", "当前执行适配器不支持工作轨迹读取。");
    if (run.projectId !== projectId || !run.nativeTurnId)
      throw new DomainError("RUNTIME_READ_UNAVAILABLE", "此运行尚无可核对的受管原生 Turn。");
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
    if (session.projectId !== projectId || session.id !== run.sessionId || session.state !== "ready" ||
      !await this.authorized(session, run.actorId))
      throw new DomainError("FORBIDDEN", "此运行所属会话的授权已失效。");
    try {
      const binding = await this.readBinding(session);
      const lookup = await lookupKnownTurn(this.runtime.listTurns.bind(this.runtime), binding, run.nativeTurnId, turnCursor);
      const turn = lookup.status === "found" ? lookup.turn : null;
      const items: RuntimeWorkTrace["items"] = [];
      let unsupportedCount = 0, truncated = false, cursor: string | undefined = initialCursor;
      const seen = new Set<string>();
      for (let pageNumber = 0; pageNumber < 2; pageNumber++) {
        const page = await this.runtime.readWorkPage!(binding, run.nativeTurnId, cursor);
        if (page.data.length + page.unsupportedCount > 50) throw new Error("Runtime work page exceeds item budget");
        items.push(...page.data); unsupportedCount += page.unsupportedCount; truncated ||= page.truncated;
        if (!page.nextCursor) { cursor = undefined; break; }
        if (seen.has(page.nextCursor)) throw new Error("Runtime work cursor repeated");
        seen.add(page.nextCursor); cursor = page.nextCursor;
      }
      truncated ||= !!cursor;
      return { runId: run.id, nativeTurnId: run.nativeTurnId, source: "owned-native-history", observedAt: new Date().toISOString(), turn,
        turnMetadata: { status: lookup.status, nextTurnCursor: lookup.status === "partial" ? lookup.nextTurnCursor : null },
        items, unsupportedCount, truncated, nextCursor: cursor ?? null,
        completeness: truncated || unsupportedCount || initialCursor || items.length === 0 || !turn?.completedAtUtc ? "partial" : "complete",
        limits: { maxPages: 2, maxItems: 100, maxFieldChars: 2000 } };
    } catch (error) { throw this.readFailure(error); }
  }
  /** Explicit reviewer readback of a previously recorded terminal observation; never starts a turn. */
  async reconcile(principal: Principal, projectId: string, runId: string, expectedVersion: number, reason: string,
    turnCursor?: string): Promise<RuntimeRunRecord | RuntimeReconcilePartial> {
    if (!this.available || !this.runtime.isReady() || !this.deps.canWrite()) throw new Error("Runtime readback is unavailable");
    if (!principal.actorId || !hasDecisionAuthority(principal, projectId, "session") ||
      !this.deps.principals.some(p => p.actorId === principal.actorId &&
        hasDecisionAuthority(p, projectId, "session")))
      throw new Error("Project review authority is unavailable");
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !reason.trim()) throw new Error("Version and review reason are required");
    const run = await this.deps.workflow.getRuntimeRun(principal, projectId, runId);
    if (!mayAccessSession(principal, projectId, run.sessionId))
      throw new Error("Session-scoped review authority is unavailable");
    if (run.version !== expectedVersion || !run.nativeTurnId || !["completed", "failed", "interrupted"].includes(run.state))
      throw new Error("Bound terminal run version is required for readback");
    const session = await this.deps.workflow.getRuntimeSession(principal, projectId, run.sessionId);
    if (session.state !== "ready" || !(await this.authorized(session, run.actorId) && await this.authorized(session, principal.actorId) ||
      await this.owned(session, run)))
      throw new Error("Session authority is no longer available");
    const binding = await this.readBinding(session);
    const lookup = await lookupKnownTurn(this.runtime.listTurns.bind(this.runtime), binding, run.nativeTurnId, turnCursor);
    if (lookup.status === "partial") return { status: "partial", changed: false, projectId, runId,
      nativeTurnId: run.nativeTurnId, expectedVersion, nextTurnCursor: lookup.nextTurnCursor, reason };
    const turn = lookup.status === "found" ? lookup.turn : null;
    if (!turn || !["completed", "failed", "interrupted"].includes(turn.status) || !turn.completedAtUtc)
      throw new Error("Native turn has no settled terminal observation");
    const items = await collect(cursor => this.runtime.listItems(binding, turn.id, cursor), 100);
    const messages = finalMessages(items);
    if (turn.error) messages.push(`Native failure: ${turn.error.summary}; category=${turn.error.category}; HTTP=${turn.error.httpStatus ?? "unknown"}; providerCode=${turn.error.providerCode ?? "unknown"}`);
    const reconciled = await this.deps.trusted.reconcileTerminalObservation(projectId, run.id, turn.id,
      turn.status as "completed" | "failed" | "interrupted", messages.join("\n\n"),
      { itemsDigest: digest(JSON.stringify(items)), completedAtUtc: turn.completedAtUtc }, expectedVersion, principal, reason);
    this.clearFault(projectId,run.sessionId,run.id);
    return reconciled;
  }
  async stop(): Promise<void> {
    this.stopped = true; this.available = false;
    this.autoWake?.();
    if (this.timer) clearInterval(this.timer);
    if (this.busy) await this.busy;
    this.detachWorkspaceRuntime();
    this.workspaceDisconnected('Native runtime stopped');
    this.unsubscribeDisconnect?.(); this.unsubscribeApproval?.();
    await this.runtime.close();
    await this.runtime.flushChildDiagnostics?.();
    this.unsubscribeChildDiagnostic?.(); this.unsubscribeChildDiagnostic=null;
    this.unsubscribeHelpers?.(); this.unsubscribeHelpers=null;
    await this.deps.nativeInputs?.drain();
    this.deps.nativeInputs?.detach();
    await this.deps.nativeObservation?.drain();
    this.deps.nativeObservation?.detach();
    await this.deps.engineTroubles?.stop();
  }
}

/** The pictures part of a first message, in words, for the record of how a continuation differed from its approval. */
function picturesInWords(pictures: TaskInputPictures | undefined): string {
  if (!pictures) return "没有单独记录（批准的是全文）";
  return pictures.kind === "attached" ? `随消息附上 ${pictures.count} 张图` : pictures.kind === "named" ? `运行时不收图，只列了 ${pictures.count} 张图的本地路径`
    : pictures.kind === "failed" ? "取图出错，没带上图" : "没有图";
}
