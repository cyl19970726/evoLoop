import { hasPermission, type Principal, type TaskProposal } from '@evoloop/contracts';
import { queueCommandSchema } from '@evoloop/contracts/queues';
import type { QueueCommand,QueueTransaction,ResidentQueue,ResidentQueueEntry,QueueSourceFacts,QueueReleaseEvidence,QueueHoldCode } from '@evoloop/contracts/queues';
import { canonicalTaskInputJson,taskInputSignature } from '../task-input.js';
import { requireAssignedSession } from '../session-assignments/dispatch.js';
import type { Reader } from '@evoloop/contracts/ports';
import type { SessionRecoveryTransaction } from '@evoloop/contracts/session-recovery';

export type { ResidentQueueEntry,QueueSourceFacts,QueueReleaseEvidence } from '@evoloop/contracts/queues';
export interface QueueDecision {ready:boolean;code:QueueHoldCode|null;reason:string|null}
const held=(code:QueueHoldCode,reason:string):QueueDecision=>({ready:false,code,reason});
export function queueAcceptanceMatches(proposal:TaskProposal|null,entry:Pick<ResidentQueueEntry,'useRequired'|'consumerId'>):boolean{
  return !proposal?.acceptanceMode || entry.useRequired && (!proposal.consumer || entry.consumerId===proposal.consumer);
}
export function evaluateQueueEntry(entry:ResidentQueueEntry,facts:QueueSourceFacts,dependencyReleased:boolean):QueueDecision{
  if(!dependencyReleased)return held('dependency','a prerequisite entry is not accepted');
  if(!facts.currentTaskRevisionId||!['todo','in_progress'].includes(facts.taskState))return held('task_unavailable','Task is not executable');
  if(facts.currentInputJson!==entry.sourceInputJson)return held('task_changed','business input changed from fixed source');
  if(!facts.sessionReady||!facts.nativeThreadId)return held('session_unready','owned Session is not ready');
  if(!facts.bindingCurrent)return held('binding_changed','Role binding is not current');
  if(!facts.grantCurrent)return held('grant_revoked','current exact grant does not authorize start');
  if(facts.conflictingRun)return held('run_in_flight','Task or Session has an active or unknown Run');
  return {ready:true,code:null,reason:null};
}
export function evaluateQueueRelease(entry:ResidentQueueEntry,e:QueueReleaseEvidence):QueueDecision{
  if(e.currentInputJson!==entry.sourceInputJson)return held('task_changed','business input changed from fixed source');
  if(e.closureCurrent&&e.closureId&&e.taskState==='done'&&e.deliveryCurrent&&e.deliveryPassed&&e.deliveryId&&(!entry.useRequired||(e.observationId&&e.observationUsed&&e.observationConsumerId===entry.consumerId)))return {ready:true,code:null,reason:null};
  if(entry.releaseRule==='bounded_decision'&&e.boundedDecisionId&&e.boundedDecisionActorId&&e.boundedDecisionReason?.trim()&&e.nextResponsibility?.trim()&&e.taskState==='in_progress')return {ready:true,code:null,reason:null};
  return held('awaiting_acceptance','current delivery, consumer use and Task closure or bounded Lead decision are not verified');
}
/** What a person reads on a `handover_withdrawn` hold. The code, not this sentence, is what lets the entry go on by itself. */
const HELD_FOR_HANDOVER='前一件交了又被退回：它重新交了以后，这一项自动接着走';
export interface QueueContext {nowUtc:string;nextId():string;recovery?:SessionRecoveryTransaction}
export interface QueueResult {queueId:string;version:number;claimId:string|null;runId:string|null;held:QueueHoldCode|null}
const fail=(code:string,message:string):never=>{throw Object.assign(new Error(message),{code});};
const terminal=new Set(['completed','failed','interrupted']);
/** Business checks run inside the caller's journalled transaction. The PG adapter still locks authority rows atomically. */
export function applyQueue(tx:QueueTransaction & Reader,principal:Principal,input:QueueCommand,ctx:QueueContext):Promise<QueueResult>;
export function applyQueue(tx:QueueTransaction,reader:Reader,principal:Principal,input:QueueCommand,ctx:QueueContext):Promise<QueueResult>;
export async function applyQueue(tx:QueueTransaction,readerOrPrincipal:Reader|Principal,principalOrInput:Principal|QueueCommand,
  inputOrContext:QueueCommand|QueueContext,context?:QueueContext):Promise<QueueResult>{
  const reader=context?readerOrPrincipal as Reader:tx as QueueTransaction & Reader;
  const principal=(context?principalOrInput:readerOrPrincipal) as Principal;
  const input=(context?inputOrContext:principalOrInput) as QueueCommand;
  const ctx=(context??inputOrContext) as QueueContext;
  const parsed=queueCommandSchema.safeParse(input);if(!parsed.success)return fail('INVALID_COMMAND',parsed.error.message);
  const c=parsed.data;
  if(!hasPermission(principal,c.projectId,'management'))return fail('FORBIDDEN','project management permission required');
  if(!await tx.queueControllerCurrent(principal.actorId))return fail('QUEUE_AUTHORIZATION','current queue controller authority required');
  const leadOnly=['queue.create','queue.reorder','queue.amend','queue.adopt','queue.release','queue.stop','queue.hold','queue.unhold','queue.extendBudget','queue.retryFailed','queue.continue'];
  if(leadOnly.includes(c.type)&&!hasPermission(principal,c.projectId,'management'))return fail('FORBIDDEN','Lead management permission required');
  const result=(queue:ResidentQueue|null,claimId:string|null=null,runId:string|null=null,hold:QueueHoldCode|null=null):QueueResult=>({queueId:c.queueId,version:queue?.version??0,claimId,runId,held:hold});
  if(c.type==='queue.create'){
    const entries:ResidentQueueEntry[]=[];
    for(const [position,item] of c.entries.entries()){
      if(item.dependsOn.some(d=>!entries.some(x=>x.id===d)))return fail('INVALID_DEPENDENCY','dependencies must precede the entry');
      const task=await reader.getTask(item.taskId);
      if(!task||task.projectId!==c.projectId||task.state!=='in_progress'||task.currentRevisionId!==item.taskRevisionId)
        return fail('TASK_UNAVAILABLE','queue requires the current in-progress Task revision and sealed fixed input');
      const proposal=await reader.getTaskProposal(task.id);
      if(!queueAcceptanceMatches(proposal,item))
        return fail('ACCEPTANCE_POLICY','queue consumer and use requirement must match the Task acceptance contract');
      await requireAssignedSession(reader,task,item.sessionId);
      const sourceInputJson=canonicalTaskInputJson(await taskInputSignature(reader,task,item.taskRevisionId));
      entries.push({projectId:c.projectId,queueId:c.queueId,id:item.id,taskId:item.taskId,taskRevisionId:item.taskRevisionId,sourceInputJson,sessionId:item.sessionId,roleId:item.roleId,position,dependsOn:item.dependsOn,consumerId:item.consumerId,useRequired:item.useRequired,releaseRule:item.releaseRule,state:'queued',holdCode:null,holdReason:null,claimId:null,version:1});
    }
    const queue:ResidentQueue={projectId:c.projectId,id:c.queueId,version:1,adoptedVersion:null,maxRuns:c.maxRuns,reason:c.reason,actorId:principal.actorId,entries};
    await tx.createResidentQueue(queue);return result(queue);
  }
  const queue=await tx.getResidentQueue(c.queueId);if(!queue)return fail('NOT_FOUND','queue missing');
  if(c.type==='queue.extendBudget'){
    if(principal.actorId!==queue.actorId||principal.actorId.startsWith('worker-'))return fail('QUEUE_ACTOR_MISMATCH','Only the registered controller may extend its queue budget');
    if(queue.version!==c.expectedVersion)return fail('VERSION_CONFLICT','Queue changed');
    if(queue.maxRuns!==c.expectedMaxRuns||c.maxRuns<=queue.maxRuns)return fail('BUDGET_MISMATCH','Budget must explicitly increase from the observed maximum');
    if(!tx.extendResidentQueueBudget)return fail('RECOVERY_UNAVAILABLE','Queue budget revision persistence is unavailable');
    const version=await tx.extendResidentQueueBudget(c.queueId,c.expectedVersion,c.expectedMaxRuns,c.maxRuns,principal.actorId,c.reason,c.evidenceRef,c.operationId);
    return {...result(queue),version};
  }
  if((c.type==='queue.claim'||c.type==='queue.continue')&&principal.actorId!==queue.actorId)
    return fail('QUEUE_ACTOR_MISMATCH','only the adopted queue controller may reserve its Run');
  if(c.type==='queue.reorder'){if(queue.version!==c.expectedVersion)return fail('VERSION_CONFLICT','queue revision changed');const version=await tx.reorderResidentQueue(c.queueId,c.expectedVersion,c.entryIds,principal.actorId,c.reason);return {...result(queue),version};}
  if(c.type==='queue.amend'){
    if(queue.version!==c.expectedVersion)return fail('VERSION_CONFLICT','queue revision changed');
    const entry=queue.entries.find(x=>x.id===c.entryId);if(!entry)return fail('NOT_FOUND','entry missing');
    const task=await reader.getTask(entry.taskId);if(!task||task.currentRevisionId!==c.taskRevisionId||task.state!=='in_progress')return fail('TASK_REVISION_CONFLICT','amendment requires current in-progress Task revision');
    const proposal=await reader.getTaskProposal(task.id);
    if(!queueAcceptanceMatches(proposal,entry))
      return fail('ACCEPTANCE_POLICY','queue entry needs a new matching acceptance contract');
    const attempts=entry.claimId?await tx.listResidentQueueAttempts(entry.claimId):[];const last=attempts.at(-1);const run=last?await reader.getRuntimeRun(last.runId):null;
    if(last&&(!run||!terminal.has(run.state)))return fail('RUN_UNSETTLED','unknown or active Run cannot amend input');
    const sourceInputJson=canonicalTaskInputJson(await taskInputSignature(reader,task));
    const version=await tx.amendResidentQueueEntry(c.queueId,c.entryId,c.expectedVersion,c.taskRevisionId,sourceInputJson,principal.actorId,c.reason);
    return {...result(queue),version};
  }
  if(c.type==='queue.adopt'){if(queue.version!==c.expectedVersion)return fail('VERSION_CONFLICT','queue revision changed');await tx.adoptResidentQueue(c.queueId,c.expectedVersion,principal.actorId);return result(queue);}
  const entry=queue.entries.find(x=>x.id===c.entryId);if(!entry)return fail('NOT_FOUND','entry missing');
  if(c.type==='queue.stop'){
    if(principal.actorId!==queue.actorId||principal.actorId.startsWith('worker-'))return fail('QUEUE_ACTOR_MISMATCH','Only the registered controller may stop its claim');
    if(entry.state!=='claimed'||entry.claimId!==c.claimId||entry.version!==c.expectedEntryVersion)return fail('CLAIM_MISMATCH','Original active claim or entry version changed');
    const claim=await tx.getResidentQueueClaim(c.claimId);
    if(!claim||claim.releasedAt||claim.queueId!==queue.id||claim.entryId!==entry.id||claim.sessionId!==entry.sessionId)return fail('CLAIM_MISMATCH','Original claim changed');
    const attempts=await tx.listResidentQueueAttempts(c.claimId);
    if(attempts.at(-1)?.runId!==c.sourceRunId)return fail('RUN_SOURCE_MISMATCH','Only the latest claim attempt may be stopped');
    const source=await reader.getRuntimeRun(c.sourceRunId);
    if(!source||!['failed','interrupted'].includes(source.state)||source.version!==c.expectedRunVersion||source.taskId!==entry.taskId||source.sessionId!==entry.sessionId)
      return fail('RUN_UNSETTLED','Latest Run must be a known failed or interrupted result');
    const task=await reader.getTask(entry.taskId);
    if(task?.state!=='cancelled')return fail('TASK_NOT_CANCELLED','Task must be explicitly cancelled before its claim is stopped');
    const ok=await tx.stopResidentQueueClaim(c.claimId,c.decisionId,principal.actorId,c.expectedEntryVersion,c.expectedRunVersion,c.expectedGateVersion,c.sourceRunId,c.reason,c.nextResponsibility);
    if(!ok)return fail('STOP_CONFLICT','Claim, Task, Run or Session changed before stop');
    return result(queue,c.claimId);
  }
  if(c.type==='queue.retryFailed'){
    if(principal.actorId!==queue.actorId||principal.actorId.startsWith('worker-'))return fail('QUEUE_ACTOR_MISMATCH','Only the registered controller may choose a failed retry');
    if(queue.version!==c.expectedVersion||queue.adoptedVersion!==queue.version)return fail('QUEUE_NOT_ADOPTED','Read and adopt the current queue before retry');
    if(!ctx.recovery)return fail('RECOVERY_UNAVAILABLE','Session recovery persistence is unavailable');
    if(entry.state!=='claimed'||entry.claimId!==c.claimId||entry.holdCode)return fail('CLAIM_MISMATCH','Retry requires the original active, unheld Task claim');
    const claim=await tx.getResidentQueueClaim(c.claimId);
    if(!claim||claim.releasedAt||claim.entryId!==entry.id||claim.sessionId!==entry.sessionId)return fail('CLAIM_MISMATCH','The original claim is unavailable');
    const source=await reader.getRuntimeRun(c.sourceRunId);
    const attempts=await tx.listResidentQueueAttempts(c.claimId);
    if(attempts.at(-1)?.runId!==c.sourceRunId||!source||!['failed','interrupted'].includes(source.state)||source.version!==c.expectedSourceRunVersion||
      source.inputHash!==c.expectedInputHash||source.sessionId!==entry.sessionId||source.taskId!==entry.taskId||source.evaluationBinding)
      return fail('RETRY_SOURCE_MISMATCH','Only the exact latest known-failed or interrupted Run may be retried; unknown and completed are not retryable failures');
    const gate=await ctx.recovery.lockRecoveryGate(entry.sessionId);
    if(gate.version!==c.expectedGateVersion)return fail('VERSION_CONFLICT','Recovery gate changed');
    if(gate.phase!=='blocked'||gate.claimId!==c.claimId)return fail('RECOVERY_NOT_BLOCKED','The failed claim is not the current recovery source');
    if(gate.resumeMessageId!==c.resumeMessageId)return fail('RECOVERY_MESSAGE_CHANGED','The original queued message cannot be replaced');
    if(c.resumeMessageId){
      const message=await reader.sessionMessages?.getSessionMessage(c.resumeMessageId);
      if(!message||message.state!=='queued'||message.target.kind!=='owned'||message.target.sessionId!==entry.sessionId)
        return fail('RECOVERY_MESSAGE_UNAVAILABLE','The pinned original message must still be queued on this Session');
    }
    const task=await reader.getTask(entry.taskId),session=await reader.getRuntimeSession(entry.sessionId);
    if(task && !queueAcceptanceMatches(await reader.getTaskProposal(task.id),entry))
      return fail('ACCEPTANCE_POLICY','queue entry no longer matches Task acceptance');
    if(!task||task.state!=='in_progress'||task.currentRevisionId!==c.expectedTaskRevisionId||!session||session.state!=='ready'||!session.nativeThreadId)
      return fail('TASK_REVISION_CONFLICT','Retry requires the current Task revision and original ready Session');
    if(session.executionProfile?.revision.revisionId!==c.expectedExecutionProfileRevisionId)
      return fail('EXECUTION_PROFILE_CONFLICT','Retry must name the exact reviewed execution profile revision');
    await requireAssignedSession(reader,task,entry.sessionId,true);
    const currentInput=canonicalTaskInputJson(await taskInputSignature(reader,task));
    const sourceInput=canonicalTaskInputJson(await taskInputSignature(reader,task,source.taskRevisionId));
    if(currentInput!==entry.sourceInputJson||currentInput!==sourceInput)return fail('RETRY_INPUT_CHANGED','Retry preserves the original fixed business input');
    if((await reader.listRuntimeRuns()).some(r=>(r.taskId===task.id||r.sessionId===session.id)&&!terminal.has(r.state))||await reader.sessionMessages?.hasActiveSessionMessage(session.id))
      return fail('RUN_UNSETTLED','Reconcile every active or unknown Run/message before retry');
    if(!await tx.exactQueueGrant(entry.roleId,entry.sessionId,entry.taskId)||!await tx.queueBindingCurrent(entry.roleId,entry.sessionId))
      return fail('QUEUE_AUTHORIZATION','Retry needs the current exact grant and binding');
    if(await tx.countResidentQueueAttempts(queue.id)>=queue.maxRuns)return fail('BUDGET_EXHAUSTED','The original queue has no remaining attempts');
    const decision={projectId:c.projectId,id:c.operationId,sessionId:session.id,kind:'retry_failed' as const,
      expectedGateVersion:gate.version,causeId:c.sourceRunId,sourceRunId:source.id,sourceInputHash:source.inputHash,
      retryRunId:c.runId,resumeMessageId:gate.resumeMessageId,actorId:principal.actorId,reason:c.reason,evidenceRef:c.evidenceRef,createdAt:ctx.nowUtc};
    await ctx.recovery.saveRecoveryDecision(decision,{...gate,phase:'retrying',version:gate.version+1,
      retryRunId:c.runId,reason:c.reason,decisionOperationId:c.operationId,updatedAt:ctx.nowUtc},gate.version);
    const attempt=await tx.appendResidentQueueAttempt(c.claimId,{runId:c.runId,operationId:c.runOperationId,taskRevisionId:task.currentRevisionId},queue.maxRuns);
    if(!attempt)return fail('BUDGET_EXHAUSTED','Queue attempt reservation was rejected');
    return result(queue,c.claimId,c.runId);
  }
  if(c.type==='queue.hold'){
    if(entry.state==='released')return fail('ENTRY_UNAVAILABLE','released entry cannot be held');
    await tx.holdResidentQueueEntry(c.queueId,c.entryId,'manual_review',c.reason);return result(queue,null,null,'manual_review');
  }
  if(c.type==='queue.unhold'){
    if(entry.version!==c.expectedEntryVersion)return fail('VERSION_CONFLICT','entry changed');
    if(!entry.holdCode||(entry.holdCode==='budget_exhausted'&&await tx.countResidentQueueAttempts(queue.id)>=queue.maxRuns))return fail('HOLD_NOT_LIFTABLE','entry is not held or adopted budget is exhausted');
    await tx.unholdResidentQueueEntry(c.queueId,c.entryId,c.expectedEntryVersion,c.operationId,principal.actorId,c.reason);
    return result(queue);
  }
  if(c.type==='queue.claim'||c.type==='queue.continue'){
    const recoveryGate=await reader.recovery?.getRecoveryGate(entry.sessionId);
    if(entry.holdCode==='handover_withdrawn'&&c.type==='queue.claim'&&
      (recoveryGate&&recoveryGate.phase!=='open'||await tx.residentQueueDependencies(c.queueId,entry.id)!=='met'))
      return fail('QUEUE_DEPENDENCY_NOT_YET','还接不下去：前一件没有重新交了，或这个会话的恢复闸在忙。这次没有记账。');
    const rework=c.type==='queue.continue'?c.rework:undefined;
    const awaitingRework=recoveryGate?.phase==='awaiting_acceptance'&&!!rework;
    const gateBusy=!!recoveryGate&&recoveryGate.phase!=='open'&&!awaitingRework;
    if(gateBusy&&c.type==='queue.continue')return fail('SESSION_RECOVERY_REQUIRED','An explicit Session recovery decision is required');
    if(rework&&!awaitingRework)return fail('RECOVERY_NOT_AWAITING_ACCEPTANCE','Rework is allowed only after a recovered Run awaits acceptance');
    const waiting=c.type==='queue.claim'&&entry.holdCode==='handover_withdrawn';
    if(entry.holdCode&&!waiting)return fail('HOLD_REQUIRES_DECISION','Lead must explicitly unhold this entry');
    if(c.type==='queue.claim'&&queue.version!==c.expectedVersion)return fail('VERSION_CONFLICT','queue order changed');
    if(queue.adoptedVersion!==queue.version)return fail('QUEUE_NOT_ADOPTED','Lead must adopt current order');
    const claim=c.type==='queue.continue'?await tx.getResidentQueueClaim(c.claimId):null;
    if(c.type==='queue.continue'&&(!claim||claim.entryId!==entry.id||claim.releasedAt))return fail('CLAIM_MISMATCH','active Task claim required');
    if(c.type==='queue.claim'&&entry.state!=='queued'&&!waiting)return fail('ENTRY_UNAVAILABLE','entry is not queued');
    // Every refusal above is a decision about this claim and is journalled. A busy gate passes on its own: nothing is journalled.
    if(gateBusy)return fail('QUEUE_CLAIM_NOT_YET','现在还领不了：这个会话的恢复闸在忙。这次没有记账，闸开了再领。');
    const attempts=claim?await tx.listResidentQueueAttempts(claim.claimId):[];
    if(c.type==='queue.claim'&&await tx.countResidentQueueAttempts(c.queueId)>=queue.maxRuns){
      await tx.holdResidentQueueEntry(c.queueId,entry.id,'budget_exhausted','adopted queue run budget exhausted');
      return result(queue,null,null,'budget_exhausted');
    }
    const previous=attempts.length?await reader.getRuntimeRun(attempts.at(-1)!.runId):null;
    if(attempts.length&&(!previous||!terminal.has(previous.state)))
      return fail('RUN_UNSETTLED','previous Run must be confirmed terminal; unknown requires original operation reconciliation');
    if(rework){
      if(!ctx.recovery||!recoveryGate||recoveryGate.version!==rework.expectedGateVersion)
        return fail('VERSION_CONFLICT','Recovery gate changed');
      if(recoveryGate.queueId!==queue.id||recoveryGate.claimId!==c.claimId||
        recoveryGate.causeKind!=='run'||!['failed','interrupted'].includes(recoveryGate.causeState??'')||
        !previous||previous.id!==rework.sourceRunId||previous.state!=='completed'||
        previous.version!==rework.expectedSourceRunVersion||previous.inputHash!==rework.expectedSourceInputHash||
        previous.taskId!==entry.taskId||previous.sessionId!==entry.sessionId||previous.evaluationBinding)
        return fail('REWORK_SOURCE_MISMATCH','Only the exact completed Run of this unreleased claim may be reworked');
    }
    const task=await reader.getTask(entry.taskId),session=await reader.getRuntimeSession(entry.sessionId);
    if(task && !queueAcceptanceMatches(await reader.getTaskProposal(task.id),entry))
      return fail('ACCEPTANCE_POLICY','queue entry no longer matches Task acceptance');
    if(rework&&(!session||session.executionProfile?.activationState!=='active'||
      session.executionProfile.revision.revisionId!==rework.expectedExecutionProfileRevisionId))
      return fail('EXECUTION_PROFILE_CONFLICT','Rework requires the active reviewed execution profile');
    if(task){
      try { await requireAssignedSession(reader,task,entry.sessionId,c.type==='queue.continue'); }
      catch(error){
        if(error instanceof Error && 'code' in error && ['TASK_ASSIGNED_ELSEWHERE','ASSIGNMENT_STALE'].includes(String(error.code))){
          await tx.holdResidentQueueEntry(c.queueId,entry.id,'binding_changed',error.message);
          return result(queue,null,null,'binding_changed');
        }
        throw error;
      }
    }
    if(waiting)await tx.liftResidentQueueDependencyHold(c.queueId,entry.id);
    const dependencies=await tx.residentQueueDependencies(c.queueId,entry.id);
    const currentInputJson=task?canonicalTaskInputJson(await taskInputSignature(reader,task)):null;
    if(c.type==='queue.continue'&&c.answeredQuestions.length===0){
      const previousAttempt=attempts.at(-1);
      if(!task||!previousAttempt)return fail('CONTINUATION_SOURCE_MISSING','previous fixed Task input is required');
      const previousInputJson=canonicalTaskInputJson(await taskInputSignature(reader,task,
        previousAttempt.actualRunTaskRevisionId??previousAttempt.taskRevisionId));
      if(currentInputJson===previousInputJson)
        return fail('CONTINUATION_INPUT_UNCHANGED','continuation without an answer requires amended, readopted business input');
    }
    if(c.type==='queue.continue'&&await tx.countResidentQueueAttempts(c.queueId)>=queue.maxRuns){
      await tx.holdResidentQueueEntry(c.queueId,entry.id,'budget_exhausted','adopted queue run budget exhausted');
      return result(queue,claim!.claimId,null,'budget_exhausted');
    }
    const grantCurrent=await tx.exactQueueGrant(entry.roleId,entry.sessionId,entry.taskId);
    const bindingCurrent=await tx.queueBindingCurrent(entry.roleId,entry.sessionId);
    const runBusy=(await reader.listRuntimeRuns()).some(r=>(r.taskId===entry.taskId||r.sessionId===entry.sessionId)&&!terminal.has(r.state)) || session?.state==='unknown';
    const gate=evaluateQueueEntry(entry,{currentTaskRevisionId:task?.currentRevisionId??null,taskState:task?.state??'other',sessionReady:session?.state==='ready',nativeThreadId:session?.nativeThreadId??null,bindingCurrent,grantCurrent,conflictingRun:runBusy,currentInputJson},dependencies==='met');
    // Exact input is supplied separately to avoid treating lifecycle revisions as input changes.
    if(!gate.ready){
      // The prerequisite was handed over and then sent back: nobody has to unhold, the entry goes on after the next handover.
      const withdrawn=c.type==='queue.claim'&&gate.code==='dependency'&&dependencies==='handover_withdrawn';
      const code=withdrawn?'handover_withdrawn':gate.code!;
      await tx.holdResidentQueueEntry(c.queueId,entry.id,code,withdrawn?HELD_FOR_HANDOVER:gate.reason!);
      return result(queue,claim?.claimId??null,null,code);
    }
    if(rework)await ctx.recovery!.authorizeRework(entry.sessionId,queue.id,entry.id,entry.taskId,c.claimId,rework.sourceRunId,
      rework.expectedSourceRunVersion,rework.expectedGateVersion,c.runId,c.operationId,principal.actorId,
      c.type==='queue.continue'?c.reason:'',rework.evidenceRef,ctx.nowUtc);
    const attempt={runId:c.runId,operationId:c.runOperationId,taskRevisionId:task!.currentRevisionId};
    if(c.type==='queue.claim'){
      const claimed=await tx.claimResidentQueue(c.queueId,entry.id,c.expectedVersion,c.claimId,attempt);return result(queue,claimed?.claimId??null,claimed?c.runId:null,claimed?null:'occupied');
    }
    const next=await tx.appendResidentQueueAttempt(c.claimId,attempt,queue.maxRuns);
    if(rework&&!next)return fail('REWORK_RESERVATION_FAILED','The exact rework attempt could not be reserved');
    return result(queue,c.claimId,next?c.runId:null,next?null:'budget_exhausted');
  }
  if(c.type==='queue.release'){
    if(entry.holdCode)return fail('HOLD_REQUIRES_DECISION','Lead must explicitly unhold before release');
    const claim=await tx.getResidentQueueClaim(c.claimId);if(!claim||claim.entryId!==entry.id||claim.releasedAt)return fail('CLAIM_MISMATCH','active claim required');
    const attempts=await tx.listResidentQueueAttempts(claim.claimId);const last=attempts.at(-1);const run=last?await reader.getRuntimeRun(last.runId):null;
    if(!run||!terminal.has(run.state))return fail('RUN_UNSETTLED','unknown or active Run cannot release');
    const task=await reader.getTask(entry.taskId);if(!task)return fail('TASK_UNAVAILABLE','Task missing');
    const proposal=await reader.getTaskProposal(task.id);
    if(!queueAcceptanceMatches(proposal,entry))
      return fail('ACCEPTANCE_POLICY','queue entry no longer matches Task acceptance');
    if(canonicalTaskInputJson(await taskInputSignature(reader,task))!==entry.sourceInputJson)return fail('TASK_CHANGED','business input changed');
    if(c.decisionId){if(entry.releaseRule!=='bounded_decision'||!c.reason||!c.nextResponsibility)return fail('BOUNDED_DECISION_REQUIRED','explicit bounded Lead decision required');
      const ok=await tx.releaseResidentQueueBounded(c.claimId,c.decisionId,principal.actorId,c.reason,c.nextResponsibility);return result(queue,ok?c.claimId:null);}
    // "Not yet" is not a decision: it is not journalled, so the same operation ID is judged afresh later.
    if(!await tx.releaseResidentQueueAccepted(c.claimId))
      return fail('QUEUE_RELEASE_NOT_YET','现在还放不了：还没验收通过（或交了此刻不算数），或这个会话的恢复闸在忙。这次没有记账，条件到了再放。');
    return result(queue,c.claimId);
  }
  return fail('INVALID_COMMAND','unsupported queue command');
}
