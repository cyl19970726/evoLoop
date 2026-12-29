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
import { QUOTA_SPENT_SUMMING_UP,type ProviderProbeResult } from '@evoloop/contracts/runtime';
import type { SessionMessageRecord } from '@evoloop/contracts/session-messages';
import { modelHeld } from '../src/capability-trials.ts';
import { migrate,PostgresUnitOfWork } from '../src/index.ts';
import { readRecoveryHold } from '../src/session-recovery.ts';
import { SessionMessagePump } from '../../../apps/coordinator/src/session-messages/pump.ts';
import { ProviderRecoveryPump, longStopText } from '../../../apps/coordinator/src/provider-recovery/pump.ts';

const url=process.env.TEST_DATABASE_URL!;
const schema=`el_recover_${randomUUID().replaceAll('-','').slice(0,16)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const uow=new PostgresUnitOfWork(pool);
const roleId=randomUUID(),cwd='/tmp/evoloop-recovery-test',start=Date.parse('2026-12-17T14:07:00.000Z');
const MINUTE=60_000;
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

async function session(provider:'codex'|'claude'='codex',model:string|null='gpt-6-sol'):Promise<string>{
  const id=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,model,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,$4,'project','danger-full-access','never',$10,'ready',1,$5,$6,$7,'receiver',$8,$8,$9)`,
    [projectId,id,roleId,cwd,`thread-${id}`,'native-'+id,randomUUID(),clock.now(),provider,model]);
  return id;
}
async function send(sessionId:string,content='Please do it'):Promise<SessionMessageRecord>{
  const m:SessionMessageRecord={projectId,id:randomUUID(),operationId:randomUUID(),target:{kind:'owned',sessionId},senderActorId:'sender',content,
    context:null,replyToMessageId:null,state:'queued',version:1,blockedReason:null,readReceipt:null,createdAt:clock.now(),updatedAt:clock.now()};
  await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage(m));
  return m;
}
let turns=0;
/** A Turn that runs; called, it ends. */
async function begin(m:SessionMessageRecord){
  const id=`turn-${++turns}`;
  await service.beginDispatch(projectId,m.id,randomUUID(),randomUUID(),'a'.repeat(64));
  await service.bindTurn(projectId,m.id,{id,status:'inProgress'});
  return(end:{status:'completed'}|{status:'failed';error:typeof SPENT})=>service.settle(projectId,m.id,{id,completedAtUtc:clock.now(),...end},end.status==='completed'?'done':null);
}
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
  // Every try is known by the words it began with, the refused one too: the page would otherwise take each for a Turn nobody asked for.
  const sources=await uow.read(projectId,r=>r.nativeInputs!.findTimelineSources!(projectId,s,[firstTurn,'second-turn','nobody-knows']));
  assert.deepEqual([...sources.found].map(([turn,source])=>[turn,source.kind==='message'&&source.messageId]).sort(),[[firstTurn,m.id],['second-turn',m.id]].sort());
  assert.deepEqual([...sources.ambiguous],[]);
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

// Several accounts behind one engine (migration 232).
const KIMI='kimi-code/kimi-for-coding';
const reviewer=()=>({actorId:'lead',projectIds:[projectId],permissions:['task','document','session','management'] as ('task'|'document'|'session'|'management')[],decisions:true});
const release=async(hold:{id:string;version:number;provider:'codex'|'claude'})=>workflow.execute(reviewer(),{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:hold.provider,holdId:hold.id,
  expectedVersion:hold.version,evidenceRef:'ops://topped-up',reason:'Balance restored'});
/** Whether a Turn may begin in this Session, asked in each of the places that ask. */
async function stopped(sessionId:string):Promise<string|null>{
  const m=await send(sessionId),said=await service.preflightDispatch(projectId,m.id).then(()=>null,(error:Error&{code:string})=>error.code==='PROVIDER_HELD'?error.message:null);
  const run=await uow.transaction(projectId,tx=>tx.recovery!.assertStartupAllowed(sessionId,'run',randomUUID())).then(()=>null,(error:{code:string;message:string})=>error);
  // A closed gate is another reason; a pause is told first.
  if(said===null)assert.notEqual(run?.code,'PROVIDER_HELD');else assert.equal(run?.message,said);
  assert.equal(!!await uow.read(projectId,r=>r.recovery!.getHoldOfSession(sessionId)),said!==null);
  return said;
}
/** The database dates a gate by its own clock; here it closed now, by the clock of the test. */
const closedNow=(sessionId:string)=>pool.query(`ALTER TABLE session_recovery_gate DISABLE TRIGGER session_gate_stamp_blocked;
  UPDATE session_recovery_gate SET blocked_since='${clock.now()}' WHERE session_id='${sessionId}' AND phase='blocked';ALTER TABLE session_recovery_gate ENABLE TRIGGER session_gate_stamp_blocked`);
/** Another model from the next Turn on, as an engine takes it that is told with the Turn. */
async function changeTo(sessionId:string,model:string){
  await uow.transaction(projectId,async tx=>{
    const s=(await tx.getRuntimeSession(sessionId))!,before=s.executionProfile!.revision;
    await tx.recovery!.adoptExecutionProfile({...before,revisionId:randomUUID(),previousRevisionId:before.revisionId,version:before.version+1,model,provenance:'revised',
      operationId:randomUUID(),reason:'another model',evidenceRef:'fixture://grant',createdAt:clock.now()},s.version,{appliesNextTurn:true});
  });
}

test('a spent quota stops the Sessions of its account and no others; each account has its own pause, its own tries and its own release',async()=>{
  const [gpt,gptToo,unnamed,kimi,claude]=[await session(),await session(),await session('codex',null),await session('codex',KIMI),await session('claude','claude-opus-5-6')];
  await failTurn(await send(gpt),SPENT);
  const [first]=await holds();assert.deepEqual([first!.account,first!.model,first!.category],['','gpt-6-sol','quota_exhausted']);
  assert.match((await stopped(gptToo))!,/^模型服务codex（gpt-6-sol 那个账号）的额度不足，已暂停用这个账号的新 Turn；/);
  assert.ok(await stopped(unnamed),'a Session that names no model has the engine\'s own');
  assert.equal(await stopped(kimi),null);assert.equal(await stopped(claude),null);
  const of=async(id:string)=>(await uow.read(projectId,r=>r.recovery!.providerHoldImpact(id))).map(item=>item.sessionId).sort();
  assert.deepEqual(await of(first!.id),[gpt,gptToo,unnamed].sort());
  for(const [model,held] of [['gpt-6-sol',true],[null,true],[KIMI,false]] as const)assert.equal(await modelHeld(pool,projectId,{provider:'codex',model}),held);
  // The other account runs out as well: a second pause, and the first stays as it is.
  time+=MINUTE;await failTurn(await send(kimi),{...SPENT,quotaResetAt:new Date(time+3600_000).toISOString()});
  const second=(await holds()).find(hold=>hold.id!==first!.id)!;assert.deepEqual([second.account,second.model,second.state],['kimi-code',KIMI,'held']);
  assert.match((await stopped(kimi))!,/kimi-code\/kimi-for-coding 那个账号/);assert.deepEqual(await of(second.id),[kimi]);
  await failTurnTwiceIsOnePause(kimi,second.id);
  // Each is tried with its own model; the one that answers goes on, the other waits.
  const {asked,tick}=recovery(async()=>({outcome:'passed'}));
  time=Date.parse(second.nextProbeAt!);await tick();
  assert.deepEqual(asked,[{provider:'codex',model:KIMI}]);
  assert.deepEqual((await holds()).map(hold=>[hold.id,hold.state]).sort(),[[first!.id,'held'],[second.id,'released']].sort());
  assert.equal((await gate(kimi))?.phase,'message_pending','what was said meanwhile goes first');assert.equal((await gate(gpt))?.phase,'blocked');
  assert.equal(await stopped(kimi),null);assert.ok(await stopped(gptToo));
  const no=await release({...second,version:second.version+1});assert.equal((no as {code?:string}).code,'PROVIDER_HOLD_CHANGED','that one is over, and the other is not meant');
  assert.equal((await release(first!)).status,'applied');assert.equal((await gate(gpt))?.phase,'open');assert.equal(await stopped(gptToo),null);
});
/** Only words that were already on their way can fail while it is paused. */
async function failTurnTwiceIsOnePause(sessionId:string,holdId:string){
  assert.equal(await uow.transaction(projectId,tx=>tx.recovery!.openProviderHold({id:randomUUID(),provider:'codex',category:'quota_exhausted',model:KIMI,causeSessionId:sessionId,causeMessageId:null,
    reason:'again',quotaResetAt:null,quotaResetText:null},clock.now())),false);
  assert.ok((await holds()).some(hold=>hold.id===holdId&&hold.state==='held'));
}

test('a rejected login still stops the whole engine, and is told before a spent quota; a pause from before this stops all of it too',async()=>{
  const [gpt,kimi,claude]=[await session(),await session('codex',KIMI),await session('claude','claude-opus-5-6')];
  await failTurn(await send(gpt),SPENT);
  await failTurn(await send(kimi),turnFailure({message:'401 Unauthorized'},new Date(time)));
  const login=(await holds()).find(hold=>hold.category==='authentication_failed')!;assert.deepEqual([login.account,login.model],[null,KIMI]);
  for(const id of [gpt,kimi])assert.match((await stopped(id))!,/^模型服务codex的鉴权失败，已暂停该提供方的新 Turn；/);
  assert.equal(await stopped(claude),null);
  assert.equal((await release(login)).status,'applied');assert.match((await stopped(gpt))!,/额度不足/,'the quota is still spent');assert.equal(await stopped(kimi),null);
  await pool.query("UPDATE runtime_provider_hold SET account=NULL,model=NULL WHERE project_id=$1 AND state='held'",[projectId]);
  assert.ok(await stopped(kimi));const {asked,tick}=recovery(refused);time=Date.parse(SPENT.quotaResetAt)+MINUTE;await tick();
  assert.deepEqual(asked,[{provider:'codex',model:'gpt-6-sol'}],'the model its Session has');
});

test('the account is that of the Turn that failed, whatever the Session was given since; given the model of another account, its gate opens by itself',async()=>{
  // One that names no model has the engine's own, also when it has another by now.
  const [s,gpt,unnamed]=[await session(),await session(),await session('codex',null)],both=[await begin(await send(s)),await begin(await send(gpt)),await begin(await send(unnamed))];
  time+=1000;await changeTo(s,KIMI);await changeTo(unnamed,KIMI);time+=1000;for(const end of both)await end({status:'failed',error:SPENT});for(const one of [s,gpt,unnamed])await closedNow(one);
  const [hold]=await holds();assert.deepEqual([hold!.account,hold!.model],['','gpt-6-sol']);
  assert.equal(await stopped(s),null,'its next Turn needs the other account');assert.ok(await stopped(gpt));assert.equal((await gate(s))?.phase,'blocked');
  const {asked,tick}=recovery(refused);await tick();
  for(const one of [s,unnamed])assert.equal((await gate(one))?.phase,'open');assert.equal((await gate(gpt))?.phase,'blocked');assert.equal((await holds())[0]!.state,'held');
  time=Date.parse(hold!.nextProbeAt!);await tick();assert.deepEqual(asked,[{provider:'codex',model:'gpt-6-sol'}],'the model that was refused is tried');
  // Once for each change: the other account is spent as well, and nothing opens until it is back or somebody chooses again.
  time+=1000;await failTurn(await send(s),SPENT);await closedNow(s);assert.deepEqual((await holds()).map(one=>one.account).sort(),['','kimi-code']);await tick();assert.equal((await gate(s))?.phase,'blocked');
  // Only how deep it thinks, or another model of the same account: still that quota.
  time+=1000;await changeTo(gpt,'gpt-6-luna');await tick();assert.equal((await gate(gpt))?.phase,'blocked');
});

test('summing up is the work of the model before: a Session waits for that one with the new model too, until somebody chooses again',async()=>{
  const [s,kimi]=[await session(),await session('codex',KIMI)],SUMMING={...SPENT,summary:QUOTA_SPENT_SUMMING_UP};
  await (await begin(await send(s)))({status:'completed'});time+=1000;await changeTo(s,KIMI);time+=1000;await failTurn(await send(s),SUMMING);await closedNow(s);
  const [hold]=await holds();assert.deepEqual([hold!.account,hold!.model],['','gpt-6-sol'],'the new model has done nothing yet');
  assert.match((await stopped(s))!,/gpt-6-sol 那个账号/);assert.equal(await stopped(kimi),null);
  const {tick}=recovery(refused);await tick();assert.equal((await gate(s))?.phase,'blocked');
  assert.deepEqual((await uow.read(projectId,r=>r.recovery!.providerHoldImpact(hold!.id))).map(item=>[item.sessionId,item.blockedByQuotaFailure]),[[s,true]]);
  // Back to the one before and on to the new one again: tried once more, and it is still that one's quota.
  time+=1000;await changeTo(s,'gpt-6-sol');time+=1000;await changeTo(s,KIMI);assert.equal(await stopped(s),null);await tick();assert.equal((await gate(s))?.phase,'open');
  time+=1000;await failTurn(await send(s),SUMMING);
  assert.deepEqual((await holds()).map(one=>[one.id,one.state]),[[hold!.id,'held']]);assert.equal(await stopped(kimi),null,'the new model is not to blame');assert.ok(await stopped(s));
  assert.equal((await release((await holds())[0]!)).status,'applied');assert.equal((await gate(s))?.phase,'message_pending','what waited when it closed goes first');assert.equal(await stopped(s),null);
});

test('a gate that waits for the model before to sum up stays closed until that one is back, whatever other pause ends first',async()=>{
  const SUMMING={...SPENT,summary:QUOTA_SPENT_SUMMING_UP};
  for(const other of ['quota','login'] as const){
    const [s,kimi]=[await session(),await session('codex',KIMI)];
    await (await begin(await send(s)))({status:'completed'});time+=1000;await changeTo(s,KIMI);time+=1000;
    // Its next Turn needs the model before to sum up, and the new one to answer.
    const words=await begin(await send(kimi));await failTurn(await send(s),SUMMING);
    if(other==='quota')await words({status:'failed',error:SPENT});else await words({status:'failed',error:turnFailure({message:'401 Unauthorized'},new Date(time)) as typeof SPENT});
    const first=(await holds()).find(one=>one.state==='held'&&one.account==='')!,second=(await holds()).find(one=>one.state==='held'&&one.id!==first.id)!;
    assert.deepEqual(second.account,other==='quota'?'kimi-code':null);
    const done=await release(second);assert.equal(done.status,'applied');
    assert.deepEqual([(await gate(s))?.phase,(await gate(kimi))?.phase],['blocked','open'],'opened now, what waits there would fail once more');assert.match((await stopped(s))!,/gpt-6-sol 那个账号/);
    assert.deepEqual((await holds()).find(one=>one.id===second.id)!.releaseSummary,{resumed:[kimi],skipped:[]});
    assert.equal((await release((await holds()).find(one=>one.id===first.id)!)).status,'applied');assert.equal((await gate(s))?.phase,'open');assert.equal(await stopped(s),null);
  }
});

test('a gate opens with the first of two pauses that ends when the other one stops the Session anyway, so none is left closed when that no longer does',async()=>{
  const words=(id:string)=>pool.query("SELECT count(*)::int AS n FROM session_message WHERE session_id=$1 AND state='queued'",[id]).then(r=>r.rows[0].n);
  const heldOf=async(account:string|null)=>(await holds()).find(one=>one.state==='held'&&one.account===account)!;
  { // Its login ended while the quota of its account was spent by another one. The login is back first, then it gets the model of another account.
    const [s,other]=[await session(),await session()],end=await begin(await send(s));await failTurn(await send(other),SPENT);
    await end({status:'failed',error:turnFailure({message:'401 Unauthorized'},new Date(time)) as typeof SPENT});
    assert.equal((await release(await heldOf(null))).status,'applied');assert.equal((await gate(s))?.phase,'open');
    assert.match((await stopped(s))!,/gpt-6-sol 那个账号/,'its quota is still spent');assert.ok(await words(s)>0,'and nothing goes out');
    time+=1000;await changeTo(s,KIMI);assert.equal(await stopped(s),null);
    assert.equal((await release(await heldOf(''))).status,'applied');assert.equal((await gate(s))?.phase,'open');
  }
  { // Its own account is spent, with nothing to sum up, and the login of the engine ended for another one. The login is back first.
    const [s,kimi]=[await session(),await session('codex',KIMI)],end=await begin(await send(kimi));await failTurn(await send(s),SPENT);
    await end({status:'failed',error:turnFailure({message:'401 Unauthorized'},new Date(time)) as typeof SPENT});assert.equal((await gate(s))?.phase,'blocked');
    assert.equal((await release(await heldOf(null))).status,'applied');assert.equal((await gate(s))?.phase,'open');assert.match((await stopped(s))!,/gpt-6-sol 那个账号/);
    assert.equal((await release(await heldOf(''))).status,'applied');assert.equal(await stopped(s),null);
  }
  { // The model before could not sum up, and the new one stopped as well. The one before is back first, and the Session goes back to it.
    const [s,kimi]=[await session(),await session('codex',KIMI)];await (await begin(await send(s)))({status:'completed'});time+=1000;await changeTo(s,KIMI);time+=1000;
    const end=await begin(await send(kimi));await failTurn(await send(s),{...SPENT,summary:QUOTA_SPENT_SUMMING_UP});await end({status:'failed',error:SPENT});
    assert.equal((await release(await heldOf(''))).status,'applied');assert.equal((await gate(s))?.phase,'open');assert.match((await stopped(s))!,/kimi-for-coding 那个账号/);
    time+=1000;await changeTo(s,'gpt-6-sol');assert.equal(await stopped(s),null);assert.equal((await gate(s))?.phase==='blocked',false);
  }
});

test('a gate that nobody gave another model since does not say that it opens by itself, also when its pause is over and it was not resumed',async()=>{
  time=Date.now()-MINUTE;const s=await session();await (await begin(await send(s)))({status:'completed'});time+=1000;await changeTo(s,KIMI);time+=1000;
  await failTurn(await send(s),{...SPENT,summary:QUOTA_SPENT_SUMMING_UP});const hold=(await holds())[0]!;
  await uow.transaction(projectId,tx=>tx.recovery!.releaseProviderHold(hold.id,hold.version,'lead','back',{resumed:[],skipped:[{sessionId:s,code:'SESSION_BUSY'}]},clock.now()));
  const held=await readRecoveryHold(pool,projectId,s);assert.deepEqual([held?.canRelease,held?.recovers],[true,undefined],JSON.stringify(held));
  time=Date.now()+MINUTE;await recovery(refused).tick();assert.equal((await gate(s))?.phase,'blocked');
});

test('given another account while the Turn ran, minutes before that one failed: from the moment its gate closes it says that it opens by itself',async()=>{
  time=Date.now()-10*MINUTE;const s=await session(),end=await begin(await send(s));time+=MINUTE;await changeTo(s,KIMI);
  time=Date.now();await end({status:'failed',error:SPENT});assert.equal((await gate(s))?.phase,'blocked');
  const held=await readRecoveryHold(pool,projectId,s);assert.deepEqual([held?.canRelease,held?.recovers],[false,true],JSON.stringify(held));
  time=Date.now()+1000;await recovery(refused).tick();assert.equal((await gate(s))?.phase,'open');
});

test('a Leader on the same engine hears of the account that stopped as long as its own answers',async()=>{
  const lead=await session('codex',KIMI),gpt=await session();await stops(gpt);await send(gpt);
  const reads=telling(()=>({sessionId:lead,provider:'codex'})),same=telling(()=>({sessionId:gpt,provider:'codex'}));
  at(61);await same.tick();assert.equal(same.told.length,0);await reads.tick();assert.equal(reads.told.length,1);assert.match(reads.told[0]!,/^【模型服务停着】Codex（gpt-6-sol 那个账号）的额度用完了/);
});

test('the Leader hears of each account by a model it knows, with what waits for that one',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},[gpt,kimi]=[await session(),await session('codex',KIMI)];
  await stops(gpt);await send(gpt);await send(kimi);await send(kimi);
  const {told,tick}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);assert.match(told[0]!,/^【模型服务停着】Codex（gpt-6-sol 那个账号）的额度用完了/);assert.match(told[0]!,/0 件活、1 句话/);
  // The other account stops after the first is over: that says nothing of the first.
  const first=(await holds())[0]!;assert.equal((await release(first)).status,'applied');
  at(62);await failTurn((await pool.query("SELECT message_id AS id FROM session_message WHERE session_id=$1 AND state='queued' ORDER BY created_at LIMIT 1",[kimi])).rows[0],{...SPENT,quotaResetAt:new Date(time+48*3600_000).toISOString()});
  at(67);await tick();assert.equal(told.length,2);assert.match(told[1]!,/^【模型服务恢复了】Codex（gpt-6-sol 那个账号）从/);
});

test('a login that ends while the quota is spent: the pause says so from then on, is still tried, and says the quota again when that is the answer',async()=>{
  const s=await session();
  await failTurn(await send(s),SPENT);
  const queued=await send(s),first=(await holds())[0]!;
  const loggedOut=turnFailure({message:'401 Unauthorized'},new Date(time))!;
  let answer:ProviderProbeResult={outcome:'refused',failure:loggedOut};
  const {asked,tick}=recovery(async()=>answer);
  const next=async()=>{time=Date.parse((await holds())[0]!.nextProbeAt!);await tick();return (await holds())[0]!;};
  const login=await next();
  assert.deepEqual([login.category,login.reason,login.state,login.version],['authentication_failed',loggedOut.summary,'held',first.version]);
  assert.ok(Date.parse(login.nextProbeAt!)>time,'it goes on by itself once somebody has logged in');
  const toLeader=(hold:typeof login)=>longStopText({...hold,tasks:0,messages:0});
  assert.match(toLeader(login),/登录失效了.*要先有人重新登录。系统会在 .* 自己再试/,'the Leader is not told only to wait');assert.doesNotMatch(toLeader(first),/登录/);
  await assert.rejects(service.preflightDispatch(projectId,queued.id),/鉴权失败/);
  // No answer, and a refusal that says nothing of either, leave it as it is.
  answer={outcome:'error',detail:'no engine'};assert.equal((await next()).category,'authentication_failed');
  answer={outcome:'refused',failure:{...SPENT,category:'provider_unavailable',summary:'no room'}};
  const same=await next();assert.deepEqual([same.category,same.reason],['authentication_failed',login.reason]);
  answer={outcome:'refused',failure:SPENT};const spent=await next();assert.deepEqual([spent.category,spent.reason],['quota_exhausted',SPENT.summary]);
  answer={outcome:'refused',failure:{...SPENT,summary:'said in other words'}};assert.equal((await next()).reason,SPENT.summary,'the same again is nothing new');
  answer={outcome:'passed'};assert.equal((await next()).state,'released');assert.equal(asked.length,6);
  assert.equal((await gate(s))?.phase,'open');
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

// Whoever arranges the work hears that a provider has stopped for an hour, and that it goes on again.
const at=(minutes:number)=>{time=start+minutes*MINUTE;},clockOf=(minutes:number)=>new Date(start+minutes*MINUTE).toISOString();
type Leader={sessionId:string;provider:'codex'|'claude'}|null;
/** The step alone: no try is ever due or answered, and what is told becomes a real message under the ids given, as the coordinator posts it. */
function telling(leader:()=>Leader,post?:()=>{ok:false;reason:string;definitelyRejected?:boolean}|null){
  const told:string[]=[],notes:string[]=[];let posts=0;
  const pump=new ProviderRecoveryPump({pool,projects:async()=>[projectId],canStart:async()=>true,now:()=>new Date(time),nextId:randomUUID,
    probe:async()=>null,execute:async()=>assert.fail('nothing is released or resumed here'),leader:async()=>leader(),
    tellSender:async(_project,sessionId,content,id,operationId)=>{
      posts++;const refusedNow=post?.();if(refusedNow)return refusedNow;
      await uow.transaction(projectId,tx=>tx.sessionMessages!.insertSessionMessage({projectId,id,operationId,target:{kind:'owned',sessionId},senderActorId:'notices',content,
        context:null,replyToMessageId:null,state:'queued',version:1,blockedReason:null,readReceipt:null,createdAt:clock.now(),updatedAt:clock.now()}));
      told.push(content);return {ok:true};
    },onNote:line=>notes.push(line),onError:error=>{throw error;}});
  return {told,notes,posts:()=>posts,tick:()=>pump.tick()};
}
/** Stops the provider now, with no try planned for hours. */
async function stops(sessionId:string,error:Parameters<typeof failTurn>[1]={...SPENT,quotaResetAt:new Date(time+48*3600_000).toISOString()}){
  await failTurn(await send(sessionId),error);
  const hold=(await holds())[0]!;assert.equal(hold.state,'held');return hold;
}
async function letGo(){
  const hold=(await holds())[0]!;
  const lead={actorId:'lead',projectIds:[projectId],permissions:['session'] as 'session'[],decisions:true};
  const done=await workflow.execute(lead,{type:'runtime.providerHold.release',projectId,operationId:randomUUID(),provider:hold.provider,holdId:hold.id,
    expectedVersion:hold.version,evidenceRef:'ops://topped-up',reason:'Balance restored'});
  assert.equal(done.status,'applied',JSON.stringify(done));
}
const alertOf=(holdId:string,deliveredAt:string|null)=>pool.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,open_delivered_at)
  VALUES($1,$2,'provider_hold','codex','open',$3,$4)`,[projectId,`hold:${holdId}`,clock.now(),deliveredAt]);
/** A Task that waits in the line of a Session. */
async function lined(sessionId:string,state:'queued'|'suspended'):Promise<void>{
  const taskId=randomUUID(),revisionId=randomUUID(),basisId=randomUUID(),documentId=randomUUID(),docRevisionId=randomUUID(),now=clock.now();
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    await c.query("INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,'Fixed Task',1,$3,'task','draft')",[projectId,documentId,docRevisionId]);
    await c.query("INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason) VALUES($1,$2,$3,'Fixed task','markdown',$4,'lead',$5,'fixture')",[projectId,documentId,docRevisionId,'a'.repeat(64),now]);
    await c.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id)
      VALUES($1,$2,1,$3,'Fixed Task','Result',$4,'todo',$5,$6)`,[projectId,taskId,revisionId,roleId,documentId,docRevisionId]);
    await c.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,basis_set_id,actor_id,reason,created_at,content_document_id,content_revision_id)
      VALUES($1,$2,$3,1,'Fixed Task','Result',$7,'todo',$4,'lead','fixture',$8,$5,$6)`,[projectId,taskId,revisionId,basisId,documentId,docRevisionId,roleId,now]);
    await c.query('INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed) VALUES($1,$2,$3,$4,false)',[projectId,taskId,revisionId,basisId]);
    await c.query('INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id) VALUES($1,$2,$3,$4,$5,$6)',[projectId,taskId,revisionId,basisId,documentId,docRevisionId]);
    await c.query('UPDATE basis_set SET sealed=true WHERE basis_set_id=$1',[basisId]);
    await c.query(`INSERT INTO session_line(project_id,session_id,controller_actor_id,version,created_at,updated_at) VALUES($1,$2,'lead',1,$3,$3) ON CONFLICT DO NOTHING`,[projectId,sessionId,now]);
    await c.query(`INSERT INTO session_line_entry(project_id,session_id,task_id,entry_id,position,state,suspend_reason,source,source_actor_id,version,appended_at,updated_at)
      VALUES($1,$2,$3,$4,1,$5,$6,'leader','lead',1,$7,$7)`,[projectId,sessionId,taskId,randomUUID(),state,state==='suspended'?'WAITS_FOR_A_PERSON':null,now]);
    await c.query('COMMIT');
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
}

test('a provider that has stopped for an hour is told to the Leader once, whatever comes after, and so is that it goes on again',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},[a,b]=[await session(),await session()];
  const hold=await stops(a);
  await send(b);await send(b);await send(lead.sessionId);
  await lined(b,'queued');await lined(a,'suspended');
  const {told,tick}=telling(()=>lead);
  at(59);await tick();assert.deepEqual(told,[],'most pauses are over by then');
  at(61);await tick();assert.equal(told.length,1);
  assert.match(told[0]!,/Codex（gpt-6-sol 那个账号）的额度用完了/);assert.ok(told[0]!.includes(clockOf(0)),'since when');assert.ok(told[0]!.includes(hold.nextProbeAt!),'when it is tried again');
  assert.match(told[0]!,/1 件活、2 句话/,'what waits for this provider and for nothing else');
  assert.doesNotMatch(told[0]!,/capacity|exhausted|limit/i,'not the words of the provider');
  for(let i=0;i<10;i++){time+=MINUTE;await tick();}
  assert.equal(told.length,1);
  const restarted=telling(()=>lead);await restarted.tick();assert.deepEqual(restarted.told,[],'the message is its own record');
  at(125);await letGo();
  at(127);await tick();assert.equal(told.length,1,'work may stop it again at once');
  at(130);await tick();assert.equal(told.length,2);
  assert.match(told[1]!,/Codex/);assert.match(told[1]!,/2 小时 5 分钟/);assert.match(told[1]!,/排着的接着走/);assert.match(told[1]!,/不会自己重做/);assert.doesNotMatch(told[1]!,/个会话/);
  for(let i=0;i<10;i++){time+=MINUTE;await tick();}
  await restarted.tick();assert.equal(told.length+restarted.told.length,2);
});

test('a pause that is over within the hour is told neither way',async()=>{
  const elsewhere={sessionId:await session('claude'),provider:'claude' as const},s=await session(),there={sessionId:s,provider:'codex' as const};
  await stops(s);
  const pumps=[telling(()=>elsewhere),telling(()=>there)],tick=async()=>{for(const pump of pumps)await pump.tick();};
  at(40);await tick();await letGo();at(46);await tick();at(70);await tick();at(200);await tick();
  assert.deepEqual(pumps.map(pump=>pump.told),[[],[]]);
});

test('a Leader on the provider that stopped hears once, when it can read again, how long that was',async()=>{
  const s=await session(),lead={sessionId:s,provider:'codex' as const};
  await stops(s);
  const {told,tick}=telling(()=>lead);
  for(const minutes of [61,120,180]){at(minutes);await tick();}
  assert.deepEqual(told,[],'it would only wait behind the pause it tells of');
  await letGo();at(184);await tick();assert.deepEqual(told,[]);
  at(186);await tick();assert.equal(told.length,1);assert.match(told[0]!,/3 小时 0 分钟/);
  await tick();assert.equal(told.length,1);
  // Over for hours when this first looks, as when the version that tells is installed: no news.
  at(300);await stops(s);at(400);await letGo();at(461);await tick();assert.equal(told.length,1);
});

test('whether or not the alert got to the on-call, the Leader is told once that it stopped and once that it is over',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},s=await session();
  const first=await stops(s);await alertOf(first.id,clock.now());
  const {told,tick}=telling(()=>lead),tenRounds=async()=>{for(let i=0;i<10;i++){time+=MINUTE;await tick();}};
  at(61);await tick();assert.equal(told.length,1,'an alert that got through is not yet somebody who looked at it');assert.match(told[0]!,/停到现在/);
  await tenRounds();assert.equal(told.length,1);
  await letGo();at(77);await tick();assert.equal(told.length,2);assert.match(told[1]!,/恢复了/);assert.match(told[1]!,/1 小时 11 分钟/);
  await tenRounds();assert.equal(told.length,2);
  at(300);const second=await stops(s);await alertOf(second.id,null);
  at(361);await tick();assert.equal(told.length,3);
  await letGo();at(370);await tick();assert.equal(told.length,4);
  assert.match(told[3]!,/1 小时 1 分钟/,'only the stop not yet told as over');
});

test('a Leader on the provider that stopped hears at the end of a stop the on-call has the alert of',async()=>{
  const s=await session(),lead={sessionId:s,provider:'codex' as const};
  const hold=await stops(s);await alertOf(hold.id,clock.now());
  const {told,tick}=telling(()=>lead);
  at(61);await tick();assert.deepEqual(told,[]);
  at(120);await letGo();at(126);await tick();assert.equal(told.length,1);assert.match(told[0]!,/恢复了/);assert.match(told[0]!,/2 小时 0 分钟/);
  await tick();assert.equal(told.length,1);
});

test('who was told that it stopped is told that it is over, though the alert got out in between; and which Sessions stayed behind',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},s=await session(),behind=await session();
  // An earlier stop nobody was told of is not counted in.
  await stops(s);at(90);await letGo();
  at(200);const hold=await stops(s);
  const {told,tick}=telling(()=>lead);
  at(261);await tick();assert.equal(told.length,1);
  await alertOf(hold.id,clock.now());await letGo();
  await failTurn(await send(behind),turnFailure({message:'403 Forbidden: region not supported'},new Date(time)));
  await pool.query("UPDATE runtime_provider_hold SET release_summary=$3 WHERE project_id=$1 AND hold_id=$2",[projectId,hold.id,
    JSON.stringify({resumed:[],skipped:[{sessionId:behind,code:'VERSION_CONFLICT'},{sessionId:s,code:'VERSION_CONFLICT'}]})]);
  at(270);await tick();assert.equal(told.length,2);
  assert.match(told[1]!,/1 小时 1 分钟/);assert.ok(told[1]!.includes(clockOf(200)),'since the stop it was told of');
  assert.match(told[1]!,/有 1 个会话没有跟着接回/,'the other one is going again');
});

test('released and stopped again two minutes later: not told that it goes on, until it does',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},s=await session();
  await stops(s);
  const {told,tick}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);
  at(90);await letGo();at(92);await stops(s);
  for(const minutes of [94,96,100,120]){at(minutes);await tick();}
  assert.equal(told.length,1,'it did not go on');
  await letGo();at(126);await tick();
  assert.equal(told.length,2,'the second pause was short and never told by itself, but who heard that it stopped hears that it goes on');
  assert.match(told[1]!,/1 小时 58 分钟/,'the time it stood still, without the two minutes between');
});

test('where nothing will try it again, the Leader is told that it needs a person',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const};
  const hold=await stops(await session(),turnFailure({message:'401 Unauthorized'},new Date(time)));
  assert.equal(hold.nextProbeAt,null);
  const {told,tick}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);
  assert.match(told[0]!,/登录失效/);assert.match(told[0]!,/系统不会再自己试，要有人重新登录，再放行/);assert.doesNotMatch(told[0]!,/401|Unauthorized/);
});

test('no Leader is one line in the log, one that comes later is told, and a refused notice is not sent again',async()=>{
  await stops(await session());
  let lead:Leader=null;
  const absent=telling(()=>lead);
  at(61);await absent.tick();await absent.tick();at(80);await absent.tick();
  assert.equal(absent.posts(),0);assert.equal(absent.notes.length,1,absent.notes.join('\n'));
  lead={sessionId:await session('claude'),provider:'claude'};
  const turnedDown=telling(()=>lead,()=>({ok:false,reason:'MESSAGE_POST_REJECTED:FORBIDDEN',definitelyRejected:true}));
  await turnedDown.tick();at(120);await turnedDown.tick();
  assert.equal(turnedDown.posts(),1);assert.equal(turnedDown.notes.length,1);
  let fails=true;
  const flaky=telling(()=>lead,()=>fails?{ok:false,reason:'POST_FAILED'}:null);
  await flaky.tick();await flaky.tick();assert.equal(flaky.posts(),1,'not every round');
  fails=false;at(131);await flaky.tick();assert.equal(flaky.told.length,1);
  await absent.tick();assert.deepEqual(absent.told,[],'told already');
});

/** What a try that is told to log in writes down, or one that hears of the quota again. */
const nowSays=(holdId:string,category:'authentication_failed'|'quota_exhausted')=>pool.query('UPDATE runtime_provider_hold SET category=$3 WHERE project_id=$1 AND hold_id=$2',[projectId,holdId,category]);

test('a login found gone after the Leader was told of a spent quota: it hears that once more, and only once',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},hold=await stops(await session());
  const {told,tick,posts}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);assert.match(told[0]!,/额度用完了/);
  at(70);await tick();assert.equal(told.length,1,'nothing new');
  await nowSays(hold.id,'authentication_failed');at(90);await tick();
  assert.equal(told.length,2);assert.match(told[1]!,/Codex（gpt-6-sol 那个账号）从 .*额度用完.*登录也失效了.*要先有人重新登录/);assert.ok(told[1]!.includes(clockOf(0)),'since when');
  assert.ok(told[1]!.includes(hold.nextProbeAt!),'when it is tried again');
  await tick();await nowSays(hold.id,'quota_exhausted');at(100);await tick();await nowSays(hold.id,'authentication_failed');at(110);await tick();
  const restarted=telling(()=>lead);await restarted.tick();
  assert.deepEqual([told.length,posts(),restarted.posts()],[2,2,0],'back and forth, or after a restart, it is not said again');
  at(125);await letGo();at(131);await tick();assert.equal(told.length,3);assert.match(told[2]!,/恢复了/);
});

test('a Leader who was told of the login within the hour, or who cannot read, does not hear of it apart',async()=>{
  const lead={sessionId:await session('claude'),provider:'claude' as const},hold=await stops(await session());
  await nowSays(hold.id,'authentication_failed');
  const {told,tick}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);assert.match(told[0]!,/登录失效了/);
  at(90);await tick();await nowSays(hold.id,'quota_exhausted');await tick();await nowSays(hold.id,'authentication_failed');at(120);await tick();
  assert.equal(told.length,1);
});

test('a login found gone is not told to a Leader on that very provider, nor once the pause is over',async()=>{
  let lead:Leader={sessionId:await session('claude'),provider:'claude'};
  const hold=await stops(await session()),{told,tick}=telling(()=>lead);
  at(61);await tick();assert.equal(told.length,1);
  const there=lead;lead={sessionId:await session(),provider:'codex'};
  await nowSays(hold.id,'authentication_failed');at(70);await tick();assert.equal(told.length,1,'it could not read it');
  await letGo();lead=there;at(71);await tick();assert.equal(told.length,1);
});
