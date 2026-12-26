import { hasDecisionAuthority, mayAccessSession, type Principal, type RuntimeSessionRecord } from '@evoloop/contracts';
import { isAssignmentNotice } from "./session-assignments/notice.js";
import { DomainError, type Transaction } from '@evoloop/contracts/ports';
import type { ExecutionProfileRevision, SessionRecoveryCommand, SessionRecoveryGate } from '@evoloop/contracts/session-recovery';

export interface RecoveryAuthority {
  canRevise(principal:Principal,session:RuntimeSessionRecord,target:{model:string;sandbox:'danger-full-access';approvalPolicy:'never'}):Promise<boolean>;
  /** The runtime has no native way to change effort on a live Thread (no thread/settings/update): effort then travels with each turn/start. */
  effortAppliesNextTurn?(session:RuntimeSessionRecord):boolean;
  /** The effort levels this Session's runtime accepts (Claude has no none/minimal); absent or null: only the shared list is checked. */
  allowedEfforts?(session:RuntimeSessionRecord):readonly string[]|null;
}
/** A runtime without an in-place settings switch cannot change the model of a Session that has an effort; a new Session is the way. */
export const MODEL_CHANGE_UNSUPPORTED_MESSAGE='此运行时不能在已有的 Thread 上原生切换模型（没有 thread/settings/update），所以带思考强度的 Session 不能改模型，未保存新配置。要换模型，请按目标模型新建 Session（session prepare）；只改思考强度是可以的。';
/** Every effort value the supported runtimes know and the profile table can hold (migration 051: no `none`, which a gateway may list but nothing can store). Anything else is a typo. */
export const KNOWN_REASONING_EFFORTS: ReadonlySet<string> = new Set(['minimal','low','medium','high','xhigh','max']);
const need=<T>(value:T|null|undefined,label:string):T=>{if(value==null)throw new DomainError('NOT_FOUND',label+' unavailable');return value;};
const active=new Set(['requested','dispatching','running','unknown']);
export async function applySessionRecovery(tx:Transaction,principal:Principal,command:SessionRecoveryCommand,
  now:string,nextId:()=>string,authority?:RecoveryAuthority){
  if(!hasDecisionAuthority(principal,command.projectId,'session')||principal.actorId.startsWith('worker-'))
    throw new DomainError('FORBIDDEN','Recovery requires the project reviewer, not a runtime worker');
  const recovery=need(tx.recovery,'Session recovery persistence');
  const session=need(await tx.getRuntimeSession(command.sessionId),'Session');
  if(session.projectId!==command.projectId)throw new DomainError('PROJECT_SCOPE','Session belongs to another project');
  const gate=await recovery.lockRecoveryGate(session.id);
  if(session.state!=='ready'||!session.nativeThreadId||!session.nativeSessionId)
    throw new DomainError('SESSION_NOT_READY','Only a bound ready Session can recover');
  const runs=(await tx.listRuntimeRuns()).filter(r=>r.sessionId===session.id);
  const permittedUnstarted=command.type==='runtime.session.recovery.resume'&&gate.causeKind==='execution_profile'
    ?runs.find(r=>r.id===gate.retryRunId&&r.state==='requested'&&!r.nativeTurnId&&
      r.executionProfile?.revisionId===gate.causeId&&session.executionProfile?.revision.revisionId===gate.causeId):null;
  if(command.type==='runtime.session.executionProfile.revise'){
    if(runs.some(r=>['requested','dispatching','unknown'].includes(r.state)||
      r.state==='running'&&(!r.nativeTurnId||session.sandbox!=='danger-full-access'||session.approvalPolicy!=='never')))
      throw new DomainError('SESSION_BUSY','Reconcile active or unknown unstarted Runs before changing the target');
    if(await tx.sessionMessages?.hasActiveSessionMessage(session.id)){
      // A confirmed running ordinary Turn may finish under the old revision. An
      // unstarted/unknown processing cannot be safely rebound to a new target.
      const messages=await tx.sessionMessages?.listSessionMessages({kind:'owned',sessionId:session.id},100);
      if(!messages||messages.nextCursor||!(await Promise.all(messages.items.map(async message=>{
        if(!['processing','unknown'].includes(message.state))return true;
        const processing=await tx.sessionMessages?.getSessionMessageProcessing(message.id);
        return message.state==='processing'&&processing?.state==='running'&&!!processing.nativeTurnId;
      }))).every(Boolean))throw new DomainError('SESSION_BUSY','Reconcile active or unknown messages first');
    }
  }else if(runs.some(r=>active.has(r.state)&&r.id!==permittedUnstarted?.id))throw new DomainError('SESSION_BUSY','Reconcile every active or unknown Run first');
  if(command.type==='runtime.session.executionProfile.revise'){
    // The Session slot and profile gate serialize this intent with native start.
  }else if(permittedUnstarted){
    if(await tx.sessionMessages?.hasActiveSessionMessage(session.id))throw new DomainError('SESSION_BUSY','Reconcile the active or unknown message first');
  }else await tx.sessionMessages?.assertSessionVacant(session.id);
  if(command.type==='runtime.session.executionProfile.revise'){
    if(session.version!==command.expectedVersion)throw new DomainError('VERSION_CONFLICT','Session changed',session.version);
    const profile=need(session.executionProfile,'Execution profile');
    if(profile.revision.revisionId!==command.expectedExecutionProfileRevisionId)
      throw new DomainError('EXECUTION_PROFILE_CONFLICT','Execution profile changed');
    if(profile.revision.reasoningEffort&&!command.reasoningEffort)
      throw new DomainError('REASONING_EFFORT_REQUIRED','A configured reasoning effort cannot be cleared by a legacy profile command');
    if(command.reasoningEffort&&!KNOWN_REASONING_EFFORTS.has(command.reasoningEffort))
      throw new DomainError('REASONING_EFFORT_UNKNOWN',`Unknown reasoning effort "${command.reasoningEffort}"; use one of ${[...KNOWN_REASONING_EFFORTS].join(', ')}`);
    // The Session's own runtime decides what it takes: a Claude Session never stores none or minimal, even when its catalog lacks the model.
    const runtimeEfforts=command.reasoningEffort?authority?.allowedEfforts?.(session)??null:null;
    if(command.reasoningEffort&&runtimeEfforts&&!runtimeEfforts.includes(command.reasoningEffort))
      throw new DomainError('REASONING_EFFORT_UNSUPPORTED',`This Session's runtime does not take reasoning effort "${command.reasoningEffort}"; use one of ${runtimeEfforts.join(', ')}. Nothing was saved.`);
    if(['attempting','unknown'].includes(profile.activationState))
      throw new DomainError('PROFILE_ACTIVATION_UNRESOLVED','Reconcile the original activation before changing its target');
    if(command.sandbox!=='danger-full-access'||command.approvalPolicy!=='never')
      throw new DomainError('EXECUTION_PROFILE_INVALID','The target must use the approved full-access execution policy');
    if(command.reasoningEffort&&(session.sandbox!=='danger-full-access'||session.approvalPolicy!=='never'))
      throw new DomainError('EXECUTION_PROFILE_INVALID','Model and effort changes require an already confirmed full-access Session');
    if(profile.revision.model===command.model&&
      (profile.revision.reasoningEffort??null)===(command.reasoningEffort??null)&&
      profile.revision.sandbox===command.sandbox&&profile.revision.approvalPolicy===command.approvalPolicy)
      throw new DomainError('EXECUTION_PROFILE_UNCHANGED','The selected execution profile is unchanged');
    if(await recovery.isDynamicSession(session.id))throw new DomainError('DYNAMIC_PROFILE_FIXED','A delegated Session keeps its fixed template execution profile');
    if(!authority||!await authority.canRevise(principal,session,{model:command.model,sandbox:command.sandbox,approvalPolicy:command.approvalPolicy}))
      throw new DomainError('FORBIDDEN','The exact static Session execution grant is not current');
    const revision:ExecutionProfileRevision={...profile.revision,projectId:session.projectId,sessionId:session.id,
      revisionId:nextId(),previousRevisionId:profile.revision.revisionId,version:profile.revision.version+1,
      model:command.model,reasoningEffort:command.reasoningEffort??null,sandbox:command.sandbox,approvalPolicy:command.approvalPolicy,
      provenance:'revised',operationId:command.operationId,actorId:principal.actorId,
      reason:command.reason,evidenceRef:command.evidenceRef,createdAt:now};
    // Only the effort changes and the runtime cannot activate it natively: no activation, the next turn/start carries it.
    const effortOnly=!!command.reasoningEffort&&profile.revision.model===command.model&&
      profile.revision.sandbox===command.sandbox&&profile.revision.approvalPolicy===command.approvalPolicy;
    const nextTurnRuntime=authority.effortAppliesNextTurn?.(session)===true;
    // Without a native in-place switch a model change that carries an effort could never be activated: refuse it, save nothing.
    if(nextTurnRuntime&&command.reasoningEffort&&profile.revision.model!==command.model)
      throw new DomainError('EXECUTION_PROFILE_MODEL_CHANGE_UNSUPPORTED',MODEL_CHANGE_UNSUPPORTED_MESSAGE);
    // The shortcut is only for a change against the confirmed profile: while the head is still pending or was rejected (a model change not
    // yet confirmed), an effort-only request would make that unconfirmed model count as in force.
    if(effortOnly&&nextTurnRuntime&&profile.activationState!=='active'&&profile.activeRevisionId!==profile.revision.revisionId)
      throw new DomainError('PROFILE_NOT_ACTIVE','Reconcile and confirm the registered execution profile before changing only the effort');
    const appliesNextTurn=effortOnly&&nextTurnRuntime;
    await recovery.adoptExecutionProfile(revision,session.version,appliesNextTurn?{appliesNextTurn:true}:undefined);
    return {result:{status:'applied' as const,operationId:command.operationId,entityId:session.id,version:session.version+1,revisionId:revision.revisionId},
      effects:[{kind:command.type,entityId:session.id,version:session.version+1}]};
  }
  if(gate.version!==command.expectedVersion)throw new DomainError('VERSION_CONFLICT','Recovery gate changed',gate.version);
  if(gate.phase!=='blocked'||gate.causeId!==command.expectedCauseId)
    throw new DomainError('RECOVERY_SOURCE_CHANGED','The selected blocked outcome is no longer current');
  if(gate.queueId){
    const queue=need(await tx.queue?.getResidentQueue(gate.queueId),'Recovery queue');
    if(queue.actorId!==principal.actorId)throw new DomainError('QUEUE_ACTOR_MISMATCH','Only the registered controller may resume its queue Session');
  }
  if(session.executionProfile&&session.executionProfile.activationState!=='active')
    throw new DomainError('PROFILE_NOT_ACTIVE','Reconcile and confirm the registered execution profile first');
  const recordedClaim=gate.claimId?await tx.queue?.getResidentQueueClaim(gate.claimId):null;
  if(gate.claimId&&!recordedClaim)throw new DomainError('CLAIM_MISMATCH','The recorded recovery claim is unavailable');
  const activeClaim=recordedClaim&&!recordedClaim.releasedAt?recordedClaim:null;
  if(gate.causeKind==='run'){
    const source=need(await tx.getRuntimeRun(command.expectedCauseId),'Source Run');
    if(active.has(source.state))throw new DomainError('RUN_UNSETTLED','Unknown results require the original operation reconciliation');
    if(source.state!=='completed'&&activeClaim)
      throw new DomainError('RETRY_DECISION_REQUIRED','An unreleased failed Task claim requires explicit retryFailed');
  }else if(gate.causeKind==='message'){
    const message=need(await tx.sessionMessages?.getSessionMessage(command.expectedCauseId),'Source message');
    if(['queued','processing','unknown'].includes(message.state))throw new DomainError('MESSAGE_UNSETTLED','Reconcile the original message processing first');
  }
  if(command.resumeMessageId!==gate.resumeMessageId)
    throw new DomainError('RECOVERY_MESSAGE_CHANGED','Only the message pinned at the original failure may resume');
  let pendingMessageId=gate.resumeMessageId;
  if(pendingMessageId){
    const message=need(await tx.sessionMessages?.getSessionMessage(pendingMessageId),'Pinned original message');
    const processing=await tx.sessionMessages?.getSessionMessageProcessing(pendingMessageId);
    if(['processing','unknown'].includes(message.state)||processing&&['dispatching','running','unknown'].includes(processing.state))
      throw new DomainError('MESSAGE_UNSETTLED','Reconcile the original pinned message before resuming');
    if(['replied','completed_without_reply','failed','cancelled'].includes(message.state))pendingMessageId=null;
    else if(message.state!=='queued'||processing)
      throw new DomainError('MESSAGE_STATE_MISMATCH','The pinned message and its original processing need reconciliation');
  }
  const phase=permittedUnstarted?'retrying':pendingMessageId?'message_pending':activeClaim?'awaiting_acceptance':'open';
  const decision={projectId:command.projectId,id:command.operationId,sessionId:session.id,kind:'resume' as const,
    expectedGateVersion:gate.version,causeId:command.expectedCauseId,sourceRunId:gate.causeKind==='run'?gate.causeId:null,
    sourceInputHash:null,retryRunId:permittedUnstarted?.id??null,resumeMessageId:pendingMessageId,actorId:principal.actorId,
    reason:command.reason,evidenceRef:command.evidenceRef,createdAt:now};
  await recovery.saveRecoveryDecision(decision,{...gate,phase,version:gate.version+1,
    claimId:activeClaim?.claimId??null,
    resumeMessageId:pendingMessageId,
    reason:command.reason,decisionOperationId:command.operationId,updatedAt:now},gate.version);
  return {result:{status:'applied' as const,operationId:command.operationId,entityId:session.id,version:gate.version+1},
    effects:[{kind:command.type,entityId:session.id,version:gate.version+1}]};
}

/** On the record of a release made by saying something more, so that it can be told from a release someone pressed. */
export const OWN_STOP_REASON = '所有者停下后又说了一句';

/**
 * Whether what this person says to the Session next releases it. Only a stop they pressed themselves does: the gate was closed by
 * that Turn, the engine ended it as a plain interrupt, and nothing else holds the Session. Anything short of that keeps the gate
 * until someone releases it: an agent's or another person's stop, a failure of its own, an unknown outcome, a queue claim,
 * unconfirmed model settings, a paused model account.
 */
export async function releasedByWords(reader: {
    recovery?: Pick<NonNullable<Transaction['recovery']>, 'getActiveProviderHold'> | undefined;
    sessionMessages?: Pick<NonNullable<Transaction['sessionMessages']>, 'getSessionMessageProcessing'> | undefined;
  }, principal: Principal,
  session: RuntimeSessionRecord, gate: SessionRecoveryGate | null): Promise<boolean> {
  if (principal.identityKind !== 'human' || principal.actorId.startsWith('worker-') ||
    !hasDecisionAuthority(principal, session.projectId, 'session') || !mayAccessSession(principal, session.projectId, session.id)) return false;
  if (session.state !== 'ready' || !session.nativeThreadId || !session.nativeSessionId ||
    session.executionProfile && session.executionProfile.activationState !== 'active') return false;
  if (gate?.phase !== 'blocked' || gate.causeKind !== 'message' || gate.causeState !== 'failed' || !gate.causeId ||
    gate.queueId || gate.claimId) return false;
  const turn = await reader.sessionMessages?.getSessionMessageProcessing(gate.causeId);
  // The adapters give an interrupt they were asked for no failure of its own, so this is the whole of what is recorded for one.
  if (!turn || turn.sessionId !== session.id || turn.state !== 'failed' || turn.interruptActorId !== principal.actorId ||
    turn.failure !== 'Native Turn interrupted' || turn.failureCategory) return false;
  return !await reader.recovery?.getActiveProviderHold(session.runtimeProvider ?? 'codex');
}

/**
 * Call this in the transaction that takes a person's own words to a Session, after they are written: the release is then saved
 * with them or not at all. It goes the way of the release someone presses, with its checks and its record; where that refuses,
 * the words stay as they are and the gate stays closed.
 */
export async function releaseOwnStop(tx: Transaction, principal: Principal, projectId: string, sessionId: string, now: string,
  nextId: () => string) {
  const session = await tx.getRuntimeSession(sessionId);
  if (!session || session.projectId !== projectId || !tx.recovery) return [];
  const gate = await tx.recovery.getRecoveryGate(sessionId);
  if (!await releasedByWords(tx, principal, session, gate)) return [];
  try {
    return (await applySessionRecovery(tx, principal, { type: 'runtime.session.recovery.resume', projectId, operationId: nextId(),
      sessionId, expectedVersion: gate!.version, expectedCauseId: gate!.causeId!, resumeMessageId: gate!.resumeMessageId,
      reason: OWN_STOP_REASON, evidenceRef: `session-message:${gate!.causeId}` }, now, nextId)).effects;
  } catch (error) {
    // Its refusals all come before it writes anything.
    if (error instanceof DomainError) return [];
    throw error;
  }
}

/**
 * Words said to a Session after their sender pressed stop, while its Turn had not ended yet. Call this in the transaction that settles that
 * Turn: they release the stop as words said a moment later would. When they were said is what the seat kept, where it kept them: words from
 * before the press that were only handed on after it release nothing.
 */
export async function releaseForWordsSaidWhileStopping(tx: Transaction, principal: Principal, projectId: string, sessionId: string,
  pressedAt: string, now: string, nextId: () => string) {
  const waiting = (await tx.sessionMessages!.listSessionMessages({ kind: 'owned', sessionId }, 50)).items
    .filter(item => item.state === 'queued' && item.senderActorId === principal.actorId && item.senderOrigin !== 'hub');
  for (const item of waiting) {
    // Assigning work is not saying "go on": an assignment notice never releases a stop.
    if (await isAssignmentNotice(tx, item)) continue;
    // Neither is asking it one thing from an own Session: it answers when it is let go on, and not before.
    if (await tx.ownSessions?.asks(item.id)) continue;
    const saidAt = (await tx.seats?.message(item.id))?.createdAt ?? item.createdAt;
    if (Date.parse(saidAt) > Date.parse(pressedAt)) return releaseOwnStop(tx, principal, projectId, sessionId, now, nextId);
  }
  return [];
}
