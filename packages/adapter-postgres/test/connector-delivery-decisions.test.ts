// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after,before,test} from 'node:test';
import pg from 'pg';
import {migrate,PgConnectorRoutes,PgConnectorDeliveryDecisions} from '../src/index.ts';

const url=process.env.TEST_DATABASE_URL;
if(!url||!/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error('Connector decision tests require a dedicated evoloop test database');
const schema=`el_delivery_${randomUUID().replaceAll('-','').slice(0,12)}`;
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const projectId=randomUUID(),sessionId=randomUUID(),bindingId=randomUUID();
before(async()=>{
  await migrate(url!,schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Connector',now())",[projectId]);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,
    sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,'worker','/tmp','project','danger-full-access','never','ready',1,'thread','native',$3,'receiver',now(),now())`,
    [projectId,sessionId,randomUUID()]);
  await new PgConnectorRoutes(pool).create({projectId,bindingId,
    source:{provider:'wechat',connectionId:'test',conversationId:'a'.repeat(32)},
    conversationLabel:'Test conversation',conversationKind:'group',targetSessionId:sessionId,targetThreadId:'thread',
    targetActorId:'receiver',senderActorId:'gateway',
    owner:'owner',epoch:1,sessionRef:'session',mode:'standard',readScope:'project',
    sendTargets:['a'.repeat(32)],senderIds:['participant-a'],
    internalTargets:[],state:'disabled',capabilities:{history:true,search:false,subscribe:true,
      sendText:true,sendMedia:false,receipt:'none'},policyHash:'a'.repeat(64)},randomUUID(),'lead');
});
after(async()=>{
  await pool.end();
  const client=new pg.Client({connectionString:url});await client.connect();
  try{await client.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await client.end();}
});

test('one saved send attempt survives a new store instance and refuses changed text',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  assert.equal(await store.markClaimAttempted(projectId,bindingId,7,1),true);
  assert.deepEqual(await store.claim(projectId,bindingId,7),{routeVersion:1,observed:false,retryAllowed:false,
    owner:null,epoch:null,cursorStart:null,cursorEnd:null});
  assert.equal(await store.markClaimAttempted(projectId,bindingId,7,1),false);
  assert.equal(await store.markClaimObserved(projectId,bindingId,7,1,{owner:'owner',epoch:1,
    cursorStart:2,cursorEnd:2}),true);
  assert.deepEqual(await store.claim(projectId,bindingId,7),{routeVersion:1,observed:true,retryAllowed:false,
    owner:'owner',epoch:1,cursorStart:2,cursorEnd:2});
  assert.equal(await store.markReserve(projectId,bindingId,7,1),true);
  assert.equal(await new PgConnectorDeliveryDecisions(pool).markReserve(projectId,bindingId,7,1),false);
  assert.equal(await store.markRecord(projectId,bindingId,7,1,'native-turn'),true);
  assert.equal(await store.markRecord(projectId,bindingId,7,1,'native-turn'),false);
  assert.equal(await store.markFinish(projectId,bindingId,7,1,'completed'),true);
  assert.equal(await store.markFinish(projectId,bindingId,7,1,'completed'),false);
  assert.deepEqual(await store.transport(projectId,bindingId,7),{routeVersion:1,recordTurnId:'native-turn',
    finishStatus:'completed'});
  const intent={projectId,bindingId,deliveryId:7,routeVersion:1,
    routeOwner:'owner',routeEpoch:1,routeSessionRef:'session',conversationId:'a'.repeat(32),
    cursorStart:2,cursorEnd:2,
    decision:'reply' as const,requestId:'original-request',content:'response'};
  assert.equal((await store.prepare(intent)).state,'prepared');
  assert.equal(await store.markAttempted({...intent,state:'prepared'}),true);
  assert.equal(await new PgConnectorDeliveryDecisions(pool).markAttempted({...intent,state:'prepared'}),false);
  assert.equal((await store.get(projectId,bindingId,7))?.state,'attempted');
  await assert.rejects(store.prepare({...intent,content:'different'}),/different decision/);
  await store.markObserved({...intent,state:'attempted'});
  assert.equal((await store.get(projectId,bindingId,7))?.state,'observed');
  assert.equal(await store.markCompleteAttempted({...intent,state:'observed'}),true);
  assert.equal((await store.get(projectId,bindingId,7))?.state,'complete_attempted');
  const saved={...intent,state:'complete_attempted' as const};
  const terminal={owner:'owner',epoch:1,sessionRef:'session',conversationId:'a'.repeat(32),
    cursorStart:2,cursorEnd:2,status:'replied' as const,requestId:'app.original-request'};
  assert.deepEqual(await store.unresolved(projectId,bindingId),[saved]);
  for(const patch of [{cursorEnd:3},{status:'skipped' as const},{requestId:'app.wrong'},
    {requestId:'original-request'},{requestId:'app.other.original-request'},{requestId:null}])
    assert.equal(await store.markCompleted(saved,{...terminal,...patch}),false);
  assert.equal(await store.markCompleted({...saved,decision:'skip'},terminal),false);
  assert.equal(await store.markCompleted({...saved,requestId:'wrong'},terminal),false);
  assert.equal(await store.markCompleted({...saved,routeVersion:2},terminal),false);
  assert.equal(await store.markCompleted({...saved,content:'changed'},terminal),false);
  await store.markCompleteUnknown(saved);
  assert.equal(await store.markCompleted(saved,terminal),false);
  assert.equal(await store.markCompleted({...saved,state:'complete_unknown'},terminal),true);
  assert.deepEqual(await store.unresolved(projectId,bindingId),[]);
  assert.equal((await store.get(projectId,bindingId,7))?.state,'completed');
  const [recent]=await store.listRecent(projectId,bindingId,10);
  assert.equal(recent?.deliveryId,7);
  assert.equal(recent?.latestMessageState,'completed');
  assert.equal(recent?.decision?.state,'completed');
});

test('a matching skip cannot complete a batch with a saved update, while defer can',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  for(const decision of ['skip','defer'] as const){
    const deliveryId=decision==='skip'?8:9;
    const intent={projectId,bindingId,deliveryId,routeVersion:1,
      routeOwner:'owner',routeEpoch:1,routeSessionRef:'session',conversationId:'a'.repeat(32),
      cursorStart:deliveryId,cursorEnd:deliveryId,decision,requestId:null,content:null};
    const saved=await store.prepare(intent);
    assert.equal(await store.markCompleteAttempted(saved),true);
    await pool.query(`INSERT INTO connector_unhandled_event
      (project_id,binding_id,route_version,route_owner,route_epoch,route_session_ref,route_target_thread_id,
       route_policy_hash,provider,connection_id,conversation_id,delivery_id,cursor_start,cursor_end,event_cursor,
       event_kind,direction,reason,content_length)
      VALUES($1,$2,1,'owner',1,'session','thread',$3,'wechat','test',$4,$5,$5,$5,$5,
        'message_updated','incoming','unsupported_content',0)`,
      [projectId,bindingId,'a'.repeat(64),intent.conversationId,deliveryId]);
    const terminal={owner:'owner',epoch:1,sessionRef:'session',conversationId:intent.conversationId,
      cursorStart:deliveryId,cursorEnd:deliveryId,requestId:null,
      status:decision==='skip'?'skipped' as const:'deferred' as const};
    const attempt={...saved,state:'complete_attempted' as const};
    assert.equal(await store.markCompleted(attempt,{...terminal,requestId:'app.extra'}),false);
    assert.equal(await store.markCompleted(attempt,{...terminal,status:'draft'}),false);
    assert.equal(await store.markCompleted(attempt,terminal),decision==='defer');
  }
  assert.deepEqual((await store.unresolved(projectId,bindingId)).map(row=>row.deliveryId),[8]);
});

test('observed claims and original replies survive restart and elect a single writer per checkpoint',async()=>{
  const route=await pool.query(`UPDATE connector_route SET state='active',version=version+1
    WHERE project_id=$1 AND binding_id=$2 RETURNING version`,[projectId,bindingId]);
  const version=route.rows[0].version;
  const stores=[new PgConnectorDeliveryDecisions(pool),new PgConnectorDeliveryDecisions(pool)] as const;
  const [store]=stores;
  const pin={applicationId:'synthetic',connectionId:'test',conversationId:'a'.repeat(32),threadId:'thread',policyHash:'a'.repeat(64),
    routePolicy:{targetSessionId:sessionId,senderActorId:'gateway',targetActorId:'receiver',sendTargets:['a'.repeat(32)],
      senderIds:['participant-a'],internalTargets:[],sendText:true,subscribe:true}};
  const args=[projectId,bindingId,13] as const;
  const one=async(fn:(s:PgConnectorDeliveryDecisions)=>Promise<boolean>)=>
    assert.deepEqual((await Promise.all(stores.map(fn))).sort(),[false,true]);
  assert.equal(await store.markClaimAttempted(projectId,bindingId,7,version,pin),false,'prior legacy delivery');
  assert.equal(await store.markClaimAttempted(...args,version,{...pin,policyHash:'b'.repeat(64)}),false);
  assert.equal(await store.markClaimAttempted(...args,version,{...pin,
    routePolicy:{...pin.routePolicy,senderIds:['different']}}),false);
  await one(s=>s.markClaimAttempted(...args,version,pin));
  assert.deepEqual(await store.pendingObservedClaims(projectId,bindingId),[13]);
  assert.equal(await store.markClaimNotAcquired(...args,version+1),false);
  await one(s=>s.markClaimNotAcquired(...args,version));
  assert.deepEqual(await store.pendingObservedClaims(projectId,bindingId),[]);
  assert.equal(await store.markClaimAttempted(...args,version,{...pin,applicationId:'other'}),false);
  assert.equal(await store.markClaimObserved(...args,version,{owner:'owner',epoch:1,cursorStart:31,cursorEnd:31,
    tokenHash:'b'.repeat(64)}),false);
  await one(s=>s.markClaimAttempted(...args,version,pin));
  await one(s=>s.markClaimObserved(...args,version,{owner:'owner',epoch:1,cursorStart:31,cursorEnd:31,tokenHash:'b'.repeat(64)}));
  assert.equal(await store.markClaimNotAcquired(...args,version),false);
  assert.equal((await store.claim(...args))?.pin?.applicationId,pin.applicationId);
  assert.equal((await store.claim(...args))?.tokenHash,'b'.repeat(64));
  assert.equal(await store.markReserve(...args,version),true);
  assert.equal(await store.markRecord(...args,version,'turn'),true);
  const observed={applicationId:pin.applicationId,creationId:'e'.repeat(32),turnId:'turn',threadId:pin.threadId,
    policyHash:pin.policyHash,claimTokenHash:'b'.repeat(64),transportTokenHash:'c'.repeat(64),sourcesHash:'d'.repeat(64)};
  const input={projectId,bindingId,deliveryId:13,routeVersion:version,routeOwner:'owner',routeEpoch:1,
    routeSessionRef:'session',conversationId:pin.conversationId,cursorStart:31,cursorEnd:31,decision:'reply' as const,
    content:'original',requestId:`reply-${pin.conversationId}-13`,observed};
  for(const patch of [{applicationId:'other'},{turnId:'different'},{claimTokenHash:'e'.repeat(64)}])
    assert.equal(await store.prepareObserved({...input,observed:{...observed,...patch}}),false);
  const changeState=async(state:string)=>pool.query(`UPDATE connector_route SET state=$3,version=version+1
    WHERE project_id=$1 AND binding_id=$2`,[projectId,bindingId,state]);
  await changeState('paused');
  assert.equal(await store.prepareObserved(input),false);
  await changeState('active');
  const changePolicy=async(hash:string,sendText:boolean)=>pool.query(`UPDATE connector_route
    SET policy_hash=$3,capabilities=jsonb_set(capabilities,'{sendText}',to_jsonb($4::boolean)),version=version+1
    WHERE project_id=$1 AND binding_id=$2`,[projectId,bindingId,hash,sendText]);
  await changePolicy('b'.repeat(64),true);
  assert.equal(await store.prepareObserved(input),false,'different policy after resume');
  await changePolicy(pin.policyHash,true);
  await one(s=>s.prepareObserved(input));
  assert.equal(await store.prepareObserved(input),false);
  await assert.rejects(pool.query(`UPDATE connector_delivery_decision SET content='changed'
    WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,args.slice()),/identity or transition/);
  await assert.rejects(pool.query(`UPDATE connector_claim_attempt SET observed_pin=NULL,claim_token_hash=NULL
    WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,args.slice()),/claim identity/);
  const original=(await store.get(...args))!;
  assert.equal(original.routeVersion,version);
  await changeState('paused');
  assert.equal(await store.advanceObserved(original,'attempted'),false);
  await changeState('active');
  await changePolicy(pin.policyHash,false);
  assert.equal(await store.advanceObserved(original,'attempted'),false,'send authority revoked');
  await changePolicy(pin.policyHash,true);
  assert.equal(await store.markAttempted(original),false);
  assert.equal(await store.markFinish(...args,version,'completed'),false);
  assert.equal(await store.advanceObserved({...original,content:'different'},'attempted'),false);
  for(const action of ['attempted','observed','complete_attempted','finish','completed'] as const){
    const saved=(await store.get(...args))!;
    assert.equal(saved.observed?.creationId,observed.creationId);
    if(action==='finish')assert.equal(await store.advanceObserved(saved,'completed'),false);
    await one(s=>s.advanceObserved(saved,action));
    assert.equal(await store.advanceObserved(saved,action),false);
  }
  assert.equal((await store.get(...args))?.state,'completed');
  assert.deepEqual(await store.pendingObservedClaims(projectId,bindingId),[]);
});
