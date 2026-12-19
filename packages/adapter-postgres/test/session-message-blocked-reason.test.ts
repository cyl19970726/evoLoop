// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import pg from 'pg';
import { migrate, PostgresUnitOfWork } from '../src/index.ts';
import { SessionMessageService } from '@evoloop/core/session-messages';
import { SessionSteerLock } from '../../../apps/coordinator/src/runtime/session-steer-lock.ts';
import { SessionMessagePump } from '../../../apps/coordinator/src/session-messages/pump.ts';
import { sessionMessageCanStart } from '../../../apps/coordinator/src/session-messages/scheduling.ts';
import type { WorkflowService } from '@evoloop/core';
import type { AuthConfig, Principal } from '@evoloop/contracts';
import { RuntimeLocalBusyError, RuntimeUnknownError } from '@evoloop/adapter-codex-app-server';
import { loadIntegrations } from '../../../apps/coordinator/src/configuration.ts';
import { createCommunicationAuthority } from '../../../apps/coordinator/src/session-messages/communication.ts';
import type { SessionMessageRecord, SessionMessageDispatchGrant } from '@evoloop/contracts/session-messages';

const url=process.env.TEST_DATABASE_URL;
if(!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error('blocked reason regression requires a dedicated evoLoop test database');
const schema=`el_blocked_${randomUUID().replaceAll('-','').slice(0,16)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const uow=new PostgresUnitOfWork(pool);
const projectId=randomUUID(),sessionId=randomUUID(),roleId=randomUUID(),messageId=randomUUID(),now='2026-10-26T00:00:00.000Z';
const principal:Principal={actorId:'reader',projectIds:[projectId],permissions:['task','document','session','management'],decisions:true};
const baseGrant:SessionMessageDispatchGrant={projectId,sessionId,senderActorId:'sender',receiverRoleId:roleId,
  receiverActorId:'receiver',cwd:'/tmp/evoloop-blocked-reason',maxTurns:3,enabled:true};
let currentGrant:SessionMessageDispatchGrant|null=baseGrant;
const service=new SessionMessageService({uow,clock:{now:()=>new Date().toISOString()},ids:{next:randomUUID},
  grantFor:async()=>currentGrant});
const message:SessionMessageRecord={projectId,id:messageId,operationId:randomUUID(),target:{kind:'owned',sessionId},
  senderActorId:'sender',content:'What changed?',context:null,replyToMessageId:null,state:'queued',version:1,
  blockedReason:null,readReceipt:null,createdAt:now,updatedAt:now};

before(async()=>{
  await migrate(url!,schema);
  await pool.query('INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)',[projectId,'Blocked reason test',now]);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,'receiver',$8,$8)`,
    [projectId,sessionId,roleId,baseGrant.cwd,`thread-${sessionId}`,`native-${sessionId}`,randomUUID(),now]);
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(message));
});
after(async()=>{await pool.end();const c=new pg.Client({connectionString:url});await c.connect();
  try{await c.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await c.end();}});

test('stable blockers do not churn message revisions, observation head or journal; eligibility clears only at dispatch',async()=>{
  let readyQueue=false,configured=true,qualified=false,reason='Full execution profile is not verified';
  let starts=0,historyReads=0,qualifications=0,registrations=0;
  const errors:unknown[]=[];
  const native:{isReady:()=>boolean;registerBinding:()=>Promise<void>;qualifyConversationThread?:()=>Promise<{available:boolean;reason:string;fingerprint:string|null}>;
    startConversationTurn:()=>Promise<{id:string;status:string}>;listTurns:()=>Promise<{data:Array<{id:string;status:string;completedAtUtc:null}>;nextCursor:null}>;
    listItems:()=>Promise<{data:unknown[];nextCursor:null}>}={
      isReady:()=>true,registerBinding:async()=>{registrations++;},
      qualifyConversationThread:async()=>{qualifications++;return{available:qualified,reason,fingerprint:qualified?'a'.repeat(64):null};},
      startConversationTurn:async()=>{starts++;return{id:'fixture-native-turn',status:'inProgress'};},
      listTurns:async()=>{historyReads++;return{data:[{id:'fixture-native-turn',status:'inProgress',completedAtUtc:null}],nextCursor:null};},
      listItems:async()=>{historyReads++;return{data:[],nextCursor:null};},
    };
  const qualify=native.qualifyConversationThread;
  const queueId=randomUUID(),entryId=randomUUID();
  const workflow={listResidentQueues:async()=>readyQueue?[{id:queueId,version:1,adoptedVersion:1,actorId:'lead',entries:[
    {id:entryId,sessionId,state:'queued',holdCode:null,dependsOn:[],position:0}]}]:[]} as unknown as WorkflowService;
  const scheduler=sessionMessageCanStart({workflow,service,principals:async()=>[principal],onError:e=>errors.push(e)});
  const canStart=async(item:SessionMessageRecord)=>{
    if(!configured){await service.noteBlocked(item.projectId,item.id,'Ordinary message dispatch is disabled');return false;}
    return scheduler(item);
  };
  const pump=new SessionMessagePump({service,runtime:()=>native,projects:async()=>[projectId],canStart,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e)});
  const snapshot=async()=>{
    const m=await service.get(projectId,messageId);
    const head=(await pool.query('SELECT sequence FROM session_observation_head WHERE project_id=$1',[projectId])).rows[0]?.sequence;
    const changes=(await pool.query(`SELECT count(*)::int AS n FROM session_observation_change
      WHERE project_id=$1 AND message_id=$2 AND source_table='session_message'`,[projectId,messageId])).rows[0]?.n;
    return {state:m.state,version:m.version,updatedAt:m.updatedAt,blockedReason:m.blockedReason,
      readReceipt:m.readReceipt,head:String(head),changes};
  };
  const stable=async(expected:string)=>{
    const first=await snapshot();assert.equal(first.state,'queued');assert.equal(first.blockedReason,expected);
    assert.equal(first.readReceipt,null);
    await pump.tick();await pump.tick();await pump.tick();
    assert.deepEqual(await snapshot(),first,'repeated ticks must not rewrite an unchanged blocked reason or journal');
    assert.equal(await service.processing(projectId,messageId),null);
    assert.equal(starts,0);assert.equal(historyReads,0);assert.deepEqual(errors,[]);
  };
  await pump.tick();await stable('Full execution profile is not verified');
  let prior=await snapshot();reason='Full execution profile verification changed';await pump.tick();
  let changed=await snapshot();assert.equal(changed.version,prior.version+1);assert.equal(changed.changes,prior.changes+1);
  assert.equal(BigInt(changed.head),BigInt(prior.head)+1n);await stable(reason);

  prior=await snapshot();currentGrant=null;const beforeGrantQualification=qualifications;await pump.tick();
  changed=await snapshot();assert.equal(changed.version,prior.version+1);assert.equal(changed.changes,prior.changes+1);
  assert.equal(BigInt(changed.head),BigInt(prior.head)+1n);
  assert.match(changed.blockedReason??'',/grant is unavailable/);assert.equal(qualifications,beforeGrantQualification);
  await stable(changed.blockedReason!);

  currentGrant=baseGrant;configured=false;
  prior=await snapshot();await pump.tick();changed=await snapshot();
  assert.equal(changed.version,prior.version+1);assert.equal(changed.changes,prior.changes+1);
  assert.equal(BigInt(changed.head),BigInt(prior.head)+1n);
  assert.equal(changed.blockedReason,'Ordinary message dispatch is disabled');
  assert.equal(qualifications,beforeGrantQualification);await stable(changed.blockedReason!);

  configured=true;native.qualifyConversationThread=undefined;
  prior=await snapshot();await pump.tick();changed=await snapshot();
  assert.equal(changed.version,prior.version+1);assert.equal(changed.changes,prior.changes+1);
  assert.equal(BigInt(changed.head),BigInt(prior.head)+1n);
  assert.equal(changed.blockedReason,'EXECUTION_PROFILE_UNVERIFIED: Native Session execution profile verification is unavailable');
  assert.equal(qualifications,beforeGrantQualification);await stable(changed.blockedReason!);

  native.qualifyConversationThread=qualify;
  await pool.query(`INSERT INTO session_message_schedule(project_id,session_id,must_yield_business,updated_at)
    VALUES($1,$2,true,$3)`,[projectId,sessionId,now]);
  readyQueue=true;prior=await snapshot();await pump.tick();changed=await snapshot();
  assert.equal(changed.version,prior.version+1);assert.equal(changed.changes,prior.changes+1);
  assert.equal(BigInt(changed.head),BigInt(prior.head)+1n);
  assert.equal(changed.blockedReason,'Waiting for one ready Task turn after the previous ordinary message');
  assert.equal(qualifications,beforeGrantQualification);await stable(changed.blockedReason!);

  readyQueue=false;qualified=true;prior=await snapshot();await pump.tick();changed=await snapshot();
  assert.equal(changed.state,'processing');assert.equal(changed.version,prior.version+1);
  assert.equal(changed.blockedReason,null);assert.equal(changed.changes,prior.changes+1);
  assert.equal(starts,1);assert.equal((await service.processing(projectId,messageId))?.nativeTurnId,'fixture-native-turn');
  await pump.tick();await pump.tick();assert.equal(starts,1,'same message cannot start a second native Turn');
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM session_message_processing
    WHERE project_id=$1 AND message_id=$2`,[projectId,messageId])).rows[0]?.n,1);
  assert.deepEqual(errors,[]);
  assert.ok(registrations>0);assert.ok(historyReads>0);
});

// Exercise the production grant resolver: a named recipient with an explicit grant,
// a requirements sender addressing a business Session, and a member addressing its Leader.
const receiverKinds = ['named-agent', 'business-session', 'leader'] as const;
async function prepareMessage(receiver:typeof receiverKinds[number]) {
  const projectId = randomUUID(), sessionId = randomUUID(), roleId = randomUUID();
  const target = { kind: 'owned' as const, sessionId };
  const item = { ...message, projectId, id: randomUUID(), operationId: randomUUID(), target };
  const cwd = baseGrant.cwd;
  await pool.query('INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)', [projectId, receiver, now]);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,
    approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$6,$7,$8,$9,$9)`,
    [projectId, sessionId, roleId, cwd, randomUUID(), randomUUID(), randomUUID(), receiver, now]);
  await uow.transaction(projectId, tx => tx.sessionMessages!.insertSessionMessage(item));

  const identities: AuthConfig = [item.senderActorId, receiver].map(actorId => ({
    actorId, token: randomUUID(), projectIds: [projectId], identityKind: 'agent', permissions: ['task','session'],
    ...(actorId === 'leader' ? { senderClass: 'leader' as const } :
      receiver === 'business-session' ? { senderClass: actorId === receiver ? 'session' as const : 'requirements' as const } : {}),
  }));
  const config = await loadIntegrations(undefined, { allowedRoots: null });
  config.sessionMessages = { enabled: true, pollIntervalMs: 1000, grants: receiver === 'named-agent' ?
    [{ ...baseGrant, projectId, sessionId, receiverRoleId: roleId, receiverActorId: receiver, senderKind: 'local', maxTurns: 1 }] : [] };
  config.residentQueue = { enabled: true, pollIntervalMs: 1000, actionGrants: [],
    roleActors: receiver === 'named-agent' ? [] : [{ projectId, roleId, actorId: receiver }] };
  const authority = createCommunicationAuthority(async () => config, async () => identities);
  const makeService = () => new SessionMessageService({ uow, ids: { next: randomUUID }, clock: { now: () => new Date().toISOString() },
    grantFor: (m, s, r) => authority.ordinaryGrant(r, { projectId, sender: m.senderActorId, action: 'message' }, s) });
  return {projectId,sessionId,item,makeService};
}

for (const receiver of receiverKinds) {
  for (const outcome of ['local busy', 'ready', 'write unconfirmed', 'busy then write unconfirmed'] as const) {
    test(`${receiver}: ${outcome} preserves the original dispatch across pump restart`, async () => {
      const {projectId,item,makeService}=await prepareMessage(receiver);
      const local=makeService();
      const busyFirst=outcome==='local busy'||outcome==='busy then write unconfirmed';
      const uncertain=outcome==='write unconfirmed'||outcome==='busy then write unconfirmed';
      const attempts: string[] = [], writes: string[] = [], errors: unknown[] = [];
      const turn = { id: randomUUID(), status: 'inProgress' };
      const makePump = () => new SessionMessagePump({ service: local, projects: async () => [projectId],
        canWrite: () => true, canStart: async () => true, onError: e => errors.push(e), pollIntervalMs: 1000,
        runtime: () => ({
          isReady: () => true, registerBinding: async () => {},
          qualifyConversationThread: async () => ({ available: true, fingerprint: 'a'.repeat(64), reason: '' }),
          startConversationTurn: async (_binding, input, operation) => {
            assert.ok(input.includes(operation));
            attempts.push(operation);
            if (busyFirst && attempts.length === 1) throw new RuntimeLocalBusyError('turn/start', 'thread busy');
            writes.push(operation);
            if (uncertain) throw new RuntimeUnknownError('turn/start', 1, 'reply lost');
            return turn;
          },
          listTurns: async () => ({ data: writes.length && !uncertain ? [turn] : [], nextCursor: null }),
          listItems: async () => ({ data: [], nextCursor: null }),
        }) });
      await makePump().tick();
      const first = await local.detail(projectId, item.id);
      assert.deepEqual(errors, []);
      const original = first.processing;
      assert.ok(original, "dispatch must reserve a processing row");
      assert.equal(original.receiverActorId, receiver);
      assert.deepEqual(attempts, [original.operationId]);
      if (busyFirst) {
        assert.deepEqual(writes, []);
        assert.equal(original.state, 'dispatching');
        assert.equal(original.nativeTurnId, null);
      } else {
        assert.equal(original.state, outcome === 'ready' ? 'running' : 'unknown');
        assert.deepEqual(writes, [original.operationId]);
      }
      const restarted = makePump();
      await restarted.tick();
      await restarted.tick();
      if(outcome==='busy then write unconfirmed'){
        const recovered=makeService();
        assert.equal(await recovered.noteDispatchRetry(projectId,item.id,original.operationId,first.message.blockedReason!,null),false);
        await restarted.tick();
      }
      const last = await local.detail(projectId, item.id);
      assert.deepEqual(errors, []);
      assert.equal(last.message.operationId, item.operationId);
      assert.equal(last.processing?.id, original.id);
      assert.equal(last.processing?.operationId, original.operationId);
      assert.equal(last.processing?.state, uncertain ? 'unknown' : 'running');
      assert.equal(last.message.state, uncertain ? 'unknown' : 'processing');
      assert.equal(last.processing?.nativeTurnId, uncertain ? null : turn.id);
      assert.deepEqual(writes, [original.operationId]);
      assert.deepEqual(attempts, busyFirst ? [original.operationId, original.operationId] : [original.operationId]);
      if (busyFirst) {
        assert.match(first.message.blockedReason ?? '', /^SESSION_INPUT_BUSY/);
        if(!uncertain)assert.equal(last.message.blockedReason,null);
        else assert.doesNotMatch(last.message.blockedReason??'',/^SESSION_INPUT_BUSY/);
      }
    });
  }
}

for(const receiver of receiverKinds){
  for(const busyAttempt of [1,2]){
    test(`${receiver}: successor reads history while busy receipt ${busyAttempt} is waiting to commit`,async()=>{
      const {projectId,sessionId,item,makeService}=await prepareMessage(receiver);
      const originalService=makeService(),successorService=makeService();
      const lock=new SessionSteerLock();
      const saving=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
      const note=originalService.noteDispatchRetry.bind(originalService);
      let busyReceipts=0;
      originalService.noteDispatchRetry=async(...args)=>{
        if(args[3].startsWith('SESSION_INPUT_BUSY:')&&++busyReceipts===busyAttempt){
          saving.resolve();
          await release.promise;
        }
        return note(...args);
      };

      const attempts:string[]=[],writes:string[]=[],bindings:string[]=[],errors:unknown[]=[];
      for(const service of [originalService,successorService]){
        const bind=service.bindTurn.bind(service);
        service.bindTurn=async(...args)=>{await bind(...args);bindings.push(args[2].id);};
      }
      const turn={id:randomUUID(),status:'inProgress'};
      let historyReads=0,owner=originalService;
      const runtime={isReady:()=>true,registerBinding:async()=>{},
        qualifyConversationThread:async()=>({available:true,fingerprint:'a'.repeat(64),reason:''}),
        startConversationTurn:async(_binding:unknown,input:string,operation:string)=>{
          assert.ok(input.includes(operation));
          attempts.push(operation);
          if(attempts.length<=busyAttempt)throw new RuntimeLocalBusyError('turn/start','thread busy');
          writes.push(operation);
          return turn;
        },
        listTurns:async()=>{historyReads++;return {data:writes.length?[turn]:[],nextCursor:null};},
        listItems:async()=>({data:[],nextCursor:null})};
      const pump=(service:SessionMessageService)=>new SessionMessagePump({service,lock,runtime:()=>runtime,
        projects:async()=>[projectId],canWrite:()=>service===owner,canStart:async()=>true,
        pollIntervalMs:1000,onError:error=>errors.push(error)});

      const first=pump(originalService);
      if(busyAttempt===2)await first.tick();
      const pending=first.tick();
      await saving.promise;
      const before=await originalService.detail(projectId,item.id);
      const original=before.processing!;
      const successor=pump(successorService);
      try{
        first.stop();
        owner=successorService;
        await successor.tick();
        assert.equal(historyReads,1);
        assert.deepEqual(writes,[]);
        assert.deepEqual(bindings,[]);
      }finally{release.resolve();await pending;}

      const busy=await successorService.detail(projectId,item.id);
      assert.match(busy.message.blockedReason??'',/^SESSION_INPUT_BUSY:/);
      assert.equal(busy.processing?.state,'dispatching');
      assert.equal(busy.processing?.nativeTurnId,null);
      await Promise.all([successor.tick(),pump(successorService).tick()]);
      await successor.tick();
      const end=await successorService.detail(projectId,item.id);
      assert.deepEqual([end.message.operationId,end.processing?.id,end.processing?.operationId,end.processing?.receiverActorId],
        [item.operationId,original.id,original.operationId,receiver]);
      assert.deepEqual([end.message.state,end.processing?.state,end.processing?.nativeTurnId],['processing','running',turn.id]);
      assert.deepEqual(writes,[original.operationId]);
      assert.deepEqual(bindings,[turn.id]);
      assert.deepEqual(attempts,Array(busyAttempt+1).fill(original.operationId));
      const gate=await uow.read(projectId,r=>r.recovery!.getRecoveryGate(sessionId));
      assert.equal(gate?.phase,'open');
      assert.deepEqual(errors,[]);
    });
  }
}
