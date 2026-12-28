import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {applyQueue} from '../src/queues/index.ts';
import {applySessionRecovery} from '../src/session-recovery.ts';
import {canonicalTaskInputJson,taskInputSignature} from '../src/task-input.ts';
import {WorkflowService} from '../src/index.ts';

const now='2026-10-27T01:00:00.000Z';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
async function fixture(){
  const projectId=randomUUID(),sessionId=randomUUID(),taskId=randomUUID(),queueId=randomUUID(),entryId=randomUUID(),claimId=randomUUID(),sourceRunId=randomUUID(),messageId=randomUUID();
  const revisionId=randomUUID(),profileId=randomUUID(),basisId=randomUUID();
  const task={projectId,id:taskId,currentRevisionId:revisionId,version:3,state:'in_progress',title:'Read the fixed source',content:'Read the two fixed documents',acceptance:'Report their exact hashes',owner:'role',kind:'implementation',domainId:null,contentDocumentId:randomUUID(),contentRevisionId:randomUUID()};
  const revision={...task,taskId,id:revisionId,basisSetId:basisId};
  const session={projectId,id:sessionId,state:'ready',version:3,model:'approved-model',roleId:'role',actorId:'business',nativeThreadId:'native-thread',nativeSessionId:'native-session',cwd:'/isolated',authorizationScope:'read-only-task',sandbox:'read-only',approvalPolicy:'on-request',
    executionProfile:{revision:{projectId,sessionId,revisionId:profileId,version:1,model:'approved-model',sandbox:'read-only',approvalPolicy:'on-request',cwd:'/isolated',authorizationScope:'read-only-task',provenance:'reserved',previousRevisionId:null,operationId:randomUUID(),actorId:'business',reason:'Original registration',evidenceRef:null,createdAt:now},activationState:'active',activeRevisionId:profileId,activationOperationId:null,attemptedAt:null,activationEvidence:null}};
  const source={projectId,id:sourceRunId,sessionId,taskId,taskRevisionId:revisionId,state:'failed',version:4,input:'Exact prior input including any fixed answers',inputHash:hash('Exact prior input including any fixed answers'),evaluationBinding:null};
  const principal={actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'],decisions:true};
  let gate={projectId,sessionId,version:1,phase:'blocked',causeKind:'run',causeId:sourceRunId,causeState:'failed',reason:'Observed native failure',queueId,claimId,retryRunId:null,resumeMessageId:messageId,decisionOperationId:null,updatedAt:now};
  const entry={projectId,queueId,id:entryId,taskId,taskRevisionId:revisionId,sourceInputJson:'',sessionId,roleId:'role',position:0,dependsOn:[],consumerId:'consumer',useRequired:true,releaseRule:'accepted',state:'claimed',holdCode:null,holdReason:null,claimId,version:1};
  const queue={projectId,id:queueId,version:1,adoptedVersion:1,maxRuns:2,reason:'Two tasks',actorId:'lead',entries:[entry]};
  const attempts=[{projectId,claimId,sequence:1,runId:sourceRunId,operationId:randomUUID(),taskRevisionId:revisionId,actualRunTaskRevisionId:revisionId,reservedAt:now}];
  const decisions:any[]=[];
  const message={projectId,id:messageId,state:'queued',target:{kind:'owned',sessionId}};
  const recovery:any={isDynamicSession:async()=>false,getRecoveryGate:async()=>gate,lockRecoveryGate:async()=>structuredClone(gate),
    saveRecoveryDecision:async(d:any,g:any,expected:number)=>{assert.equal(gate.version,expected);decisions.push(d);gate=g;},
    adoptExecutionProfile:async()=>{throw Error('unexpected profile mutation');}};
  const reader:any={recovery,getTask:async()=>task,getTaskProposal:async()=>null,getRuntimeSession:async()=>session,
    getRuntimeRun:async(id:string)=>id===sourceRunId?source:null,listRuntimeRuns:async()=>[source],
    getTaskRevision:async()=>revision,getBasisSet:async()=>({projectId,taskId,taskRevisionId:revisionId,id:basisId,members:[]}),listTaskExternalSnapshot:async()=>[],
    sessionAssignments:{getTaskSessionAssignment:async()=>null},
    sessionMessages:{getSessionMessage:async()=>message,getSessionMessageProcessing:async()=>null,hasActiveSessionMessage:async()=>false,assertSessionVacant:async()=>{}}};
  entry.sourceInputJson=canonicalTaskInputJson(await taskInputSignature(reader,task as any));
  const tx:any={queueControllerCurrent:async()=>true,getResidentQueue:async()=>queue,
    getResidentQueueClaim:async()=>({projectId,queueId,entryId,claimId,sessionId,taskId,releasedAt:null}),
    listResidentQueueAttempts:async()=>attempts,countResidentQueueAttempts:async()=>attempts.length,
    exactQueueGrant:async()=>true,queueBindingCurrent:async()=>true,
    appendResidentQueueAttempt:async(_claim:string,a:any)=>{const next={...a,projectId,claimId,sequence:attempts.length+1,actualRunTaskRevisionId:null,reservedAt:now};attempts.push(next);return next;}};
  const operationId=randomUUID();
  const command:any={type:'queue.retryFailed',projectId,operationId,queueId,entryId,claimId,runId:randomUUID(),runOperationId:operationId,expectedVersion:1,expectedGateVersion:1,sourceRunId,expectedSourceRunVersion:4,expectedTaskRevisionId:revisionId,expectedExecutionProfileRevisionId:profileId,expectedInputHash:source.inputHash,resumeMessageId:messageId,evidenceRef:'Reviewed original failure',reason:'Explicitly retry once with the same fixed business input'};
  return {projectId,sessionId,profileId,principal,reader,tx,recovery,source,session,task,revision,entry,queue,attempts,decisions,command,message,getGate:()=>gate,run:()=>applyQueue(tx,reader,principal as any,command,{nowUtc:now,nextId:randomUUID,recovery})};
}

test('retry binds one successor to the known failed input without changing Task or original message',async()=>{
  const f=await fixture();const originalTask=structuredClone(f.task),originalMessage=structuredClone(f.message);
  const result=await f.run();assert.equal(result.runId,f.command.runId);
  assert.equal(f.attempts.length,2);assert.equal(f.getGate().phase,'retrying');assert.equal(f.getGate().retryRunId,f.command.runId);
  assert.equal(f.decisions[0].sourceInputHash,f.source.inputHash);assert.equal(f.decisions[0].resumeMessageId,f.message.id);
  assert.deepEqual(f.task,originalTask);assert.deepEqual(f.message,originalMessage);
  await assert.rejects(f.run(),(e:any)=>e.code==='RETRY_SOURCE_MISMATCH');assert.equal(f.decisions.length,1);assert.equal(f.attempts.length,2);
});
test('unknown and completed results never enter the known-failed retry branch',async()=>{
  for(const state of ['unknown','completed']){const f=await fixture();f.source.state=state;
    await assert.rejects(f.run(),(e:any)=>e.code==='RETRY_SOURCE_MISMATCH');assert.equal(f.attempts.length,1);assert.equal(f.decisions.length,0);}
});
test('an explicitly reviewed interrupted terminal outcome can retry without relabelling its history',async()=>{
  const f=await fixture();f.source.state='interrupted';await f.run();assert.equal(f.source.state,'interrupted');assert.equal(f.attempts.length,2);
});
test('fixed input drift, a replacement message or exhausted cumulative budget rejects without a successor',async()=>{
  const changed=await fixture();changed.revision.content='Changed actual business scope';
  await assert.rejects(changed.run(),(e:any)=>e.code==='RETRY_INPUT_CHANGED');
  const replaced=await fixture();replaced.command.resumeMessageId=randomUUID();
  await assert.rejects(replaced.run(),(e:any)=>e.code==='RECOVERY_MESSAGE_CHANGED');
  const exhausted=await fixture();exhausted.queue.maxRuns=1;
  await assert.rejects(exhausted.run(),(e:any)=>e.code==='BUDGET_EXHAUSTED');
  const differentProfile=await fixture();differentProfile.command.expectedExecutionProfileRevisionId=randomUUID();
  await assert.rejects(differentProfile.run(),(e:any)=>e.code==='EXECUTION_PROFILE_CONFLICT');
  for(const f of [changed,replaced,exhausted,differentProfile]){assert.equal(f.attempts.length,1);assert.equal(f.decisions.length,0);}
});
test('budget extension belongs to the registered controller and does not resume the Session',async()=>{
  const f=await fixture();let extensions=0;
  f.tx.extendResidentQueueBudget=async()=>{extensions++;return 2;};
  const c:any={type:'queue.extendBudget',projectId:f.projectId,operationId:randomUUID(),queueId:f.queue.id,expectedVersion:1,expectedMaxRuns:2,maxRuns:3,evidenceRef:'Explicit cost decision',reason:'One reviewed failure retry'};
  const result=await applyQueue(f.tx,f.reader,f.principal as any,c,{nowUtc:now,nextId:randomUUID,recovery:f.recovery});
  assert.equal(result.version,2);assert.equal(extensions,1);assert.equal(f.getGate().phase,'blocked');assert.equal(f.attempts.length,1);
  await assert.rejects(applyQueue(f.tx,f.reader,{...f.principal,actorId:'other'} as any,c,{nowUtc:now,nextId:randomUUID}),/registered controller/);
  await assert.rejects(applyQueue(f.tx,f.reader,f.principal as any,{...c,maxRuns:2},{nowUtc:now,nextId:randomUUID}),/increase/);
});
test('profile revision upgrades the same model with exact authority and cannot bypass unknown native work',async()=>{
  const f=await fixture();const c:any={type:'runtime.session.executionProfile.revise',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:3,expectedExecutionProfileRevisionId:f.profileId,model:'approved-model',sandbox:'danger-full-access',approvalPolicy:'never',evidenceRef:'Provider and exact grant reviewed',reason:'Controlled change'};
  const tx:any={...f.reader,recovery:f.recovery};
  await assert.rejects(applySessionRecovery(tx,f.principal as any,{...c,reasoningEffort:'max'},now,randomUUID,
    {canRevise:async()=>true}),/already confirmed full-access/);
  await assert.rejects(applySessionRecovery(tx,f.principal as any,c,now,randomUUID),/exact static/);
  let adopted:any;f.recovery.adoptExecutionProfile=async(r:any,v:number)=>{adopted=r;assert.equal(v,3);};
  await applySessionRecovery(tx,f.principal as any,c,now,randomUUID,{canRevise:async(_p:any,_s:any,target:any)=>{
    assert.deepEqual(target,{model:'approved-model',sandbox:'danger-full-access',approvalPolicy:'never'});return true;}});
  assert.equal(adopted.previousRevisionId,f.profileId);assert.equal(adopted.model,'approved-model');
  assert.equal(adopted.sandbox,'danger-full-access');assert.equal(adopted.approvalPolicy,'never');
  assert.equal(f.getGate().phase,'blocked');
  f.recovery.isDynamicSession=async()=>true;
  await assert.rejects(applySessionRecovery(tx,f.principal as any,c,now,randomUUID,{canRevise:async()=>true}),/delegated Session/);
  f.recovery.isDynamicSession=async()=>false;
  f.session.sandbox='danger-full-access';f.session.approvalPolicy='never';
  f.session.executionProfile.revision.sandbox='danger-full-access';
  f.session.executionProfile.revision.approvalPolicy='never';
  f.source.state='running';f.source.nativeTurnId='original-running-turn';
  await applySessionRecovery(tx,f.principal as any,{...c,reasoningEffort:'max'},now,randomUUID,
    {canRevise:async()=>true});
  assert.equal(adopted.reasoningEffort,'max','running original Turn keeps its own fixed launch profile');
  f.source.state='unknown';await assert.rejects(applySessionRecovery(tx,f.principal as any,c,now,randomUUID,{canRevise:async()=>true}),/active or unknown/);
});
test('an effort goes back to the engine\'s own default only when that is asked for, and only on Claude',async()=>{
  const f=await fixture(),session:any=f.session,tx:any={...f.reader,recovery:f.recovery};
  const c:any={type:'runtime.session.executionProfile.revise',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:3,expectedExecutionProfileRevisionId:f.profileId,model:'another-model',sandbox:'danger-full-access',approvalPolicy:'never',evidenceRef:'Reviewed',reason:'Another model'};
  Object.assign(session,{sandbox:'danger-full-access',approvalPolicy:'never'});Object.assign(session.executionProfile.revision,{sandbox:'danger-full-access',approvalPolicy:'never',reasoningEffort:'high'});f.source.state='completed';
  const adopted:any[]=[];f.recovery.adoptExecutionProfile=async(r:any)=>{adopted.push(r);};
  const revise=(reasoningEffort?:string|null)=>applySessionRecovery(tx,f.principal as any,reasoningEffort===undefined?c:{...c,reasoningEffort},now,randomUUID,{canRevise:async()=>true});
  for(const runtimeProvider of ['codex','claude']){session.runtimeProvider=runtimeProvider;await assert.rejects(revise(),/cannot be cleared/);}
  session.runtimeProvider='codex';await assert.rejects(revise(null),/cannot be cleared/);
  session.runtimeProvider='claude';await revise(null);assert.equal(adopted.length,1);assert.equal(adopted[0].model,'another-model');assert.equal(adopted[0].reasoningEffort??null,null);
});
test('another model goes with the next Turn only where the policy in force is the one asked for: the Session itself names the newest already',async()=>{
  for(const [sandbox,approvalPolicy,nextTurn] of [['danger-full-access','never',true],['workspace-write','never',false],['danger-full-access','on-request',false]] as const){
    const f=await fixture(),session:any=f.session,profile=session.executionProfile,full={sandbox:'danger-full-access',approvalPolicy:'never'};f.source.state='completed';
    Object.assign(session,full);Object.assign(profile.revision,full);const inForce={...profile.revision,revisionId:randomUUID(),sandbox,approvalPolicy};
    Object.assign(profile,{activeRevisionId:inForce.revisionId,activationState:'rejected'});
    f.recovery.getExecutionProfileRevision=async(_s:string,id:string)=>id===inForce.revisionId?inForce:null;
    let how:any='not saved';f.recovery.adoptExecutionProfile=async(_r:any,_v:number,options:any)=>{how=options;};
    const c:any={type:'runtime.session.executionProfile.revise',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:3,expectedExecutionProfileRevisionId:f.profileId,model:'another-model',...full,evidenceRef:'Reviewed',reason:'Another model'};
    await applySessionRecovery({...f.reader,recovery:f.recovery} as any,f.principal as any,c,now,randomUUID,{canRevise:async()=>true,effortAppliesNextTurn:()=>true});
    assert.deepEqual(how,nextTurn?{appliesNextTurn:true}:undefined,`${sandbox} ${approvalPolicy}`);
  }
});
test('an effort needs full access that is in force: with one that waits to be told, or was refused, nothing is saved',async()=>{
  for(const activationState of ['pending','rejected'])for(const model of ['approved-model','another-model'])for(const nextTurn of [true,false]){
    const f=await fixture(),session:any=f.session,profile=session.executionProfile,full={sandbox:'danger-full-access',approvalPolicy:'never'};f.source.state='completed';
    Object.assign(session,full);const inForce={...profile.revision,revisionId:randomUUID()};Object.assign(profile.revision,full);Object.assign(profile,{activeRevisionId:inForce.revisionId,activationState});
    f.recovery.getExecutionProfileRevision=async(_s:string,id:string)=>id===inForce.revisionId?inForce:null;
    let saved=0;f.recovery.adoptExecutionProfile=async()=>{saved++;};
    const c:any={type:'runtime.session.executionProfile.revise',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:3,expectedExecutionProfileRevisionId:f.profileId,model,...full,evidenceRef:'Exact grant',reason:'Think harder'};
    const revise=(more:any)=>applySessionRecovery({...f.reader,recovery:f.recovery} as any,f.principal as any,{...c,...more},now,randomUUID,{canRevise:async()=>true,effortAppliesNextTurn:()=>nextTurn});
    await assert.rejects(revise({reasoningEffort:'max'}),{code:'EXECUTION_PROFILE_INVALID'},`${activationState} ${model}`);assert.equal(saved,0);
    // Without an effort it still has a way: the engine is told the policy and the model together.
    if(model==='another-model'){await revise({});assert.equal(saved,1);}
  }
});
test('resume cannot clear a failed active claim or substitute a newly posted message',async()=>{
  const f=await fixture();const c:any={type:'runtime.session.recovery.resume',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:1,expectedCauseId:f.source.id,resumeMessageId:f.message.id,evidenceRef:'Read original outcome',reason:'Reviewed resumption'};
  await assert.rejects(applySessionRecovery({...f.reader,queue:f.tx,recovery:f.recovery},f.principal as any,c,now,randomUUID),/explicit retryFailed/);
  f.source.state='completed';await applySessionRecovery({...f.reader,queue:f.tx,recovery:f.recovery},f.principal as any,c,now,randomUUID);
  assert.equal(f.getGate().phase,'message_pending');assert.equal(f.decisions.length,1);
});
test('profile readback resumes only its exact unstarted frozen Run after an explicit decision',async()=>{
  const f=await fixture();const gate:any=f.getGate();gate.causeKind='execution_profile';gate.causeId=f.profileId;gate.retryRunId=f.source.id;
  const run:any=f.source;run.state='requested';run.nativeTurnId=null;run.executionProfile={revisionId:f.profileId};
  f.reader.sessionMessages.assertSessionVacant=async()=>{throw Error('Legacy vacancy also counts the already reserved Run');};
  const c:any={type:'runtime.session.recovery.resume',projectId:f.projectId,operationId:randomUUID(),sessionId:f.sessionId,expectedVersion:1,expectedCauseId:f.profileId,resumeMessageId:f.message.id,evidenceRef:'Exact native configuration readback',reason:'Continue original reserved attempt without a new activation'};
  f.session.executionProfile.activationState='unknown';
  await assert.rejects(applySessionRecovery({...f.reader,queue:f.tx},f.principal as any,c,now,randomUUID),/confirm the registered execution profile/);
  f.session.executionProfile.activationState='active';
  await applySessionRecovery({...f.reader,queue:f.tx},f.principal as any,c,now,randomUUID);
  assert.equal(f.getGate().phase,'retrying');assert.equal(f.decisions[0].retryRunId,f.source.id);assert.equal(f.attempts.length,1);
});
test('bounded recovery observation marks the 21st decision as partial and never returns an unbounded audit',async()=>{
  const f=await fixture();let observedLimit=0;
  f.recovery.listRecoveryDecisions=async(_id:string,limit:number)=>{observedLimit=limit;return Array.from({length:21},()=>({id:randomUUID()}));};
  const service=new WorkflowService({uow:{read:async(_p:string,fn:any)=>fn({...f.reader,getProject:async()=>({id:f.projectId}),queue:{listResidentQueues:async()=>[]}})} as any,
    clock:{now:()=>now},ids:{next:randomUUID},hasher:{hash}});
  const view=await service.getSessionRecovery(f.principal as any,f.projectId,f.sessionId);
  assert.equal(observedLimit,21);assert.equal(view.decisions.length,20);assert.equal(view.partial,true);
});

test("a provider hold refusal is thrown and never journalled, so the same operation ID is evaluated afresh after the release", async () => {
  const projectId = "00000000-0000-4000-8000-0000000000a1", operationId = "00000000-0000-4000-8000-0000000000a2";
  const reviewer = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const journal = new Map<string, unknown>();
  const { DomainError } = await import("../src/index.ts");
  let refusal = new DomainError("PROVIDER_HELD", "provider paused");
  const tx = new Proxy({
    getProject: async () => ({ id: projectId, title: "t" }),
    getOperation: async (id: string) => journal.get(id) ?? null,
    insertOperation: async (operation: { id: string }) => { journal.set(operation.id, operation); },
    savepoint: async <T>(work: () => Promise<T>) => work(),
    appendOutbox: async () => {}, insertOutbox: async () => {},
    recovery: { listActiveProviderHolds: async () => { throw refusal; } },
  } as never, { get: (target: Record<string, unknown>, key: string) => key in target ? target[key] : async () => { throw new Error(`unexpected ${key}`); } });
  const uow = { transaction: async (_project: string, work: (tx: never) => Promise<unknown>) => work(tx), read: async () => { throw new Error("unused"); } };
  const { WorkflowService } = await import("../src/index.ts");
  const service = new WorkflowService({ uow: uow as never, clock: { now: () => new Date().toISOString() }, ids: { next: () => crypto.randomUUID() },
    hasher: { hash: (value: string) => value.length.toString(16).padStart(64, "0") } });
  const command = { type: "runtime.providerHold.release", projectId, operationId, provider: "codex", holdId: "00000000-0000-4000-8000-0000000000b1", expectedVersion: 1, evidenceRef: "ops://x", reason: "balance restored" } as never;
  await assert.rejects(service.execute(reviewer, command), { code: "PROVIDER_HELD" });
  assert.equal(journal.size, 0, "the refusal is not a saved decision about this operation");
  // Any other domain refusal is still journalled and replayed, as before.
  refusal = new DomainError("PROVIDER_NOT_HELD", "no hold");
  const first = await service.execute(reviewer, command);
  assert.equal(first.status, "rejected"); assert.equal(journal.size, 1);
  assert.deepEqual(await service.execute(reviewer, command), first);
});

test("a release names its hold, and one Session's failure (domain or not) never rolls back the others; gates closed while reading are picked up", async () => {
  const projectId = "00000000-0000-4000-8000-0000000000c1";
  const reviewer = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
  const { WorkflowService, DomainError } = await import("../src/index.ts");
  const hold = { id: "00000000-0000-4000-8000-0000000000c2", version: 4, provider: "codex" as const };
  const sessions = ["s1", "s2", "s3"];
  let reads = 0; let released: { holdId: string; summary: { resumed: string[]; skipped: { sessionId: string; code: string }[] } } | null = null;
  const journal = new Map<string, unknown>();
  const tx = new Proxy({
    getProject: async () => ({ id: projectId, title: "t" }), getOperation: async (id: string) => journal.get(id) ?? null,
    insertOperation: async (operation: { id: string }) => { journal.set(operation.id, operation); }, appendOutbox: async () => {},
    savepoint: async <T>(work: () => Promise<T>) => work(),
    recovery: {
      // Another account of the same engine is paused too, and longer: the release is of the one it names.
      listActiveProviderHolds: async () => [{ ...hold, id: "00000000-0000-4000-8000-0000000000c9" }, hold],
      // s1 and s2 are blocked when first read; s3's gate closes while the release is being prepared.
      providerHoldImpact: async (holdId: string) => { assert.equal(holdId, hold.id); reads++; return (reads === 1 ? sessions.slice(0, 2) : sessions).map(sessionId => ({ sessionId, gatePhase: "blocked", blockedByQuotaFailure: true, queuedMessages: 0 })); },
      getRecoveryGate: async (sessionId: string) => ({ sessionId, phase: "blocked", version: 1, causeId: `cause-${sessionId}`, resumeMessageId: null }),
      releaseProviderHold: async (holdId: string, _version: number, _actor: string, _reason: string, summary: never) => { released = { holdId, summary }; },
    },
  } as never, { get: (target: Record<string, unknown>, key: string) => key in target ? target[key] : async () => { throw new Error(`database refused ${key}`); } });
  const uow = { transaction: async (_p: string, work: (tx: never) => Promise<unknown>) => work(tx), read: async () => { throw new Error("unused"); } };
  const service = new WorkflowService({ uow: uow as never, clock: { now: () => new Date().toISOString() }, ids: { next: () => crypto.randomUUID() },
    hasher: { hash: (value: string) => value.length.toString(16).padStart(64, "0") } });
  const command = (holdId: string) => ({ type: "runtime.providerHold.release", projectId, operationId: crypto.randomUUID(), provider: "codex", holdId,
    expectedVersion: 4, evidenceRef: "ops://x", reason: "balance restored" }) as never;
  // 1. Another hold's ID is refused and nothing is released.
  const wrong = await service.execute(reviewer, command("00000000-0000-4000-8000-0000000000c3"));
  assert.equal(wrong.status, "rejected"); assert.equal((wrong as { code: string }).code, "PROVIDER_HOLD_CHANGED"); assert.equal(released, null);
  // 2. Every resume here fails (a plain database error each); the hold is still released and each Session is reported, including s3, found on the second read.
  const done = await service.execute(reviewer, command(hold.id));
  assert.equal(done.status, "applied", JSON.stringify(done));
  assert.equal(released!.holdId, hold.id);
  assert.deepEqual(released!.summary.skipped.map(entry => entry.sessionId).sort(), ["s1", "s2", "s3"]);
  assert.ok(released!.summary.skipped.every(entry => typeof entry.code === "string" && entry.code.length > 0));
  assert.ok(reads >= 2, "the impact was read again for gates closed in between");
  void DomainError;
});
