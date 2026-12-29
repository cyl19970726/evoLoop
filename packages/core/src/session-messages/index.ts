import { holdsProvider, providerHeldMessage, RATE_LIMIT_RETRY_DELAYS_MS, retriesAfterWait } from '@evoloop/contracts/provider-hold';
import { hasDecisionAuthority, mayAccessSession, type AppliedResult, type Principal } from "@evoloop/contracts";
import type { ResumeRefusalReceipt, SessionMessageCommand, SessionMessageDispatchGrant, SessionMessageManualStopEvidence, SessionMessageManualStopPreflight, SessionMessageProcessing, SessionMessageRecord, SessionMessageResponseKind, SessionMessageTransaction } from "@evoloop/contracts/session-messages";
import { isOwnSessionScope, ownSessionSetAside } from '@evoloop/contracts/own-session-store';
import { QUOTA_SPENT_SUMMING_UP, preTurnProofSchema, sessionProvider, type PreTurnProof, type RuntimeProvider, type RuntimeTurn, type RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { Clock, IdFactory, Reader, Transaction, UnitOfWork } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";
import { priorReviewDecision, reviewIntentJson } from "../runtime/pre-turn-review.js";
import { describeTurnEffort } from "../runtime/service.js";
import { inclusiveRuntimeUsage } from "../usage.js";
import { releaseForWordsSaidWhileStopping } from "../session-recovery.js";
import { assertOwnedMessageRecipient } from "./recipient.js";
import { ASSIGNMENT_NOTICE_STALE, isStaleAssignmentNotice, STALE_NOTICE_REASON } from "../session-assignments/notice.js";
import { cancelQueuedRequest, ENTRY_WITHDRAWN } from "../session-line/request.js";
import { NEVER_STARTED_FAILURE_CATEGORY, reviewNomination, reviewNominationFormat, sessionSendBlock } from '@evoloop/contracts/session-messages';

const required = <T>(value:T|null,label:string):T => {if(value===null)throw new DomainError('NOT_FOUND',`${label} not found`);return value;};
const sameTarget = (a:SessionMessageRecord['target'],b:SessionMessageRecord['target']) =>
  a.kind===b.kind && (a.kind==='owned' && b.kind==='owned'?a.sessionId===b.sessionId:a.kind==='external' && b.kind==='external' && a.linkId===b.linkId);
const applied = (op:string,id:string,version:number):AppliedResult => ({status:'applied',operationId:op,entityId:id,version});

/**
 * A message settled by failNeverStarted: native history proved its Turn never started, so it did no work. The processing keeps its
 * bound Turn id for the record. Readers that count work (Role standing) exclude it by the category, and by the fixed ending of its
 * failure text for records settled before the category was written.
 */
export { NEVER_STARTED_FAILURE_CATEGORY } from '@evoloop/contracts/session-messages';
export const NEVER_STARTED_FAILURE_ENDING = 'Treated as never started; not resent.';
/** How long a dispatch must have been under way before a missing bound Turn may be judged never started (Task a533cb64). */
export const NEVER_STARTED_GRACE_MS=10*60_000;
export const QUIET_FAILURE_GRACE_MS=10*60_000;
interface QuietFailureEvidence {
  threadId:string;
  messageVersion:number;
  processingVersion:number;
  quietSince:number;
}
/**
 * What proves that a native Turn never started: the newest native Turn had already ended before this dispatch began.
 * `nativeTurnId` is null when the start acknowledgement was lost before any Turn was bound (see neverStartedProof).
 */
export interface NeverStartedProof { nativeTurnId:string|null; newestTurnId:string; newestCompletedAtUtc:string; processingStartedAt:string }
const TERMINAL_TURN=['completed','failed','interrupted'];
type NeverStartedProcessing=Pick<SessionMessageProcessing,'state'|'nativeTurnId'|'startedAt'|'updatedAt'|'preTurnProof'>;

function neverStartedDispatchTime(processing:NeverStartedProcessing,nowMs:number):number|null{
  if(processing.nativeTurnId?!['running','unknown'].includes(processing.state):processing.state!=='unknown')return null;
  const writerProof=processing.preTurnProof;
  if(!processing.nativeTurnId&&writerProof&&writerProof.status!=='consumed')return null;
  const started=Date.parse(processing.startedAt);
  // After an authorized continuation loses its reply, wait a full grace from that recorded loss.
  const graceSince=!processing.nativeTurnId&&writerProof
    ? Math.max(started,Date.parse(processing.updatedAt)) : started;
  return nowMs-graceSince>=NEVER_STARTED_GRACE_MS?started:null;
}

function completedBeforeDispatch(ended:number,started:number,provider:RuntimeProvider):boolean{
  // Codex only reports the containing Unix second. Its exclusive upper bound must be at or before dispatch.
  return ended<started&&(provider!=='codex'||ended+1_000<=started);
}
export function nativeTurnEndedBeforeDispatch(turn:RuntimeTurn,started:number,provider:RuntimeProvider):boolean{
  return TERMINAL_TURN.includes(turn.status)&&completedBeforeDispatch(Date.parse(turn.completedAtUtc??''),started,provider);
}
/**
 * Task a533cb64. A message whose bound native Turn is not in native history stays unknown and keeps its Session busy, so its
 * recovery gate cannot be resumed (the Leader stalled 11-18 after the host went down between turn/start and the native record).
 * The Turn provably never started when the first page of native history (newest first, as both adapters list it) is readable,
 * does not contain the bound Turn, and every Turn on it had already ended before this dispatch began at the provider's precision, and the dispatch began
 * longer ago than the grace. An empty history, a Turn still running, one that ended at or after the dispatch began, or a dispatch
 * inside the grace proves nothing: the message stays unknown.
 *
 * With no bound Turn, an all-older page is the history part of the proof. The pump also confirms the Thread is idle and no
 * current native observation points to an unlisted Turn before passing the refreshed proof to the service. A record still `dispatching`
 * or `running` without a Turn is not judged: its start may be in flight. A current writer-refusal proof keeps the operation
 * available for review or continuation.
 */
export function neverStartedProof(processing:NeverStartedProcessing,
  newestFirst:readonly RuntimeTurn[],nowMs:number,provider:RuntimeProvider='codex'):NeverStartedProof|null{
  const nativeTurnId=processing.nativeTurnId??null;
  const started=neverStartedDispatchTime(processing,nowMs);
  if(started===null)return null;
  const newest=newestFirst[0];
  if(!newest||newestFirst.some(turn=>turn.id===nativeTurnId))return null;
  if(!newestFirst.every(turn=>nativeTurnEndedBeforeDispatch(turn,started,provider)))return null;
  return {nativeTurnId,newestTurnId:newest.id,newestCompletedAtUtc:new Date(newest.completedAtUtc!).toISOString(),
    processingStartedAt:new Date(started).toISOString()};
}

type NominatorClass = "leader" | "requirements";
/**
 * Whether a message someone wrote nominates its Task for architecture review. The Leader or requirements may nominate: what they
 * wrote like a nomination but cannot take effect is refused before anything is sent, with the correct form. From anyone
 * else the same line is ordinary text; the message is delivered and the result says that it nominated nothing.
 */
async function postedNomination(principal:Principal,command:Extract<SessionMessageCommand,{type:'session.message.post'}>,
  classifyNominator?:(projectId:string,actorId:string)=>Promise<NominatorClass|null>):Promise<{reviewNominatorClass?:NominatorClass;notices?:string[]}>{
  const found = reviewNomination(command.content);
  if (!found) return {};
  const nominator = principal.origin === "hub" ? null : await classifyNominator?.(command.projectId, principal.actorId) ?? null;
  if (!nominator) return { notices: ["没有点名架构审核：只有本项目的统筹或需求身份能点名。消息已照常送达；需要审核请找统筹点名。"] };
  const refuse = (why: string): never => { throw new DomainError("INVALID_REVIEW_NOMINATION",
    `点名没有生效，消息没有发出。${why}。正确写法：单独一行 \`${reviewNominationFormat}\`（仓库写 owner/repo、全小写，这一行不带别的字），并带上 Task 和它的固定修订（work send 用 --context-task 和 --context-revision）；说明写在别的行。只是提到而不是点名，就把这几个字写进句子里。`); };
  if ("problem" in found) refuse(found.problem);
  if (command.target.kind !== "owned") refuse("点名要发给受管会话，外部会话收不到");
  if (!command.context) refuse("没有带 Task");
  return { reviewNominatorClass: nominator };
}

/** Called inside the shared command journal transaction; the principal supplies sender identity. Only a `written` message can nominate. */
export async function applySessionMessage(tx:Transaction,principal:Principal,command:SessionMessageCommand,now:string,
  classifyNominator?: (projectId:string,actorId:string)=>Promise<"leader"|"requirements"|null>,written=false):Promise<{result:AppliedResult;effects:{kind:string;entityId:string;version:number}[]}>{
  const store=tx.sessionMessages;
  if(!store)throw new DomainError('SESSION_MESSAGES_UNAVAILABLE','message persistence is not configured');
  if(command.type==='session.message.post'){
    if(await store.getSessionMessage(command.messageId))throw new DomainError('ALREADY_EXISTS','message ID already exists');
    if(command.target.kind==='owned'){
      await assertOwnedMessageRecipient(tx,principal,command.projectId,command.target.sessionId);
    }else{
      const link=required(await tx.getHostLink(command.target.linkId),'host link');
      if(link.host.kind!=='external'||link.state==='revoked')throw new DomainError('MANUAL_TARGET_ONLY','external recipient must be a current manual link');
    }
    if(command.context){
      if(!await tx.getTaskRevision(command.context.taskId,command.context.taskRevisionId))
        throw new DomainError('CONTEXT_NOT_FOUND','fixed Task revision is unavailable in this project');
    }
    if(command.replyToMessageId){
      const prior=required(await store.getSessionMessage(command.replyToMessageId),'reply target');
      if(!sameTarget(prior.target,command.target))throw new DomainError('REPLY_TARGET_MISMATCH',
        `消息没发出：引用的那条（${prior.id}）不是发给这个会话的。--reply-to（replyToMessageId）只能写先前发给同一个会话的消息：对方发来的不能写，发给别的会话的也不能写，同一个岗位换过会话也算别的。去掉 --reply-to，再发一次；要说清回的是哪条，把它的编号写进正文。`);
    }
    const { reviewNominatorClass, notices } = written ? await postedNomination(principal, command, classifyNominator) : {};
    const item:SessionMessageRecord={projectId:command.projectId,id:command.messageId,operationId:command.operationId,
      ...(reviewNominatorClass && {reviewNominatorClass}),target:command.target,senderActorId:principal.actorId,...(principal.origin==='hub'?{senderOrigin:'hub' as const}:{}),content:command.content,context:command.context??null,
      replyToMessageId:command.replyToMessageId??null,state:command.target.kind==='owned'?'queued':'manual_pending',
      version:1,blockedReason:null,readReceipt:null,createdAt:now,updatedAt:now};
    await store.insertSessionMessage(item);
    return{result:{...applied(command.operationId,item.id,1),...(notices&&{notices})},effects:[{kind:'session.message',entityId:item.id,version:1}]};
  }
  const item=required(await store.getSessionMessage(command.messageId),'message');
  if(item.target.kind==='owned'&&!mayAccessSession(principal,command.projectId,item.target.sessionId))
    throw new DomainError('FORBIDDEN','This identity is not granted access to that Session');
  if(command.type==='session.message.confirmSuperseded'){
    if(item.senderActorId!==principal.actorId)throw new DomainError('MESSAGE_SENDER','only the sender may confirm a superseded message');
    if(item.version!==command.expectedVersion)throw new DomainError('VERSION_CONFLICT','message changed',item.version);
    await store.confirmSessionMessageSuperseded(item.id,principal.actorId,now);
    return{result:applied(command.operationId,item.id,item.version+1),effects:[{kind:'session.message',entityId:item.id,version:item.version+1}]};
  }
  if(command.type==='session.message.cancel'){
    if(item.senderActorId!==principal.actorId)throw new DomainError('MESSAGE_SENDER','only the sender may cancel a pending message');
    if(item.version!==command.expectedVersion)throw new DomainError('VERSION_CONFLICT','message changed',item.version);
    if(item.state!=='queued'&&item.state!=='manual_pending')throw new DomainError('MESSAGE_NOT_PENDING','only an unprocessed message may be cancelled');
    const next={...item,state:'cancelled' as const,version:item.version+1,updatedAt:now};
    await store.updateSessionMessage(next,item.version);
    return{result:applied(command.operationId,item.id,next.version),effects:[{kind:'session.message',entityId:item.id,version:next.version}]};
  }
  if(command.type==='session.message.reconcile'||command.type==='session.message.interrupt'||
    command.type==='session.message.manualStop'){
    if(!hasDecisionAuthority(principal,command.projectId,'session'))throw new DomainError('FORBIDDEN','message recovery requires Session decision authority');
    const processing=required(await store.getSessionMessageProcessing(item.id),'processing');
    if(item.target.kind!=='owned'||item.target.sessionId!==command.sessionId||
      processing.sessionId!==command.sessionId||processing.id!==command.processingId||
      processing.nativeTurnId!==command.nativeTurnId)
      throw new DomainError('MESSAGE_BINDING_CHANGED','exact owned Session, processing and native Turn are required');
    if(item.version!==command.expectedMessageVersion||processing.version!==command.expectedProcessingVersion)
      throw new DomainError('VERSION_CONFLICT','message or processing changed',item.version);
    if(item.state!=='processing'&&item.state!=='unknown'||
      !['running','unknown'].includes(processing.state))
      throw new DomainError('MESSAGE_NOT_RUNNING','only an unresolved bound Turn can be reviewed');
    if(command.type==='session.message.manualStop'){
      if(await store.getSessionMessageManualStopEvidence(item.id))
        throw new DomainError('MANUAL_STOP_EXISTS','original manual stop must be read back');
      const anchor=await store.getSessionMessageManualStopPreflight(item.id);
      if(anchor?.capturedByActorId===principal.actorId)
        throw new DomainError('MANUAL_STOP_SELF_ATTESTATION','Stop reviewer must differ from the pre-stop Root actor');
      if(!anchor || anchor.preflightId!==command.preflightId ||
        anchor.processingId!==processing.id || anchor.sessionId!==command.sessionId ||
        anchor.nativeTurnId!==command.nativeTurnId ||
        anchor.oldCoordinatorPid!==command.oldCoordinatorPid || anchor.oldNativePid!==command.oldNativePid ||
        anchor.oldCoordinatorStartIdentity!==command.oldCoordinatorStartIdentity ||
        anchor.oldNativeStartIdentity!==command.oldNativeStartIdentity)
        throw new DomainError('MANUAL_STOP_PREFLIGHT_CHANGED','Original pre-stop owner identity is unavailable or changed');
      await store.insertSessionMessageManualStopEvidence({
        projectId:command.projectId,messageId:item.id,processingId:processing.id,
        sessionId:command.sessionId,nativeTurnId:command.nativeTurnId,preflightId:command.preflightId,
        operationId:command.operationId,actorId:principal.actorId,reason:command.reason,
        oldCoordinatorPid:command.oldCoordinatorPid,oldNativePid:command.oldNativePid,
        oldCoordinatorStartIdentity:command.oldCoordinatorStartIdentity,
        oldNativeStartIdentity:command.oldNativeStartIdentity,
        exitEvidenceRef:command.exitEvidenceRef,exitEvidenceHash:command.exitEvidenceHash,
        observedNativeStatus:command.observedNativeStatus,observedThreadStatus:command.observedThreadStatus,
        observedItemCount:command.observedItemCount,observedItemIdsHash:command.observedItemIdsHash,
        priorFailure:processing.failure,recordedAt:now,
      });
      const stopped={...processing,state:'failed' as const,response:null,
        failure:`Reviewed manual stop after owner handoff; native completion unproven (observed ${command.observedNativeStatus})`,
        version:processing.version+1,updatedAt:now};
      await store.updateSessionMessageProcessing(stopped,processing.version);
      const failed={...item,state:'failed' as const,version:item.version+1,updatedAt:now};
      await store.updateSessionMessage(failed,item.version);
      await store.markSessionMessageSettled(command.sessionId,item.id,now);
      return{result:applied(command.operationId,item.id,failed.version),
        effects:[{kind:'session.message.manualStop',entityId:item.id,version:failed.version}]};
    }
    if(command.type==='session.message.interrupt'){
      if(processing.interruptOperationId)
        throw new DomainError('INTERRUPT_ALREADY_REQUESTED','the original interrupt request must be reconciled');
      const next={...processing,interruptOperationId:command.operationId,interruptActorId:principal.actorId,
        interruptReason:command.reason,interruptRequestedAt:now,version:processing.version+1,updatedAt:now};
      await store.updateSessionMessageProcessing(next,processing.version);
      return{result:applied(command.operationId,item.id,next.version),effects:[{kind:'session.message.interrupt',entityId:item.id,version:next.version}]};
    }
    // The journal records the exact reviewed readback intent. The owner pump reads and
    // settles only the original native Turn; no Turn start or state rewrite occurs here.
    return{result:applied(command.operationId,item.id,processing.version),
      effects:[{kind:'session.message.reconcile',entityId:item.id,version:processing.version}]};
  }
  if(item.target.kind!=='owned')throw new DomainError('MANUAL_PENDING','external message has no automatic recipient read receipt');
  const processing=await store.getSessionMessageProcessing(item.id);
  if(!processing?.receiverActorId||principal.actorId!==processing.receiverActorId)
    throw new DomainError('MESSAGE_RECIPIENT','only the granted receiving actor may record its read');
  const bound=processing.projectId===command.projectId&&processing.messageId===item.id&&
    processing.sessionId===item.target.sessionId&&!!processing.nativeTurnId?.trim();
  const running=item.state==='processing'&&processing.state==='running';
  const settled=['replied','completed_without_reply','failed'].includes(item.state)&&
    ['completed','failed'].includes(processing.state);
  if(!bound||!(running||settled))
    throw new DomainError('MESSAGE_NOT_RECEIVED','a bound running or settled native Turn is required for receipt');
  if(item.readReceipt)throw new DomainError('RECEIPT_EXISTS','read receipt already recorded');
  await store.insertSessionMessageReadReceipt(item.id,principal.actorId,command.evidence,now);
  return{result:applied(command.operationId,item.id,item.version),effects:[{kind:'session.message.read',entityId:item.id,version:item.version}]};
}

export interface SessionMessageServiceDeps {uow:UnitOfWork;clock:Clock;ids:IdFactory;
  grantFor(message:SessionMessageRecord,session:RuntimeSessionRecord,reader:Reader):Promise<SessionMessageDispatchGrant|null>;
  /** Local day for a Turn ledger owned by a runtime without cumulative native observations. */
  usageDay?(at:string):string;
  /** Who an actor is now, for what their own stop lets their words do; without it words said while a Turn was stopping wait for the next ones. */
  principalOf?(projectId:string,actorId:string):Promise<Principal|null>;
}
/** A Task reference alone is not a confirmation. Recover the registered line request and controller. */
async function checkConfirmationRecipient(reader: Reader, item: SessionMessageRecord, sessionId: string, receiver: string) {
  const entry = item.context ? await reader.sessionLines?.getLiveSessionLineEntryForTask(item.context.taskId) : null;
  const confirmation = entry?.messageId === item.id && entry.sessionId === sessionId &&
    (await reader.sessionLines?.getSessionLine(sessionId))?.controllerActorId === item.senderActorId;
  if (confirmation && entry.pinnedActorId && entry.pinnedActorId !== receiver)
    throw new DomainError("TEAM_BINDING_CHANGED", "The confirmation receiver has changed");
}

/** A line confirmation request always names its entry's Task, so a message without a Task context needs no lookup. */
async function isWithdrawnLineRequest(reader: Reader, item: SessionMessageRecord): Promise<boolean> {
  return item.target.kind === "owned" && !!item.context &&
    await reader.sessionLines?.isWithdrawnEntryRequest(item.target.sessionId, item.context.taskId, item.id) === true;
}

/** Trusted coordinator path. No public command can claim a native turn or change processing evidence. */
export class SessionMessageService {
  async manualStopPreflight(projectId:string,messageId:string):Promise<SessionMessageManualStopPreflight|null>{
    return this.deps.uow.read(projectId,async reader=>
      await reader.sessionMessages?.getSessionMessageManualStopPreflight(messageId)??null);
  }
  constructor(private readonly deps:SessionMessageServiceDeps){}
  get tryLockMessageDispatch(){return this.deps.uow.tryLockMessageDispatch?.bind(this.deps.uow);}
  private async admission(projectId:string,messageId:string,reader:Reader,retry=false){
    const store=reader.sessionMessages;
    if(!store)throw new DomainError('SESSION_MESSAGES_UNAVAILABLE','message persistence is not configured');
    const item=required(await store.getSessionMessage(messageId),'message');
    if(item.state!==(retry?'processing':'queued')||item.target.kind!=='owned')throw new DomainError('MESSAGE_NOT_QUEUED','only an owned queued message may dispatch');
    if(item.supersededAt&&!item.supersededConfirmedAt)
      throw new DomainError('MESSAGE_SUPERSEDED','its Task Run was stopped on request; the sender must confirm the message before it can be delivered, or cancel it');
    // Before every waiting reason: a request nobody waits for any more must not stay queued behind a hold or a missing grant.
    if(!retry&&await isWithdrawnLineRequest(reader,item))
      throw new DomainError('LINE_ENTRY_WITHDRAWN','its Session line entry was withdrawn before this confirmation request was delivered');
    // Likewise an assignment notice for an assignment or Task that changed after the notice was queued.
    if(!retry&&await isStaleAssignmentNotice(reader,item))
      throw new DomainError(ASSIGNMENT_NOTICE_STALE,'the assignment or Task this notice asks about changed before it was delivered');
    const session=required(await reader.getRuntimeSession(item.target.sessionId),'Session');
    if(session.state!=='ready'||!session.nativeThreadId||!session.nativeSessionId)
      throw new DomainError('SESSION_NOT_READY',sessionSendBlock(session.state,!!session.nativeThreadId&&!!session.nativeSessionId)?.reason??'recipient is unavailable');
    // Read with the transaction that begins the Turn: none begins in an own Session once it is put aside or ending.
    const scope=session.authorizationScope;
    const own=isOwnSessionScope(scope) ? await reader.ownSessions?.get(scope.slice('own-session:'.length)) : null;
    if(own&&ownSessionSetAside(own))throw new DomainError('SESSION_SET_ASIDE','这个会话先放着了，这句话等它接着做以后按顺序送达。');
    // A paused account starts no new Turn; the message stays queued with this reason instead of failing.
    const hold=await reader.recovery?.getHoldOfSession(session.id);
    if(hold)throw new DomainError('PROVIDER_HELD',providerHeldMessage(hold));
    const grant=await this.deps.grantFor(item,session,reader);
    if(!grant||!grant.enabled||grant.projectId!==projectId||grant.sessionId!==session.id||
      grant.senderActorId!==item.senderActorId||grant.receiverRoleId!==session.roleId||grant.cwd!==session.cwd||
      !grant.receiverActorId?.trim()||grant.receiverActorId===item.senderActorId||
      (grant.maxTurns!==undefined&&(!Number.isSafeInteger(grant.maxTurns)||grant.maxTurns<1)))
      throw new DomainError('MESSAGE_GRANT_MISSING','exact ordinary conversation grant is unavailable');
    if (!grant.connector) await checkConfirmationRecipient(reader, item, session.id, grant.receiverActorId);
    const full=session.sandbox==='danger-full-access'&&session.approvalPolicy==='never'&&!grant.connector;
    const standard=grant.connector?.mode==='standard'&&session.sandbox==='danger-full-access'&&
      session.approvalPolicy==='never'&&!!session.authorizationScope&&
      !session.authorizationScope.startsWith('connector-receiver:')&&
      /^[a-f0-9]{64}$/.test(grant.connector.policyHash)&&grant.connector.routeVersion>0&&grant.connector.epoch>0;
    const restricted=grant.connector?.mode==='restricted'&&session.sandbox==='read-only'&&session.approvalPolicy==='never'&&
      session.authorizationScope===`connector-receiver:${grant.connector.bindingId}`&&
      /^[a-f0-9]{64}$/.test(grant.connector.policyHash)&&grant.connector.routeVersion>0&&grant.connector.epoch>0;
    if(!full&&!standard&&!restricted)
      throw new DomainError('EXECUTION_PROFILE_NOT_ALLOWED','Message requires its exact full, standard Connector or restricted Connector execution grant');
    if(standard||restricted){
      if(!store.assertCurrentConnectorSource)
        throw new DomainError('CONNECTOR_SOURCE_UNAVAILABLE','Connector source verification is unavailable');
      await store.assertCurrentConnectorSource(item.id,grant.connector!);
    }
    if(grant.maxTurns!==undefined&&
      await store.countSessionMessageTurns(session.id,item.senderActorId) - (retry ? 1 : 0) >= grant.maxTurns)
      throw new DomainError('MESSAGE_BUDGET_EXHAUSTED','ordinary conversation grant is exhausted');
    return{item,session,grant};
  }
  /** Side-effect-free gate before Task answer scheduling can act on behalf of the sender. */
  async preflightDispatch(projectId:string,messageId:string):Promise<void>{
    await this.deps.uow.read(projectId,async reader=>{await this.admission(projectId,messageId,reader);});
  }
  /**
   * Cancel a confirmation request whose line entry was withdrawn while the message stayed queued (left by versions whose line.remove
   * did not cancel it). Both facts are read again in the project's transaction; if either changed, nothing is written.
   */
  async cancelWithdrawnLineRequest(projectId:string,messageId:string):Promise<boolean>{
    return this.deps.uow.transaction(projectId,async tx=>{
      const item=await tx.sessionMessages?.getSessionMessage(messageId);
      if(item?.target.kind!=='owned'||!await isWithdrawnLineRequest(tx,item))return false;
      return !!await cancelQueuedRequest(tx,item.id,item.target.sessionId,ENTRY_WITHDRAWN,this.deps.clock.now());
    });
  }
  /** Cancel an assignment notice that went stale while queued; both facts are read again in the project's transaction. */
  async cancelStaleAssignmentNotice(projectId:string,messageId:string):Promise<boolean>{
    return this.deps.uow.transaction(projectId,async tx=>{
      const item=await tx.sessionMessages?.getSessionMessage(messageId);
      if(item?.state!=='queued'||item.target.kind!=='owned'||!await isStaleAssignmentNotice(tx,item))return false;
      await tx.sessionMessages!.updateSessionMessage({...item,state:'cancelled',blockedReason:STALE_NOTICE_REASON,
        version:item.version+1,updatedAt:this.deps.clock.now()},item.version);
      return true;
    });
  }
  async get(projectId:string,id:string){return this.deps.uow.read(projectId,async r=>required(await r.sessionMessages?.getSessionMessage(id)??null,'message'));}
  /** Message and processing are read from the same repeatable-read project snapshot. */
  async detail(projectId:string,id:string):Promise<{message:SessionMessageRecord;processing:SessionMessageProcessing|null;
    manualStop:SessionMessageManualStopEvidence|null}>{
    return this.deps.uow.read(projectId,async r=>{
      const store=r.sessionMessages;
      const message=required(await store?.getSessionMessage(id)??null,'message');
      const processing=await store?.getSessionMessageProcessing(id)??null;
      const manualStop=await store?.getSessionMessageManualStopEvidence?.(id)??null;
      return{message,processing,manualStop};
    });
  }
  async list(projectId:string,target:SessionMessageRecord['target'],limit:number,cursor?:string){
    return this.deps.uow.read(projectId,async r=>r.sessionMessages?.listSessionMessages(target,limit,cursor)??{items:[],nextCursor:null});
  }
  /** A single-snapshot conversation page keeps each saved message beside its own processing record. */
  async conversation(projectId:string,target:SessionMessageRecord['target'],limit:number,cursor?:string){
    return this.deps.uow.read(projectId,async r=>{
      const store=r.sessionMessages;
      const page=await store?.listSessionMessages(target,limit,cursor)??{items:[],nextCursor:null};
      const processing=store?.listSessionMessageProcessing
        ? await store.listSessionMessageProcessing(page.items.map(item=>item.id))
        : await Promise.all(page.items.map(async item=>await store?.getSessionMessageProcessing(item.id)??null));
      const byMessage=new Map(processing.filter((item):item is SessionMessageProcessing=>!!item).map(item=>[item.messageId,item]));
      return{...page,items:page.items.map(message=>({...message,processing:byMessage.get(message.id)??null}))};
    });
  }
  async pending(projectId:string,limit=30,offset=0){return this.deps.uow.read(projectId,async r=>r.sessionMessages?.listPendingSessionMessages(limit,offset)??[]);}
  async processing(projectId:string,messageId:string){return this.deps.uow.read(projectId,async r=>r.sessionMessages?.getSessionMessageProcessing(messageId)??null);}
  async markInterruptAttempted(projectId:string,messageId:string,operationId:string,expectedVersion:number):Promise<boolean>{
    return this.deps.uow.transaction(projectId,async tx=>await tx.sessionMessages?.markSessionMessageInterruptAttempted(
      messageId,operationId,expectedVersion,this.deps.clock.now())??false);
  }
  async session(projectId:string,sessionId:string){return this.deps.uow.read(projectId,async r=>required(await r.getRuntimeSession(sessionId),'Session'));}
  async mustYieldBusiness(projectId:string,sessionId:string){return this.deps.uow.read(projectId,async r=>await r.sessionMessages?.mustYieldBusiness(sessionId)??false);}
  async isBusy(projectId:string,sessionId:string){return this.deps.uow.read(projectId,async r=>await r.sessionMessages?.hasActiveSessionMessage(sessionId)??false);}
  async noteBlocked(projectId:string,messageId:string,reason:string|null){await this.deps.uow.transaction(projectId,async tx=>{
    await tx.sessionMessages?.setSessionMessageBlockedReason(messageId,reason);});}
  async noteMissingRollout(projectId:string,messageId:string,operationId:string):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;
      if(store.tryLockMessageHistory&&!await store.tryLockMessageHistory(messageId))return;
      const p=await store.getSessionMessageProcessing(messageId);
      const m=await store.getSessionMessage(messageId);
      if(p?.operationId!==operationId||p.state!=='dispatching'||p.nativeTurnId||m?.state!=='processing'||m.blockedReason!==null)return;
      await store.updateSessionMessage({...m,blockedReason:'ROLLOUT_ABSENT_REVIEW: 原线程暂无记录，等待原操作对账',
        version:m.version+1,updatedAt:this.deps.clock.now()},m.version);
    });
  }
  /** Reserve or consume a pre-start retry under the same transaction as its message. */
  async noteDispatchRetry(projectId:string,messageId:string,operationId:string,reason:string,expectedReason:string|null,claim=false,receipt?:ResumeRefusalReceipt):Promise<boolean>{
    return this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;
      const p=await store.getSessionMessageProcessing(messageId);
      const m=await store.getSessionMessage(messageId);
      if(!m||m.state!=='processing'||p?.operationId!==operationId||p.state!=='dispatching'||p.nativeTurnId||
        m.blockedReason!==expectedReason)return false;
      if(claim){
        const {session,grant}=await this.admission(projectId,messageId,tx,true);
        if(grant.receiverActorId!==p.receiverActorId)return false;
        await store.assertCurrentLeaderSource(messageId);
        await tx.recovery?.assertStartupAllowed(session.id,'message',messageId);
      }
      if(receipt&&!await store.recordResumeRefusal(p,receipt))return false;
      if(m.blockedReason===reason)return true;
      await store.updateSessionMessage({...m,blockedReason:reason,version:m.version+1,updatedAt:this.deps.clock.now()},m.version);
      return true;
    });
  }
  async noteTurnWait(message:SessionMessageRecord,turnId:string,reason:string|null):Promise<void>{
    if(message.blockedReason===reason)return;
    await this.deps.uow.transaction(message.projectId,async tx=>{
      const store=tx.sessionMessages!;
      const p=await store.getSessionMessageProcessing(message.id);
      if(!p||p.nativeTurnId!==turnId||!['unknown','running'].includes(p.state))return;
      await store.updateSessionMessage({...message,blockedReason:reason,updatedAt:this.deps.clock.now(),
        version:message.version+1},message.version);
    });
  }
  async beginDispatch(projectId:string,messageId:string,processingId:string,operationId:string,readOnlyPolicyFingerprint:string,
    roleContext:string|null=null,profileRevisionId?:string|null):Promise<SessionMessageProcessing>{
    return this.deps.uow.transaction(projectId,async tx=>{
      if(!/^[a-f0-9]{64}$/.test(readOnlyPolicyFingerprint))throw new DomainError('POLICY_PROOF_MISSING','Session execution admission fingerprint is required');
      const {item,session,grant}=await this.admission(projectId,messageId,tx);
      const store=tx.sessionMessages!;
      await store.assertCurrentLeaderSource(messageId);
      await store.assertSessionVacant(session.id);
      await tx.recovery?.assertStartupAllowed(session.id,'message',messageId);
      // The Turn is asked with the profile that was read before all this. Read again under the gate's lock: one that was changed meanwhile would be taken for the
      // one the Turn ran under, and the engine would name another model from then on.
      if(profileRevisionId!==undefined&&((await tx.getRuntimeSession(session.id))?.executionProfile?.revision.revisionId??null)!==profileRevisionId)
        throw new DomainError('EXECUTION_PROFILE_CHANGED','the model or the effort was changed while this message was being prepared; it goes out with the new one');
      const now=this.deps.clock.now();
      const processing:SessionMessageProcessing={projectId,id:processingId,messageId,sessionId:session.id,operationId,
        receiverActorId:grant.receiverActorId,
        state:'dispatching',nativeTurnId:null,response:null,responseKind:'native',failure:null,readOnlyPolicyFingerprint,roleContext,
        version:1,startedAt:now,updatedAt:now};
      await store.insertSessionMessageProcessing(processing);
      await store.updateSessionMessage({...item,state:'processing',blockedReason:null,version:item.version+1,updatedAt:now},item.version);
      return processing;
    });
  }
  async bindTurn(projectId:string,messageId:string,turn:RuntimeTurn,requestedEffort:string|null=null):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      if(!['dispatching','unknown'].includes(p.state)||!turn.id)throw new DomainError('PROCESSING_STATE','message cannot bind Turn');
      if(p.nativeTurnId&&p.nativeTurnId!==turn.id)throw new DomainError('TURN_CONFLICT','message already bound to another Turn');
      await store.updateSessionMessageProcessing({...p,state:'running',nativeTurnId:turn.id,nativeStartObservedAt:p.nativeStartObservedAt??this.deps.clock.now(),
        preTurnProof:p.preTurnProof?{...p.preTurnProof,status:'consumed'}:null,
        version:p.version+1,updatedAt:this.deps.clock.now()},p.version);
      const m=required(await store.getSessionMessage(messageId),'message');
      if(m.state==='unknown'||m.blockedReason)await store.updateSessionMessage({...m,state:'processing',blockedReason:null,version:m.version+1,updatedAt:this.deps.clock.now()},m.version);
      if(turn.observedModel)await tx.recordSessionActualModel?.(p.sessionId,turn.observedModel,this.deps.clock.now());
      // The Turn started with an effort: say what was asked and what the Thread then reported for this very Turn.
      const note=describeTurnEffort(requestedEffort,turn);
      if(note)await tx.appendRuntimeEvent({projectId,id:this.deps.ids.next(),runId:null,sessionId:p.sessionId,kind:'turn.effortObserved',
        detail:`message ${messageId}${note}`,nativeTurnId:turn.id,cursor:null,itemsDigest:null,actorId:'session-message-pump',createdAt:this.deps.clock.now()});
    });
  }
  async markUnknown(projectId:string,messageId:string,reason:string,
    writerProof?:Pick<PreTurnProof,'threadId'|'operationId'|'requestId'|'code'|'inputHash'>,
    observed?:{messageVersion:number;processingVersion:number}):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      if(['completed','failed'].includes(p.state))return;
      const m=required(await store.getSessionMessage(messageId),'message');
      // A history read may complete after the pending native request has already settled.
      if(observed&&(m.version!==observed.messageVersion||p.version!==observed.processingVersion||
        (store.tryLockMessageHistory&&!await store.tryLockMessageHistory(messageId))))return;
      if(writerProof){
        const session=required(await tx.getRuntimeSession(p.sessionId),'Session');
        if(writerProof.threadId!==session.nativeThreadId||writerProof.operationId!==p.operationId||
          writerProof.code!==-32600||!Number.isSafeInteger(writerProof.requestId)||writerProof.requestId<1||
          p.nativeTurnId||!(p.state==='dispatching'||p.state==='unknown'&&p.preTurnProof?.status==='attempting'))
          throw new DomainError('PRE_TURN_PROOF_INVALID','writer refusal does not match original message processing');
      }
      if(p.state==='unknown'&&p.failure===reason&&m.state==='unknown'&&!writerProof&&p.preTurnProof?.status!=='attempting')return;
      const now=this.deps.clock.now();
      const preTurnProof:PreTurnProof|null=writerProof?preTurnProofSchema.parse({...writerProof,
        observedAtUtc:now,status:'observed',decisionOperationId:null,reviewerActorId:null,evidenceRef:null}):
        p.preTurnProof?.status==='attempting'?{...p.preTurnProof,status:'consumed'}:p.preTurnProof??null;
      await store.updateSessionMessageProcessing({...p,state:'unknown',failure:reason.slice(0,4000),preTurnProof,
        version:p.version+1,updatedAt:now},p.version);
      if(m.state!=='unknown')await store.updateSessionMessage({...m,state:'unknown',version:m.version+1,updatedAt:now},m.version);
    });
  }
  async approvePreTurnContinuation(projectId:string,messageId:string,principal:Principal,
    command:{operationId:string;sessionId:string;originalOperationId:string;expectedVersion:number;
      expectedMessageVersion:number;expectedGateVersion:number;evidenceRef:string;reason:string}):Promise<SessionMessageProcessing>{
    if(!hasDecisionAuthority(principal,projectId,'session')||
      !mayAccessSession(principal,projectId,command.sessionId)||principal.actorId.startsWith('worker-'))
      throw new DomainError('FORBIDDEN','pre-turn continuation requires project review authority');
    return this.deps.uow.transaction(projectId,async tx=>{
      const intentJson=reviewIntentJson(principal.actorId,'message',messageId,command);
      const prior=await priorReviewDecision<SessionMessageProcessing>(tx,command.operationId,
        principal.actorId,'message',messageId,intentJson);
      if(prior)return prior;
      const store=required(tx.sessionMessages??null,'message store');
      const message=required(await store.getSessionMessage(messageId),'message');
      const processing=required(await store.getSessionMessageProcessing(messageId),'processing');
      const session=required(await tx.getRuntimeSession(processing.sessionId),'Session');
      const gate=required(await tx.recovery?.lockRecoveryGate(session.id)??null,'recovery gate');
      const proof=processing.preTurnProof;
      const grant=await this.deps.grantFor(message,session,tx);
      if (grant && !grant.connector) await checkConfirmationRecipient(tx, message, session.id, grant.receiverActorId);
      if(message.version!==command.expectedMessageVersion||processing.version!==command.expectedVersion||
        message.state!=='unknown'||processing.state!=='unknown'||processing.nativeTurnId||
        processing.sessionId!==command.sessionId||processing.operationId!==command.originalOperationId||
        message.target.kind!=='owned'||message.target.sessionId!==session.id||
        !proof||proof.status!=='observed'||proof.threadId!==session.nativeThreadId||proof.operationId!==processing.operationId||
        gate.version!==command.expectedGateVersion||gate.phase!=='blocked'||gate.causeKind!=='message'||gate.causeId!==message.id||
        session.state!=='ready'||session.executionProfile?.activationState!=='active'||
        !grant?.enabled||grant.projectId!==projectId||grant.sessionId!==session.id||grant.cwd!==session.cwd||
        grant.receiverActorId!==processing.receiverActorId||grant.senderActorId!==message.senderActorId)
        throw new DomainError('PRE_TURN_CONTINUATION_CHANGED','original refusal, grant, profile or gate changed');
      const next={...processing,version:processing.version+1,updatedAt:this.deps.clock.now(),
        preTurnProof:preTurnProofSchema.parse({...proof,status:'approved',decisionOperationId:command.operationId,
          reviewerActorId:principal.actorId,evidenceRef:command.evidenceRef,
          decisionReason:command.reason,gateVersionAtApproval:gate.version})};
      await tx.appendRuntimeEvent({projectId,id:this.deps.ids.next(),runId:null,sessionId:session.id,
        kind:'message.preTurnReviewed',detail:JSON.stringify({messageId:message.id,
          decisionOperationId:command.operationId,originalOperationId:processing.operationId,
          requestId:proof.requestId,observedAtUtc:proof.observedAtUtc,
          evidenceRef:command.evidenceRef,reason:command.reason}),
        nativeTurnId:null,cursor:null,itemsDigest:null,actorId:principal.actorId,createdAt:this.deps.clock.now()});
      await store.updateSessionMessageProcessing(next,processing.version);
      await tx.insertPreTurnReviewDecision({operationId:command.operationId,actorId:principal.actorId,
        kind:'message',subjectId:messageId,intentJson,result:next});
      return next;
    });
  }
  async readPreTurnContinuationDecision(projectId:string,messageId:string,principal:Principal,
    command:Parameters<SessionMessageService['approvePreTurnContinuation']>[3]):Promise<SessionMessageProcessing|null>{
    if(!hasDecisionAuthority(principal,projectId,'session')||
      !mayAccessSession(principal,projectId,command.sessionId)||principal.actorId.startsWith('worker-'))
      throw new DomainError('FORBIDDEN','pre-turn continuation requires project review authority');
    return this.deps.uow.read(projectId,reader=>priorReviewDecision<SessionMessageProcessing>(reader,
      command.operationId,principal.actorId,'message',messageId,
      reviewIntentJson(principal.actorId,'message',messageId,command)));
  }
  async claimPreTurnContinuation(projectId:string,messageId:string):Promise<SessionMessageProcessing|null>{
    return this.deps.uow.transaction(projectId,async tx=>{
      const store=required(tx.sessionMessages??null,'message store');
      const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      if(p.state!=='unknown'||p.preTurnProof?.status!=='approved'||p.nativeTurnId)return null;
      const message=required(await store.getSessionMessage(messageId),'message');
      const session=required(await tx.getRuntimeSession(p.sessionId),'Session');
      const gate=required(await tx.recovery?.lockRecoveryGate(session.id)??null,'recovery gate');
      const grant=await this.deps.grantFor(message,session,tx);
      if (grant && !grant.connector) await checkConfirmationRecipient(tx, message, session.id, grant.receiverActorId);
      if(message.state!=='unknown'||gate.phase!=='blocked'||gate.causeKind!=='message'||gate.causeId!==message.id||
        gate.version!==p.preTurnProof.gateVersionAtApproval||
        session.state!=='ready'||session.nativeThreadId!==p.preTurnProof.threadId||
        session.executionProfile?.activationState!=='active'||!grant?.enabled||grant.projectId!==projectId||
        grant.cwd!==session.cwd||grant.receiverActorId!==p.receiverActorId||
        grant.senderActorId!==message.senderActorId||grant.sessionId!==session.id)return null;
      const next={...p,version:p.version+1,updatedAt:this.deps.clock.now(),
        preTurnProof:preTurnProofSchema.parse({...p.preTurnProof,status:'attempting'})};
      await store.updateSessionMessageProcessing(next,p.version);
      return next;
    });
  }
  /** An explicit native rejection or pre-turn policy drift proves no Turn was accepted. */
  /** `failureCategory`: REFUSED_AT_START_FAILURE_CATEGORY for a message turned away at once; none for one whose tries are used up, which a person looks at. */
  async failBeforeStart(projectId:string,messageId:string,reason:string,expectedReason?:string|null,refusal?:{operationId:string;receipt:ResumeRefusalReceipt},
    failureCategory:string|null=null):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      if(refusal&&(p.operationId!==refusal.operationId||p.state!=='dispatching'||p.nativeTurnId))return;
      if(p.state!=='dispatching'||p.nativeTurnId)throw new DomainError('PROCESSING_STATE','cannot reject an uncertain or started native Turn');
      const m=required(await store.getSessionMessage(messageId),'message');
      if(m.state!=='processing')throw new DomainError('MESSAGE_STATE','message is not dispatching');
      if(expectedReason!==undefined&&m.blockedReason!==expectedReason)return;
      if(refusal&&!await store.recordResumeRefusal(p,refusal.receipt))return;
      const now=this.deps.clock.now();
      await store.updateSessionMessageProcessing({...p,state:'failed',failure:reason.slice(0,4000),failureCategory,version:p.version+1,updatedAt:now},p.version);
      await store.updateSessionMessage({...m,state:'failed',blockedReason:null,version:m.version+1,updatedAt:now},m.version);
    });
  }
  /**
   * Task a533cb64: the bound native Turn never started (see neverStartedProof); likewise an unknown start with no bound Turn. The message fails with that reason and is not
   * resent; its Session's recovery gate then decides as for any failed message. The proof is checked again against the stored
   * processing, so a stale or mismatched proof changes nothing.
   */
  async failNeverStarted(projectId:string,messageId:string,proof:NeverStartedProof):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      if(['completed','failed'].includes(p.state))return;
      const now=this.deps.clock.now();
      const nativeTurnId=p.nativeTurnId??null;
      const started=neverStartedDispatchTime(p,Date.parse(now));
      const session=required(await tx.getRuntimeSession(p.sessionId),'Session');
      if(started===null||nativeTurnId!==proof.nativeTurnId||proof.newestTurnId===nativeTurnId||
        started!==Date.parse(proof.processingStartedAt)||
        !completedBeforeDispatch(Date.parse(proof.newestCompletedAtUtc),started,sessionProvider(session)))
        throw new DomainError('PROCESSING_STATE','the never-started proof does not match this processing');
      const m=required(await store.getSessionMessage(messageId),'message');
      if(!['processing','unknown'].includes(m.state))throw new DomainError('MESSAGE_STATE','message is not unresolved');
      const failure=(nativeTurnId===null?`Native start acknowledgement was lost and no Turn was bound; no native Turn began after this dispatch: the newest native Turn ${proof.newestTurnId} `
        :`Bound native Turn ${p.nativeTurnId} never appeared in native history: the newest native Turn ${proof.newestTurnId} `)+
        `ended at ${proof.newestCompletedAtUtc}, before this dispatch began at ${proof.processingStartedAt}. ${NEVER_STARTED_FAILURE_ENDING}`;
      await store.updateSessionMessageProcessing({...p,state:'failed',nativeStartObservedAt:null,failure:failure.slice(0,4000),failureCategory:NEVER_STARTED_FAILURE_CATEGORY,
        version:p.version+1,updatedAt:now},p.version);
      await store.updateSessionMessage({...m,state:'failed',version:m.version+1,updatedAt:now},m.version);
      await store.markSessionMessageSettled(p.sessionId,messageId,now);
    });
  }
  /**
   * The provider had no room for this Turn (rate limit, overload): nothing is wrong with the message or the account, so the message
   * waits and is sent again instead of failing and closing the Session's gate. False: past the last try, or not a case for it.
   */
  private async retryAfterWait(store:SessionMessageTransaction,m:SessionMessageRecord,p:SessionMessageProcessing,
    turn:RuntimeTurn,failure:string,now:string):Promise<boolean>{
    const category=turn.error?.category;
    // Only a processing that was never in doubt: one already marked unknown has closed the gate and is settled on the record.
    if(turn.status!=='failed'||!category||!retriesAfterWait(category)||p.state!=='running'||p.interruptOperationId||
      !store.requeueRateLimitedMessage||!store.countRateLimitedAttempts)return false;
    const attempt=await store.countRateLimitedAttempts(m.id)+1;
    const wait=RATE_LIMIT_RETRY_DELAYS_MS[attempt-1];
    if(wait===undefined)return false;
    const retryAt=new Date(Date.parse(now)+wait).toISOString();
    return store.requeueRateLimitedMessage(m,p,{category,failure:failure.slice(0,4000),failedAt:now,retryAt,
      blockedReason:`RATE_LIMITED: 模型服务暂时没有容量（第 ${attempt} 次，最多再试 ${RATE_LIMIT_RETRY_DELAYS_MS.length} 次），${wait<60_000?`${wait/1000} 秒`:`${wait/60_000} 分钟`}后自动重发，不用处理。`});
  }
  async settle(projectId:string,messageId:string,turn:RuntimeTurn,response:string|null,
    responseKind:SessionMessageResponseKind='native',quietFailure?:QuietFailureEvidence):Promise<void>{
    await this.deps.uow.transaction(projectId,async tx=>{
      const store=tx.sessionMessages!;const p=required(await store.getSessionMessageProcessing(messageId),'processing');
      const m=required(await store.getSessionMessage(messageId),'message');
      const now=this.deps.clock.now();
      const session=await tx.getRuntimeSession(p.sessionId);
      let failure=turn.error?.summary??`Native Turn ${turn.status}`;
      if(quietFailure){
        const quietSince=Math.max(Date.parse(m.updatedAt),quietFailure.quietSince);
        if(turn.completedAtUtc||!['interrupted','failed'].includes(turn.status)||turn.id!==p.nativeTurnId||
          !['unknown','running'].includes(p.state)||p.version!==quietFailure.processingVersion||m.version!==quietFailure.messageVersion||
          session?.nativeThreadId!==quietFailure.threadId||
          !(Date.parse(now)-quietSince>=QUIET_FAILURE_GRACE_MS))
          throw new DomainError('TURN_NOT_SETTLED','quiet failure evidence changed');
        failure=turn.status==='interrupted'?'原生一侧已中断，没有完成时间':'原生一侧已失败，没有完成时间';
        if(turn.error?.summary)failure+=`。${turn.error.summary}`;
      }else if(!turn.completedAtUtc||!['completed','failed','interrupted'].includes(turn.status)||p.nativeTurnId!==turn.id)
        throw new DomainError('TURN_NOT_SETTLED','exact native Turn completion is required');
      if(['completed','failed'].includes(p.state))return;
      const ok=turn.status==='completed';const visible=!!response?.trim();
      if(ok||!await this.retryAfterWait(store,m,p,turn,failure,now)){
        await store.updateSessionMessageProcessing({...p,state:ok?'completed':'failed',response:ok&&visible?response!.slice(0,65536):null,
          responseKind:ok&&visible?responseKind:'native',
          failure:ok?null:failure.slice(0,4000),
          failureCategory:ok?null:turn.error?.category??null,version:p.version+1,updatedAt:now},p.version);
        await store.updateSessionMessage({...m,blockedReason:null,state:ok?(visible?'replied':'completed_without_reply'):'failed',version:m.version+1,updatedAt:now},m.version);
        await store.markSessionMessageSettled(p.sessionId,messageId,now);
        if(turn.status==='interrupted'&&p.interruptActorId&&p.interruptRequestedAt){
          const by=await this.deps.principalOf?.(projectId,p.interruptActorId);
          if(by)await releaseForWordsSaidWhileStopping(tx,by,projectId,p.sessionId,p.interruptRequestedAt,now,()=>this.deps.ids.next());
        }
      }
      // Codex's cumulative native observation already counts this Turn; only a runtime without that
      // source writes the bound Turn's provider accounting here.
      // Claude learns the exact model only from the settled Turn's own messages.
      if(turn.observedModel)await tx.recordSessionActualModel?.(p.sessionId,turn.observedModel,now);
      if(turn.usage&&tx.usage&&(session?.runtimeProvider??'codex')!=='codex')
        await tx.usage.addUsage(projectId,p.sessionId,this.deps.usageDay?.(now)??now.slice(0,10),{
          ...inclusiveRuntimeUsage(turn.usage),
          // The Turn's own cost, as a Run's is added: the daily cost covers every Turn, not only the Runs (defect 44ba20f6). Not reported stays 0 and not reported.
          costUsd:turn.costUsd!=null&&turn.costUsd>0?turn.costUsd:0,costReported:turn.costUsd!=null});
      // The first quota/authentication failure pauses the account, or the whole provider: every Session it stops would fail the same way.
      if(!ok&&holdsProvider(turn.error?.category)&&tx.recovery){
        await tx.recovery.openProviderHold({id:this.deps.ids.next(),provider:session?.runtimeProvider??'codex',
          category:turn.error!.category,model:await tx.recovery.modelOfTurn(p.sessionId,p.startedAt,turn.error!.summary===QUOTA_SPENT_SUMMING_UP),quotaResetAt:turn.error?.quotaResetAt??null,quotaResetText:turn.error?.quotaResetText??null,causeSessionId:p.sessionId,causeMessageId:messageId,
          reason:(turn.error?.summary??'quota or authentication failure').slice(0,1000)},now);
      }
    });
  }
}
