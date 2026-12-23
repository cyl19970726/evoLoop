// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, after, test } from "node:test";
import pg from "pg";
import Fastify from "fastify";
import { migrate } from "../src/index.ts";
import { PgSessionMessages } from "../src/session-messages.ts";
import { PgDirectInputs } from "../src/direct-input.ts";
import { DirectInputService } from "../../../apps/coordinator/src/direct-input/service.ts";
import { registerDirectInputRoutes } from "../../../apps/coordinator/src/direct-input/routes.ts";

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(url).pathname.slice(1)))
  throw new Error("Direct input PG tests require a dedicated evoloop_*_test database");
const schema=`el_direct_${randomUUID().replaceAll("-","").slice(0,16)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const store=new PgDirectInputs(pool);
const projectId=randomUUID(),sessionId=randomUUID(),otherSessionId=randomUUID(),httpSessionId=randomUUID(),
  recoverySessionId=randomUUID(),noticeSessionId=randomUUID(),raceSessionId=randomUUID(),
  contentionSessionId=randomUUID(),queueSessionId=randomUUID(),changedSessionId=randomUUID(),orderSessionId=randomUUID(),firstSessionId=randomUUID(),interjectSessionId=randomUUID(),idleInterjectSessionId=randomUUID(),roleId=randomUUID();
const grant=(id=sessionId,maxTurns=2)=>({projectId,sessionId:id,senderActorId:"user",receiverRoleId:roleId,
  receiverActorId:"agent",cwd:"/tmp/direct-test",maxTurns,enabled:true,canSteer:true,canStart:true});
const input=(expectedTurnId:string|null=null)=>({inputId:randomUUID(),operationId:randomUUID(),content:"Additional authorized detail",expectedTurnId});
const hash="a".repeat(64);
/** A refusal that provably reached no runtime is saved as one queued message, not thrown at the person. */
const assertQueued=async(pending:Promise<{record:{state:string;queuedMessageId?:string|null}}>)=>{
  const result=await pending;assert.equal(result.record.state,"rejected");assert.ok(result.record.queuedMessageId);
};

before(async()=>{
  await migrate(url!,schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Direct test',now())",[projectId]);
  for(const id of [sessionId,otherSessionId,httpSessionId,recoverySessionId,noticeSessionId,raceSessionId,contentionSessionId,queueSessionId,changedSessionId,orderSessionId,firstSessionId,interjectSessionId,idleInterjectSessionId])await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,
    authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,
    created_at,updated_at) VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never',
    'ready',1,$4,$5,$6,'agent',now(),now())`,[projectId,id,roleId,`thread-${id}`,`native-${id}`,randomUUID()]);
});

test("two simultaneous idle starts share one persistent slot",async()=>{
  const a=input(),b=input();
  const outcomes=await Promise.allSettled([store.reserve(projectId,contentionSessionId,"user",a,grant(contentionSessionId),hash),
    store.reserve(projectId,contentionSessionId,"user",b,grant(contentionSessionId),hash)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,2,"the loser is queued, not failed");
  const records=outcomes.map(x=>(x as PromiseFulfilledResult<{record:{queuedMessageId?:string|null}}>).value.record);
  assert.equal(records.filter(x=>x.queuedMessageId).length,1,"exactly one of the two was queued");
  assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM session_message_processing
    WHERE project_id=$1 AND session_id=$2`,[projectId,contentionSessionId])).rows[0].n,1);
});

test("unlimited direct start preserves prior usage while an explicit cap still blocks",async()=>{
  const id=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,
    sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never','ready',1,$4,$5,$6,
    'agent',now(),now())`,[projectId,id,roleId,`thread-${id}`,`native-${id}`,randomUUID()]);
  for(let i=0;i<24;i++){
    const messageId=randomUUID();
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
      sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'user','old turn','replied',1,now(),now())`,
      [projectId,messageId,randomUUID(),id]);
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,
      operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'agent','completed',$6,$7,1,now(),now())`,
      [projectId,randomUUID(),messageId,id,randomUUID(),`old-turn-${i}`,hash]);
  }
  const unlimited={...grant(id),maxTurns:undefined};
  assert.equal((await store.inspect(projectId,id,'user')).used,24);
  const binding={projectId,sessionId:id,roleId,cwd:'/tmp/direct-test',authorizationScope:'project',
    nativeThreadId:`thread-${id}`,nativeSessionId:`native-${id}`,owner:'evoloop-codex-app-server' as const,
    resumeProfile:{actorId:'agent',model:null,sandbox:'danger-full-access' as const,approvalPolicy:'never' as const}};
  let current=grant(id,24);
  const service=new DirectInputService({store,canWrite:()=>true,
    admission:async()=>({grant:current,binding}),bindingFor:async()=>binding,
    runtime:()=>({isReady:()=>true,registerBinding:async()=>{},
      capabilities:()=>({delivery:{midTurnInput:true,idleTurnStart:true}} as never),
      qualifyConversationThread:async()=>({available:true,reason:'',fingerprint:hash}),
      startConversationTurn:async()=>{throw Error('unused')},steerTurn:async()=>{throw Error('unused')},
      listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})})});
  const sender={actorId:'user',projectIds:[projectId],permissions:['task','document','session']} as never;
  assert.equal((await service.capability(sender,projectId,id)).reasonCode,'MESSAGE_BUDGET_EXHAUSTED');
  current=unlimited;
  assert.equal((await service.capability(sender,projectId,id)).mode,'start');
  await assert.rejects(()=>store.reserve(projectId,id,'user',input(),grant(id,24),hash),/budget is exhausted/);
  const command=input();
  assert.equal((await store.reserve(projectId,id,'user',command,unlimited,hash)).record.mode,'start');
  assert.equal((await store.inspect(projectId,id,'user')).used,25,'old counted Turns remain counted');
});

test("automatic message processing remains the only source for two attached inputs",async()=>{
  const messageId=randomUUID(),processingId=randomUUID(),operationId=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
    sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'notice-sender','Automated notice','processing',1,now(),now())`,
    [projectId,messageId,operationId,noticeSessionId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,
    operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','running','notice-turn',$6,1,now(),now())`,
    [projectId,processingId,messageId,noticeSessionId,randomUUID(),hash]);
  const acceptedIds:string[]=[];
  for(let i=0;i<2;i++){
    const command=input("notice-turn");
    acceptedIds.push(command.inputId);
    const reserved=await store.reserve(projectId,noticeSessionId,"user",command,grant(noticeSessionId,1),"");
    assert.deepEqual(reserved.record.source,{kind:"message",id:messageId,processingId});
    await store.accept(projectId,command.inputId,"notice-turn",`notice-item-${i}`);
  }
  const exact=await store.acceptedForInputs(projectId,noticeSessionId,acceptedIds);
  assert.deepEqual(new Set(exact.map(item=>item.inputId)),new Set(acceptedIds));
  assert.equal((await store.acceptedForInputs(projectId,sessionId,acceptedIds)).length,0,
    'the same project cannot lend a steer Item to another Session');
  const other=input("notice-turn");
  await store.reserve(projectId,noticeSessionId,"other",other,{...grant(noticeSessionId),senderActorId:"other"},"");
  assert.equal((await store.list(projectId,noticeSessionId,1,undefined,"user")).items.length,1);
  const userPage=await store.list(projectId,noticeSessionId,1,undefined,"user");
  assert.equal((await store.list(projectId,noticeSessionId,10,userPage.nextCursor!,"user")).items.length,1);
  assert.equal((await store.list(projectId,noticeSessionId,10,undefined,"other")).items.length,1);
  assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM session_message_processing
    WHERE project_id=$1 AND session_id=$2`,[projectId,noticeSessionId])).rows[0].n,1);
});

test("a non-steerable steer is rejected and its exact content becomes one queued ordinary message",async()=>{
  const primaryMessageId=randomUUID(),primaryProcessingId=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
    sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'sender','Primary turn','processing',1,now(),now())`,
    [projectId,primaryMessageId,randomUUID(),queueSessionId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,
    operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','running','queue-turn',$6,1,now(),now())`,
    [projectId,primaryProcessingId,primaryMessageId,queueSessionId,randomUUID(),hash]);
  const command=input("queue-turn");
  const reserved=await store.reserve(projectId,queueSessionId,"user",command,grant(queueSessionId,1),"");
  assert.equal(reserved.record.mode,"steer");
  const queued=await store.rejectSteerAndQueue(projectId,command.inputId,"cannot steer a review turn");
  assert.equal(queued.state,"rejected");
  assert.equal(queued.nativeItemId,null);
  const rows=(await pool.query(`SELECT message_id,operation_id,target_kind,session_id,sender_actor_id,content,state
    FROM session_message WHERE project_id=$1 AND message_id=$2`,[projectId,command.inputId])).rows;
  assert.equal(rows.length,1);
  assert.deepEqual({...rows[0]},{
    message_id:command.inputId,operation_id:command.operationId,target_kind:"owned",session_id:queueSessionId,
    sender_actor_id:"user",content:command.content,state:"queued",
  },"the queued message reuses the original operation ID only in session_message, a separate table");
  assert.equal(queued.queuedMessageId,command.inputId);
  const repeated=await store.rejectSteerAndQueue(projectId,command.inputId,"repeat");
  assert.equal(repeated.state,"rejected");
  assert.equal(repeated.queuedMessageId,command.inputId,"a repeated answer still names the queued message");
  assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM session_message
    WHERE project_id=$1 AND operation_id=$2`,[projectId,command.operationId])).rows[0].n,1,
  "a repeated rejection cannot duplicate the queued message");
  // The steer was inserted into a message Turn, so its record carries that Turn's processing_id. A later read
  // (lost receipt, page refresh, CLI show, history) must still say "queued", or the person resends and the Leader gets it twice.
  assert.equal(reserved.record.source.processingId,primaryProcessingId);
  assert.equal((await store.get(projectId,command.inputId))?.queuedMessageId,command.inputId);
  const listed=(await store.list(projectId,queueSessionId,50)).items.find(x=>x.inputId===command.inputId);
  assert.equal(listed?.queuedMessageId,command.inputId);
  const replayed=await store.reserve(projectId,queueSessionId,"user",command,grant(queueSessionId,1),"");
  assert.equal(replayed.created,false);
  assert.equal(replayed.record.queuedMessageId,command.inputId,"a same-ID replay answers with the queued message");
});

test("terminal commit overtaking direct receipt binds original Turn without releasing a newer slot",async()=>{
  const command=input();
  await store.reserve(projectId,raceSessionId,"user",command,grant(raceSessionId),hash);
  await pool.query(`UPDATE session_message_processing SET state='running',native_turn_id='race-turn',
    version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2`,[projectId,command.inputId]);
  await pool.query(`UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now()
    WHERE project_id=$1 AND message_id=$2`,[projectId,command.inputId]);
  await pool.query(`UPDATE session_message SET state='replied',version=version+1,updated_at=now()
    WHERE project_id=$1 AND message_id=$2`,[projectId,command.inputId]);
  assert.equal((await store.accept(projectId,command.inputId,"race-turn",null)).state,"accepted");
  const next=input();
  assert.equal((await store.reserve(projectId,raceSessionId,"user",next,grant(raceSessionId),hash)).record.state,"attempted");
  assert.equal((await store.get(projectId,next.inputId))?.state,"attempted");
});

test("lost native start acknowledgement keeps original slot and reconciles without resending",async()=>{
  const binding={projectId,sessionId:recoverySessionId,roleId,cwd:"/tmp/direct-test",authorizationScope:"project",
    nativeThreadId:`thread-${recoverySessionId}`,nativeSessionId:`native-${recoverySessionId}`,owner:"evoloop-codex-app-server" as const,
    resumeProfile:{actorId:"agent",model:null,sandbox:"danger-full-access" as const,approvalPolicy:"never" as const}};
  const command=input();let starts=0;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:"",fingerprint:hash}),
    capabilities:()=>({delivery:{midTurnInput:true,idleTurnStart:true}} as never),
    startConversationTurn:async()=>{starts++;throw new Error("lost ack");},
    steerTurn:async()=>{throw new Error("unexpected steer");},
    listTurns:async()=>({data:[{id:"recovered-turn",status:"inProgress",completedAtUtc:null}],nextCursor:null}),
    listItems:async()=>({data:[{id:"recovered-item",type:"userMessage",clientUserMessageId:command.inputId}],nextCursor:null})};
  const principal={actorId:"user",projectIds:[projectId],permissions:["task","document","session"]} as never;
  const service=new DirectInputService({store,runtime:()=>runtime,canWrite:()=>true,
    admission:async()=>({grant:grant(recoverySessionId),binding}),bindingFor:async()=>binding});
  assert.equal((await service.submit(principal,projectId,recoverySessionId,command)).state,"unknown");
  assert.equal((await service.submit(principal,projectId,recoverySessionId,command)).state,"unknown");
  assert.equal(starts,1);
  await assertQueued(store.reserve(projectId,recoverySessionId,"user",input(),grant(recoverySessionId),hash));
  const reconciled=await service.reconcile(principal,projectId,command.inputId);
  assert.equal(reconciled.state,"accepted");assert.equal(reconciled.actualTurnId,"recovered-turn");
  assert.equal(reconciled.nativeItemId,"recovered-item");assert.equal(starts,1);
});

test("HTTP keeps exact input and actor receipts while repeated steer uses the same native Turn",async()=>{
  const binding={projectId,sessionId:httpSessionId,roleId,cwd:"/tmp/direct-test",authorizationScope:"project",
    nativeThreadId:`thread-${httpSessionId}`,nativeSessionId:`native-${httpSessionId}`,owner:"evoloop-codex-app-server" as const,
    resumeProfile:{actorId:"agent",model:null,sandbox:"danger-full-access" as const,approvalPolicy:"never" as const}};
  const turn={id:"http-turn",status:"inProgress" as const,completedAtUtc:null};
  const writes:string[]=[];
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:"",fingerprint:hash}),
    capabilities:()=>({delivery:{midTurnInput:true,idleTurnStart:true}} as never),
    startConversationTurn:async(_binding:unknown,_content:string,id:string)=>{writes.push(`start:${id}`);return turn;},
    steerTurn:async(_binding:unknown,_turnId:string,_content:string,id:string)=>{writes.push(`steer:${id}`);return {turnId:turn.id,itemId:null};},
    listTurns:async()=>({data:[turn],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  let principal={actorId:"user",projectIds:[projectId],permissions:["task","document","session"]};
  let authorized=true;
  const service=new DirectInputService({store,runtime:()=>runtime,canWrite:()=>true,
    admission:async()=>{if(!authorized)throw new Error("revoked");return {grant:grant(httpSessionId,1),binding};},
    bindingFor:async()=>binding});
  const app=Fastify();app.decorateRequest("principal",null);
  app.addHook("onRequest",async request=>{request.principal=principal as never;});
  app.setErrorHandler((error,_request,reply)=>{reply.code(error.message==="revoked"?403:409).send({code:error.message});});
  registerDirectInputRoutes(app,service);
  const endpoint=`/api/projects/${projectId}/sessions/${httpSessionId}/direct-inputs`;
  try{
    const first=input();
    const started=await app.inject({method:"POST",url:endpoint,payload:first});
    assert.equal(started.statusCode,200);assert.equal(started.json().state,"accepted");
    assert.equal(started.json().source.kind,"message");
    assert.equal(started.json().content,undefined);
    const capability=await app.inject({method:"GET",url:`/api/projects/${projectId}/sessions/${httpSessionId}/direct-input-capability`});
    assert.equal(capability.json().available,true);assert.equal(capability.json().mode,"steer");
    assert.equal(capability.json().expectedTurnId,turn.id);
    for(let n=0;n<2;n++){
      const extra=input(turn.id);
      const receipt=await app.inject({method:"POST",url:endpoint,payload:extra});
      assert.equal(receipt.statusCode,200);assert.equal(receipt.json().source.id,first.inputId);
      assert.equal(receipt.json().actualTurnId,turn.id);
      assert.equal((await app.inject({method:"POST",url:endpoint,payload:extra})).json().inputId,extra.inputId);
    }
    assert.equal(writes.length,3);
    authorized=false;
    const denied=await app.inject({method:"POST",url:endpoint,payload:input(turn.id)});
    assert.equal(denied.statusCode,403);assert.equal(writes.length,3);
    const disabled=await app.inject({method:"GET",url:`/api/projects/${projectId}/sessions/${httpSessionId}/direct-input-capability`});
    assert.equal(disabled.json().available,false);
    principal={actorId:"other",projectIds:[projectId],permissions:["task","document","session"]};
    const privateRead=await app.inject({method:"GET",url:`${endpoint}/${first.inputId}`});
    assert.equal(privateRead.statusCode,409);
  }finally{await app.close();}
});
after(async()=>{await pool.end();const c=new pg.Client({connectionString:url});await c.connect();
  try{await c.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await c.end();}});

test("idle reserve uses original processing slot and budget, unknown retains it, exact terminal frees it",async()=>{
  const first=input();
  const reserved=await store.reserve(projectId,sessionId,"user",first,grant(),hash);
  assert.equal(reserved.created,true);assert.equal(reserved.record.mode,"start");
  assert.equal(reserved.record.state,"attempted");
  assert.equal((await store.reserve(projectId,sessionId,"user",first,grant(),hash)).created,false);
  await store.unknown(projectId,first.inputId,"lost acknowledgement");
  // (A start refused while the primary is unknown is queued; its message then waits behind the recovery gate, so it is checked last.)
  const accepted=await store.accept(projectId,first.inputId,"turn-direct-1",null);
  assert.equal(accepted.state,"accepted");
  const supplement=input("turn-direct-1");
  const steered=await store.reserve(projectId,sessionId,"user",supplement,grant(sessionId,1),"");
  assert.equal(steered.record.mode,"steer");
  assert.equal(steered.record.source.id,first.inputId);
  assert.equal((await store.accept(projectId,supplement.inputId,"turn-direct-1","item-1")).nativeItemId,"item-1");
  const stale=input("wrong");
  const converted=await store.reserve(projectId,sessionId,"user",stale,grant(),"");
  assert.equal(converted.record.state,"rejected","a stale expected Turn is no longer an error: the text is queued once (TURN_CHANGED tests below)");
  assert.equal(converted.record.queuedMessageId,stale.inputId);
  const lateStart=input();
  assert.equal((await store.reserve(projectId,sessionId,"user",lateStart,grant(),"")).record.queuedMessageId,lateStart.inputId,"a start that finds a running Turn is queued, not an error");
  const processing=(await pool.query("SELECT * FROM session_message_processing WHERE project_id=$1 AND message_id=$2",
    [projectId,first.inputId])).rows[0];
  await pool.query(`UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now()
    WHERE project_id=$1 AND processing_id=$2 AND version=$3`,[projectId,processing.processing_id,processing.version]);
  await pool.query(`UPDATE session_message SET state='replied',version=version+1,updated_at=now()
    WHERE project_id=$1 AND message_id=$2`,[projectId,first.inputId]);
  await assert.rejects(()=>store.reserve(projectId,sessionId,"user",input(),grant(sessionId,1),hash),/budget is exhausted/);
  const later=input();
  assert.equal((await store.reserve(projectId,sessionId,"user",later,grant(sessionId,2),hash)).record.state,"attempted");
  await assert.rejects(()=>pool.query(`UPDATE session_message_processing SET state='completed',version=version+1,
    updated_at=now() WHERE project_id=$1 AND processing_id=$2`,[projectId,processing.processing_id]),/immutable/);
  assert.equal((await store.get(projectId,later.inputId))?.state,"attempted");
  assert.equal((await store.list(projectId,sessionId,10)).items.length,5);
});

test("requested business Run blocks start, then two steers retain one original source",async()=>{
  const taskId=randomUUID(),revisionId=randomUUID(),basisId=randomUUID(),docId=randomUUID(),docRevisionId=randomUUID();
  const c=await pool.connect();
  try {await c.query("BEGIN");
  await c.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,adopted_revision_id,kind,status)
    VALUES($1,$2,'Task',1,$3,$3,'task','published')`,[projectId,docId,docRevisionId]);
  await c.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason,
    media_type,original_name,assets_manifest) VALUES($1,$2,$3,'Body','markdown',$4,'agent',now(),'fixture','text/markdown',
    'task.md','[]'::jsonb)`,[projectId,docId,docRevisionId,hash]);
  await c.query(`INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,actor_id,reason,created_at)
    VALUES($1,$2,$3,$4,'agent','adopt',now())`,[projectId,randomUUID(),docId,docRevisionId]);
  await c.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,kind,
    content_document_id,content_revision_id) VALUES($1,$2,1,$3,'Task','check',$6,'in_progress',NULL,$4,$5)`,
    [projectId,taskId,revisionId,docId,docRevisionId,roleId]);
  await c.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,basis_set_id,
    actor_id,reason,created_at,kind,content_document_id,content_revision_id)
    VALUES($1,$2,$3,1,'Task','check',$7,'in_progress',$4,'agent','fixture',now(),NULL,$5,$6)`,
    [projectId,taskId,revisionId,basisId,docId,docRevisionId,roleId]);
  await c.query("INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed) VALUES($1,$2,$3,$4,false)",
    [projectId,taskId,revisionId,basisId]);
  await c.query(`INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id)
    VALUES($1,$2,$3,$4,$5,$6)`,[projectId,taskId,revisionId,basisId,docId,docRevisionId]);
  await c.query("UPDATE basis_set SET sealed=true WHERE project_id=$1 AND task_id=$2 AND basis_set_id=$3",
    [projectId,taskId,basisId]);
  await c.query("COMMIT");}catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
  const runId=randomUUID(),runOperationId=randomUUID();
  await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,
    input,input_hash,state,version,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'original task input',$8,'requested',1,'agent',now(),now())`,
    [projectId,runId,taskId,revisionId,basisId,otherSessionId,runOperationId,hash]);
  await assertQueued(store.reserve(projectId,otherSessionId,"user",input(),grant(otherSessionId),hash));
  await pool.query(`UPDATE runtime_run SET state='dispatching',version=version+1,updated_at=now()
    WHERE project_id=$1 AND run_id=$2`,[projectId,runId]);
  await assertQueued(store.reserve(projectId,otherSessionId,"user",input(),grant(otherSessionId),hash));
  await pool.query(`UPDATE runtime_run SET state='running',native_turn_id='business-turn',version=version+1,updated_at=now()
    WHERE project_id=$1 AND run_id=$2`,[projectId,runId]);
  for(let n=0;n<2;n++){
    const command=input("business-turn");
    const receipt=await store.reserve(projectId,otherSessionId,"user",command,grant(otherSessionId,1),"");
    assert.equal(receipt.record.source.kind,"run");assert.equal(receipt.record.source.id,runId);
    await store.accept(projectId,command.inputId,"business-turn",`user-item-${n}`);
  }
  const run=(await pool.query("SELECT task_revision_id,input_hash,state FROM runtime_run WHERE project_id=$1 AND run_id=$2",
    [projectId,runId])).rows[0];
  assert.equal(run.task_revision_id,revisionId);assert.equal(run.input_hash,hash);assert.equal(run.state,"running");
  assert.equal((await store.list(projectId,otherSessionId,10)).items.length,4,"two steers plus the two refused starts, each saved as a queued message");
});

test("an accepted start has no native Item until it is read back; the unbound list holds it, and recording the Item removes it",async()=>{
  const id=randomUUID(),turnId=`turn-${randomUUID()}`;
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,
    sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never','ready',1,$4,$5,$6,
    'agent',now(),now())`,[projectId,id,roleId,`thread-${id}`,`native-${id}`,randomUUID()]);
  const command=input();
  await store.reserve(projectId,id,"user",command,grant(id,5),hash);
  assert.ok(!(await store.unboundAccepted(50)).some(r=>r.inputId===command.inputId),"not accepted yet");
  const accepted=await store.accept(projectId,command.inputId,turnId,null);
  assert.equal(accepted.state,"accepted");assert.equal(accepted.nativeItemId,null);
  assert.ok((await store.unboundAccepted(50)).some(r=>r.inputId===command.inputId),"an accepted start without an Item is listed");
  const recorded=await store.accept(projectId,command.inputId,turnId,"item-1");
  assert.equal(recorded.nativeItemId,"item-1");
  assert.ok(!(await store.unboundAccepted(50)).some(r=>r.inputId===command.inputId),"once the Item is recorded it is not listed again");
  await assert.rejects(()=>store.accept(projectId,command.inputId,"another-turn","item-2"),/another Turn/);
  assert.equal((await store.get(projectId,command.inputId))!.nativeItemId,"item-1","the recorded Item is never replaced");
});

test("a held provider: an idle start is refused before anything is reserved, adding to a running Turn still goes through", async () => {
  const idle = randomUUID(), running = randomUUID();
  for (const id of [idle, running]) await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
    native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at) VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, id, roleId, `thread-${id}`, `native-${id}`, randomUUID()]);
  const primary = randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'sender','Primary','processing',1,now(),now())`, [projectId, primary, randomUUID(), running]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running','turn-live',$6,1,now(),now())`, [projectId, randomUUID(), primary, running, randomUUID(), hash]);
  const provider = (await pool.query("SELECT runtime_provider FROM runtime_session WHERE session_id=$1", [idle])).rows[0].runtime_provider;
  await pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at) VALUES($1,$2,$3,'held','quota_exhausted','balance',1,now())`,
    [projectId, randomUUID(), provider]);
  try {
    assert.equal(await store.providerHeld(projectId, idle), true);
    const start = input();
    await assert.rejects(store.reserve(projectId, idle, "user", start, grant(idle, 5), hash), { code: "PROVIDER_HELD" });
    assert.equal(await store.get(projectId, start.inputId), null, "nothing was reserved: no input record, no message");
    assert.equal((await pool.query("SELECT count(*)::int n FROM session_message WHERE message_id=$1", [start.inputId])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM session_message_processing WHERE session_id=$1", [idle])).rows[0].n, 0, "no new Turn was begun");
    const steer = await store.reserve(projectId, running, "user", input("turn-live"), grant(running, 5), "");
    assert.equal(steer.record.mode, "steer"); assert.equal(steer.record.state, "attempted", "adding to the running Turn is not a new start");
  } finally { await pool.query("UPDATE runtime_provider_hold SET state='released',released_at=now(),released_by='test',version=version+1 WHERE project_id=$1 AND state='held'", [projectId]); }
});

test("a stopped Session: an idle start is refused before anything is reserved, with the reason named", async () => {
  const stopped = randomUUID(), primary = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
    native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at) VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,
    [projectId, stopped, roleId, `thread-${stopped}`, `native-${stopped}`, randomUUID()]);
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'sender','Fails','processing',1,now(),now())`, [projectId, primary, randomUUID(), stopped]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','running','turn-fails',$6,1,now(),now())`, [projectId, randomUUID(), primary, stopped, randomUUID(), hash]);
  await pool.query("UPDATE session_message_processing SET state='failed',failure='boom',version=version+1,updated_at=now() WHERE message_id=$1", [primary]);
  await pool.query("UPDATE session_message SET state='failed',version=version+1 WHERE message_id=$1", [primary]);
  assert.equal((await store.inspect(projectId, stopped, "user")).stop?.code, "RECOVERY_BLOCKED");
  const start = input();
  await assert.rejects(store.reserve(projectId, stopped, "user", start, grant(stopped, 5), hash), { code: "RECOVERY_BLOCKED", message: /要放行/ });
  assert.equal(await store.get(projectId, start.inputId), null, "nothing was reserved: no input record, no message");
  assert.equal((await pool.query("SELECT count(*)::int n FROM session_message WHERE message_id=$1", [start.inputId])).rows[0].n, 0);
});

const messageCount=async(id:string,operationId:string)=>(await pool.query(`SELECT count(*)::integer AS n FROM session_message
  WHERE project_id=$1 AND (message_id=$2 OR operation_id=$3)`,[projectId,id,operationId])).rows[0].n;
async function running(id:string,turn:string){
  const messageId=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
    sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'sender','Primary turn','processing',1,now(),now())`,[projectId,messageId,randomUUID(),id]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,
    operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','running',$6,$7,1,now(),now())`,[projectId,randomUUID(),messageId,id,randomUUID(),turn,hash]);
  return messageId;
}

test("TURN_CHANGED: a steer for a Turn that is no longer current becomes one queued message, and a repeat adds nothing",async()=>{
  const primary=await running(changedSessionId,"turn-now");
  const command=input("turn-before");
  const reserved=await store.reserve(projectId,changedSessionId,"user",command,grant(changedSessionId,5),"");
  assert.equal(reserved.created,true);
  assert.equal(reserved.record.state,"rejected"); assert.match(reserved.record.reason!,/^TURN_CHANGED/);
  assert.equal(reserved.record.queuedMessageId,command.inputId);
  const rows=(await pool.query(`SELECT message_id,operation_id,state,content FROM session_message WHERE project_id=$1 AND operation_id=$2`,[projectId,command.operationId])).rows;
  assert.deepEqual(rows.map(row=>({...row})),[{message_id:command.inputId,operation_id:command.operationId,state:"queued",content:command.content}],
    "the original input ID and operation ID, one message");
  const again=await store.reserve(projectId,changedSessionId,"user",command,grant(changedSessionId,5),"");
  assert.equal(again.created,false); assert.equal(again.record.inputId,command.inputId);
  assert.equal(await messageCount(command.inputId,command.operationId),1,"the same input ID twice is still one message");
  const read=await store.get(projectId,command.inputId);
  assert.equal(read?.state,"rejected"); assert.equal(read?.queuedMessageId,command.inputId,"the readback says it was queued");
  assert.equal((await store.list(projectId,changedSessionId,10)).items.find(x=>x.inputId===command.inputId)?.queuedMessageId,command.inputId);
  // The primary Turn is untouched: no second processing, no steer was recorded as sent.
  assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM session_message_processing WHERE project_id=$1 AND session_id=$2`,[projectId,changedSessionId])).rows[0].n,1);
  assert.ok(primary);
  // A plain refusal (no message saved) does not read as queued.
  const plain=input("turn-now");
  const steer=await store.reserve(projectId,changedSessionId,"user",plain,grant(changedSessionId,5),"");
  assert.equal(steer.record.mode,"steer"); assert.equal(steer.record.state,"attempted");
  const refused=await store.reject(projectId,plain.inputId,"native refused");
  assert.equal(refused.state,"rejected");
  assert.equal((await store.get(projectId,plain.inputId))?.queuedMessageId,null);
  // Changed the other way: a start that now finds a running Turn is provably unsent too, so it is queued the same way.
  const start=input();
  const late=await store.reserve(projectId,changedSessionId,"user",start,grant(changedSessionId,5),hash);
  assert.equal(late.record.mode,"start"); assert.equal(late.record.state,"rejected"); assert.equal(late.record.queuedMessageId,start.inputId);
  assert.equal(await messageCount(start.inputId,start.operationId),1);
  assert.equal((await store.reserve(projectId,changedSessionId,"user",start,grant(changedSessionId,5),hash)).created,false,"a repeat of the start is the same receipt");
  assert.equal((await store.get(projectId,start.inputId))?.queuedMessageId,start.inputId);
  assert.equal(await messageCount(start.inputId,start.operationId),1);
});

test("TURN_CHANGED: a steer whose Turn already ended on an idle Session is queued too",async()=>{
  const command=input("turn-gone");
  const reserved=await store.reserve(projectId,orderSessionId,"user",command,grant(orderSessionId,5),hash);
  assert.equal(reserved.record.state,"rejected"); assert.equal(reserved.record.queuedMessageId,command.inputId);
  assert.equal(await messageCount(command.inputId,command.operationId),1);
});

test("a person's insert on an idle Session takes the slot before a notice already waiting; the notice then waits its turn",async()=>{
  const notice=randomUUID(),noticeOperation=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
    sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'coordinator','A Task was created for Leader triage','queued',1,now() - interval '1 minute',now() - interval '1 minute')`,
    [projectId,notice,noticeOperation,firstSessionId]);
  const command=input();
  const reserved=await store.reserve(projectId,firstSessionId,"user",command,grant(firstSessionId,5),hash);
  assert.equal(reserved.record.mode,"start"); assert.equal(reserved.record.state,"attempted");
  const processing=(await pool.query(`SELECT message_id,state FROM session_message_processing WHERE project_id=$1 AND session_id=$2
    AND state IN ('dispatching','running','unknown')`,[projectId,firstSessionId])).rows;
  assert.deepEqual(processing.map(row=>row.message_id),[command.inputId],"the person's input holds the only slot");
  assert.equal((await pool.query(`SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2`,[projectId,notice])).rows[0].state,"queued",
    "the waiting notice is neither lost nor started beside it");
  await assert.rejects(pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,
    operation_id,receiver_actor_id,state,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'agent','dispatching',$6,1,now(),now())`,[projectId,randomUUID(),notice,firstSessionId,noticeOperation,hash]),
    "a second processing cannot occupy the Session");
});

test("a steer whose primary Turn is not bound yet is queued once and a repeat returns the same receipt",async()=>{
  const id=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
    native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at) VALUES($1,$2,$3,'/tmp/direct-test','project',
    'danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,[projectId,id,roleId,`thread-${id}`,`native-${id}`,randomUUID()]);
  const messageId=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'sender','Primary','processing',1,now(),now())`,[projectId,messageId,randomUUID(),id]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
    read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'agent','dispatching',$6,1,now(),now())`,[projectId,randomUUID(),messageId,id,randomUUID(),hash]);
  const command=input("turn-seen");
  const reserved=await store.reserve(projectId,id,"user",command,grant(id,5),"");
  assert.equal(reserved.record.state,"rejected"); assert.match(reserved.record.reason!,/^NOT_BOUND/); assert.equal(reserved.record.queuedMessageId,command.inputId);
  const again=await store.reserve(projectId,id,"user",command,grant(id,5),"");
  assert.equal(again.created,false); assert.equal(again.record.queuedMessageId,command.inputId,"the replay inside reserve says queued too");
  assert.equal(await messageCount(command.inputId,command.operationId),1);
});

test("the ordinary message entry refuses an ID that is already a direct input and accepts one that was refused",async()=>{
  const accepted=input("turn-now");
  const reserved=await store.reserve(projectId,changedSessionId,"user",accepted,grant(changedSessionId,9),"");
  assert.equal(reserved.record.mode,"steer"); assert.equal(reserved.record.state,"attempted");
  const post=async(messageId:string)=>{
    const c=await pool.connect();
    try{
      await c.query("BEGIN");
      await new PgSessionMessages(c,projectId).insertSessionMessage({id:messageId,projectId,operationId:randomUUID(),
        target:{kind:"owned",sessionId:changedSessionId},senderActorId:"user",content:accepted.content,context:null,replyToMessageId:null,
        state:"queued",version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),blockedReason:null} as never);
      await c.query("COMMIT");
    }catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
  };
  await assert.rejects(post(accepted.inputId),{code:"INPUT_ID_IS_DIRECT_INPUT"},"a direct input in flight is not queued again");
  await store.accept(projectId,accepted.inputId,"turn-now","item-1");
  await assert.rejects(post(accepted.inputId),{code:"INPUT_ID_IS_DIRECT_INPUT"},"nor after the runtime took it");
  const refused=input("turn-now");
  await store.reserve(projectId,changedSessionId,"user",refused,grant(changedSessionId,9),"");
  await store.reject(projectId,refused.inputId,"explicit refusal");
  await post(refused.inputId);
  assert.equal(await messageCount(refused.inputId,"00000000-0000-4000-8000-000000000000"),1,"a refused input's ID may become a message");
});

// ---- Task e0bcde26 (follow-up to #350) ---------------------------------------------------------------------------------------
const freshSession=async()=>{
  const id=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
    native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at) VALUES($1,$2,$3,'/tmp/direct-test','project',
    'danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,[projectId,id,roleId,`thread-${id}`,`native-${id}`,randomUUID()]);
  return id;
};
const postMessage=async(sessionId:string,messageId:string,operationId=randomUUID(),content="queued text")=>{
  const c=await pool.connect();
  try{
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[projectId]);
    await new PgSessionMessages(c,projectId).insertSessionMessage({id:messageId,projectId,operationId,target:{kind:"owned",sessionId},senderActorId:"user",
      content,context:null,replyToMessageId:null,state:"queued",version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),blockedReason:null} as never);
    await c.query("COMMIT");
  }catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
};
const directRows=async(inputId:string)=>Number((await pool.query("SELECT count(*)::integer AS n FROM session_direct_input WHERE project_id=$1 AND input_id=$2",[projectId,inputId])).rows[0].n);

test("item 3: an ID that is already a queued ordinary message is refused by the store for an insert, so the text goes to the Leader once",async()=>{
  const id=await freshSession();
  await running(id,"turn-x");
  const queued=input("turn-x");
  await postMessage(id,queued.inputId,queued.operationId,queued.content);
  // Queue first, then insert under the same ID (a lost queue receipt, then --mode insert --input SAME): refused at the store, nothing recorded.
  await assert.rejects(store.reserve(projectId,id,"user",queued,grant(id,5),""),{code:"INPUT_ID_IS_MESSAGE"});
  assert.equal(await directRows(queued.inputId),0,"no direct input was recorded");
  assert.equal(await messageCount(queued.inputId,queued.operationId),1,"still exactly one message");
  // The same operation ID under another input ID is the same intent: refused too.
  const other={...input("turn-x"),operationId:queued.operationId};
  await assert.rejects(store.reserve(projectId,id,"user",other,grant(id,5),""),{code:"INPUT_ID_IS_MESSAGE"});
  // An idle Session (an insert would start a Turn) is refused the same way.
  const idle=await freshSession();
  const idleQueued=input();
  await postMessage(idle,idleQueued.inputId,idleQueued.operationId,idleQueued.content);
  await assert.rejects(store.reserve(projectId,idle,"user",idleQueued,grant(idle,5),hash),{code:"INPUT_ID_IS_MESSAGE"});
  assert.equal(await directRows(idleQueued.inputId),0);
});

test("item 3: a queue and an insert racing on one ID never both take effect",async()=>{
  for(let round=0;round<5;round++){
    const id=await freshSession();
    const turn=`turn-race-${randomUUID()}`;
    await running(id,turn);
    const command=input(turn);
    const settled=await Promise.allSettled([postMessage(id,command.inputId,command.operationId,command.content),
      store.reserve(projectId,id,"user",command,grant(id,5),"")]);
    const messages=await messageCount(command.inputId,command.operationId);
    const direct=await directRows(command.inputId);
    const directLive=direct===1&&(await store.get(projectId,command.inputId))!.state!=="rejected";
    assert.ok(!(messages>=1&&directLive),`round ${round}: a message and a live direct input both exist (${JSON.stringify(settled.map(x=>x.status))})`);
    assert.equal(settled.filter(x=>x.status==="fulfilled").length,1,`round ${round}: exactly one side wins`);
  }
});

test("item 4: a refusal that arrives after a concurrent reconcile flipped the input to unknown still queues it once; a retry without that proof does not",async()=>{
  const id=await freshSession();
  await running(id,"turn-reconcile");
  const command=input("turn-reconcile");
  const binding={projectId,sessionId:id,roleId,nativeThreadId:`thread-${id}`,nativeSessionId:`native-${id}`,cwd:"/tmp/direct-test",authorizationScope:"project",owner:"evoloop-codex-app-server"} as never;
  const { RuntimeServerError }=await import("@evoloop/contracts/runtime");
  const runtime={isReady:()=>true,registerBinding:async()=>undefined,
    capabilitiesFor:()=>({delivery:{midTurnInput:true,idleTurnStart:true}}),
    // While the steer is on the wire, someone runs reconcile (or show, before it was read only): nothing matched, so the input became unknown.
    steerTurn:async()=>{
      await store.unknown(projectId,command.inputId,"No unique original input in bounded native history");
      throw new RuntimeServerError("turn/steer",7,-32600,"no active turn to steer");
    }} as never;
  const service=new DirectInputService({store,runtime:()=>runtime,canWrite:()=>true,admission:async()=>({grant:grant(id,5),binding}),bindingFor:async()=>binding});
  const principal={actorId:"user",projectIds:[projectId],permissions:["task","document","session"] as ("task"|"document"|"session"|"management")[]};
  const receipt=await service.submit(principal,projectId,id,command);
  assert.equal(receipt.state,"rejected","the runtime's own refusal is proof the steer was not applied");
  assert.equal(receipt.queuedMessageId,command.inputId,"so the text was saved as one queued message, not lost between 'unknown' and 'rejected'");
  assert.equal(await messageCount(command.inputId,command.operationId),1);
  // Without that proof an unknown steer is never turned into a message (it may already have reached the Turn).
  const other=await freshSession();
  await running(other,"turn-o");
  const maybe=input("turn-o");
  await store.reserve(projectId,other,"user",maybe,grant(other,5),"");
  await store.unknown(projectId,maybe.inputId,"lost reply");
  await assert.rejects(store.rejectSteerAndQueue(projectId,maybe.inputId,"later retry without proof"),{code:"INPUT_STATE"});
  assert.equal(await messageCount(maybe.inputId,maybe.operationId),0,"no message was made");
});

// ---- Task c0dba0fa (rework of #383) -----------------------------------------------------------------------------------------------
test("the ordinary entry refuses a new message ID that carries the operation ID of a live direct input (symmetric with reserve): one intent enters the Leader once",async()=>{
  const id=await freshSession();
  await running(id,`turn-op-${randomUUID()}`);
  const turn=(await pool.query("SELECT native_turn_id FROM session_message_processing WHERE session_id=$1",[id])).rows[0].native_turn_id as string;
  const insert=input(turn);                                   // input I1, operation O
  const reserved=await store.reserve(projectId,id,"user",insert,grant(id,5),"");
  assert.equal(reserved.record.state,"attempted"); assert.equal(reserved.record.mode,"steer");
  // The same intent asked to queue under a different message ID I2 (same operation O): refused, nothing saved.
  const I2=randomUUID();
  await assert.rejects(postMessage(id,I2,insert.operationId,insert.content),{code:"INPUT_ID_IS_DIRECT_INPUT"});
  assert.equal(await messageCount(I2,insert.operationId),0,"no message was saved under I2 or under O");
  assert.equal(await directRows(insert.inputId),1,"the direct input is still the one entry");
  // The same message ID (I1) is refused as before, and a refused (rejected) direct input still frees its ID and operation for the queue.
  await assert.rejects(postMessage(id,insert.inputId,randomUUID(),insert.content),{code:"INPUT_ID_IS_DIRECT_INPUT"});
  await store.reject(projectId,insert.inputId,"explicit refusal");
  await postMessage(id,I2,insert.operationId,insert.content);
  assert.equal(await messageCount(I2,insert.operationId),1,"after a plain refusal the text may be queued, once");
});

test("a -32603 on a steer leaves the input unknown with no message; only a refusal that answers the request itself queues it",async()=>{
  const id=await freshSession();
  await running(id,`turn-603-${randomUUID()}`);
  const turn=(await pool.query("SELECT native_turn_id FROM session_message_processing WHERE session_id=$1",[id])).rows[0].native_turn_id as string;
  const command=input(turn);
  const binding={projectId,sessionId:id,roleId,nativeThreadId:`thread-${id}`,nativeSessionId:`native-${id}`,cwd:"/tmp/direct-test",authorizationScope:"project",owner:"evoloop-codex-app-server"} as never;
  const { RuntimeServerError }=await import("@evoloop/contracts/runtime");
  let code=-32603;
  const runtime={isReady:()=>true,registerBinding:async()=>undefined,capabilitiesFor:()=>({delivery:{midTurnInput:true,idleTurnStart:true}}),
    steerTurn:async()=>{throw new RuntimeServerError("turn/steer",9,code,"native error");}} as never;
  const service=new DirectInputService({store,runtime:()=>runtime,canWrite:()=>true,admission:async()=>({grant:grant(id,5),binding}),bindingFor:async()=>binding});
  const principal={actorId:"user",projectIds:[projectId],permissions:["task","document","session"] as ("task"|"document"|"session"|"management")[]};
  const receipt=await service.submit(principal,projectId,id,command);
  assert.equal(receipt.state,"unknown","not provably unsent: unknown, to be reconciled");
  assert.equal(await messageCount(command.inputId,command.operationId),0,"and not queued");
  // A later retry without proof cannot turn it into a message either.
  await assert.rejects(store.rejectSteerAndQueue(projectId,command.inputId,"retry without proof"),{code:"INPUT_STATE"});
  // -32600 for another input on the same Session queues exactly one message.
  code=-32600;
  const other=input(turn);
  const queued=await service.submit(principal,projectId,id,other);
  assert.equal(queued.state,"rejected"); assert.equal(queued.queuedMessageId,other.inputId);
  assert.equal(await messageCount(other.inputId,other.operationId),1);
});

test("Q2: a direct input into a running Turn is a message.inserted event and an idle start a message.started event, from the sender, metadata only",async()=>{
  const rows=(await pool.query("SELECT kind,category,from_ref,subject_kind,new_state FROM sched_event WHERE project_id=$1 AND kind IN ('message.inserted','message.started','message.queued')",[projectId])).rows;
  assert.ok(rows.some(r=>r.kind==='message.inserted'&&r.subject_kind==='input'&&r.category==='message'&&r.from_ref==='user'),'a steer is an insertion');
  assert.ok(rows.some(r=>r.kind==='message.started'&&r.from_ref==='user'),'an idle start is a started message');
  assert.ok(rows.some(r=>r.kind==='message.queued'),'a refused steer saved as a queued message is a queued message');
});

test("defect 52eb5ecf: an idle start is recorded as message.started only — never also as message.queued — and its message then ends as an ordinary state change",async()=>{
  const id=randomUUID(),command={inputId:id,operationId:randomUUID(),content:"Start on an idle Session",expectedTurnId:null};
  const startSession=randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/direct-test','project','danger-full-access','never','ready',1,$4,$5,$6,'agent',now(),now())`,[projectId,startSession,roleId,`thread-${startSession}`,`native-${startSession}`,randomUUID()]);
  const reserved=await store.reserve(projectId,startSession,"user",command,grant(startSession),hash);
  assert.equal(reserved.record.mode,"start");
  const kinds=(await pool.query("SELECT kind FROM sched_event WHERE project_id=$1 AND subject_id=$2 ORDER BY seq",[projectId,id])).rows.map(r=>r.kind);
  assert.deepEqual(kinds,["message.started"],"the message was inserted already processing: not queued");
  await pool.query("ALTER TABLE session_message DISABLE TRIGGER USER");
  await pool.query("UPDATE session_message SET state='replied' WHERE project_id=$1 AND message_id=$2",[projectId,id]);
  await pool.query("ALTER TABLE session_message ENABLE TRIGGER USER");
});

// Item 19: one step to put a queued message into the running Turn.
const queuedMessage=async(sessionId:string,content="Please also check the logs",sender="user")=>{
  const id=randomUUID(),operationId=randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,$5,$6,'queued',1,now(),now())`,[projectId,id,operationId,sessionId,sender,content]);
  return {id,operationId,content};
};
const interjection=(message:{id:string;content:string},turn:string|null)=>({inputId:randomUUID(),operationId:randomUUID(),content:message.content,expectedTurnId:turn,fromMessageId:message.id});
const stateOf=async(id:string)=>(await pool.query("SELECT state,blocked_reason,version FROM session_message WHERE project_id=$1 AND message_id=$2",[projectId,id])).rows[0];
const pendingIds=async()=>{
  const ids:string[]=[];
  for(let offset=0;;offset+=100){const page=await new PgSessionMessages(pool as never,projectId).listPendingSessionMessages(100,offset);ids.push(...page.map(m=>m.id));if(page.length<100)return ids;}
};

test("interjection: an accepted steer takes the queued message out of the queue in the same step, and nothing sends it twice",async()=>{
  await running(interjectSessionId,"turn-interject");
  const queued=await queuedMessage(interjectSessionId);
  assert.equal((await pendingIds()).includes(queued.id),false,"a running Turn holds the line");
  const command=interjection(queued,"turn-interject");
  const reserved=await store.reserve(projectId,interjectSessionId,"user",command,grant(interjectSessionId,5),"");
  assert.equal(reserved.record.mode,"steer");
  assert.equal(reserved.record.state,"attempted");
  assert.equal(reserved.record.fromMessageId,queued.id);
  assert.equal((await stateOf(queued.id)).state,"queued","still queued until the steer is acknowledged");
  // The Turn ends while the steer's answer is still unknown (a crash, a lost receipt): the queue must not start the message as a new Turn.
  await pool.query("UPDATE session_message_processing SET state='completed',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'",[projectId,interjectSessionId]);
  assert.equal((await pendingIds()).includes(queued.id),false,"the queue does not offer it while the steer is undecided: a crash here cannot send it a second time");
  const accepted=await store.accept(projectId,command.inputId,"turn-interject","item-1");
  assert.equal(accepted.state,"accepted");
  const after=await stateOf(queued.id);
  assert.equal(after.state,"cancelled");
  assert.match(after.blocked_reason,/^INTERJECTED: /);
  assert.ok(after.blocked_reason.includes(command.inputId),"the message says which input carried it");
  assert.equal((await pendingIds()).includes(queued.id),false);
  assert.equal((await store.accept(projectId,command.inputId,"turn-interject","item-1")).state,"accepted","a repeat changes nothing");
  assert.equal((await stateOf(queued.id)).state,"cancelled");
});

test("interjection: a refused steer leaves the queued message in its place and saves no second message",async()=>{
  await running(interjectSessionId,"turn-i2");
  const queued=await queuedMessage(interjectSessionId,"Stay in line");
  const stale=interjection(queued,"turn-i2-before");
  await assert.rejects(store.reserve(projectId,interjectSessionId,"user",stale,grant(interjectSessionId,5),""),(error:{code?:string})=>error.code==="INTERJECT_REFUSED");
  assert.equal(await messageCount(stale.inputId,stale.operationId),0,"the refused input did not become a second message");
  assert.equal((await stateOf(queued.id)).state,"queued");
  // A steer that reached the store but was refused by the native side: the input is rejected, the message stays.
  const command=interjection(queued,"turn-i2");
  const reserved=await store.reserve(projectId,interjectSessionId,"user",command,grant(interjectSessionId,5),"");
  assert.equal(reserved.record.state,"attempted");
  const rejected=await store.reject(projectId,command.inputId,"turn is not steerable");
  assert.equal(rejected.state,"rejected");
  assert.equal(rejected.queuedMessageId??null,null);
  assert.equal((await stateOf(queued.id)).state,"queued");
  await pool.query("UPDATE session_message_processing SET state='completed',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'",[projectId,interjectSessionId]);
  assert.ok((await pendingIds()).includes(queued.id),"a rejected interjection gives the message its place back (the Session is idle again, so the line moves)");
});

test("interjection: a message that is gone, already sent, someone else's, in another Session or reworded is refused before anything is reserved",async()=>{
  const code=(error:{code?:string})=>error.code==="INTERJECT_SOURCE_INVALID";
  const reserve=(command:ReturnType<typeof interjection>)=>store.reserve(projectId,interjectSessionId,"user",command,grant(interjectSessionId,5),"");
  const mine=await queuedMessage(interjectSessionId,"mine");
  await assert.rejects(reserve({...interjection(mine,"turn-interject"),fromMessageId:randomUUID()}),code);
  await assert.rejects(reserve({...interjection(mine,"turn-interject"),content:"reworded"}),code);
  const theirs=await queuedMessage(interjectSessionId,"theirs","somebody-else");
  await assert.rejects(reserve(interjection(theirs,"turn-interject")),code);
  const elsewhere=await queuedMessage(otherSessionId,"other session");
  await assert.rejects(reserve(interjection(elsewhere,"turn-interject")),code);
  const sent=await queuedMessage(interjectSessionId,"already sent");
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2",[projectId,sent.id]);
  await assert.rejects(reserve(interjection(sent,"turn-interject")),code);
  assert.equal((await pool.query("SELECT count(*)::integer AS n FROM session_direct_input WHERE project_id=$1 AND from_message_id IN ($2,$3,$4,$5)",
    [projectId,mine.id,theirs.id,elsewhere.id,sent.id])).rows[0].n,0,"nothing was reserved");
});

test("interjection: one message has one live interjection; an idle Session refuses with a reason and keeps the message",async()=>{
  await running(interjectSessionId,"turn-i3");
  const queued=await queuedMessage(interjectSessionId,"only once");
  const first=interjection(queued,"turn-i3");
  await store.reserve(projectId,interjectSessionId,"user",first,grant(interjectSessionId,5),"");
  await assert.rejects(pool.query(`INSERT INTO session_direct_input(project_id,session_id,input_id,operation_id,actor_id,content,mode,source_kind,source_id,expected_turn_id,from_message_id,state,version,created_at,updated_at)
    VALUES($1,$2,$3,$4,'user',$5,'steer','message',$6,'turn-live',$7,'attempted',1,now(),now())`,
    [projectId,interjectSessionId,randomUUID(),randomUUID(),queued.content,randomUUID(),queued.id]),/session_direct_input_one_live_interjection/,"the database itself allows one live interjection per message");
  await store.reject(projectId,first.inputId,"native refused");
  const second=interjection(queued,"turn-i3");
  assert.equal((await store.reserve(projectId,interjectSessionId,"user",second,grant(interjectSessionId,5),"")).record.state,"attempted","after a rejection the message can be tried again");
  // Replays of the same intent are the same receipt; a changed link is a conflict.
  const replay=await store.reserve(projectId,interjectSessionId,"user",second,grant(interjectSessionId,5),"");
  assert.equal(replay.created,false);
  await assert.rejects(store.reserve(projectId,interjectSessionId,"user",{...second,fromMessageId:undefined},grant(interjectSessionId,5),""),(error:{code?:string})=>error.code==="INPUT_ID_CONFLICT");
  // No Turn is running: nothing to interject into.
  const idle=await queuedMessage(idleInterjectSessionId,"nothing running");
  await assert.rejects(store.reserve(projectId,idleInterjectSessionId,"user",interjection(idle,null),grant(idleInterjectSessionId,5),hash),(error:{code?:string})=>error.code==="INTERJECT_NOT_RUNNING");
  assert.equal((await stateOf(idle.id)).state,"queued");
  assert.equal((await pool.query("SELECT count(*)::integer AS n FROM session_message_processing WHERE project_id=$1 AND session_id=$2",[projectId,idleInterjectSessionId])).rows[0].n,0,"no start was reserved");
});
