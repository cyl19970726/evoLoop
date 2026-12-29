// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { before,after,test } from 'node:test';
import pg from 'pg';
import { runner } from 'node-pg-migrate';
import { migrate,PostgresUnitOfWork } from '../src/index.ts';
import { WorkflowService } from '@evoloop/core';
import { SessionMessageService,applySessionMessage } from '@evoloop/core/session-messages';
import { SessionSteerLock } from '../../../apps/coordinator/src/runtime/session-steer-lock.ts';
import { SessionMessagePump } from '../../../apps/coordinator/src/session-messages/pump.ts';
import { acquireCoordinatorLease,leaseFencedUnitOfWork } from '../../../apps/coordinator/src/lease.ts';
import { RuntimeLocalBusyError,RuntimeServerError,CodexAppServerAdapter,turnFailure } from '@evoloop/adapter-codex-app-server';
import { NativeObservationService } from '@evoloop/core/native-observation';
import { NativeObservationBridge } from '../../../apps/coordinator/src/runtime/native-observation.ts';
import { bindingOf } from '../../../apps/coordinator/src/runtime/runner.ts';
import { PgSessionMessages } from '../src/session-messages.ts';
import { commandSchema } from '@evoloop/contracts';
import type { SessionMessageManualStopEvidence,SessionMessageRecord } from '@evoloop/contracts/session-messages';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(url).pathname.slice(1)))
  throw new Error('dedicated evoloop_*_test database required');
const schema=`el_msg_${randomUUID().replaceAll('-','').slice(0,16)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const uow=new PostgresUnitOfWork(pool);
const projectId=randomUUID(),sessionId=randomUUID(),roleId=randomUUID(),now='2026-10-26T00:00:00.000Z';
const grant={projectId,sessionId,senderActorId:'sender',receiverRoleId:roleId,receiverActorId:'receiver',cwd:'/tmp/evoloop-message-test',maxTurns:3,enabled:true};
const service=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
  grantFor:async()=>grant});
const qualified='a'.repeat(64);
function item(id=randomUUID()):SessionMessageRecord{return{projectId,id,operationId:randomUUID(),target:{kind:'owned',sessionId},
  senderActorId:'sender',content:'What changed?',context:null,replyToMessageId:null,state:'queued',version:1,
  blockedReason:null,readReceipt:null,createdAt:now,updatedAt:now};}
async function seedManualStopPreflight(messageId:string,processingId:string,targetSessionId:string,turn:string){
  const preflightId=randomUUID(),evidenceJson=JSON.stringify({messageId,processingId,turn});
  await pool.query(`INSERT INTO session_message_manual_stop_preflight(project_id,message_id,preflight_id,processing_id,
    session_id,native_turn_id,native_thread_id,message_version,processing_version,host,captured_by_actor_id,listen_port,
    old_coordinator_pid,old_coordinator_start_identity,old_native_pid,old_native_start_identity,
    pre_stop_evidence_json,pre_stop_evidence_hash,capture_file_ref,capture_file_hash)
    VALUES($1,$2,$3,$4,$5,$6,$7,2,2,'test-host','root-actor',4318,123,'old coordinator',456,'old native',$8,$9,$10,$11)`,
    [projectId,messageId,preflightId,processingId,targetSessionId,turn,'thread-'+targetSessionId,
      evidenceJson,createHash('sha256').update(evidenceJson).digest('hex'),
      '/private/test-preflight.json','a'.repeat(64)]);
  return preflightId;
}
async function seedFullSession(id:string,threadId=`thread-${id}`):Promise<void>{
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'receiver',$8,$8)`,
    [projectId,id,roleId,grant.cwd,threadId,'native-'+id,randomUUID(),now]);
}
async function reviewBlockedMessage(messageId:string,targetSessionId=sessionId):Promise<void>{
  await uow.transaction(projectId,async tx=>{
    const gate=await tx.recovery!.lockRecoveryGate(targetSessionId);
    assert.equal(gate.phase,'blocked');assert.equal(gate.causeKind,'message');assert.equal(gate.causeId,messageId);
    const operationId=randomUUID(),at=new Date().toISOString();
    await tx.recovery!.saveRecoveryDecision({projectId,id:operationId,sessionId:targetSessionId,kind:'resume',
      expectedGateVersion:gate.version,causeId:messageId,sourceRunId:null,sourceInputHash:null,retryRunId:null,
      resumeMessageId:gate.resumeMessageId,actorId:'lead',reason:'Explicitly reviewed known original message outcome',
      evidenceRef:'review://original-message',createdAt:at},
      {...gate,version:gate.version+1,phase:gate.resumeMessageId?'message_pending':'open',
        reason:'Explicitly reviewed known original message outcome',decisionOperationId:operationId,updatedAt:at},gate.version);
  });
}
before(async()=>{
  await migrate(url!,schema);
  await pool.query('INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)',[projectId,'Message test',now]);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'receiver',$8,$8)`,
    [projectId,sessionId,roleId,grant.cwd,'thread-'+sessionId,'native-'+sessionId,randomUUID(),now]);
});

test('a Turn just sent that cannot be read yet is read again; two minutes after it was sent the gate closes, also across restarts',async()=>{
  for(const seen of [true,false]){
    const target=randomUUID();
    await seedFullSession(target);
    const msg={...item(),target:{kind:'owned' as const,sessionId:target}};
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(msg));
    let time=Date.now(),sends=0,busy=true;
    const turn=(status:'inProgress'|'completed')=>({id:'turn-'+target,status,completedAtUtc:status==='completed'?new Date(time).toISOString():null});
    let history:ReturnType<typeof turn>[]=[];
    const scoped=new SessionMessageService({uow,clock:{now:()=>new Date(time).toISOString()},ids:{next:randomUUID},grantFor:async()=>({...grant,sessionId:target})});
    const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
      inspect:async()=>({thread:{status:{type:'idle'}}}),
      startConversationTurn:async()=>{if(busy)throw new RuntimeLocalBusyError('turn/start','another send');sends++;return turn('inProgress');},
      listTurns:async()=>({data:history,nextCursor:null}),
      listItems:async()=>({data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done'}],nextCursor:null})};
    // Every look is by a pump that knows nothing of the one before: the service may have come up again in between.
    const tick=async()=>{
      await new SessionMessagePump({service:scoped,runtime:()=>runtime,projects:async()=>[projectId],canStart:async m=>m.id===msg.id,
        canWrite:()=>true,now:()=>time,pollIntervalMs:1000,onError:(e,m)=>{if(!m||m.id===msg.id)throw e;}}).tick();
      const {message,processing}=await scoped.detail(projectId,msg.id);
      return [message.state,processing!.state,(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(target)))?.phase??'open'];
    };
    assert.deepEqual(await tick(),['processing','dispatching','open']);
    // Reserved now, sent only when the other send was over: the two minutes are counted from then.
    time+=180_000;busy=false;
    assert.deepEqual(await tick(),['processing','running','open']);
    const sent=time;
    for(const after of [0,1000,119_999]){time=sent+after;assert.deepEqual(await tick(),['processing','running','open'],`${after} ms after it was sent`);}
    if(seen){history=[turn('completed')];assert.deepEqual(await tick(),['replied','completed','open']);}
    else{
      time=sent+120_000;assert.deepEqual(await tick(),['unknown','unknown','blocked']);
      assert.equal((await scoped.processing(projectId,msg.id))!.failure,'Bound native Turn is not currently readable');
      time++;assert.deepEqual(await tick(),['unknown','unknown','blocked']);
      history=[turn('completed')];assert.deepEqual(await tick(),['replied','completed','blocked'],'read later: the answer is kept, and this look does not open the gate');
    }
    assert.equal(sends,1,'it is never sent again');
  }
});

test('first dispatch refusal persists its backoff across pump restarts, then fails and closes the gate',async()=>{
  const target=randomUUID(),thread=randomUUID();
  await seedFullSession(target,thread);
  const msg={...item(),target:{kind:'owned' as const,sessionId:target}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(msg));
  let time=Date.now(),attempts=0,granted=true;
  const scoped=new SessionMessageService({uow,clock:{now:()=>new Date(time).toISOString()},ids:{next:randomUUID},
    grantFor:async()=>granted?{...grant,sessionId:target}:null});
  const runtime={isReady:()=>true,nativeInputConnectionId:()=>thread,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
    startConversationTurn:async()=>{attempts++;throw new RuntimeServerError('thread/resume',attempts,-32600,'no rollout found for thread id '+thread);},
    listTurns:async()=>assert.fail('A known refusal must use the reserved retry'),listItems:async()=>assert.fail()};
  const tick=()=>new SessionMessagePump({service:scoped,runtime:()=>runtime,projects:async()=>[projectId],canStart:async m=>m.id===msg.id,
    canWrite:()=>true,resumeRefusal:{delaysMs:[5000,30000,120000]},now:()=>time,pollIntervalMs:1000,
    onError:(e,m)=>{if(!m||m.id===msg.id)throw e;}}).tick();
  for(const [i,ms] of [5000,30000,120000].entries()){
    await tick();assert.equal(attempts,i+1);
    assert.match((await scoped.get(projectId,msg.id)).blockedReason??'',/^RESUME_REJECTED_RETRY:/);
    time+=ms-1;await tick();assert.equal(attempts,i+1);time++;
    if(i===0){
      granted=false;
      await assert.rejects(tick(),/grant is unavailable/);
      assert.equal(attempts,1);
      granted=true;
    }
  }
  await tick();assert.equal(attempts,4);
  assert.equal((await scoped.get(projectId,msg.id)).state,'failed');
  assert.equal((await scoped.processing(projectId,msg.id))?.nativeTurnId,null);
  const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(target));
  assert.equal(gate?.phase,'blocked');assert.equal(gate.causeId,msg.id);
  await tick();assert.equal(attempts,4);
  const receipts=await pool.query('SELECT * FROM session_message_resume_receipt WHERE project_id=$1 AND message_id=$2 ORDER BY message_version',[projectId,msg.id]);
  assert.equal(receipts.rows.filter(r=>r.reason?.startsWith('RESUME_REJECTED_RETRY:')).length,3);
  assert.equal(new Set(receipts.rows.map(r=>r.operation_id)).size,1);
  assert.equal(receipts.rows.at(-1)?.state,'failed');
  assert.match(receipts.rows.at(-1)?.failure,/after 4 attempts/);
});

for(const history of ['absent','empty'] as const){
  test(`a concurrent ${history} history read cannot consume a pending resume refusal`,async()=>{
    const target=randomUUID(),thread=randomUUID();
    await seedFullSession(target,thread);
    const msg={...item(),target:{kind:'owned' as const,sessionId:target}};
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(msg));
    const lock=new SessionSteerLock();
    let time=Date.now(),reads=0;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    const writes:Array<{operation:string;input:string}>=[];
    const heldAttempt=history==='absent'?1:2;
    const runtime={
      isReady:()=>true,nativeInputConnectionId:()=>thread,registerBinding:async()=>{},
      qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
      startConversationTurn:async(_binding:unknown,input:string,operation:string)=>{
        writes.push({operation,input});
        const attempt=writes.length;
        if(attempt===heldAttempt){entered.resolve();await release.promise;}
        throw new RuntimeServerError('thread/resume',attempt,-32600,'no rollout found for thread id '+thread);
      },
      listTurns:async()=>{
        reads++;
        if(history==='absent')throw new RuntimeServerError('thread/turns/list',85,-32600,'no rollout found for thread id '+thread);
        return {data:[],nextCursor:null};
      },listItems:async()=>assert.fail('No Turn started')
    };
    const tick=()=>{
      const scoped=new SessionMessageService({uow,clock:{now:()=>new Date(time).toISOString()},ids:{next:randomUUID},
        grantFor:async()=>({...grant,sessionId:target})});
      return new SessionMessagePump({service:scoped,runtime:()=>runtime,projects:async()=>[projectId],
        canStart:async m=>m.id===msg.id,lock,canWrite:()=>true,resumeRefusal:{delaysMs:[5000,30000,120000]},
        now:()=>time,pollIntervalMs:2000,onError:(e,m)=>{if(!m||m.id===msg.id)throw e;}}).tick();
    };
    if(heldAttempt===2){await tick();time+=5000;}
    const active=tick();
    await entered.promise;
    try{await tick();assert.ok(reads>0);assert.equal(writes.length,heldAttempt);}
    finally{release.resolve();await active;}
    for(let attempt=heldAttempt;attempt<4;attempt++){
      const current=await service.get(projectId,msg.id);
      assert.match(current.blockedReason!,new RegExp('attempt '+attempt+' of 4'));
      time+=[5000,30000,120000][attempt-1]!-1;
      await tick();assert.equal(writes.length,attempt);
      time++;
      await Promise.all([tick(),tick()]);
      assert.equal(writes.length,attempt+1);
    }
    await tick();
    const {message,processing}=await service.detail(projectId,msg.id);
    const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(target));
    assert.deepEqual([message.state,processing?.state,processing?.nativeTurnId,gate?.phase,gate?.causeId],
      ['failed','failed',null,'blocked',msg.id]);
    const inputHash=createHash('sha256').update(writes[0]!.input).digest('hex');
    const ledger=await pool.query('SELECT attempt,request_id,operation_id,connection_id,input_hash FROM session_message_resume_attempt WHERE project_id=$1 AND processing_id=$2 ORDER BY attempt',[projectId,processing!.id]);
    assert.deepEqual(ledger.rows,[1,2,3,4].map(attempt=>({attempt,request_id:String(attempt),
      operation_id:processing!.operationId,connection_id:thread,input_hash:inputHash})));
    assert.equal(new Set(writes.map(w=>w.operation)).size,1);
    assert.equal(new Set(writes.map(w=>w.input)).size,1);
    assert.equal(writes.length,4);
  });
}

async function acquireHandoffTestLease(){
  // PoolClient.release(true) closes the old socket locally before PostgreSQL
  // necessarily releases its session lock. Wait for that server-side boundary.
  await pool.query('SELECT pg_advisory_xact_lock(731209842)');
  return acquireCoordinatorLease(pool);
}

for(const attempt of [1,2])for(const historyFirst of [true,false]){
  test(`coordinator handoff on refusal ${attempt}, ${historyFirst?'successor reads history first':'receipt commits first'}`,async t=>{
    const target=randomUUID(),thread=randomUUID();
    await seedFullSession(target,thread);
    const msg={...item(),target:{kind:'owned' as const,sessionId:target}};
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(msg));
    let time=Date.now(),calls=0,historyReads=0;
    const nextConnection=randomUUID();
    const admitted=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
    const deps={uow,clock:{now:()=>new Date(time).toISOString()},ids:{next:randomUUID},
      grantFor:async()=>({...grant,sessionId:target})};
    // Pause the old writer after it attributed the RPC and before the receipt is visible.
    class DelayedReceipt extends SessionMessageService{
      override async noteDispatchRetry(...args:Parameters<SessionMessageService['noteDispatchRetry']>){
        if(args[6]?.attempt===attempt){admitted.resolve();await resume.promise;}
        return super.noteDispatchRetry(...args);
      }
    }
    const pump=(service:SessionMessageService,connection:string,canWrite:()=>boolean)=>new SessionMessagePump({
      service,canWrite,lock:new SessionSteerLock(),projects:async()=>[projectId],canStart:async m=>m.id===msg.id,
      runtime:()=>({isReady:()=>true,nativeInputConnectionId:()=>connection,registerBinding:async()=>{},
        qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
        startConversationTurn:async()=>{throw new RuntimeServerError('thread/resume',++calls,-32600,'no rollout found for thread id '+thread);},
        listTurns:async()=>{historyReads++;
          if(attempt===1)throw new RuntimeServerError('thread/turns/list',99,-32600,'no rollout found for thread id '+thread);
          return {data:[],nextCursor:null};},listItems:async()=>assert.fail('No Turn was started')}),
      resumeRefusal:{delaysMs:[5000,30000,120000]},now:()=>time,pollIntervalMs:2000,
      onError:(error,item)=>{if(!item||item.id===msg.id)throw error;}});
    const old=await acquireHandoffTestLease();
    t.after(()=>old.release());
    const original=pump(new DelayedReceipt(deps),thread,old.canWrite);
    if(attempt===2){await original.tick();time+=5000;}
    const settling=original.tick();
    await admitted.promise;
    const before=await service.processing(projectId,msg.id);
    const delay=attempt===1?5000:30000;
    try{
      if(!historyFirst){resume.resolve();await settling;}
      await old.release();
      const successor=await acquireHandoffTestLease();
      t.after(()=>successor.release());
      const current=pump(new SessionMessageService(deps),nextConnection,successor.canWrite);
      await current.tick();
      assert.equal(historyReads,historyFirst?1:0);
      resume.resolve();await settling;
      time+=delay-1;await current.tick();assert.equal(calls,attempt);
      time++;await current.tick();await current.tick();assert.equal(calls,attempt+1);
      const after=await service.detail(projectId,msg.id);
      assert.deepEqual([after.message.state,after.processing?.state,after.processing?.id,after.processing?.operationId],
        ['processing','dispatching',before!.id,before!.operationId]);
      const ledger=await pool.query('SELECT attempt,connection_id,request_id,operation_id,input_hash FROM session_message_resume_attempt WHERE processing_id=$1 ORDER BY attempt',[before!.id]);
      assert.deepEqual(ledger.rows.map(r=>[r.attempt,r.connection_id,Number(r.request_id)]),
        Array.from({length:attempt+1},(_,i)=>[i+1,i===attempt?nextConnection:thread,i+1]));
      assert.equal(new Set(ledger.rows.map(r=>r.input_hash)).size,1);
      assert.ok(ledger.rows.every(r=>r.operation_id===before!.operationId));
      assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(target)))?.phase,'open');
    }finally{resume.resolve();await settling;}
  });
}

test('a previous RPC rejection on the same connection cannot authorize a later attempt',async()=>{
  const target=randomUUID(),thread=randomUUID();
  await seedFullSession(target,thread);
  const msg={...item(),target:{kind:'owned' as const,sessionId:target}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(msg));
  let time=Date.now(),calls=0;
  const scoped=new SessionMessageService({uow,clock:{now:()=>new Date(time).toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:target})});
  const rejection=new RuntimeServerError('thread/resume',14,-32600,'no rollout found for thread id '+thread);
  const runtime={isReady:()=>true,nativeInputConnectionId:()=>thread,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
    startConversationTurn:async()=>{calls++;throw rejection;},listTurns:async()=>({data:[],nextCursor:null}),
    listItems:async()=>assert.fail()};
  const tick=()=>new SessionMessagePump({service:scoped,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async m=>m.id===msg.id,canWrite:()=>true,resumeRefusal:{delaysMs:[5000]},
    now:()=>time,pollIntervalMs:2000,onError:(e,m)=>{if(!m||m.id===msg.id)throw e;}}).tick();
  await tick();
  const first=await scoped.processing(projectId,msg.id);
  time+=5000;
  await tick();await tick();
  time+=600_001;await tick();
  const {message,processing}=await scoped.detail(projectId,msg.id);
  assert.equal(calls,2);
  assert.deepEqual([message.state,processing?.state,processing?.operationId,processing?.nativeTurnId],
    ['unknown','unknown',first?.operationId,null]);
  const rows=await pool.query('SELECT attempt FROM session_message_resume_attempt WHERE project_id=$1 AND processing_id=$2',[projectId,first!.id]);
  assert.deepEqual(rows.rows,[{attempt:1}]);
});

test('a consumed refusal cannot authorize another send after the retry loses its acknowledgement',async()=>{
  const target=randomUUID(),thread=randomUUID();
  await seedFullSession(target,thread);
  const m={...item(),target:{kind:'owned' as const,sessionId:target}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  let now=Date.now(),starts=0;
  let entered!:()=>void,release!:()=>void;
  const entering=new Promise<void>(resolve=>{entered=resolve;});
  const held=new Promise<void>(resolve=>{release=resolve;});
  const scoped=new SessionMessageService({uow,clock:{now:()=>new Date(now).toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:target})});
  const runtime={isReady:()=>true,nativeInputConnectionId:()=>thread,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:qualified}),
    startConversationTurn:async()=>{
      starts++;
      if(starts===1)throw new RuntimeServerError('thread/resume',1,-32600,'no rollout found for thread id '+thread);
      entered();await held;throw new Error('acknowledgement lost');
    },
    listTurns:async()=>{throw new RuntimeServerError('thread/turns/list',2,-32600,'no rollout found for thread id '+thread);},
    listItems:async()=>assert.fail()};
  const tick=()=>new SessionMessagePump({service:scoped,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async item=>item.id===m.id,canWrite:()=>true,resumeRefusal:{delaysMs:[5000]},now:()=>now,
    pollIntervalMs:1000,onError:(e,item)=>{if(!item||item.id===m.id)throw e;}}).tick();
  await tick();const old=await scoped.get(projectId,m.id);
  now+=5000;
  const active=tick();
  try{
    await entering;
    const p=(await scoped.processing(projectId,m.id))!;
    assert.equal(await scoped.noteDispatchRetry(projectId,m.id,p.operationId,old.blockedReason!,null),false);
    await tick();
    assert.equal(starts,2);
  }finally{release();await active;}
  await tick();
  assert.equal(starts,2);
  assert.equal((await scoped.get(projectId,m.id)).state,'unknown');
});

test('migrated message proof survives readback and grants one reviewed original processing continuation',async()=>{
  const targetSessionId=randomUUID(),threadId=randomUUID();
  await seedFullSession(targetSessionId,threadId);
  const original={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(original));
  const startedAt='2026-12-13T03:52:02.229Z';
  let observedAt=startedAt;
  const local=new SessionMessageService({uow,clock:{now:()=>observedAt},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId})});
  const processingId=randomUUID(),operationId=randomUUID();
  await local.beginDispatch(projectId,original.id,processingId,operationId,qualified);
  await local.markUnknown(projectId,original.id,'Exact native writer refusal',{
    threadId,operationId,requestId:17,code:-32600,inputHash:'a'.repeat(64),
  });
  const before=await local.detail(projectId,original.id);
  assert.equal(before.processing?.preTurnProof?.status,'observed');
  observedAt='2026-12-13T04:03:02.229Z';
  const staleProof={nativeTurnId:null,newestTurnId:'previous',newestCompletedAtUtc:'2026-12-13T03:51:59.000Z',processingStartedAt:startedAt};
  const requireUnchangedAfterSettlement=async()=>{
    const current=await local.detail(projectId,original.id);
    const currentGate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
    await assert.rejects(local.failNeverStarted(projectId,original.id,staleProof),/does not match/);
    assert.deepEqual(await local.detail(projectId,original.id),current);
    assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),currentGate);
  };
  await requireUnchangedAfterSettlement();
  await assert.rejects(pool.query(`UPDATE session_message_processing SET
    pre_turn_proof=jsonb_set(pre_turn_proof,'{status}','"approved"'),version=version+1
    WHERE project_id=$1 AND message_id=$2`,[projectId,original.id]),/blocked gate|durable review/);
  const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
  assert.equal(gate?.phase,'blocked');
  const reviewer={actorId:'reviewer',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  await local.approvePreTurnContinuation(projectId,original.id,reviewer,{
    operationId:randomUUID(),sessionId:targetSessionId,originalOperationId:operationId,
    expectedVersion:before.processing!.version,expectedMessageVersion:before.message.version,
    expectedGateVersion:gate!.version,evidenceRef:'fixture://writer-released',reason:'Same native Thread released',
  });
  const approved=await local.detail(projectId,original.id);
  assert.equal(approved.processing?.id,processingId);
  assert.equal(approved.processing?.preTurnProof?.decisionReason,'Same native Thread released');
  await requireUnchangedAfterSettlement();
  const reviewEvents=await pool.query(`SELECT actor_id FROM runtime_record_event WHERE project_id=$1
    AND session_id=$2 AND kind='message.preTurnReviewed'`,[projectId,targetSessionId]);
  assert.deepEqual(reviewEvents.rows.map(row=>row.actor_id),['reviewer']);
  const [a,b]=await Promise.all([
    local.claimPreTurnContinuation(projectId,original.id),
    local.claimPreTurnContinuation(projectId,original.id),
  ]);
  assert.equal([a,b].filter(Boolean).length,1);
  await requireUnchangedAfterSettlement();
  await local.markUnknown(projectId,original.id,'Same Thread still had an external writer',{
    threadId,operationId,requestId:18,code:-32600,inputHash:'a'.repeat(64),
  });
  const secondRefusal=await local.detail(projectId,original.id);
  assert.equal(secondRefusal.processing?.preTurnProof?.status,'observed');
  assert.equal(secondRefusal.processing?.preTurnProof?.requestId,18);
  await assert.rejects(pool.query(`UPDATE session_message_processing SET
    pre_turn_proof=$3::jsonb,version=version+1 WHERE project_id=$1 AND message_id=$2`,
    [projectId,original.id,JSON.stringify({...secondRefusal.processing!.preTurnProof,
      status:'approved',decisionOperationId:approved.processing!.preTurnProof!.decisionOperationId,
      reviewerActorId:'reviewer',evidenceRef:'fixture://writer-released',
      decisionReason:'Same native Thread released',gateVersionAtApproval:gate!.version})]),
    /durable review/,'an earlier review cannot approve a later native refusal');
  await local.approvePreTurnContinuation(projectId,original.id,reviewer,{
    operationId:randomUUID(),sessionId:targetSessionId,originalOperationId:operationId,
    expectedVersion:secondRefusal.processing!.version,expectedMessageVersion:secondRefusal.message.version,
    expectedGateVersion:gate!.version,evidenceRef:'fixture://writer-finally-released',reason:'Second reviewed handoff',
  });
  assert.equal((await local.claimPreTurnContinuation(projectId,original.id))?.preTurnProof?.status,'attempting');
  await local.bindTurn(projectId,original.id,{id:'original-message-turn',status:'inProgress'});
  const resumed=await local.detail(projectId,original.id);
  assert.equal(resumed.processing?.id,processingId);
  assert.equal(resumed.processing?.operationId,operationId);
  assert.equal(resumed.processing?.preTurnProof?.status,'consumed');
  const allReviews=await pool.query(`SELECT detail::jsonb->>'evidenceRef' AS ref FROM runtime_record_event
    WHERE project_id=$1 AND session_id=$2 AND kind='message.preTurnReviewed' ORDER BY sequence`,[projectId,targetSessionId]);
  assert.deepEqual(allReviews.rows.map(row=>row.ref),['fixture://writer-released','fixture://writer-finally-released']);
  assert.equal(await local.claimPreTurnContinuation(projectId,original.id),null);
});
after(async()=>{await pool.end();const c=new pg.Client({connectionString:url});await c.connect();
  try{await c.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await c.end();}});

test('queued owned message blocks close until cancellation; a rejected close replays and a closed Session rejects new posts',async()=>{
  const targetSessionId=randomUUID(),otherSessionId=randomUUID(),messageId=randomUUID();
  await seedFullSession(targetSessionId);await seedFullSession(otherSessionId);
  const workflow=new WorkflowService({uow,clock:{now:()=>now},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const sender={actorId:'sender',projectIds:[projectId],permissions:['task','document','session'] as ('task'|'document'|'session'|'management')[]};
  const reviewer={actorId:'receiver',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  const post={type:'session.message.post' as const,projectId,operationId:randomUUID(),messageId,
    target:{kind:'owned' as const,sessionId:targetSessionId},content:'Keep this pending'};
  assert.equal((await workflow.execute(sender,post)).status,'applied');
  await uow.transaction(projectId,tx=>tx.sessionMessages!.assertSessionVacant(targetSessionId));
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.assertSessionVacant(targetSessionId,true)),
    error=>(error as {code?:string}).code==='SESSION_BUSY');
  const unrelated=await workflow.execute(reviewer,{type:'runtime.session.close',projectId,operationId:randomUUID(),
    sessionId:otherSessionId,expectedVersion:1,reason:'No messages for this Session'});
  assert.equal(unrelated.status,'applied');
  const close={type:'runtime.session.close' as const,projectId,operationId:randomUUID(),
    sessionId:targetSessionId,expectedVersion:1,reason:'Work complete'};
  const blocked=await workflow.execute(reviewer,close);
  assert.equal(blocked.status,'rejected');
  if(blocked.status==='rejected')assert.equal(blocked.code,'SESSION_BUSY');
  assert.equal((await workflow.getRuntimeSession(reviewer,projectId,targetSessionId)).state,'ready');
  assert.equal((await service.get(projectId,messageId)).state,'queued');
  const batch=await uow.read(projectId,r=>r.sessionMessages!.getSessionMessages!([messageId,randomUUID()]));
  assert.equal(batch.length,1);
  assert.equal(batch[0]?.senderActorId,'sender');
  const cancelled=await workflow.execute(sender,{type:'session.message.cancel',projectId,
    operationId:randomUUID(),messageId,expectedVersion:1,reason:'Withdraw pending message'});
  assert.equal(cancelled.status,'applied');
  assert.deepEqual(await workflow.execute(reviewer,close),blocked,'fixed rejection remains replayable');
  const accepted=await workflow.execute(reviewer,{...close,operationId:randomUUID()});
  assert.equal(accepted.status,'applied');
  const closing=await workflow.getRuntimeSession(reviewer,projectId,targetSessionId);
  assert.equal(closing.state,'closing');assert.equal(closing.closeAttemptedAt,null);
  const late=await workflow.execute(sender,{...post,operationId:randomUUID(),messageId:randomUUID()});
  assert.equal(late.status,'rejected');
  if(late.status==='rejected')assert.equal(late.code,'SESSION_NOT_READY');
});

test('owned message insertion waits for the Session row lock and rejects after close commits',async()=>{
  const targetSessionId=randomUUID();await seedFullSession(targetSessionId);
  const closer=await pool.connect(),poster=await pool.connect();
  try{
    await closer.query('BEGIN');await poster.query('BEGIN');
    await closer.query('SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2 FOR UPDATE',
      [projectId,targetSessionId]);
    await closer.query("UPDATE runtime_session SET state='closing',version=version+1,updated_at=now(),close_operation_id=$3 WHERE project_id=$1 AND session_id=$2",
      [projectId,targetSessionId,randomUUID()]);
    let settled=false;
    const inserting=new PgSessionMessages(poster,projectId).insertSessionMessage({...item(),target:{kind:'owned',sessionId:targetSessionId}})
      .finally(()=>{settled=true;});
    const rejection=assert.rejects(inserting,error=>(error as {code?:string}).code==='SESSION_NOT_READY');
    await new Promise(resolve=>setTimeout(resolve,30));
    assert.equal(settled,false,'insert must wait behind close row lock');
    await closer.query('COMMIT');
    await rejection;
    await poster.query('ROLLBACK');
    const count=await pool.query('SELECT count(*)::int AS count FROM session_message WHERE project_id=$1 AND session_id=$2',
      [projectId,targetSessionId]);
    assert.equal(count.rows[0]?.count,0);
  }finally{await closer.query('ROLLBACK').catch(()=>{});await poster.query('ROLLBACK').catch(()=>{});closer.release();poster.release();}
});

test('close waits for a concurrent owned message insert and observes its queued state',async()=>{
  const targetSessionId=randomUUID();await seedFullSession(targetSessionId);
  const poster=await pool.connect();
  const workflow=new WorkflowService({uow,clock:{now:()=>now},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const reviewer={actorId:'receiver',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  try{
    await poster.query('BEGIN');
    await new PgSessionMessages(poster,projectId).insertSessionMessage({...item(),target:{kind:'owned',sessionId:targetSessionId}});
    let settled=false;
    const closing=workflow.execute(reviewer,{type:'runtime.session.close',projectId,operationId:randomUUID(),
      sessionId:targetSessionId,expectedVersion:1,reason:'Close concurrent with a message'}).finally(()=>{settled=true;});
    await new Promise(resolve=>setTimeout(resolve,30));
    assert.equal(settled,false,'close must wait for the in-flight message transaction');
    await poster.query('COMMIT');
    const result=await closing;
    assert.equal(result.status,'rejected');
    if(result.status==='rejected')assert.equal(result.code,'SESSION_BUSY');
    assert.equal((await workflow.getRuntimeSession(reviewer,projectId,targetSessionId)).state,'ready');
  }finally{await poster.query('ROLLBACK').catch(()=>{});poster.release();}
});

test('read refuses a bound Turn whose processing identity differs from the original message',async()=>{
  const message={...item(),state:'processing' as const};
  const command={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId:message.id,
    stage:'read' as const,evidence:'I read it'};
  const base={projectId,messageId:message.id,sessionId,state:'running' as const,
    receiverActorId:'receiver',nativeTurnId:'bound-turn'};
  for(const mismatch of [{projectId:randomUUID()},{messageId:randomUUID()},{sessionId:randomUUID()}]){
    let inserts=0;
    const tx={sessionMessages:{getSessionMessage:async()=>message,
      getSessionMessageProcessing:async()=>({...base,...mismatch}),
      insertSessionMessageReadReceipt:async()=>{inserts++;}}} as unknown as Parameters<typeof applySessionMessage>[0];
    await assert.rejects(()=>applySessionMessage(tx,{actorId:'receiver',projectIds:[projectId],permissions:['task','document','session']},command,now),
      /bound running or settled native Turn/);
    assert.equal(inserts,0);
  }
});

test('receiving actor records an immutable read during the bound running Turn',async()=>{
  const targetSessionId=randomUUID(),messageId=randomUUID();
  await seedFullSession(targetSessionId);
  const local=new SessionMessageService({uow,clock:{now:()=>now},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId,maxTurns:10})});
  const workflow=new WorkflowService({uow,clock:{now:()=>now},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const sender={actorId:'sender',projectIds:[projectId],permissions:['task','document','session'] as ('task'|'document'|'session'|'management')[]};
  const receiver={actorId:'receiver',projectIds:[projectId],permissions:['task','document','session'] as ('task'|'document'|'session'|'management')[]};
  const reviewer={actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  const post=await workflow.execute(sender,{type:'session.message.post',projectId,operationId:randomUUID(),
    messageId,target:{kind:'owned',sessionId:targetSessionId},content:'Read this original message'});
  assert.equal(post.status,'applied');
  const receipt={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId,
    stage:'read' as const,evidence:'I read the original message in this Turn'};
  const queuedReceipt={...receipt,operationId:randomUUID()};
  const queuedResult=await workflow.execute(receiver,queuedReceipt);
  assert.equal(queuedResult.status,'rejected',
    'queued messages have not entered a native Turn');
  await local.beginDispatch(projectId,messageId,randomUUID(),randomUUID(),qualified);
  assert.equal((await workflow.execute(receiver,{...receipt,operationId:randomUUID()})).status,'rejected',
    'dispatch without a native Turn is insufficient');
  await local.bindTurn(projectId,messageId,{id:'running-read-turn',status:'inProgress'});
  const original=await local.detail(projectId,messageId);
  const turns=await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(targetSessionId,'sender'));
  const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
  const occupancy=await local.isBusy(projectId,targetSessionId);
  const yieldBusiness=await local.mustYieldBusiness(projectId,targetSessionId);
  const before=await pool.query(`SELECT
    (SELECT sequence FROM session_observation_head WHERE project_id=$1) AS observation_head,
    (SELECT count(*)::int FROM delivery WHERE project_id=$1) AS deliveries,
    (SELECT count(*)::int FROM task WHERE project_id=$1) AS tasks,
    (SELECT count(*)::int FROM runtime_run WHERE project_id=$1 AND session_id=$2) AS runs,
    (SELECT count(*)::int FROM session_message_read_receipt WHERE project_id=$1 AND message_id=$3) AS receipts`,
    [projectId,targetSessionId,messageId]);
  assert.equal((await workflow.execute(sender,{...receipt,operationId:randomUUID()})).status,'rejected');
  assert.equal((await workflow.execute(reviewer,{...receipt,operationId:randomUUID()})).status,'rejected');
  await assert.rejects(()=>workflow.execute({actorId:'receiver',projectIds:[randomUUID()],permissions:['task','document','session']},
    {...receipt,operationId:randomUUID()}),/project/);
  const result=await workflow.execute(receiver,receipt);
  assert.equal(result.status,'applied');
  const during=await local.detail(projectId,messageId);
  assert.equal(during.message.readReceipt?.actorId,'receiver');
  assert.equal(during.message.readReceipt?.evidence,receipt.evidence);
  assert.equal(during.message.readReceipt?.at,now);
  assert.deepEqual({...during.message,readReceipt:null},original.message);
  assert.deepEqual(during.processing,original.processing);
  assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(targetSessionId,'sender')),turns);
  assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),gate);
  assert.equal(await local.isBusy(projectId,targetSessionId),occupancy);
  assert.equal(await local.mustYieldBusiness(projectId,targetSessionId),yieldBusiness);
  const afterRead=await pool.query(`SELECT
    (SELECT sequence FROM session_observation_head WHERE project_id=$1) AS observation_head,
    (SELECT count(*)::int FROM delivery WHERE project_id=$1) AS deliveries,
    (SELECT count(*)::int FROM task WHERE project_id=$1) AS tasks,
    (SELECT count(*)::int FROM runtime_run WHERE project_id=$1 AND session_id=$2) AS runs,
    (SELECT count(*)::int FROM session_message_read_receipt WHERE project_id=$1 AND message_id=$3) AS receipts`,
    [projectId,targetSessionId,messageId]);
  assert.equal(afterRead.rows[0].receipts,1);
  assert.equal(BigInt(afterRead.rows[0].observation_head)>BigInt(before.rows[0].observation_head),true);
  for(const key of ['deliveries','tasks','runs'])assert.equal(afterRead.rows[0][key],before.rows[0][key]);
  const changes=(await pool.query(`SELECT actor_id,session_id,source_table FROM session_observation_change
    WHERE project_id=$1 AND sequence>$2 AND message_id=$3`,[projectId,before.rows[0].observation_head,messageId])).rows;
  assert.deepEqual(changes,[{actor_id:'receiver',session_id:targetSessionId,source_table:'session_message_read_receipt'}]);
  assert.deepEqual(await workflow.execute(receiver,receipt),result,'the same operation replays the original result');
  assert.equal((await workflow.execute(receiver,{...receipt,operationId:randomUUID()})).code,'RECEIPT_EXISTS');
  await local.settle(projectId,messageId,{id:'running-read-turn',status:'completed',completedAtUtc:now},null);
  assert.equal((await local.get(projectId,messageId)).readReceipt?.actorId,'receiver');
  assert.deepEqual(await workflow.execute(receiver,receipt),result,'replay survives Turn settlement');
  assert.deepEqual(await workflow.execute(receiver,queuedReceipt),queuedResult,
    'a rejected operation remains rejected after the state changes');
  await assert.rejects(()=>workflow.execute(reviewer,receipt),/different command/);
  await assert.rejects(()=>workflow.execute(receiver,{...receipt,evidence:'changed'}),/different command/);
});

test('an uncertain processing state refuses read even after a native Turn was bound',async()=>{
  const targetSessionId=randomUUID(),message={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await seedFullSession(targetSessionId);
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  const local=new SessionMessageService({uow,clock:{now:()=>now},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId,maxTurns:10})});
  await local.beginDispatch(projectId,message.id,randomUUID(),randomUUID(),qualified);
  await local.bindTurn(projectId,message.id,{id:'uncertain-turn',status:'inProgress'});
  await local.markUnknown(projectId,message.id,'native completion uncertain');
  const receipt={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId:message.id,
    stage:'read' as const,evidence:'I read it'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,
    {actorId:'receiver',projectIds:[projectId],permissions:['task','document','session']},receipt,now)),/bound running or settled native Turn/);
  assert.equal((await local.get(projectId,message.id)).readReceipt,null);
  await local.settle(projectId,message.id,{id:'uncertain-turn',status:'completed',completedAtUtc:now},null);
});

test('message persists separately, unknown retains exact operation, receipt requires receiving actor',async()=>{
  const message=item();
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  assert.deepEqual(await service.detail(projectId,message.id),{message,processing:null,manualStop:null});
  assert.equal((await service.list(projectId,{kind:'owned',sessionId},10)).items[0]?.senderActorId,'sender');
  const processingId=randomUUID(),operationId=randomUUID();
  await service.beginDispatch(projectId,message.id,processingId,operationId,qualified);
  const cancel={type:'session.message.cancel' as const,projectId,operationId:randomUUID(),messageId:message.id,
    expectedVersion:(await service.get(projectId,message.id)).version,reason:'I changed my mind'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'sender',projectIds:[projectId],permissions:['task','document','session']},cancel,now)),/unprocessed/);
  await assert.rejects(()=>service.beginDispatch(projectId,message.id,randomUUID(),randomUUID(),qualified),/queued/);
  await service.markUnknown(projectId,message.id,'lost native reply');
  const unknownVersion=(await service.get(projectId,message.id)).version;
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'sender',projectIds:[projectId],permissions:['task','document','session']},
    {...cancel,expectedVersion:unknownVersion},now)),/unprocessed/);
  assert.equal((await service.processing(projectId,message.id))?.operationId,operationId);
  assert.equal((await service.get(projectId,message.id)).state,'unknown');
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.assertSessionVacant(sessionId)),/active or unresolved/);
  await service.bindTurn(projectId,message.id,{id:'native-turn-1',status:'inProgress',observedReasoningEffort:'low'},'low');
  const effortEvent=await pool.query("SELECT detail FROM runtime_record_event WHERE project_id=$1 AND session_id=$2 AND kind='turn.effortObserved' AND native_turn_id='native-turn-1'",[projectId,sessionId]);
  assert.match(effortEvent.rows[0]?.detail??'',/effort requested=low observed=low/,'a message Turn records the requested and the reported effort');
  await service.settle(projectId,message.id,{id:'native-turn-1',status:'completed',completedAtUtc:now},null);
  assert.equal((await service.get(projectId,message.id)).state,'completed_without_reply');
  const detail=await service.detail(projectId,message.id);
  assert.equal(detail.message.state,'completed_without_reply');
  assert.equal(detail.processing?.state,'completed');
  assert.equal(detail.processing?.nativeTurnId,'native-turn-1');
  assert.equal(await service.mustYieldBusiness(projectId,sessionId),true);
  const restarted=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},grantFor:async()=>grant});
  assert.equal(await restarted.mustYieldBusiness(projectId,sessionId),true);
  const receipt={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId:message.id,stage:'read' as const,evidence:'I personally read it'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'sender',projectIds:[projectId],permissions:['task','document','session']},receipt,now)),/receiving/);
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'],decisions:true},receipt,now)),/receiving/);
  const beforeReceipt=(await pool.query('SELECT sequence FROM session_observation_head WHERE project_id=$1',[projectId])).rows[0].sequence;
  const settledVersion=(await service.get(projectId,message.id)).version;
  await uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'receiver',projectIds:[projectId],permissions:['task','document','session']},receipt,now));
  assert.equal((await service.get(projectId,message.id)).readReceipt?.actorId,'receiver');
  const readChanges=(await pool.query(`SELECT actor_id,source_table FROM session_observation_change
    WHERE project_id=$1 AND sequence>$2 AND message_id=$3 AND session_id=$4`,
    [projectId,beforeReceipt,message.id,sessionId])).rows;
  assert.deepEqual(readChanges,[{actor_id:'receiver',source_table:'session_message_read_receipt'}],
    'explicit read must invalidate the precise Session and retain the receiving actor');
  assert.equal((await service.get(projectId,message.id)).version,settledVersion,'the terminal message remains immutable');
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId)))?.phase,'blocked',
    'known original outcome does not silently clear an unknown recovery gate');
  await reviewBlockedMessage(message.id);
});

test('settlement persists whether response text is a native reply or a bounded-unread system note',async()=>{
  for(const responseKind of ['native','bounded_unread'] as const){
    const targetSessionId=randomUUID();
    await seedFullSession(targetSessionId);
    const m={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
    const local=new SessionMessageService({uow,clock:{now:()=>now},ids:{next:randomUUID},
      grantFor:async()=>({...grant,sessionId:targetSessionId})});
    await local.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified);
    const turnId=`response-kind-${responseKind}`;
    await local.bindTurn(projectId,m.id,{id:turnId,status:'inProgress'});
    await local.settle(projectId,m.id,{id:turnId,status:'completed',completedAtUtc:now},
      responseKind==='native'?'Normal answer':'Reply was not read within the bound',responseKind);
    const detail=await local.detail(projectId,m.id);
    assert.equal(detail.processing?.responseKind,responseKind);
    assert.equal(detail.processing?.response,
      responseKind==='native'?'Normal answer':'Reply was not read within the bound');
    assert.equal(detail.message.state,'replied');
  }
});

test('preflight is side-effect-free for missing or exhausted grants and dispatch rechecks revocation',async()=>{
  const sender=`sender-${randomUUID()}`;
  const first={...item(),senderActorId:sender};
  const second={...item(),senderActorId:sender};
  let current:typeof grant|null=null;
  const guarded=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>current});
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(first));
  await assert.rejects(()=>guarded.preflightDispatch(projectId,first.id),/grant is unavailable/);
  assert.equal((await guarded.detail(projectId,first.id)).message.state,'queued');
  assert.equal((await guarded.detail(projectId,first.id)).processing,null);
  current={...grant,senderActorId:sender,maxTurns:2};
  await guarded.preflightDispatch(projectId,first.id);
  await guarded.beginDispatch(projectId,first.id,randomUUID(),randomUUID(),qualified);
  await guarded.bindTurn(projectId,first.id,{id:'quota-seed',status:'inProgress'});
  await guarded.settle(projectId,first.id,{id:'quota-seed',status:'completed',completedAtUtc:now},null);
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(second));
  await guarded.preflightDispatch(projectId,second.id);
  current=null;
  await assert.rejects(()=>guarded.beginDispatch(projectId,second.id,randomUUID(),randomUUID(),qualified),/grant is unavailable/);
  assert.equal((await guarded.detail(projectId,second.id)).processing,null);
  current={...grant,senderActorId:sender,maxTurns:1};
  await assert.rejects(()=>guarded.preflightDispatch(projectId,second.id),/grant is exhausted/);
  assert.equal((await guarded.detail(projectId,second.id)).message.state,'queued');
  assert.equal((await guarded.detail(projectId,second.id)).processing,null);
  current={...grant,senderActorId:sender,maxTurns:200};
  await guarded.preflightDispatch(projectId,second.id);
  assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),1,
    'raising the explicit grant keeps the prior consumed turn');
  current={...grant,senderActorId:sender,maxTurns:1};
  await assert.rejects(()=>guarded.preflightDispatch(projectId,second.id),/grant is exhausted/);
  await uow.transaction(projectId,tx=>applySessionMessage(tx,
    {actorId:sender,projectIds:[projectId],permissions:['task','document','session']},
    {type:'session.message.cancel',projectId,operationId:randomUUID(),messageId:second.id,
      expectedVersion:1,reason:'End isolated grant test'},now));
});

test('raising one ordinary message grant from 100 to 200 preserves all billed turns',async()=>{
  const sender=`budget-${randomUUID()}`;
  let current={...grant,senderActorId:sender,maxTurns:100};
  const guarded=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>current});
  // Seed completed historical records in the same project, Session and sender;
  // no native model is needed to test the durable quota count.
  async function seedBilled(count:number):Promise<void>{
    const result=await pool.query(`WITH messages AS (
      INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,link_id,
        sender_actor_id,content,context_task_id,context_task_revision_id,reply_to_message_id,
        state,version,created_at,updated_at)
      SELECT $1,gen_random_uuid(),gen_random_uuid(),'owned',$2,NULL,$3,'Prior reply',NULL,NULL,NULL,
        'replied',2,$4::timestamptz,$4::timestamptz FROM generate_series(1,$5::integer)
      RETURNING message_id
    ) INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,
      receiver_actor_id,state,native_turn_id,response,failure,read_only_policy_fingerprint,version,started_at,updated_at)
      SELECT $1,gen_random_uuid(),message_id,$2,gen_random_uuid(),'receiver','completed',message_id::text,
        'Prior reply',NULL,$6,3,$4::timestamptz,$4::timestamptz FROM messages`,
      [projectId,sessionId,sender,now,count,qualified]);
    assert.equal(result.rowCount,count);
  }
  const next={...item(),senderActorId:sender};
  const exhausted={...item(),senderActorId:sender};
  const inserted:string[]=[];
  try {
    await seedBilled(100);
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(next));
    inserted.push(next.id);
    assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),100);
    await assert.rejects(()=>guarded.preflightDispatch(projectId,next.id),/grant is exhausted/);
    current={...current,maxTurns:200};
    await guarded.preflightDispatch(projectId,next.id);
    assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),100);
    await guarded.beginDispatch(projectId,next.id,randomUUID(),randomUUID(),qualified);
    await guarded.bindTurn(projectId,next.id,{id:`budget-turn-${next.id}`,status:'inProgress'});
    await guarded.settle(projectId,next.id,{id:`budget-turn-${next.id}`,status:'completed',completedAtUtc:now},null);
    assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),101);
    await seedBilled(99);
    await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(exhausted));
    inserted.push(exhausted.id);
    assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),200);
    await assert.rejects(()=>guarded.preflightDispatch(projectId,exhausted.id),/grant is exhausted/);
    await assert.rejects(()=>guarded.beginDispatch(projectId,exhausted.id,randomUUID(),randomUUID(),qualified),
      /grant is exhausted/);
    assert.equal((await guarded.detail(projectId,exhausted.id)).processing,null);
    current={...current,maxTurns:undefined};
    await seedBilled(1001);
    assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),1201);
    await guarded.preflightDispatch(projectId,exhausted.id);
    assert.equal((await guarded.detail(projectId,exhausted.id)).processing,null,
      'unlimited admission leaves the original queued message and history intact');
  } finally {
    for(const messageId of inserted){
      const pending=await guarded.get(projectId,messageId);
      if(pending.state==='queued')await uow.transaction(projectId,tx=>applySessionMessage(tx,
        {actorId:sender,projectIds:[projectId],permissions:['task','document','session']},
        {type:'session.message.cancel',projectId,operationId:randomUUID(),messageId,
          expectedVersion:pending.version,reason:'End isolated budget test'},now));
    }
  }
  assert.equal((await guarded.get(projectId,exhausted.id)).state,'cancelled');
  const unrestricted={...item(),senderActorId:sender};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(unrestricted));
  await guarded.beginDispatch(projectId,unrestricted.id,randomUUID(),randomUUID(),qualified);
  await guarded.bindTurn(projectId,unrestricted.id,{id:`unlimited-turn-${unrestricted.id}`,status:'inProgress'});
  await guarded.settle(projectId,unrestricted.id,
    {id:`unlimited-turn-${unrestricted.id}`,status:'completed',completedAtUtc:now},null);
  assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(sessionId,sender)),1202,
    'a new dispatch remains allowed and the durable used count continues increasing');
});

test('pending scanning can pass the old ten-thousand offset while each page stays bounded',async()=>{
  assert.deepEqual(await service.pending(projectId,30,10030),[]);
  await assert.rejects(()=>service.pending(projectId,30,Number.MAX_SAFE_INTEGER+1),/offset/);
});

test('two message processors cannot occupy one Session and direct Task Run INSERT is rejected while occupied',async()=>{
  const first=item(),second=item();
  await uow.transaction(projectId,async tx=>{await tx.sessionMessages!.insertSessionMessage(first);await tx.sessionMessages!.insertSessionMessage(second);});
  await service.beginDispatch(projectId,first.id,randomUUID(),randomUUID(),qualified);
  await assert.rejects(()=>service.beginDispatch(projectId,second.id,randomUUID(),randomUUID(),qualified),/active or unresolved/);
  const c=await pool.connect();try{
    await c.query('BEGIN');
    await assert.rejects(()=>c.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,
      operation_id,input,input_hash,state,version,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'x','hash','requested',1,'receiver',now(),now())`,
      [projectId,randomUUID(),randomUUID(),randomUUID(),randomUUID(),sessionId,randomUUID()]),/Session occupied by ordinary message/);
    await c.query('ROLLBACK');
  }finally{c.release();}
  await service.bindTurn(projectId,first.id,{id:'native-turn-2',status:'inProgress'});
  await service.settle(projectId,first.id,{id:'native-turn-2',status:'failed',completedAtUtc:now},null);
  assert.equal((await service.get(projectId,first.id)).state,'failed');
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId)))?.resumeMessageId,second.id);
  await assert.rejects(()=>service.beginDispatch(projectId,second.id,randomUUID(),randomUUID(),qualified),/recovery gate/i);
  await reviewBlockedMessage(first.id);
  await service.beginDispatch(projectId,second.id,randomUUID(),randomUUID(),qualified);
  await service.bindTurn(projectId,second.id,{id:'native-turn-2b',status:'inProgress'});
  await service.settle(projectId,second.id,{id:'native-turn-2b',status:'completed',completedAtUtc:now},null);
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId)))?.phase,'open');
});

test('a same-second Codex completion binds the original marker in long history and never resends',async t=>{
  const message=item();await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  const startedAt='2026-12-13T03:52:02.229Z',completedAtUtc='2026-12-13T03:52:02.000Z';
  let observedAt=startedAt;
  const roomy=new SessionMessageService({uow,clock:{now:()=>observedAt},ids:{next:randomUUID},
    grantFor:async()=>({...grant,maxTurns:10})});
  const operationId=randomUUID();await roomy.beginDispatch(projectId,message.id,randomUUID(),operationId,qualified);
  await roomy.markUnknown(projectId,message.id,'lost native acknowledgement');
  observedAt='2026-12-13T04:03:02.229Z';
  const sameSecondProof={nativeTurnId:null,newestTurnId:'recovered-turn',newestCompletedAtUtc:completedAtUtc,processingStartedAt:startedAt};
  await assert.rejects(roomy.failNeverStarted(projectId,message.id,sameSecondProof),/does not match/);
  const pending=roomy.pending.bind(roomy);
  t.mock.method(roomy,'pending',async()=> (await pending(projectId)).filter(record=>record.id===message.id));
  let starts=0,qualifications=0,found=false;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>{qualifications++;return{available:true,reason:'',fingerprint:qualified};},
    startConversationTurn:async()=>{starts++;throw new Error('must not resend');},
    listTurns:async()=>({data:found?[{id:'recovered-turn',status:'completed',completedAtUtc}]:[],nextCursor:null}),
    listItems:async(_binding:unknown,_turnId:string,cursor?:string)=>{
      const page=Number(cursor??0);
      if(page===0)return {data:[{id:'input',type:'userMessage',text:`[evoloop-message-operation:${operationId}] original`}],nextCursor:'1'};
      if(page<17)return {data:[{id:`tool-${page}`,type:'commandExecution'}],nextCursor:String(page+1)};
      return {data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'A visible reply'}],nextCursor:null};
    }};
  const errors:unknown[]=[];
  const pump=new SessionMessagePump({service:roomy,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e),now:()=>Date.parse(observedAt)});
  await pump.tick();assert.equal(starts,0);assert.equal((await service.get(projectId,message.id)).state,'unknown');
  found=true;await pump.tick();assert.equal(starts,0);assert.equal((await service.get(projectId,message.id)).state,'replied');
  const processing=await service.processing(projectId,message.id);
  assert.equal(processing?.operationId,operationId);
  assert.equal(processing?.nativeTurnId,'recovered-turn');
  assert.equal(processing?.response,'A visible reply');
  assert.equal(qualifications,0,'reconciliation reads the original marker without a new admission or Turn start');
  assert.deepEqual(errors,[]);
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId)))?.phase,'blocked');
  await reviewBlockedMessage(message.id);
});

test('unbound message recovery waits for complete history and an idle thread before settling', async t=>{
  for(const variant of ['candidate beyond the Item scan limit','candidate on the next Turn page','active Thread absent from history',
    'active competing Turn absent','terminal competing Turn absent','unrelated Turn later visible']){
    await t.test(variant,async t=>{
      const targetSessionId=randomUUID(),threadId=randomUUID();
      await seedFullSession(targetSessionId,threadId);
      const message={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
      await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
      const startedAt='2026-12-13T03:52:02.229Z';
      let observedAt=startedAt;
      const local=new SessionMessageService({uow,clock:{now:()=>observedAt},ids:{next:randomUUID},
        grantFor:async()=>({...grant,sessionId:targetSessionId})});
      const operationId=randomUUID();
      await local.beginDispatch(projectId,message.id,randomUUID(),operationId,qualified);
      await local.markUnknown(projectId,message.id,'lost native acknowledgement');
      observedAt='2026-12-13T04:03:02.229Z';
      const pending=local.pending.bind(local);
      t.mock.method(local,'pending',async()=> (await pending(projectId)).filter(record=>record.id===message.id));
      const before=await local.detail(projectId,message.id);
      const gateBefore=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
      const previous={id:'previous',status:'completed',completedAtUtc:'2026-12-13T03:51:59.000Z'};
      const original={id:randomUUID(),status:'completed',completedAtUtc:'2026-12-13T03:52:02.000Z'};
      const conflicting={...original,id:randomUUID()};
      const filler=Array.from({length:19},(_,index)=>({...original,id:`candidate-${index}`}));
      const nativeTurnStatus=variant==='active Thread absent from history';
      const liveContender=variant.endsWith('competing Turn absent')||variant==='unrelated Turn later visible';
      const terminalContender=variant!=='active competing Turn absent';
      let stage:'ambiguous'|'terminal-not-listed'|'contender-active'|'both-visible'|'resolved'='ambiguous';
      let starts=0;
      const errors:unknown[]=[];
      const cursors:(string|undefined)[]=[];
      const runtime={isReady:()=>true,registerBinding:async()=>{},
        inspect:async()=>({thread:{id:threadId,status:{type:nativeTurnStatus&&stage==='ambiguous'?'active':'idle'}}}),
        startConversationTurn:async()=>{starts++;throw new Error('must not resend');},
        listTurns:async(_binding:unknown,cursor?:string)=>{
          cursors.push(cursor);
          if(stage==='resolved'){
            if(variant==='candidate on the next Turn page'&&!cursor)
              return {data:[{...original,id:'unrelated'}],nextCursor:'older'};
            return {data:[original,previous],nextCursor:null};
          }
          if(nativeTurnStatus)return {data:[previous],nextCursor:null};
          if(stage==='contender-active')
            return {data:[{...conflicting,status:'inProgress',completedAtUtc:null},original,previous],nextCursor:null};
          if(liveContender)return {data:stage==='both-visible'?[conflicting,original,previous]:[original,previous],nextCursor:null};
          if(variant==='candidate beyond the Item scan limit')
            return {data:[original,...filler,conflicting,previous],nextCursor:null};
          return cursor?{data:[conflicting],nextCursor:null}:{data:[original],nextCursor:'older'};
        },
        listItems:async(_binding:unknown,id:string)=>({data:id===original.id||
          (id===conflicting.id&&variant!=='unrelated Turn later visible')?[
          {type:'userMessage',text:`[evoloop-message-operation:${operationId}] original`},
          {type:'agentMessage',phase:'final_answer',text:'Recovered original reply'},
        ]:[],nextCursor:null})};
      const pump=new SessionMessagePump({service:local,runtime:()=>runtime,projects:async()=>[projectId],
        canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e),now:()=>Date.parse(observedAt),
        nativeTurn:()=>{
          if((!nativeTurnStatus&&!liveContender)||stage==='resolved')return null;
          const active=stage==='contender-active'||(stage==='ambiguous'&&(nativeTurnStatus||!terminalContender));
          return {freshness:'live',threadId,status:active?'active':'idle',
            currentTurn:{id:liveContender?conflicting.id:original.id,status:active?'inProgress':'completed',
              startedAt:Math.floor(Date.parse(startedAt)/1000),terminalObservedAt:active?null:observedAt,source:null}};
        }});
      await pump.tick();
      assert.equal((await local.get(projectId,message.id)).state,'unknown');
      assert.deepEqual(await local.detail(projectId,message.id),before);
      assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),gateBefore);
      if(variant==='candidate on the next Turn page')assert.deepEqual(cursors,[undefined,'older']);
      if(nativeTurnStatus){
        stage='terminal-not-listed';
        await pump.tick();
        assert.deepEqual(await local.detail(projectId,message.id),before);
      }
      if(variant==='unrelated Turn later visible'){
        stage='contender-active';
        await pump.tick();
        assert.deepEqual(await local.detail(projectId,message.id),before,'an unsettled contender cannot be ruled out by its Item list');
      }
      if(liveContender){
        observedAt=new Date(Date.parse(observedAt)+5000).toISOString();
        stage='both-visible';
      }else stage='resolved';
      await pump.tick();
      if(liveContender&&variant!=='unrelated Turn later visible'){
        assert.deepEqual(await local.detail(projectId,message.id),before,'two visible candidates cannot establish reply ownership');
        assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),gateBefore);
        assert.equal(starts,0);
        assert.deepEqual(errors,[]);
        return;
      }
      const settled=await local.detail(projectId,message.id);
      assert.equal(settled.message.state,'replied');
      assert.equal(settled.processing?.operationId,operationId);
      assert.equal(settled.processing?.nativeTurnId,original.id);
      assert.equal(settled.processing?.response,'Recovered original reply');
      assert.equal(starts,0);
      assert.deepEqual(errors,[]);
      assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)))?.phase,'blocked');
    });
  }
});

test('ordinary message recovery verifies which Turn owns live thread activity before binding',async t=>{
  for(const scenario of ['duplicate','unique after activity','identified active','directory ended']){
    await t.test(scenario,async t=>{
      const targetSessionId=randomUUID(),threadId=randomUUID(),originalId=randomUUID(),nextId=randomUUID();
      await seedFullSession(targetSessionId,threadId);
      const message={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
      await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
      const startedAt=Date.parse('2026-12-13T03:52:02.229Z');
      let nowMs=startedAt;
      const clock={now:()=>new Date(nowMs).toISOString()};
      const local=new SessionMessageService({uow,clock,ids:{next:randomUUID},
        grantFor:async()=>({...grant,sessionId:targetSessionId})});
      const operationId=randomUUID();
      await local.beginDispatch(projectId,message.id,randomUUID(),operationId,qualified);
      await local.markUnknown(projectId,message.id,'lost native acknowledgement');
      const pending=local.pending.bind(local);
      t.mock.method(local,'pending',async()=> (await pending(projectId)).filter(record=>record.id===message.id));
      const binds=t.mock.method(local,'bindTurn');
      const settlements=t.mock.method(local,'settle');

      const session=await local.session(projectId,targetSessionId);
      assert.ok(session);
      const binding=bindingOf(session);
      const fixture=fileURLToPath(new URL('./session-message-history-fixture.mjs',import.meta.url));
      const runtime=new CodexAppServerAdapter({executable:process.execPath,
        spawnArgs:[fixture,scenario,threadId,binding.nativeSessionId!,binding.cwd,operationId,originalId,nextId],requestTimeoutMs:3000,
        verifyBinding:async candidate=>candidate.projectId===projectId&&candidate.sessionId===targetSessionId&&
          candidate.nativeThreadId===threadId});
      const bridge=new NativeObservationBridge({service:new NativeObservationService({uow,clock}),
        canWrite:()=>true,whenWritable:async()=>true,projects:async()=>[projectId],session:(p,id)=>local.session(p,id),now:clock.now});
      t.after(async()=>{bridge.detach();await runtime.close();await bridge.drain();});
      await runtime.open();
      bridge.attach(runtime);
      await bridge.opened();
      await runtime.registerBinding(binding);
      await runtime.listTurns(binding);
      assert.equal(bridge.current(projectId,targetSessionId)?.currentTurn?.id,originalId);

      const errors:unknown[]=[];
      const pump=new SessionMessagePump({service:local,runtime:()=>runtime,projects:async()=>[projectId],
        canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:error=>errors.push(error),
        now:()=>nowMs,nativeTurn:(p,id)=>bridge.current(p,id)});
      const before=await local.detail(projectId,message.id);
      const gateBefore=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
      assert.equal(before.message.state,'unknown');
      assert.equal(before.processing?.state,'unknown');
      assert.equal(before.processing?.nativeTurnId,null);
      assert.equal(before.processing?.response,null);

      nowMs+=660_000;
      await pump.tick();
      const first=await local.detail(projectId,message.id);
      const observation=bridge.current(projectId,targetSessionId);
      assert.equal(observation?.status,'active');
      assert.equal(observation?.currentTurn?.id,originalId);
      assert.equal(observation?.currentTurn?.status,
        scenario==='identified active'||scenario==='directory ended'?'inProgress':'completed');
      if(scenario==='identified active'){
        assert.equal(first.message.state,'processing');
        assert.equal(first.processing?.state,'running');
        assert.equal(first.processing?.nativeTurnId,originalId);
        assert.equal(binds.mock.callCount(),1);
      }else{
        assert.deepEqual(first,before,'unexplained activity must leave both records unknown and unbound');
        assert.equal(binds.mock.callCount(),0);
      }
      assert.equal(settlements.mock.callCount(),0);

      nowMs+=5000;
      await pump.tick();
      const result=await local.detail(projectId,message.id);
      if(scenario==='duplicate'){
        assert.deepEqual(result,before);
        assert.equal(binds.mock.callCount(),0);
        assert.equal(settlements.mock.callCount(),0);
        assert.equal((await local.pending(projectId)).length,1);
      }else{
        assert.equal(result.message.state,'replied');
        assert.equal(result.processing?.state,'completed');
        assert.equal(result.processing?.operationId,operationId);
        assert.equal(result.processing?.nativeTurnId,originalId);
        assert.equal(result.processing?.response,'Reply from '+originalId);
        assert.equal(binds.mock.callCount(),1);
        assert.equal(settlements.mock.callCount(),1);
        assert.equal((await local.pending(projectId)).length,0);
      }
      await pump.tick();
      assert.deepEqual(await local.detail(projectId,message.id),result);
      // Nobody touched the gate; one read back as done is no longer called unknown.
      assert.equal(gateBefore?.causeState,'unknown');
      assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),
        scenario==='duplicate'?gateBefore:{...gateBefore,causeState:'completed'});
      assert.equal((await runtime.inspect(binding) as {turnStarts:number}).turnStarts,0);
      assert.deepEqual(errors,[]);
    });
  }
});

test('a strictly earlier Codex completion lets an ordinary unknown start settle and release its processing',async t=>{
  const targetSessionId=randomUUID();
  await seedFullSession(targetSessionId);
  const message={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  let observedAt='2026-12-13T03:52:02.000Z';
  const local=new SessionMessageService({uow,clock:{now:()=>observedAt},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId})});
  const operationId=randomUUID();
  await local.beginDispatch(projectId,message.id,randomUUID(),operationId,qualified);
  await local.markUnknown(projectId,message.id,'lost native acknowledgement');
  observedAt='2026-12-13T04:03:02.000Z';
  const pending=local.pending.bind(local);
  t.mock.method(local,'pending',async()=> (await pending(projectId)).filter(record=>record.id===message.id));
  const previous={id:'previous',status:'completed',completedAtUtc:'2026-12-13T03:52:01.000Z'};
  let threadStatus='notLoaded',newest=previous;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    inspect:async()=>({thread:{id:`thread-${targetSessionId}`,status:{type:threadStatus}}}),
    listTurns:async()=>({data:[newest],nextCursor:null}),
    listItems:async()=>{throw new Error('the completion interval already proves the history is older');},
    startConversationTurn:async()=>{throw new Error('must not resend');}};
  const pump=new SessionMessagePump({service:local,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},now:()=>Date.parse(observedAt)});
  const before=await local.detail(projectId,message.id);
  await pump.tick();
  assert.deepEqual(await local.detail(projectId,message.id),before,'an unreadable thread is not proof');
  threadStatus='idle';
  const freshInspection=runtime.inspect;
  const inspection=t.mock.method(runtime,'inspect',async()=>{
    newest={id:'newly visible',status:'completed',completedAtUtc:'2026-12-13T03:52:03.000Z'};
    return freshInspection();
  });
  await pump.tick();
  assert.deepEqual(await local.detail(projectId,message.id),before,'a Turn that materialized during inspection is not lost');
  inspection.mock.restore();
  newest=previous;
  await pump.tick();
  const settled=await local.detail(projectId,message.id);
  assert.equal(settled.message.state,'failed');
  assert.equal(settled.processing?.state,'failed');
  assert.equal(settled.processing?.operationId,operationId);
  assert.equal(settled.processing?.nativeTurnId,null);
  assert.ok(!(await pending(projectId)).some(record=>record.id===message.id));
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)))?.phase,'blocked');
});

test('a fresh unavailable observation or a replaced connection cancels idle evidence during the second history read',async t=>{
  for(const status of ['notLoaded','systemError','idle','replaced connection','unavailable then idle'] as const){
    await t.test(status,async t=>{
      const targetSessionId=randomUUID(),threadId=randomUUID();
      await seedFullSession(targetSessionId,threadId);
      const message={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
      await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
      let nowMs=Date.parse('2026-12-13T03:52:02.229Z');
      const now=()=>new Date(nowMs).toISOString();
      const local=new SessionMessageService({uow,clock:{now},ids:{next:randomUUID},
        grantFor:async()=>({...grant,sessionId:targetSessionId})});
      const operationId=randomUUID();
      await local.beginDispatch(projectId,message.id,randomUUID(),operationId,qualified);
      await local.markUnknown(projectId,message.id,'lost native acknowledgement');
      nowMs+=11*60_000;
      const pending=local.pending.bind(local);
      t.mock.method(local,'pending',async()=> (await pending(projectId)).filter(record=>record.id===message.id));
      const before=await local.detail(projectId,message.id);
      const gateBefore=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
      const previous={id:'previous',status:'completed',completedAtUtc:'2026-12-13T03:51:59.000Z'};
      const original={id:randomUUID(),status:'completed',completedAtUtc:'2026-12-13T03:52:04.000Z'};
      let nativeStatus:'idle'|'notLoaded'|'systemError'='idle';
      let lastEventAt=now(),connectionId='original connection';
      let lastNonIdleStatusAt:string|null=null;
      let reads=0,inspections=0,starts=0;
      let originalVisible=false;
      const errors:unknown[]=[];
      const runtime={isReady:()=>true,nativeInputConnectionId:()=>connectionId,registerBinding:async()=>{},
        inspect:async()=>{
          inspections++;
          return {thread:{id:threadId,status:{type:'idle'}}};
        },
        startConversationTurn:async()=>{starts++;throw new Error('must not resend');},
        listTurns:async()=>{
          reads++;
          if(reads===2){
            assert.equal(inspections,1,'status notification occurs during the history read after the idle check');
            nowMs++;
            if(status==='replaced connection')connectionId='new connection';
            else if(status==='unavailable then idle'){
              lastNonIdleStatusAt=now();
              nowMs++;
            }else nativeStatus=status;
            lastEventAt=now();
          }
          return {data:originalVisible?[original,previous]:[previous],nextCursor:null};
        },
        listItems:async(_binding:unknown,turnId:string)=>{
          assert.equal(turnId,original.id);
          return {data:[
            {type:'userMessage',text:`[evoloop-message-operation:${operationId}] original`},
            {type:'agentMessage',phase:'final_answer',text:'Recovered after the native status changed'},
          ],nextCursor:null};
        }};
      const pump=new SessionMessagePump({service:local,runtime:()=>runtime,projects:async()=>[projectId],
        canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e),now:()=>nowMs,
        nativeTurn:()=>({freshness:'live',threadId,status:nativeStatus,currentTurn:null,lastEventAt,lastNonIdleStatusAt})});
      await pump.tick();
      assert.equal(reads,2);
      if(status!=='idle'){
        assert.equal((await local.get(projectId,message.id)).state,'unknown');
        assert.deepEqual(await local.detail(projectId,message.id),before);
        assert.deepEqual(await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)),gateBefore);
        nowMs+=5000;
        if(status==='systemError'){
          originalVisible=true;
          nativeStatus='idle';
          lastEventAt=now();
        }
        await pump.tick();
      }
      const result=await local.detail(projectId,message.id);
      assert.equal(result.message.state,originalVisible?'replied':'failed');
      assert.equal(result.processing?.state,originalVisible?'completed':'failed');
      assert.equal(result.processing?.operationId,operationId);
      assert.equal(result.processing?.nativeTurnId,originalVisible?original.id:null);
      assert.equal(inspections,status==='systemError'||status==='idle'?1:2);
      assert.equal(starts,0);
      assert.ok(!(await pending(projectId)).some(record=>record.id===message.id));
      assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId)))?.phase,'blocked');
      assert.deepEqual(errors,[]);
    });
  }
});

test('direct ordinary processing INSERT cannot cross an active Task Run',async()=>{
  const c=await pool.connect();
  const isolatedSessionId=randomUUID();
  const taskId=randomUUID(),taskRevisionId=randomUUID(),basisId=randomUUID(),docId=randomUUID(),docRevisionId=randomUUID();
  const message={...item(),target:{kind:'owned' as const,sessionId:isolatedSessionId}};
  try{
    await seedFullSession(isolatedSessionId);
    await c.query('BEGIN');
    await c.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,adopted_revision_id,kind,status)
      VALUES($1,$2,'Task',1,$3,$3,'task','published')`,[projectId,docId,docRevisionId]);
    await c.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason,media_type,original_name,assets_manifest)
      VALUES($1,$2,$3,'Task body','markdown',repeat('a',64),'lead',now(),'fixed','text/markdown','task.md','[]'::jsonb)`,[projectId,docId,docRevisionId]);
    await c.query(`INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,actor_id,reason,created_at)
      VALUES($1,$2,$3,$4,'lead','adopt',now())`,[projectId,randomUUID(),docId,docRevisionId]);
    await c.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,kind,content_document_id,content_revision_id)
      VALUES($1,$2,1,$3,'Task','check',$6,'in_progress',NULL,$4,$5)`,[projectId,taskId,taskRevisionId,docId,docRevisionId,roleId]);
    await c.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,basis_set_id,actor_id,reason,created_at,kind,content_document_id,content_revision_id)
      VALUES($1,$2,$3,1,'Task','check',$7,'in_progress',$4,'lead','fixed',now(),NULL,$5,$6)`,
      [projectId,taskId,taskRevisionId,basisId,docId,docRevisionId,roleId]);
    await c.query('INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed) VALUES($1,$2,$3,$4,false)',
      [projectId,taskId,taskRevisionId,basisId]);
    await c.query(`INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id)
      VALUES($1,$2,$3,$4,$5,$6)`,[projectId,taskId,taskRevisionId,basisId,docId,docRevisionId]);
    await c.query('UPDATE basis_set SET sealed=true WHERE project_id=$1 AND task_id=$2 AND basis_set_id=$3',[projectId,taskId,basisId]);
    await c.query(`INSERT INTO session_message_schedule(project_id,session_id,must_yield_business,updated_at)
      VALUES($1,$2,true,now()) ON CONFLICT(project_id,session_id) DO UPDATE
      SET must_yield_business=true,updated_at=now()`,[projectId,isolatedSessionId]);
    const businessRunId=randomUUID();
    await c.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'Task input','hash','requested',1,'receiver',now(),now())`,
      [projectId,businessRunId,taskId,taskRevisionId,basisId,isolatedSessionId,randomUUID()]);
    assert.equal((await c.query('SELECT must_yield_business FROM session_message_schedule WHERE project_id=$1 AND session_id=$2',
      [projectId,isolatedSessionId])).rows[0]?.must_yield_business,true);
    await c.query(`UPDATE runtime_run SET state='dispatching',version=2,updated_at=now()
      WHERE project_id=$1 AND run_id=$2`,[projectId,businessRunId]);
    assert.equal((await c.query('SELECT must_yield_business FROM session_message_schedule WHERE project_id=$1 AND session_id=$2',
      [projectId,isolatedSessionId])).rows[0]?.must_yield_business,true);
    await c.query(`UPDATE runtime_run SET state='running',native_turn_id='business-turn',version=3,updated_at=now()
      WHERE project_id=$1 AND run_id=$2`,[projectId,businessRunId]);
    assert.equal((await c.query('SELECT must_yield_business FROM session_message_schedule WHERE project_id=$1 AND session_id=$2',
      [projectId,isolatedSessionId])).rows[0]?.must_yield_business,false);
    await c.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'sender','ordinary','queued',1,now(),now())`,[projectId,message.id,message.operationId,isolatedSessionId]);
    await assert.rejects(()=>c.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'receiver','dispatching',$6,1,now(),now())`,[projectId,randomUUID(),message.id,isolatedSessionId,randomUUID(),qualified]),
      /Session occupied by Task Run/);
    await c.query('ROLLBACK');
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
});

test('sender identity, same-project recipient and exact conversation grant fail closed',async()=>{
  const badTarget={type:'session.message.post' as const,projectId,operationId:randomUUID(),messageId:randomUUID(),
    target:{kind:'owned' as const,sessionId:randomUUID()},content:'Please clarify'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'sender',projectIds:[projectId],permissions:['task','document','session']},badTarget,now)),/Session not found/);
  const message=item();
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  const denied=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,enabled:false})});
  await assert.rejects(()=>denied.beginDispatch(projectId,message.id,randomUUID(),randomUUID(),qualified),/grant is unavailable/);
  assert.equal((await service.get(projectId,message.id)).state,'queued');
  assert.equal(await service.processing(projectId,message.id),null);
  const cancel={type:'session.message.cancel' as const,projectId,operationId:randomUUID(),messageId:message.id,
    expectedVersion:1,reason:'No longer needed'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'other',projectIds:[projectId],permissions:['task','document','session']},cancel,now)),/sender/);
  await uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'sender',projectIds:[projectId],permissions:['task','document','session']},cancel,now));
  assert.equal((await service.get(projectId,message.id)).state,'cancelled');
});

test('creator may message their Session, but only the granted worker may attest reading',async()=>{
  const ownedSessionId=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'lead',$8,$8)`,
    [projectId,ownedSessionId,roleId,grant.cwd,'thread-'+ownedSessionId,'native-'+ownedSessionId,randomUUID(),now]);
  const id=randomUUID();
  const post={type:'session.message.post' as const,projectId,operationId:randomUUID(),messageId:id,
    target:{kind:'owned' as const,sessionId:ownedSessionId},content:'Please explain the current state'};
  await uow.transaction(projectId,tx=>applySessionMessage(tx,{actorId:'lead',projectIds:[projectId],permissions:['task','document','session']},post,now));
  const workerService=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:ownedSessionId,senderActorId:'lead',receiverActorId:'worker',maxTurns:1})});
  await workerService.beginDispatch(projectId,id,randomUUID(),randomUUID(),qualified);
  await workerService.bindTurn(projectId,id,{id:'worker-turn',status:'inProgress'});
  await workerService.settle(projectId,id,{id:'worker-turn',status:'completed',completedAtUtc:now},'Explanation');
  const receipt={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId:id,
    stage:'read' as const,evidence:'Read the original question'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,
    {actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'],decisions:true},receipt,now)),/granted receiving actor/);
  await uow.transaction(projectId,tx=>applySessionMessage(tx,
    {actorId:'worker',projectIds:[projectId],permissions:['task','document','session']},receipt,now));
  assert.equal((await workerService.get(projectId,id)).readReceipt?.actorId,'worker');
  assert.equal((await workerService.processing(projectId,id))?.receiverActorId,'worker');
});

test('explicit pre-turn rejection releases occupancy and does not claim a native Turn or read receipt',async()=>{
  const isolatedSessionId=randomUUID();
  await seedFullSession(isolatedSessionId);
  const first={...item(),target:{kind:'owned' as const,sessionId:isolatedSessionId}},
    second={...item(),target:{kind:'owned' as const,sessionId:isolatedSessionId}};
  await uow.transaction(projectId,async tx=>{await tx.sessionMessages!.insertSessionMessage(first);await tx.sessionMessages!.insertSessionMessage(second);});
  const roomy=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:isolatedSessionId,maxTurns:10})});
  const before=await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(isolatedSessionId,'sender'));
  await roomy.beginDispatch(projectId,first.id,randomUUID(),randomUUID(),qualified);
  await roomy.failBeforeStart(projectId,first.id,'Native rejected full execution profile before turn/start');
  assert.equal((await roomy.get(projectId,first.id)).state,'failed');
  assert.equal((await roomy.processing(projectId,first.id))?.nativeTurnId,null);
  assert.equal(await uow.read(projectId,r=>r.sessionMessages!.countSessionMessageTurns(isolatedSessionId,'sender')),before);
  const receipt={type:'session.message.receipt' as const,projectId,operationId:randomUUID(),messageId:first.id,
    stage:'read' as const,evidence:'I saw it'};
  await assert.rejects(()=>uow.transaction(projectId,tx=>applySessionMessage(tx,
    {actorId:'receiver',projectIds:[projectId],permissions:['task','document','session']},receipt,now)),/bound running or settled native Turn/);
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(isolatedSessionId)))?.resumeMessageId,second.id);
  await reviewBlockedMessage(first.id,isolatedSessionId);
  await roomy.beginDispatch(projectId,second.id,randomUUID(),randomUUID(),qualified);
  await roomy.failBeforeStart(projectId,second.id,'Native rejected before turn/start');
});

test('unqualified current full execution profile keeps an ordinary message queued before any Turn',async()=>{
  // Another Session may retain an older blocked message. Qualification must be
  // checked for this recipient independently of that backlog and random UUID order.
  const earlier={...item(),senderActorId:'blocked-sender',createdAt:'2026-10-25T00:00:00.000Z'};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(earlier));
  const isolatedSessionId=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'receiver',$8,$8)`,
    [projectId,isolatedSessionId,roleId,grant.cwd,'thread-'+isolatedSessionId,'native-'+isolatedSessionId,randomUUID(),now]);
  const message={...item(),target:{kind:'owned' as const,sessionId:isolatedSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
  const roomy=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:isolatedSessionId,maxTurns:100})});
  let starts=0;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({
    available:false,reason:'Full execution profile has not been verified',fingerprint:null}),
    startConversationTurn:async()=>{starts++;throw new Error('must not start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service:roomy,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  const saved=await service.get(projectId,message.id);
  assert.equal(saved.state,'queued');assert.equal(saved.blockedReason,'Full execution profile has not been verified');
  assert.equal(await service.processing(projectId,message.id),null);assert.equal(starts,0);
});

test('reviewed exact message recovery request is durable, CAS-bound and one-shot',async()=>{
  const targetSessionId=randomUUID();await seedFullSession(targetSessionId);
  const local=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId})});
  const m={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  const p=await local.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified);
  await local.bindTurn(projectId,m.id,{id:'turn-'+m.id,status:'inProgress'});
  const before=await local.detail(projectId,m.id);
  const reviewer={actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  const sender={actorId:'sender',projectIds:[projectId],permissions:['task','document','session'] as ('task'|'document'|'session'|'management')[]};
  const workflow=new WorkflowService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const exact={projectId,messageId:m.id,sessionId:targetSessionId,processingId:p.id,nativeTurnId:'turn-'+m.id,
    expectedMessageVersion:before.message.version,expectedProcessingVersion:before.processing!.version,
    reason:'Review original in-progress native Turn before controlled recovery'};
  await assert.rejects(()=>workflow.execute(sender,{...exact,type:'session.message.interrupt',operationId:randomUUID()}),
    error=>(error as {code?:string}).code==='FORBIDDEN');
  const mismatch=await workflow.execute(reviewer,{...exact,nativeTurnId:'other-turn',
    type:'session.message.interrupt',operationId:randomUUID()});
  assert.equal(mismatch.status,'rejected');
  const check=await workflow.execute(reviewer,{...exact,type:'session.message.reconcile',operationId:randomUUID()});
  assert.equal(check.status,'applied');
  const op=randomUUID(),request={...exact,type:'session.message.interrupt' as const,operationId:op};
  const applied=await workflow.execute(reviewer,request);
  assert.equal(applied.status,'applied');
  assert.deepEqual(await workflow.execute(reviewer,request),applied);
  const requested=await local.detail(projectId,m.id);
  assert.equal(requested.processing?.interruptOperationId,op);
  assert.equal(requested.processing?.interruptAttemptedAt,null);
  assert.equal(await local.markInterruptAttempted(projectId,m.id,op,requested.processing!.version),true);
  assert.equal(await local.markInterruptAttempted(projectId,m.id,op,requested.processing!.version),false);
  const attempted=await local.detail(projectId,m.id);
  assert.ok(attempted.processing?.interruptAttemptedAt);
  const second=await workflow.execute(reviewer,{...exact,expectedProcessingVersion:attempted.processing!.version,
    type:'session.message.interrupt',operationId:randomUUID()});
  assert.equal(second.status,'rejected');
  await local.settle(projectId,m.id,{id:'turn-'+m.id,status:'interrupted',completedAtUtc:new Date().toISOString()},null);
  const final=await local.detail(projectId,m.id);
  assert.equal(final.message.state,'failed');
  assert.equal(final.processing?.interruptOperationId,op);
});

test('manual stop command requires exact old process start identities and fixed observations',()=>{
  const value={type:'session.message.manualStop',projectId,operationId:randomUUID(),messageId:randomUUID(),
    sessionId,processingId:randomUUID(),preflightId:randomUUID(),nativeTurnId:'turn-1',expectedMessageVersion:2,
    expectedProcessingVersion:3,oldCoordinatorPid:123,oldNativePid:456,
    oldCoordinatorStartIdentity:'start:coordinator',oldNativeStartIdentity:'start:native',
    exitEvidenceRef:'private://stop-manifest',exitEvidenceHash:'a'.repeat(64),
    observedNativeStatus:'inProgress',observedThreadStatus:'notLoaded',observedItemCount:0,
    observedItemIdsHash:'b'.repeat(64),reason:'Reviewed original Turn and stopped old host'};
  assert.equal(commandSchema.safeParse(value).success,true);
  for(const change of [{oldCoordinatorStartIdentity:''},{oldNativeStartIdentity:' '.repeat(2)},
    {oldNativePid:0},{observedItemCount:-1},{exitEvidenceHash:'bad'}])
    assert.equal(commandSchema.safeParse({...value,...change}).success,false);
});

test('a coordinator generation change after preview refuses the original manual stop transaction',async()=>{
  const first=randomUUID(),successor=randomUUID();
  await pool.query(`INSERT INTO coordinator_lease_epoch(singleton,nonce) VALUES(true,$1)
    ON CONFLICT(singleton) DO UPDATE SET nonce=EXCLUDED.nonce,acquired_at=now()`,[first]);
  const preview=await uow.read(projectId,r=>r.getProject());
  assert.equal(preview?.id,projectId);
  await pool.query('UPDATE coordinator_lease_epoch SET nonce=$1,acquired_at=now() WHERE singleton=true',[successor]);
  let applied=false;
  const guarded=leaseFencedUnitOfWork(uow,{nonce:first,canWrite:()=>true});
  await assert.rejects(guarded.transaction(projectId,async()=>{applied=true;}),
    /Coordinator lease generation changed/);
  assert.equal(applied,false);
});

test('manual stop evidence binds the original processing, preserves prior failure and cannot change',async()=>{
  const targetSessionId=randomUUID();await seedFullSession(targetSessionId);
  const local=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId,maxTurns:10})});
  const m={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  const processingId=randomUUID(),turn='original-'+m.id;
  await local.beginDispatch(projectId,m.id,processingId,randomUUID(),qualified);
  await local.bindTurn(projectId,m.id,{id:turn,status:'inProgress'});
  await local.markUnknown(projectId,m.id,'Original uncertain result');
  const before=await local.detail(projectId,m.id);
  const preflightId=await seedManualStopPreflight(m.id,processingId,targetSessionId,turn);
  const preflight=await uow.read(projectId,r=>r.sessionMessages!.getSessionMessageManualStopPreflight(m.id));
  assert.equal(preflight?.preflightId,preflightId);
  assert.equal(preflight?.capturedByActorId,'root-actor');
  assert.equal(preflight?.nativeThreadId,'thread-'+targetSessionId);
  assert.ok(Number.isFinite(Date.parse(preflight!.capturedAt)));
  assert.equal(createHash('sha256').update(preflight!.preStopEvidenceJson).digest('hex'),preflight!.preStopEvidenceHash);
  await assert.rejects(pool.query('UPDATE session_message_manual_stop_preflight SET host=$3 WHERE project_id=$1 AND message_id=$2',
    [projectId,m.id,'changed']),/immutable/);
  await assert.rejects(pool.query('DELETE FROM session_message_manual_stop_preflight WHERE project_id=$1 AND message_id=$2',
    [projectId,m.id]),/immutable/);
  const evidence:SessionMessageManualStopEvidence={projectId,messageId:m.id,processingId,sessionId:targetSessionId,
    nativeTurnId:turn,preflightId,operationId:randomUUID(),actorId:'reviewer',reason:'Verified original host stopped',
    priorFailure:before.processing!.failure,oldCoordinatorPid:123,oldNativePid:456,
    oldCoordinatorStartIdentity:'coordinator-start-1',oldNativeStartIdentity:'native-start-1',
    exitEvidenceRef:'private://manifest/original',exitEvidenceHash:'a'.repeat(64),
    observedNativeStatus:'inProgress',observedThreadStatus:'notLoaded',observedItemCount:0,
    observedItemIdsHash:'b'.repeat(64),recordedAt:new Date().toISOString()};
  assert.equal(await uow.read(projectId,r=>r.sessionMessages!.getSessionMessageManualStopEvidence(m.id)),null);
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessageManualStopEvidence(
    {...evidence,preflightId:randomUUID()})),/foreign key/);
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessageManualStopEvidence(
    {...evidence,sessionId:randomUUID()})),/foreign key/);
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessageManualStopEvidence(evidence));
  assert.deepEqual(await uow.read(projectId,r=>r.sessionMessages!.getSessionMessageManualStopEvidence(m.id)),evidence);
  assert.deepEqual(await local.detail(projectId,m.id),{...before,manualStop:evidence},'evidence insertion does not settle processing');
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessageManualStopEvidence(evidence)),/duplicate key/);
  const otherSessionId=randomUUID();await seedFullSession(otherSessionId);
  const other={...item(),target:{kind:'owned' as const,sessionId:otherSessionId}};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(other));
  const otherService=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:otherSessionId})});
  const otherProcessingId=randomUUID();await otherService.beginDispatch(projectId,other.id,otherProcessingId,randomUUID(),qualified);
  await otherService.bindTurn(projectId,other.id,{id:'other-'+other.id,status:'inProgress'});
  const otherPreflightId=await seedManualStopPreflight(other.id,otherProcessingId,otherSessionId,'other-'+other.id);
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessageManualStopEvidence({
    ...evidence,messageId:other.id,processingId:otherProcessingId,sessionId:otherSessionId,preflightId:otherPreflightId,
    nativeTurnId:'other-'+other.id})),/duplicate key/);
  await assert.rejects(pool.query('UPDATE session_message_manual_stop_evidence SET reason=$3 WHERE project_id=$1 AND message_id=$2',
    [projectId,m.id,'changed']),/immutable/);
  await assert.rejects(pool.query('DELETE FROM session_message_manual_stop_evidence WHERE project_id=$1 AND message_id=$2',
    [projectId,m.id]),/immutable/);
});

test('manual stop settles original processing, blocks the gate, and exact recovery clears a resolved pin',async()=>{
  const targetSessionId=randomUUID();await seedFullSession(targetSessionId);
  const local=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,sessionId:targetSessionId,maxTurns:10})});
  const first={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  const pinned={...item(),target:{kind:'owned' as const,sessionId:targetSessionId}};
  await uow.transaction(projectId,async tx=>{
    await tx.sessionMessages!.insertSessionMessage(first);
    await tx.sessionMessages!.insertSessionMessage(pinned);
  });
  const processingId=randomUUID(),turn='manual-stop-'+first.id;
  await local.beginDispatch(projectId,first.id,processingId,randomUUID(),qualified);
  await local.bindTurn(projectId,first.id,{id:turn,status:'inProgress'});
  await local.markUnknown(projectId,first.id,'Original unknown result');
  const preflightId=await seedManualStopPreflight(first.id,processingId,targetSessionId,turn);
  const before=await local.detail(projectId,first.id);
  const workflow=new WorkflowService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const reviewer={actorId:'reviewer',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  const sender={actorId:'sender',projectIds:[projectId],permissions:['task','document','session'] as ('task'|'document'|'session'|'management')[]};
  const stopped=await workflow.execute(reviewer,{type:'session.message.manualStop',projectId,operationId:randomUUID(),
    messageId:first.id,sessionId:targetSessionId,processingId,preflightId,nativeTurnId:turn,
    expectedMessageVersion:before.message.version,expectedProcessingVersion:before.processing!.version,
    oldCoordinatorPid:123,oldNativePid:456,oldCoordinatorStartIdentity:'old coordinator',
    oldNativeStartIdentity:'old native',exitEvidenceRef:'/private/stop-manifest.json',
    exitEvidenceHash:'a'.repeat(64),observedNativeStatus:'inProgress',observedThreadStatus:'notLoaded',
    observedItemCount:0,observedItemIdsHash:'b'.repeat(64),reason:'Reviewed original owner stop'});
  assert.equal(stopped.status,'applied');
  const detail=await local.detail(projectId,first.id);
  assert.equal(detail.processing?.state,'failed');assert.equal(detail.message.state,'failed');
  assert.equal(detail.manualStop?.priorFailure,'Original unknown result');
  let gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
  assert.equal(gate?.phase,'blocked');assert.equal(gate?.causeId,first.id);
  assert.equal(gate?.resumeMessageId,pinned.id);
  await workflow.execute(sender,{type:'session.message.cancel',projectId,operationId:randomUUID(),
    messageId:pinned.id,expectedVersion:1,reason:'Resolved queued follow-up before resuming'});
  const resumed=await workflow.execute(reviewer,{type:'runtime.session.recovery.resume',projectId,
    operationId:randomUUID(),sessionId:targetSessionId,expectedVersion:gate!.version,
    expectedCauseId:first.id,resumeMessageId:pinned.id,
    evidenceRef:`preflight:${preflightId}`,reason:'Original manual stop and cancelled pin reviewed'});
  assert.equal(resumed.status,'applied');
  gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(targetSessionId));
  assert.equal(gate?.phase,'open');assert.equal(gate?.resumeMessageId,null);
  assert.equal((await local.detail(projectId,first.id)).manualStop?.preflightId,preflightId);
});

test('049 migration preserves preexisting ordinary message and processing rows',async()=>{
  const legacySchema=`el_msg_legacy_${randomUUID().replaceAll('-','').slice(0,12)}`;
  const migrations=fileURLToPath(new URL('../migrations/',import.meta.url));
  const legacy=new pg.Client({connectionString:url,options:`-c search_path=${legacySchema}`});
  try{
    await runner({databaseUrl:url!,dir:migrations,migrationsTable:'pgmigrations',schema:legacySchema,
      createSchema:true,createMigrationsSchema:true,direction:'up',singleTransaction:true,count:48,log:()=>{}});
    await legacy.connect();
    const p=randomUUID(),s=randomUUID(),m=randomUUID(),processingId=randomUUID(),operationId=randomUUID();
    await legacy.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Legacy messages',$2)",[p,now]);
    await legacy.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
      state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp','project','danger-full-access','never','ready',1,$4,$5,$6,'receiver',$7,$7)`,
      [p,s,randomUUID(),'thread-'+s,'native-'+s,randomUUID(),now]);
    await legacy.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,
      content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'sender','Original content','failed',3,$5,$5)`,[p,m,randomUUID(),s,now]);
    await legacy.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,
      receiver_actor_id,state,native_turn_id,failure,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'receiver','failed','original-turn','Old uncertain reason',$6,4,$7,$7)`,
      [p,processingId,m,s,operationId,qualified,now]);
    const prior=(await legacy.query('SELECT to_jsonb(p) AS value FROM session_message_processing p WHERE project_id=$1 AND message_id=$2',[p,m])).rows[0].value;
    await migrate(url!,legacySchema);
    const after=(await legacy.query('SELECT to_jsonb(p) AS value FROM session_message_processing p WHERE project_id=$1 AND message_id=$2',[p,m])).rows[0].value;
    for(const [key,value] of Object.entries(prior))assert.deepEqual(after[key],value);
    assert.deepEqual((await legacy.query('SELECT state,content FROM session_message WHERE project_id=$1 AND message_id=$2',[p,m])).rows[0],
      {state:'failed',content:'Original content'});
    assert.equal((await legacy.query('SELECT count(*)::int AS n FROM session_message_manual_stop_evidence')).rows[0].n,0);
  }finally{
    await legacy.end().catch(()=>{});
    const cleanup=new pg.Client({connectionString:url});await cleanup.connect();
    try{await cleanup.query(`DROP SCHEMA "${legacySchema}" CASCADE`);}finally{await cleanup.end();}
  }
});

test('090 marks only the exact preexisting bounded-unread note and leaves similar reply text native',async()=>{
  const legacySchema=`el_msg_kind_${randomUUID().replaceAll('-','').slice(0,12)}`;
  const migrations=fileURLToPath(new URL('../migrations/',import.meta.url));
  const legacy=new pg.Client({connectionString:url,options:`-c search_path=${legacySchema}`});
  try{
    await runner({databaseUrl:url!,dir:migrations,migrationsTable:'pgmigrations',schema:legacySchema,
      createSchema:true,createMigrationsSchema:true,direction:'up',singleTransaction:true,count:75,log:()=>{}});
    await legacy.connect();
    const p=randomUUID(),s=randomUUID();
    await legacy.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Legacy response kinds',$2)",[p,now]);
    await legacy.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
      state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp','project','danger-full-access','never','ready',1,$4,$5,$6,'receiver',$7,$7)`,
      [p,s,randomUUID(),'thread-'+s,'native-'+s,randomUUID(),now]);
    const process=async(response:string)=>{
      const m=randomUUID();
      await legacy.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,
        content,state,version,created_at,updated_at)
        VALUES($1,$2,$3,'owned',$4,'sender','Legacy content','failed',2,$5,$5)`,[p,m,randomUUID(),s,now]);
      await legacy.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,
        receiver_actor_id,state,response,failure,read_only_policy_fingerprint,version,started_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'receiver','failed',$6,$7,$8,2,$9,$9)`,
        [p,randomUUID(),m,s,randomUUID(),response,'Legacy failure',qualified,now]);
      return m;
    };
    const exact=await process('（本轮已结束，但它的原生记录超过 50 页，回复没有在有界读取内读出；完整回复见该 Session 的原生会话记录。）');
    const similar=await process('我读过“回复没有在有界读取内读出”这句话，但这是用户的真实答复。');
    await migrate(url!,legacySchema);
    const kinds=(await legacy.query(`SELECT message_id,response_kind FROM session_message_processing
      WHERE project_id=$1 ORDER BY message_id`,[p])).rows;
    assert.equal(kinds.find(row=>row.message_id===exact)?.response_kind,'bounded_unread');
    assert.equal(kinds.find(row=>row.message_id===similar)?.response_kind,'native');
  }finally{
    await legacy.end().catch(()=>{});
    const cleanup=new pg.Client({connectionString:url});await cleanup.connect();
    try{await cleanup.query(`DROP SCHEMA "${legacySchema}" CASCADE`);}finally{await cleanup.end();}
  }
});

test('a failed Turn keeps its native error category on the processing record and on the gate it closes',async()=>{
  const roomy=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async()=>({...grant,maxTurns:1000})});
  const m=item();await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  await roomy.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified);
  await roomy.bindTurn(projectId,m.id,{id:'quota-turn-'+m.id,status:'inProgress'});
  await roomy.settle(projectId,m.id,{id:'quota-turn-'+m.id,status:'failed',completedAtUtc:now,
    error:{category:'quota_exhausted',providerCode:null,httpStatus:402,summary:'Model provider quota or balance exhausted (HTTP 402); the account owner must top up'}},null);
  const stored=(await pool.query('SELECT failure,failure_category FROM session_message_processing WHERE project_id=$1 AND message_id=$2',[projectId,m.id])).rows[0];
  assert.equal(stored.failure_category,'quota_exhausted');
  assert.match(stored.failure,/top up/);
  const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId));
  assert.equal(gate?.phase,'blocked');
  assert.equal(gate?.causeKind,'message');
  assert.equal(gate?.failureCategory,'quota_exhausted','the gate says why it is closed, not only that it is');
});

async function seedProviderSession(id:string,provider:'codex'|'claude'):Promise<void>{
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'receiver',$8,$8,$9)`,
    [projectId,id,roleId,grant.cwd,`thread-${id}`,'native-'+id,randomUUID(),now,provider]);
}
const failTurn=async(svc:SessionMessageService,session:string,turnId:string,message?:string,codexErrorInfo?:string)=>{
  const m=item();m.target={kind:'owned',sessionId:session};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  await svc.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified);
  await svc.bindTurn(projectId,m.id,{id:turnId,status:'inProgress'});
  await svc.settle(projectId,m.id,{id:turnId,status:'failed',completedAtUtc:now,
    ...(message ? {error:turnFailure({message,codexErrorInfo},new Date(now))} : {})},null);
  return m;
};
const holds=async(provider:string)=>(await pool.query('SELECT * FROM runtime_provider_hold WHERE project_id=$1 AND provider=$2 ORDER BY opened_at',[projectId,provider])).rows;

test('a quota failure pauses the provider: other Sessions of it stay queued without failing, another provider runs, one release frees all',async()=>{
  // An earlier test in this file already opened a codex hold; start from a free provider.
  await pool.query("UPDATE runtime_provider_hold SET state='released',released_at=now(),released_by='test-setup' WHERE project_id=$1 AND state='held'",[projectId]);
  const [a1,a2,a3,c1]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  await seedProviderSession(a1,'codex');await seedProviderSession(a2,'codex');await seedProviderSession(a3,'codex');await seedProviderSession(c1,'claude');
  const svc=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async(_item,session)=>({...grant,sessionId:session.id,maxTurns:1000})});
  const workflow=new WorkflowService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
  const reviewer={actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};

  // 1. The first 402 closes that Session's gate and opens one hold for the provider.
  const before=new Date(now);
  const deadline=new Date(before.getFullYear(),before.getMonth(),before.getDate()+(before.getHours()>=18?1:0),18).toISOString();
  const first=await failTurn(svc,a1,'quota-1','You’ve hit your usage limit. Try again at 6:00 PM.', 'usageLimitExceeded');
  const hold=(await holds('codex')).find(h=>h.state==='held')!;
  assert.equal(hold.state,'held');assert.equal(hold.category,'quota_exhausted');
  assert.equal(hold.cause_session_id,a1);assert.equal(hold.cause_message_id,first.id);
  assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(a1)))?.phase,'blocked');

  // 2. Later messages to other Sessions of that provider are held, not failed; no gate closes.
  const queued=[a2,a3].map(session=>{const m=item();m.target={kind:'owned',sessionId:session};return m;});
  for(const m of queued)await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  for(const m of queued){
    await assert.rejects(()=>svc.preflightDispatch(projectId,m.id),{code:'PROVIDER_HELD',message:/额度不足.*新消息照常保存排队/});
    await assert.rejects(()=>svc.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified),{code:'PROVIDER_HELD'});
    assert.equal((await svc.get(projectId,m.id)).state,'queued','the message waits, it does not fail');
  }
  for(const session of [a2,a3])assert.equal((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(session)))?.phase,'open','no gate closes one by one');
  await assert.rejects(()=>uow.transaction(projectId,tx=>tx.recovery!.assertStartupAllowed(a2,'run',randomUUID())),{code:'PROVIDER_HELD'},'a Run reservation is held by the same fence');
  assert.equal((await holds('codex')).filter(h=>h.state==='held').length,1,'one hold, however many Sessions are affected');
  const impact=await uow.read(projectId,r=>r.recovery!.providerHoldImpact(hold.hold_id));
  assert.deepEqual(impact.filter(i=>i.sessionId===a1).map(i=>i.blockedByQuotaFailure),[true]);
  assert.deepEqual(impact.filter(i=>[a2,a3].includes(i.sessionId)).map(i=>i.queuedMessages),[1,1]);

  // 3. Another provider is not paused.
  const other=item();other.target={kind:'owned',sessionId:c1};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(other));
  await svc.preflightDispatch(projectId,other.id);
  assert.ok(await svc.beginDispatch(projectId,other.id,randomUUID(),randomUUID(),qualified),'a claude Session still starts');
  assert.equal((await holds('claude')).length,0);

  // 5. The list shows what is paused and what waits; release frees the provider and resumes the blocked Session in one decision.
  const listing=await workflow.listProviderHolds(reviewer,projectId);
  assert.equal(listing.items[0]?.state,'held');assert.equal(listing.items[0]?.impact.filter(i=>[a2,a3].includes(i.sessionId)).reduce((n,i)=>n+i.queuedMessages,0),2);
  assert.ok(listing.items[0]!.queuedMessages>=2);
  assert.equal(listing.items[0]!.quotaResetAt,deadline);
  assert.equal(listing.items[0]!.quotaResetText,"6:00 PM");
  // The release names the hold that was read: another hold's ID is refused before anything is released.
  const wrongHold=await workflow.execute(reviewer,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:'codex',
    holdId:randomUUID(),expectedVersion:1,evidenceRef:'ops://wrong',reason:'wrong hold'});
  assert.equal(wrongHold.status,'rejected');assert.equal((wrongHold as {code:string}).code,'PROVIDER_HOLD_CHANGED');
  assert.equal((await holds('codex')).filter(h=>h.state==='held').length,1,'nothing was released');
  const release=await workflow.execute(reviewer,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:'codex',
    holdId:hold.hold_id,expectedVersion:1,evidenceRef:'ops://balance-topped-up',reason:'Account balance restored'});
  assert.equal(release.status,'applied',JSON.stringify(release));
  const released=(await holds('codex')).find(h=>h.released_by==='lead')!;
  assert.equal(released.state,'released');assert.equal(released.released_by,'lead');
  assert.ok(released.release_summary.resumed.includes(a1),'the Session closed by the 402 is resumed');
  assert.ok(!released.release_summary.resumed.some((id:string)=>[a2,a3,c1].includes(id)),'Sessions whose gate the hold did not close are untouched');assert.deepEqual(released.release_summary.skipped,[]);
  assert.notEqual((await uow.read(projectId,r=>r.recovery!.getRecoveryGate(a1)))?.phase,'blocked');
  assert.equal((await uow.read(projectId,r=>r.recovery!.listRecoveryDecisions(a1)))?.length,1,'the Session keeps its own recovery decision record');
  // 6. After release the held messages start normally.
  for(const m of queued){
    await svc.preflightDispatch(projectId,m.id);
    assert.ok(await svc.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),qualified));
  }
  const again=await workflow.execute(reviewer,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:'codex',
    holdId:hold.hold_id,expectedVersion:1,evidenceRef:'ops://again',reason:'again'});
  assert.equal(again.status,'rejected');assert.equal((again as {code:string}).code,'PROVIDER_NOT_HELD','a second release finds nothing held');
  const next=await failTurn(svc,a1,'quota-2','402 Payment Required: Insufficient Balance');
  const history=await workflow.listProviderHolds(reviewer,projectId);
  assert.equal(history.items.find(h=>h.causeMessageId===next.id)?.quotaResetAt,null);
  assert.equal(history.items.find(h=>h.causeMessageId===next.id)?.quotaResetText,null);
  assert.equal(history.items.find(h=>h.id===hold.hold_id)?.quotaResetAt,deadline);
});

test('only quota and authentication failures hold a provider',async()=>{
  const [k1,k2,k3]=[randomUUID(),randomUUID(),randomUUID()];
  await seedProviderSession(k1,'claude');await seedProviderSession(k2,'claude');await seedProviderSession(k3,'claude');
  const svc=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
    grantFor:async(_item,session)=>({...grant,sessionId:session.id,maxTurns:1000})});
  await failTurn(svc,k1,'conn-1','connection reset');
  await failTurn(svc,k2,'plain-1');
  assert.equal((await holds('claude')).length,0,'a lost connection or an unclassified failure holds nothing');
  await failTurn(svc,k3,'auth-1','401 Unauthorized');
  const [hold]=await holds('claude');
  assert.equal(hold.category,'authentication_failed');
});
