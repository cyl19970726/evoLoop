// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {after,before,test} from 'node:test';
import pg from 'pg';
import {runner} from 'node-pg-migrate';
import {migrate,PgConnectorRoutes,PgConnectorDeliveryDecisions} from '../src/index.ts';
import {ConnectorIngressPump,type ConnectorIngressPumpDeps} from '../../../apps/coordinator/src/message-connectors/pump.ts';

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
  const {rows:[{version}]}=await pool.query(`UPDATE connector_route SET state='active',version=version+1
    WHERE project_id=$1 AND binding_id=$2 RETURNING version`,[projectId,bindingId]);
  assert.equal(await store.markClaimAttempted(projectId,bindingId,7,version),true);
  assert.deepEqual(await store.claim(projectId,bindingId,7),{routeVersion:version,observed:false,retryAllowed:false,
    owner:null,epoch:null,cursorStart:null,cursorEnd:null});
  assert.equal(await store.markClaimAttempted(projectId,bindingId,7,version),false);
  const reopened=new PgConnectorDeliveryDecisions(pool);
  assert.deepEqual(await reopened.pendingClaimedDeliveries(projectId,bindingId),[],'unknown attempts are not confirmed claims');
  assert.equal(await store.markClaimObserved(projectId,bindingId,7,version,{owner:'owner',epoch:1,
    cursorStart:2,cursorEnd:2}),true);
  assert.deepEqual(await reopened.pendingClaimedDeliveries(projectId,bindingId),[7],'a claim is visible before any decision');
  assert.deepEqual(await reopened.pendingClaimedDeliveries(randomUUID(),bindingId),[]);
  assert.deepEqual(await store.claim(projectId,bindingId,7),{routeVersion:version,observed:true,retryAllowed:false,
    owner:'owner',epoch:1,cursorStart:2,cursorEnd:2});
  assert.equal(await store.markReserve(projectId,bindingId,7,version),true);
  assert.equal(await new PgConnectorDeliveryDecisions(pool).markReserve(projectId,bindingId,7,version),false);
  assert.equal(await store.markRecord(projectId,bindingId,7,version,'native-turn'),true);
  assert.equal(await store.markRecord(projectId,bindingId,7,version,'native-turn'),false);
  assert.equal(await store.markFinish(projectId,bindingId,7,version,'completed'),true);
  assert.equal(await store.markFinish(projectId,bindingId,7,version,'completed'),false);
  assert.deepEqual(await store.transport(projectId,bindingId,7),{routeVersion:version,recordTurnId:'native-turn',
    finishStatus:'completed'});
  const intent={projectId,bindingId,deliveryId:7,routeVersion:version,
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
  assert.equal(await store.markCompleted({...saved,routeVersion:version+1},terminal),false);
  assert.equal(await store.markCompleted({...saved,content:'changed'},terminal),false);
  await store.markCompleteUnknown(saved);
  assert.equal(await store.markCompleted(saved,terminal),false);
  assert.equal(await store.markCompleted({...saved,state:'complete_unknown'},terminal),true);
  assert.deepEqual(await store.unresolved(projectId,bindingId),[]);
  assert.deepEqual(await reopened.pendingClaimedDeliveries(projectId,bindingId),[]);
  assert.equal((await store.get(projectId,bindingId,7))?.state,'completed');
  const [recent]=await store.listRecent(projectId,bindingId,10);
  assert.equal(recent?.deliveryId,7);
  assert.equal(recent?.latestMessageState,'completed');
  assert.equal(recent?.decision?.state,'completed');
});

test('a matching skip cannot complete a batch with a saved update, while defer can',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  const routeVersion=(await new PgConnectorRoutes(pool).get(projectId,bindingId))!.version;
  const claim={routeVersion,tokenHash:'b'.repeat(64)};
  for(const decision of ['skip','defer'] as const){
    const deliveryId=decision==='skip'?8:9;
    assert.equal(await store.markClaimAttempted(projectId,bindingId,deliveryId,routeVersion),true);
    assert.equal(await store.markClaimObserved(projectId,bindingId,deliveryId,routeVersion,{
      owner:'owner',epoch:1,cursorStart:deliveryId,cursorEnd:deliveryId,tokenHash:claim.tokenHash,
    }),true);
    const intent={projectId,bindingId,deliveryId,routeVersion,
      routeOwner:'owner',routeEpoch:1,routeSessionRef:'session',conversationId:'a'.repeat(32),
      cursorStart:deliveryId,cursorEnd:deliveryId,decision,requestId:null,content:null};
    const saved=await store.prepare(intent);
    assert.equal(await store.markCompleteAttempted({...saved,decision:'draft',content:'different'},claim),false);
    assert.equal(await store.markCompleteAttempted({...saved,cursorEnd:deliveryId+1},claim),false);
    assert.equal(await store.markCompleteAttempted(saved,{...claim,tokenHash:'a'.repeat(64)}),false);
    assert.equal(await store.markCompleteAttempted(saved,{...claim,routeVersion:routeVersion+1}),false);
    assert.equal(await store.markCompleteAttempted(saved),false);
    assert.equal((await store.get(projectId,bindingId,deliveryId))?.state,'prepared');
    assert.equal(await store.markCompleteAttempted(saved,claim),true);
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

test('only a no-claim receipt can cross pause and resume under the same ordinary or observed route policy',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  const otherStore=new PgConnectorDeliveryDecisions(pool);
  const routes=new PgConnectorRoutes(pool);
  const initial=(await routes.get(projectId,bindingId))!;
  const pin={applicationId:'synthetic',connectionId:'test',conversationId:'a'.repeat(32),threadId:'thread',policyHash:'a'.repeat(64),
    routePolicy:{targetSessionId:sessionId,senderActorId:'gateway',targetActorId:'receiver',sendTargets:['a'.repeat(32)],
      senderIds:['participant-a'],internalTargets:[],sendText:true,subscribe:true}};
  const changeRoute=async(state:string,policyHash=initial.policyHash)=>{
    const {rows:[row]}=await pool.query(`UPDATE connector_route SET state=$3,policy_hash=$4,version=version+1
      WHERE project_id=$1 AND binding_id=$2 RETURNING version`,[projectId,bindingId,state,policyHash]);
    return Number(row.version);
  };
  const original=initial.version;
  const cases=[{id:21,pin:undefined},{id:22,pin}];
  for(const example of cases){
    const args=[projectId,bindingId,example.id] as const;
    assert.equal(await store.markClaimAttempted(...args,original,example.pin),true);
    assert.equal(await store.markClaimNotAcquired(...args,original),true);
  }
  // A lost receipt and a proved acquisition remain fenced across the same transition.
  assert.equal(await store.markClaimAttempted(projectId,bindingId,23,original),true);
  assert.equal(await store.markClaimAttempted(projectId,bindingId,24,original,pin),true);
  const claimed={owner:'owner',epoch:1,cursorStart:2,cursorEnd:2,tokenHash:'b'.repeat(64)};
  assert.equal(await store.markClaimObserved(projectId,bindingId,24,original,claimed),true);
  const paused=await changeRoute('paused');
  assert.deepEqual(await otherStore.pendingClaimedDeliveries(projectId,bindingId),[8,24],
    'restart on a paused route only discovers the confirmed unresolved receipt');
  for(const example of cases)
    assert.equal(await store.markClaimAttempted(projectId,bindingId,example.id,paused,example.pin),false);
  const resumed=await changeRoute('active');
  for(const example of cases){
    const args=[projectId,bindingId,example.id] as const;
    assert.equal(await store.markClaimAttempted(...args,original,example.pin),false);
    const contenders=await Promise.all([store,otherStore].map(s=>s.markClaimAttempted(...args,resumed,example.pin)));
    assert.deepEqual(contenders.sort(),[false,true]);
    const {rows:[saved]}=await pool.query(`SELECT route_version,retry_route_version
      FROM connector_claim_attempt WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,args.slice());
    assert.deepEqual(saved,{route_version:original,retry_route_version:resumed});
    assert.equal(await store.markClaimObserved(...args,original,claimed),false);
    assert.equal(await store.markClaimObserved(...args,resumed,claimed),true);
    assert.equal((await store.claim(...args))?.tokenHash,claimed.tokenHash);
    assert.equal(await store.matchesClaimPolicy(...args,resumed),true);
  }
  assert.equal(await store.markClaimAttempted(projectId,bindingId,23,resumed),false);
  assert.equal(await store.markClaimAttempted(projectId,bindingId,24,resumed,pin),false);

  assert.equal(await store.markClaimAttempted(projectId,bindingId,25,resumed),true);
  assert.equal(await store.markClaimNotAcquired(projectId,bindingId,25,resumed),true);
  const changed=await changeRoute('active','c'.repeat(64));
  assert.equal(await store.markClaimAttempted(projectId,bindingId,25,changed),false);
  assert.equal(await store.matchesClaimPolicy(projectId,bindingId,21,changed),false);
  assert.equal((await store.claim(projectId,bindingId,25))?.retryAllowed,true);
});

/** A project of its own with one active standard route on each connection, all to the same group. */
async function claimRoutes(conversationId:string,connections:string[]){
  const project=randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Claims',now())",[project]);
  const routes=[];
  for(const connectionId of connections){
    const session=randomUUID(),binding=randomUUID(),threadId=`thread-${connectionId}`;
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,
      sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,'worker','/tmp','project','danger-full-access','never','ready',1,$4,$4,$3,'receiver',now(),now())`,
      [project,session,randomUUID(),threadId]);
    await new PgConnectorRoutes(pool).create({projectId:project,bindingId:binding,source:{provider:'wechat',connectionId,conversationId},
      conversationLabel:'Claims',conversationKind:'group',targetSessionId:session,targetThreadId:threadId,targetActorId:'receiver',
      senderActorId:'gateway',owner:'owner',epoch:1,sessionRef:'session',mode:'standard',readScope:'project',sendTargets:[conversationId],
      senderIds:['participant-a'],internalTargets:[],state:'disabled',capabilities:{history:true,search:false,subscribe:true,
        sendText:true,sendMedia:false,receipt:'none'},policyHash:'a'.repeat(64)},randomUUID(),'lead');
    const {rows:[row]}=await pool.query(`UPDATE connector_route SET state='active',version=version+1
      WHERE project_id=$1 AND binding_id=$2 RETURNING version`,[project,binding]);
    const pin={applicationId:'synthetic',connectionId,conversationId,threadId,policyHash:'a'.repeat(64),
      routePolicy:{targetSessionId:session,senderActorId:'gateway',targetActorId:'receiver',sendTargets:[conversationId],
        senderIds:['participant-a'],internalTargets:[],sendText:true,subscribe:true}};
    routes.push({binding,version:Number(row.version),pin});
  }
  return {project,routes};
}

test('racing pinned claims on one binding leave one winner and tell the others it was not acquired',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  const {project,routes:[route]}=await claimRoutes('e'.repeat(32),['race']);
  const {binding,version,pin}=route!;
  const contend=async(delivery:number)=>{
    const results=await Promise.all(Array.from({length:5},()=>store.markClaimAttempted(project,binding,delivery,version,pin)));
    assert.equal(results.filter(Boolean).length,1,`delivery ${delivery}`);
  };
  // The window is narrow (a few in a thousand), so both the first claim and the retry of a no-claim receipt are raced many times.
  for(let delivery=1;delivery<=200;delivery++){
    await contend(delivery);
    assert.equal(await store.markClaimNotAcquired(project,binding,delivery,version),true);
    await contend(delivery);
  }
});

test('a source another binding already claimed under the same application is not acquired',async()=>{
  const store=new PgConnectorDeliveryDecisions(pool);
  const {project,routes:[first,second]}=await claimRoutes('f'.repeat(32),['left','right']);
  const claim=(route:typeof first,delivery:number)=>
    store.markClaimAttempted(project,route!.binding,delivery,route!.version,route!.pin);
  assert.equal(await claim(first,1),true);
  assert.equal(await claim(second,1),false,'held by application, conversation and delivery');
  assert.equal(await claim(second,1),false,'and it stays not acquired');
  assert.equal(await store.claim(project,second!.binding,1),null);
  assert.deepEqual((await Promise.all([claim(first,2),claim(second,2)])).sort(),[false,true]);
  // An ordinary claim has no identity beyond its binding, so two connections each take their own.
  for(const route of [first!,second!])
    assert.equal(await store.markClaimAttempted(project,route.binding,3,route.version),true);
});

test('only those two identities turn a unique violation into not acquired',async()=>{
  const pin={applicationId:'synthetic',connectionId:'test',conversationId:'a'.repeat(32),threadId:'thread',policyHash:'a'.repeat(64),
    routePolicy:{targetSessionId:sessionId,senderActorId:'gateway',targetActorId:'receiver',sendTargets:[],
      senderIds:[],internalTargets:[],sendText:true,subscribe:true}};
  const claimFailing=(code:string,constraint?:string)=>new PgConnectorDeliveryDecisions({query:async()=>{
    throw Object.assign(new Error('claim failed'),{code,constraint});
  }} as unknown as pg.Pool).markClaimAttempted(projectId,bindingId,1,1,pin);
  for(const constraint of ['connector_claim_observed_source','connector_claim_observed_publisher'])
    assert.equal(await claimFailing('23505',constraint),false);
  await assert.rejects(claimFailing('23505','connector_claim_attempt_pkey'),/claim failed/);
  await assert.rejects(claimFailing('23514','connector_claim_observed_source'),/claim failed/);
  await assert.rejects(claimFailing('57014'),/claim failed/);
});

test('140 upgrades to 141 without reopening old unknown or observed claims',async t=>{
  const legacy=`el_claim_140_${randomUUID().replaceAll('-','').slice(0,12)}`;
  const historical=new pg.Pool({connectionString:url,options:`-c search_path=${legacy}`});
  t.after(async()=>{
    await historical.end();
    await pool.query(`DROP SCHEMA IF EXISTS "${legacy}" CASCADE`);
  });
  const dir=fileURLToPath(new URL('../migrations/',import.meta.url));
  const migrateTo=(count:number)=>runner({databaseUrl:url!,dir,schema:legacy,migrationsTable:'pgmigrations',
    createSchema:true,createMigrationsSchema:true,direction:'up',singleTransaction:true,timestamp:true,count,log:()=>{}});
  await migrateTo(140);
  assert.match((await historical.query('SELECT name FROM pgmigrations ORDER BY id DESC LIMIT 1')).rows[0].name,/^140_/);
  for(const table of ['project','runtime_session','connector_route'])
    await historical.query(`INSERT INTO ${table}
          SELECT (jsonb_populate_record(NULL::${table},to_jsonb(source))).*
          FROM "${schema}".${table} source WHERE project_id=$1`,[projectId]);
  const route=(await new PgConnectorRoutes(historical).get(projectId,bindingId))!;
  await historical.query(`INSERT INTO connector_claim_attempt(project_id,binding_id,delivery_id,route_version)
    VALUES($1,$2,31,$3)`,[projectId,bindingId,route.version]);
  const observedPin={protocol:'observed-v1',applicationId:'synthetic',connectionId:'test',conversationId:'a'.repeat(32),
    threadId:'thread',policyHash:route.policyHash};
  await historical.query(`INSERT INTO connector_claim_attempt
    (project_id,binding_id,delivery_id,route_version,observed_at,owner,epoch,cursor_start,cursor_end,observed_pin,claim_token_hash)
    VALUES($1,$2,32,$3,now(),'owner',1,2,2,$4,$5)`,
    [projectId,bindingId,route.version,JSON.stringify(observedPin),'b'.repeat(64)]);
  assert.equal((await migrateTo(141)).at(-1)?.name,'141_connector_claim_retry');
  const store=new PgConnectorDeliveryDecisions(historical);
  assert.equal((await store.claim(projectId,bindingId,31))?.retryAllowed,false);
  assert.equal((await store.claim(projectId,bindingId,32))?.retryAllowed,false);
  assert.equal((await store.claim(projectId,bindingId,32))?.tokenHash,'b'.repeat(64));
  assert.equal(await store.matchesClaimPolicy(projectId,bindingId,32,route.version),false,'historic claims have no frozen policy');
  assert.equal(await store.markClaimAttempted(projectId,bindingId,31,route.version),false);
  assert.equal(await store.markClaimNotAcquired(projectId,bindingId,32,route.version),false);
  assert.deepEqual(await migrateTo(141),[]);
});

test('a paused defer from 140 records its host terminal only with matching archived route receipts',async t=>{
  for(const evidence of ['matching','missing pause receipt','changed policy','different terminal Turn'] as const){
    await t.test(evidence,async t=>{
      const legacy=`el_paused_${randomUUID().replaceAll('-','').slice(0,12)}`;
      const historical=new pg.Pool({connectionString:url,options:`-c search_path=${legacy}`});
      t.after(async()=>{
        await historical.end();
        await pool.query(`DROP SCHEMA IF EXISTS "${legacy}" CASCADE`);
      });
      const dir=fileURLToPath(new URL('../migrations/',import.meta.url));
      const migrateTo=(count:number)=>runner({databaseUrl:url!,dir,schema:legacy,migrationsTable:'pgmigrations',
        createSchema:true,createMigrationsSchema:true,direction:'up',singleTransaction:true,timestamp:true,count,log:()=>{}});
      await migrateTo(140);
      for(const table of ['project','runtime_session'])
        await historical.query(`INSERT INTO ${table}
          SELECT (jsonb_populate_record(NULL::${table},to_jsonb(source))).*
          FROM "${schema}".${table} source WHERE project_id=$1`,[projectId]);
      const routes=new PgConnectorRoutes(historical),store=new PgConnectorDeliveryDecisions(historical);
      const {version:_version,createdAt:_created,updatedAt:_updated,...base}=(await new PgConnectorRoutes(pool).get(projectId,bindingId))!;
      const oldBinding=randomUUID(),deliveryId=601,conversationId=base.source.conversationId;
      const args=[projectId,oldBinding,deliveryId] as const;
      const disabled=await routes.create({...base,bindingId:oldBinding,state:'disabled'},randomUUID(),'lead');
      const active=await routes.update({...disabled,state:'active',version:2},1,randomUUID(),'lead');
      await historical.query(`INSERT INTO connector_claim_attempt
        (project_id,binding_id,delivery_id,route_version,observed_at,owner,epoch,cursor_start,cursor_end)
        VALUES($1,$2,$3,2,now(),$4,$5,10,10)`,[...args,active.owner,active.epoch]);
      assert.equal(await store.markReserve(...args,2),true);
      assert.equal(await store.markFinish(...args,2,'failed'),true);
      const frozen=await store.prepare({projectId,bindingId:oldBinding,deliveryId,routeVersion:2,
        routeOwner:active.owner,routeEpoch:active.epoch,routeSessionRef:active.sessionRef,conversationId,cursorStart:10,cursorEnd:10,
        decision:'defer',requestId:null,content:null});
      // Migration 140's writer advanced this checkpoint without a stored claim token or policy snapshot.
      await historical.query(`UPDATE connector_delivery_decision SET state='complete_attempted'
        WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,args);
      if(evidence==='missing pause receipt')await historical.query(`UPDATE connector_route SET state='paused',version=3
        WHERE project_id=$1 AND binding_id=$2`,[projectId,oldBinding]);
      else await routes.update({...active,state:'paused',version:3,
        policyHash:evidence==='changed policy'?'d'.repeat(64):active.policyHash},2,randomUUID(),'lead');
      assert.equal((await migrateTo(141)).at(-1)?.name,'141_connector_claim_retry');
      assert.deepEqual(await migrateTo(141),[]);
      assert.equal(await store.matchesClaimPolicy(...args,3),false,'the upgraded claim has no frozen policy snapshot');
      const binding={conversation_id:conversationId,control:'active',owner:active.owner,epoch:active.epoch,
        owner_session_ref:active.sessionRef,thread_id:active.targetThreadId};
      const terminal={delivery_id:deliveryId,owner:active.owner,epoch:active.epoch,session_ref:active.sessionRef,
        conversation_id:conversationId,cursor_start:10,cursor_end:10,request_id:null,status:'deferred',
        turn_state:'failed',turn_id:evidence==='different terminal Turn'?'different-turn':null};
      const calls:string[]=[];
      let terminalWrites=0;
      const recordTerminal=store.markCompleted.bind(store);
      const decisions=Object.assign(store,{markCompleted:async(...params:Parameters<typeof recordTerminal>)=>{
        const recorded=await recordTerminal(...params);
        if(recorded)terminalWrites++;
        return recorded;
      }});
      const pump=new ConnectorIngressPump({routes,decisions,
        links:{} as ConnectorIngressPumpDeps['links'],projects:async()=>[projectId],qualifyReceiver:async()=>true,
        canWrite:()=>true,enabled:async()=>true,pollIntervalMs:1000,onError:()=>{},
        gateway:{call:async(method:string)=>{
          calls.push(method);
          if(method==='binding')return {state:'ok',result:binding};
          if(method==='inbox_status')return {state:'ok',result:{conversation_id:conversationId,owner:active.owner,epoch:active.epoch,
            deliveries:[terminal,{...terminal,delivery_id:602,status:'pending',cursor_start:11,cursor_end:11}]}};
          throw new Error(`unexpected gateway call ${method}`);
        }} as unknown as ConnectorIngressPumpDeps['gateway']});
      await pump.tick();
      await pump.tick();
      assert.equal((await store.get(...args))?.state,evidence==='matching'?'completed':'complete_attempted');
      assert.equal(terminalWrites,evidence==='matching'?1:0);
      assert.deepEqual(pump.blockage(projectId,oldBinding,3),evidence==='matching'?undefined:
        {deliveryId,reason:'completion_unconfirmed'});
      assert.equal((await routes.get(projectId,oldBinding))?.state,'paused');
      assert.equal(await store.claim(projectId,oldBinding,602),null);
      assert.equal(await store.markCompleteAttempted(frozen),false,'legacy evidence never permits a host completion');
      assert.ok(calls.every(method=>method==='binding'||method==='inbox_status'));
    });
  }
});
