// After a model provider said no, the instance gets itself going again: a message the provider had no room for goes back to the queue, and a
// spent quota is tried once at its reset time and released only by an answer. A person can still release at any time.
import "../../../scripts/test-database-guard.mjs";
import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { after,before,beforeEach,test } from 'node:test';
import pg from 'pg';
import { WorkflowService } from '@evoloop/core';
import { SessionMessageService } from '@evoloop/core/session-messages';
import { turnFailure } from '@evoloop/adapter-codex-app-server';
import { PROVIDER_PROBE_MAX_ATTEMPTS,PROVIDER_RECOVERY_ACTOR,RATE_LIMITED_GATE_WAIT_MS,RATE_LIMIT_RETRY_DELAYS_MS } from '@evoloop/contracts/provider-hold';
import type { ProviderProbeResult } from '@evoloop/contracts/runtime';
import type { SessionMessageRecord } from '@evoloop/contracts/session-messages';
import { migrate,PostgresUnitOfWork } from '../src/index.ts';
import { SessionMessagePump } from '../../../apps/coordinator/src/session-messages/pump.ts';
import { ProviderRecoveryPump } from '../../../apps/coordinator/src/provider-recovery/pump.ts';

const url=process.env.TEST_DATABASE_URL!;
const schema=`el_recover_${randomUUID().replaceAll('-','').slice(0,16)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const uow=new PostgresUnitOfWork(pool);
const roleId=randomUUID(),cwd='/tmp/evoloop-recovery-test',start=Date.parse('2026-12-17T14:07:00.000Z');
let projectId='',time=start;
const clock={now:()=>new Date(time).toISOString()};
const service=new SessionMessageService({uow,clock,ids:{next:randomUUID},grantFor:async(m,session)=>({projectId:m.projectId,sessionId:session.id,
  senderActorId:'sender',receiverRoleId:roleId,receiverActorId:'receiver',cwd,maxTurns:1000,enabled:true})});
const workflow=new WorkflowService({uow,clock,ids:{next:randomUUID},hasher:{hash:value=>createHash('sha256').update(value).digest('hex')}});
const FULL='You’ve hit your usage limit. ChatGPT: Codex is at capacity, please try again later (rate limited: not asked again before 06:14 UTC-8), or try again at 6:14 AM.';
const SPENT={category:'quota_exhausted' as const,providerCode:'usageLimitExceeded',httpStatus:null,summary:'Model provider quota or balance exhausted',quotaResetText:'6:00 PM',quotaResetAt:new Date(start+3*3600_000).toISOString()};

before(async()=>{await migrate(url,schema);});
beforeEach(async()=>{
  projectId=randomUUID();time=start;
  await pool.query('INSERT INTO project(project_id,title,created_at) VALUES($1,$2,$3)',[projectId,'Recovery test',clock.now()]);
});
after(async()=>{
  await pool.end();
  const c=new pg.Client({connectionString:url});await c.connect();
  try{await c.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await c.end();}
});

async function session():Promise<string>{
  const id=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,model,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never','gpt-6-sol','ready',1,$5,$6,$7,'receiver',$8,$8)`,
    [projectId,id,roleId,cwd,`thread-${id}`,'native-'+id,randomUUID(),clock.now()]);
  return id;
}
async function send(sessionId:string,content='Please do it'):Promise<SessionMessageRecord>{
  const m:SessionMessageRecord={projectId,id:randomUUID(),operationId:randomUUID(),target:{kind:'owned',sessionId},senderActorId:'sender',content,
    context:null,replyToMessageId:null,state:'queued',version:1,blockedReason:null,readReceipt:null,createdAt:clock.now(),updatedAt:clock.now()};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  return m;
}
let turns=0;
async function failTurn(m:SessionMessageRecord,error:Parameters<SessionMessageService['settle']>[2]['error']):Promise<string>{
  const id=`turn-${++turns}`;
  await service.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),'a'.repeat(64));
  await service.bindTurn(projectId,m.id,{id,status:'inProgress'});
  await service.settle(projectId,m.id,{id,status:'failed',completedAtUtc:clock.now(),error},null);
  return id;
}
const full=()=>turnFailure({message:FULL,codexErrorInfo:'usageLimitExceeded'},new Date(time));
const gate=(id:string)=>uow.read(projectId,r=>r.recovery!.getRecoveryGate(id));
const holds=()=>uow.read(projectId,r=>r.recovery!.listProviderHolds(20));
const probes=async()=>(await pool.query('SELECT attempt,outcome,failure_category,model FROM runtime_provider_hold_probe WHERE project_id=$1 ORDER BY attempt',[projectId])).rows;
function recovery(probe:()=>Promise<ProviderProbeResult|null>,canStart=async()=>true){
  const asked:{provider:string;model:string|null}[]=[];
  const pump=new ProviderRecoveryPump({pool,projects:async()=>[projectId],canStart,now:()=>new Date(time),nextId:randomUUID,
    probe:async(provider,model)=>{asked.push({provider,model});return probe();},execute:async(principal,command)=>{const r=await workflow.execute(principal,command);assert.equal(r.status,'applied',JSON.stringify(r));return r;},
    onError:error=>{throw error;}});
  return {asked,tick:()=>pump.tick()};
}
const refused=async():Promise<ProviderProbeResult>=>({outcome:'refused',failure:{...SPENT,quotaResetAt:null,quotaResetText:null}});

test('a service without room: the message goes back to the queue, no pause opens, no gate closes, and it runs when there is room',async()=>{
  const s=await session(),m=await send(s);
  const firstTurn=await failTurn(m,full());
  const waiting=await service.get(projectId,m.id);
  assert.equal(waiting.state,'queued');
  assert.equal(waiting.retryAt,new Date(time+RATE_LIMIT_RETRY_DELAYS_MS[0]!).toISOString());
  assert.match(waiting.blockedReason??'',/^RATE_LIMITED: .*第 1 次/);
  assert.deepEqual(await holds(),[],'a full service is not a spent account');
  assert.equal((await gate(s))?.phase??'open','open');
  // The refused Turn stays on record, whole.
  const kept=(await pool.query('SELECT attempt,native_turn_id,failure_category,processing FROM session_message_rate_limited_attempt WHERE message_id=$1',[m.id])).rows;
  assert.equal(kept.length,1);assert.equal(kept[0].native_turn_id,firstTurn);assert.equal(kept[0].failure_category,'rate_limited');
  assert.equal(kept[0].processing.native_turn_id,firstTurn);
  // The pump sends nothing before the time, and then sends the same message with a word that this is another try.
  const inputs:string[]=[];
  const runtime={isReady:()=>true,nativeInputConnectionId:()=>`thread-${s}`,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:'a'.repeat(64)}),
    startConversationTurn:async(_binding:unknown,input:string)=>{inputs.push(input);return {id:'second-turn',status:'inProgress' as const};},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime as never,projects:async()=>[projectId],canStart:async()=>true,canWrite:()=>true,
    now:()=>time,onError:error=>{throw error;}});
  time=Date.parse(waiting.retryAt!)-1;await pump.tick();assert.equal(inputs.length,0);
  time++;await pump.tick();
  assert.equal(inputs.length,1);
  assert.match(inputs[0]!,/sending this message again/);assert.match(inputs[0]!,/Please do it/);
  assert.equal((await service.get(projectId,m.id)).state,'processing');
  await service.settle(projectId,m.id,{id:'second-turn',status:'completed',completedAtUtc:clock.now()},'done');
  assert.equal((await service.get(projectId,m.id)).state,'replied');
});

test('the tries end: past the last one the message fails as before, and its gate opens again by itself after a short wait',async()=>{
  const s=await session(),m=await send(s);
  for(const [i,delay] of RATE_LIMIT_RETRY_DELAYS_MS.entries()){
    await failTurn(m,full());
    assert.equal((await service.get(projectId,m.id)).state,'queued',`try ${i+1}`);
    time+=delay;
  }
  await failTurn(m,full());
  assert.equal((await service.get(projectId,m.id)).state,'failed');
  assert.equal((await gate(s))?.phase,'blocked');
  const {tick}=recovery(async()=>assert.fail('a rate limit is not probed'));
  // The database stamps the gate with its own clock.
  time=Date.parse((await gate(s))!.blockedSince!)+RATE_LIMITED_GATE_WAIT_MS-1000;await tick();assert.equal((await gate(s))?.phase,'blocked','not at once');
  time+=2000;await tick();assert.equal((await gate(s))?.phase,"open");
  const [decision]=await uow.read(projectId,r=>r.recovery!.listRecoveryDecisions(s,5));
  assert.equal(decision!.actorId,PROVIDER_RECOVERY_ACTOR);assert.equal(decision!.kind,'resume');
});

test('other failures still close the gate and stay closed for a person',async()=>{
  const s=await session();
  await failTurn(await send(s),turnFailure({message:'403 Forbidden: region not supported'},new Date(time)));
  assert.equal((await gate(s))?.phase,'blocked');
  time+=24*3600_000;await recovery(async()=>assert.fail('not probed')).tick();
  assert.equal((await gate(s))?.phase,'blocked');
});

test('only a row kept whole may leave, and only with it may the message go back',async()=>{
  const s=await session(),m=await send(s);
  await service.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),'a'.repeat(64));
  await service.bindTurn(projectId,m.id,{id:'bare-turn',status:'inProgress'});
  await assert.rejects(pool.query('DELETE FROM session_message_processing WHERE project_id=$1 AND message_id=$2',[projectId,m.id]),/cannot be deleted/);
  await assert.rejects(pool.query("UPDATE session_message SET state='queued',retry_at=now(),version=version+1 WHERE project_id=$1 AND message_id=$2",[projectId,m.id]));
});

test('a spent quota is tried at its reset time, moved on while refused, and released by the first answer with every blocked Session resumed',async()=>{
  const [a,b]=[await session(),await session()];
  await failTurn(await send(a),SPENT);
  const queued=await send(b);
  const [hold]=await holds();
  assert.equal(hold!.state,'held');
  assert.equal(hold!.quotaResetAt,SPENT.quotaResetAt,'the time the provider gave is kept');
  assert.equal(hold!.nextProbeAt,new Date(Date.parse(SPENT.quotaResetAt)+60_000).toISOString());
  let answer:()=>Promise<ProviderProbeResult|null>=refused;
  const {asked,tick}=recovery(()=>answer());
  time=Date.parse(hold!.nextProbeAt!)-1000;await tick();assert.equal(asked.length,0,'nothing is asked before the reset time');
  time+=1000;await tick();
  assert.deepEqual(asked,[{provider:'codex',model:'gpt-6-sol'}],'one request, with the model of the Session that hit the limit');
  const still=(await holds())[0]!;
  assert.equal(still.state,'held');assert.equal(still.version,hold!.version,'a person reading the hold can still release it');
  assert.equal(still.probeAttempts,1);assert.equal(still.lastProbe?.outcome,'refused');
  assert.ok(Date.parse(still.nextProbeAt!)>time);
  await tick();assert.equal(asked.length,1,'not again before the next time');
  answer=async()=>({outcome:'passed'});
  time=Date.parse(still.nextProbeAt!);await tick();
  const released=(await holds())[0]!;
  assert.equal(released.state,'released');assert.equal(released.releasedBy,PROVIDER_RECOVERY_ACTOR);
  assert.equal(released.nextProbeAt,null);
  assert.deepEqual(released.releaseSummary,{resumed:[a],skipped:[]});
  assert.equal((await gate(a))?.phase,'open');
  await service.preflightDispatch(projectId,queued.id);
  assert.deepEqual((await probes()).map(p=>[p.attempt,p.outcome]),[[1,'refused'],[2,'passed']],'each try is on record');
});

test('the tries have an end, after which the pause waits for a person, who could release it all along',async()=>{
  const s=await session();
  await failTurn(await send(s),SPENT);
  const {asked,tick}=recovery(refused);
  for(let i=0;i<PROVIDER_PROBE_MAX_ATTEMPTS+3;i++){time+=24*3600_000;await tick();}
  assert.equal(asked.length,PROVIDER_PROBE_MAX_ATTEMPTS);
  const hold=(await holds())[0]!;
  assert.equal(hold.state,'held');assert.equal(hold.nextProbeAt,null);
  const lead={actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true};
  const release=await workflow.execute(lead,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:'codex',holdId:hold.id,
    expectedVersion:hold.version,evidenceRef:'ops://topped-up',reason:'Balance restored'});
  assert.equal(release.status,'applied',JSON.stringify(release));
  assert.equal((await gate(s))?.phase,'open');
});

test('a quota that closes again right after a system release waits longer, a try that could not be made is no answer, and a rejected login is never tried',async()=>{
  const s=await session();
  await failTurn(await send(s),{...SPENT,quotaResetAt:null,quotaResetText:null});
  const first=(await holds())[0]!;
  assert.equal(first.nextProbeAt,new Date(time+30*60_000).toISOString(),'no reset time given: tried later anyway');
  let answer:ProviderProbeResult|null=null;
  const {asked,tick}=recovery(async()=>answer);
  time=Date.parse(first.nextProbeAt!);await tick();
  assert.equal((await holds())[0]!.state,'held');assert.equal((await probes())[0].outcome,'error');
  answer={outcome:'passed'};time=Date.parse((await holds())[0]!.nextProbeAt!);await tick();
  assert.equal((await holds())[0]!.state,'released');
  await failTurn(await send(s),{...SPENT,quotaResetAt:new Date(time+60_000).toISOString()});
  const again=(await holds())[0]!;
  assert.equal(again.state,'held');assert.equal(again.nextProbeAt,new Date(time+30*60_000).toISOString());
  await pool.query("UPDATE runtime_provider_hold SET state='released',released_at=now(),released_by='test',next_probe_at=NULL WHERE project_id=$1 AND state='held'",[projectId]);
  const other=await session();
  await failTurn(await send(other),turnFailure({message:'401 Unauthorized'},new Date(time)));
  const login=(await holds())[0]!;
  assert.equal(login.category,'authentication_failed');assert.equal(login.nextProbeAt,null);
  const before=asked.length;time+=48*3600_000;await tick();assert.equal(asked.length,before);
});

test('nothing is tried while this service may not start work',async()=>{
  await failTurn(await send(await session()),SPENT);
  time+=24*3600_000;
  const {asked,tick}=recovery(async()=>({outcome:'passed'}),async()=>false);
  await tick();assert.equal(asked.length,0);assert.equal((await holds())[0]!.probeAttempts,0);
});

test('a pause that twice in a row closes again soon after a system release is left to a person, whose release starts the count over',async()=>{
  const s=await session(),{asked,tick}=recovery(async()=>({outcome:'passed'}));
  const spent=async()=>{await failTurn(await send(s),{...SPENT,quotaResetAt:null,quotaResetText:null});return (await holds())[0]!;};
  const passes=async()=>{time=Date.parse((await holds())[0]!.nextProbeAt!);await tick();assert.equal((await holds())[0]!.releasedBy,PROVIDER_RECOVERY_ACTOR);time+=5*60_000;};
  await spent();await passes();
  assert.ok((await spent()).nextProbeAt,'once may be bad luck');await passes();
  const third=await spent();
  assert.equal(third.state,'held');assert.equal(third.nextProbeAt,null);
  assert.equal(asked.length,2);time+=7*24*3600_000;await tick();assert.equal(asked.length,2,'nothing more is asked');
  await assert.rejects(service.preflightDispatch(projectId,(await send(s)).id),(error:Error)=>/PROVIDER_HELD|暂停/.test(`${(error as {code?:string}).code} ${error.message}`)&&!error.message.includes('自动试调，通了就放行'));
  const lead={actorId:'lead',projectIds:[projectId],permissions:['session'] as 'session'[],decisions:true};
  const release=await workflow.execute(lead,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:'codex',holdId:third.id,
    expectedVersion:third.version,evidenceRef:'ops://topped-up',reason:'Balance restored'});
  assert.equal(release.status,'applied',JSON.stringify(release));
  time+=5*60_000;
  assert.equal((await spent()).nextProbeAt,new Date(time+30*60_000).toISOString(),'a person released the last one: tried again');
});

test('a gate closed before this existed stays with the person it was left to',async()=>{
  const s=await session(),m=await send(s);
  for(const delay of RATE_LIMIT_RETRY_DELAYS_MS){await failTurn(m,full());time+=delay;}
  await failTurn(m,full());
  const since=Date.parse((await gate(s))!.blockedSince!);
  const {rows:[{started_at:installed}]}=await pool.query('SELECT started_at FROM provider_recovery_start');
  const {tick}=recovery(async()=>assert.fail('a rate limit is not probed'));
  try{
    await pool.query('UPDATE provider_recovery_start SET started_at=$1',[new Date(since+1000)]);
    time=since+30*24*3600_000;await tick();
    assert.equal((await gate(s))?.phase,'blocked');
  }finally{await pool.query('UPDATE provider_recovery_start SET started_at=$1',[installed]);}
  await tick();assert.equal((await gate(s))?.phase,'open','one closed since then opens');
});
