import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import pg from "pg";
import { readdir } from "node:fs/promises";
import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { changeAcceptance, deferAcceptance, deliveryAcceptanceTiming, listAcceptanceQueue, listDeclaredRecipients, nextAcceptance, settleUnroutedAcceptance } from "@evoloop/adapter-postgres/acceptance-queue";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import type { Principal } from "@evoloop/contracts";
import { admitAutomaticAcceptance, dispatchAcceptance, tickAcceptanceQueue } from "../../apps/coordinator/src/acceptance-relay/automatic.js";
import { mergeAcceptanceRoutes } from "../../apps/coordinator/src/acceptance-relay/flow-routes.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const migrationsDir = fileURLToPath(new URL("../../packages/adapter-postgres/migrations/", import.meta.url));
function migrateSteps(schema: string, count: number) {
  return runner({databaseUrl:process.env.TEST_DATABASE_URL!, schema, createSchema:true, createMigrationsSchema:true,
    dir:migrationsDir, migrationsTable:"pgmigrations", direction:"up", count, log:()=>{}});
}

async function fixture(t: TestContext, target: "business_session"|"leader"|"named_agent" = "named_agent", through146 = false) {
  const database = process.env.TEST_DATABASE_URL!;
  const schema = "auto_" + randomUUID().replaceAll("-","");
  if (through146) {
    const count = (await readdir(migrationsDir)).filter(name => /^\d{3}_.*\.mjs$/.test(name) && Number(name.slice(0,3)) <= 146).length;
    const applied = await migrateSteps(schema,count);
    assert.equal(applied.at(-1)?.name, "146_acceptance_queue_admission");
  } else {
    await migrate(database,schema);
  }
  // Messages are sent and claimed by the code of today, which asks which Sessions a pause stops. The view of 232 answers that; before it, this empty table
  // behind the old schema does, and once the view is there it comes first.
  const later = `${schema}_later`;
  const pool = new pg.Pool({ connectionString:database,options:`-c search_path=${schema},${later}` });
  t.after(async () => {
    await pool.end();
    const admin = new pg.Client({connectionString:database});
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE; DROP SCHEMA IF EXISTS "${later}" CASCADE`); } finally { await admin.end(); }
  });
  if (through146) await pool.query(`CREATE SCHEMA "${later}"; CREATE TABLE "${later}".session_provider_hold(project_id uuid,session_id uuid,hold_id uuid,state text)`);
  const projectId=randomUUID(), sessionId=randomUUID(), authorSession=randomUUID();
  const sender:Principal={actorId:"dispatcher",projectIds:[projectId],permissions:["task","session","management","document"],decisions:true};
  let now=Date.now();
  const uow=new PostgresUnitOfWork(pool), clock={now:()=>new Date(now).toISOString()}, ids={next:randomUUID};
  const workflow=new WorkflowService({uow,clock,ids,hasher:{hash:text=>createHash("sha256").update(text).digest("hex")}});
  const command=async (input:Record<string,unknown>)=>{
    const result=await workflow.execute(sender,{...input,operationId:randomUUID(),projectId} as never);
    assert.equal(result.status,"applied",JSON.stringify(result));
  };
  await command({type:"project.create",title:"Acceptance fixtures"});
  const role=fixtureRoleId("qa");
  await seedFixtureRole(pool,projectId,role);
  for (const id of [sessionId,authorSession]) {
    await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
      state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/acceptance-fixture','project','danger-full-access','never','ready',1,$4,$5,$6,'fixture',now(),now())`,
      [projectId,id,role,randomUUID(),randomUUID(),randomUUID()]);
  }
  await pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
    SELECT project_id,$2,role_id,$3,current_revision_id,'dispatcher','fixture',now() FROM role_definition
    WHERE project_id=$1 AND role_id=$4`,[projectId,randomUUID(),sessionId,role]);
  const route={projectId,sessionId,sender:sender.actorId,recipient:"qa"};
  const messages=new SessionMessageService({uow,clock,ids,grantFor:async (m,s)=>({projectId,sessionId,enabled:true,
    senderActorId:m.senderActorId,receiverActorId:"qa",receiverRoleId:role,cwd:s.cwd})});
  const relay=new AcceptanceRelayService({pool,workflow,messages,canWrite:()=>true,leaderSession:async()=>target==="leader"?sessionId:null,
    principals:async()=>[sender],qualify:async()=>null,capabilities:async()=>[]});
  const deps={pool,workflow,relay,canWrite:()=>true,routes:async()=>[route],principals:async()=>[sender],qualify:async()=>null};
  const register=async (precondition="none",result="passed")=>{
    const taskId=randomUUID(),deliveryId=randomUUID(),runId=randomUUID();
    await command({type:"task.create",taskId,title:"Review",content:"Read the fixed evidence",acceptance:"Check the declared behavior",
      owner:role,consumer:"qa",acceptanceTarget:target,acceptancePrecondition:precondition});
    await command({type:"task.start",taskId,expectedVersion:1,reason:"test implementation"});
    const {revision}=await workflow.getTask(sender,projectId,taskId);
    await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,
      operation_id,input,input_hash,state,version,native_turn_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'fixture',$8,'completed',2,$9,'author',now(),now())`,
      [projectId,runId,taskId,revision.id,revision.basisSetId,authorSession,randomUUID(),"b".repeat(64),randomUUID()]);
    const deliver=async (id:string,technicalResult:string)=>pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,run_id,
      source_run_version,submitted_by_actor_id,artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at)
      VALUES($1,$2,$3,$4,$5,2,'author','fixture:report','1',$6,$7,'checked','ready','author',now())`,
      [projectId,id,taskId,revision.id,runId,"a".repeat(64),technicalResult]);
    await deliver(deliveryId,result);
    return {taskId,deliveryId,deliver};
  };
  const entry=async(id:string)=>(await pool.query("SELECT * FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2",[projectId,id])).rows[0];
  const claim=(id:string)=>messages.beginDispatch(projectId,id,randomUUID(),randomUUID(),"c".repeat(64));
  return {schema,pool,projectId,sender,sessionId,route,register,command,entry,claim,messages,relay,deps,advance:(ms:number)=>{now+=ms;}};
}

test("failed deliveries never enqueue; replaced deliveries leave even with an unmet prerequisite",async t=>{
  const f=await fixture(t);
  const failed=await f.register("release","failed");
  assert.equal(await f.entry(failed.deliveryId),undefined);
  const old=await f.register("release");
  const replacement=randomUUID();
  await old.deliver(replacement,"passed");
  await tickAcceptanceQueue(f.deps);
  assert.equal((await f.entry(old.deliveryId)).state,"superseded");
  assert.equal((await f.entry(replacement)).state,"waiting");
});

for(const target of ["business_session","leader","named_agent"] as const) {
  test(`${target} rechecks a voided mark at processing claim and resumes the same message after a new mark`,async t=>{
    const f=await fixture(t,target), {taskId,deliveryId}=await f.register("release");
    const mark=()=>f.command({type:"task.acceptancePrecondition.mark",taskId,deliveryId,evidence:"fixture release",satisfiedAt:new Date().toISOString()});
    await tickAcceptanceQueue(f.deps);
    assert.equal((await f.entry(deliveryId)).state,"waiting");
    await mark(); await tickAcceptanceQueue(f.deps); await f.relay.tick([f.projectId]);
    const {message_id:id}=await f.entry(deliveryId);
    const admitted=async()=>await f.relay.messageAdmission(f.projectId,id) &&
      await admitAutomaticAcceptance(f.deps,f.projectId,id,async()=>{});
    assert.ok(await admitted());
    await f.command({type:"task.acceptancePrecondition.void",taskId,deliveryId,reason:"release superseded"});
    await assert.rejects(f.claim(id),{code:"ACCEPTANCE_SOURCE_SUPERSEDED"});
    assert.equal(await admitted(),false);
    assert.equal(await f.messages.processing(f.projectId,id),null);
    await mark(); assert.ok(await admitted());
    const processing=await f.claim(id), turnId=randomUUID();
    const timing=async()=>(await deliveryAcceptanceTiming(f.pool,f.projectId,taskId))[0]!;
    assert.equal((await timing()).startedAt,null);
    f.advance(3000);
    await f.messages.bindTurn(f.projectId,id,{id:turnId,status:"inProgress"});
    const started=(await timing()).startedAt;
    assert.ok(started && started>processing.startedAt);
    if(target==="leader"){
      await f.messages.settle(f.projectId,id,{id:turnId,status:"failed",completedAtUtc:new Date().toISOString()},null);
      assert.equal((await timing()).startedAt,started);
    } else {
      f.advance(15*60_000);
      await f.messages.failNeverStarted(f.projectId,id,{nativeTurnId:turnId,newestTurnId:randomUUID(),
        newestCompletedAtUtc:new Date(Date.parse(processing.startedAt)-5000).toISOString(),processingStartedAt:processing.startedAt});
      assert.equal((await timing()).startedAt,null);
    }
    for (const [kind,recorder] of [["human","narrator"],["agent","narrator"],["human","qa"],["agent","qa"]]){
      await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
        observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa',$5,'used','checked','fixture',$6,now())`,
        [f.projectId,randomUUID(),taskId,deliveryId,kind,recorder]);
      assert.equal(!!(await timing()).signedAt,kind==="agent" && recorder==="qa");
    }
  });
}

test("a manual arrangement winning after automatic reservation coalesces the declared scope and preserves explicit additional scopes",async t=>{
  const f=await fixture(t,"business_session");
  const {taskId,deliveryId}=await f.register();
  const job=await nextAcceptance(f.pool,f.route); assert.ok(job);
  const manual={projectId:f.projectId,taskId,deliveryId,expectedTaskVersion:job.taskVersion,operationId:randomUUID(),
    relayId:randomUUID(),messageId:randomUUID(),messageOperationId:randomUUID(),stage:"candidate" as const,
    scopeKey:"manual-use",scopeDescription:job.acceptance,entrypoint:job.artifactRef,mode:"session" as const,
    sessionId:f.sessionId,senderActorId:f.sender.actorId,recipientActorId:"qa",reason:"manual review"};
  const prior=await f.relay.arrange(f.sender,manual);
  await assert.rejects(dispatchAcceptance(job,f.sender,f.deps),{code:"ACCEPTANCE_ALREADY_ASSIGNED"});
  await tickAcceptanceQueue(f.deps);
  await f.relay.tick([f.projectId]);
  assert.equal((await f.entry(deliveryId)).state,"superseded");
  assert.equal((await f.relay.arrange(f.sender,manual)).relayId,prior.relayId);
  assert.equal((await f.relay.list(f.projectId,taskId)).length,1);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM session_message")).rows[0].n,1);
  await f.relay.arrange(f.sender,{...manual,operationId:randomUUID(),relayId:randomUUID(),messageId:randomUUID(),
    messageOperationId:randomUUID(),scopeKey:"other-scope",scopeDescription:"Check a different workflow"});
  assert.equal((await f.relay.list(f.projectId,taskId)).length,2);
});

test("sender rotation fences late writes, a committed reservation recovers exactly once, and withdrawal checks the reservation version",async t=>{
  const f=await fixture(t);
  const first=await f.register(), second=await f.register();
  const old=await nextAcceptance(f.pool,f.route); assert.ok(old);
  const route={...f.route,sender:"new-sender"}, sender={...f.sender,actorId:route.sender};
  assert.equal(await nextAcceptance(f.pool,route),null);
  const replacement=await nextAcceptance(f.pool,route); assert.ok(replacement);
  assert.notEqual(replacement.messageOperationId,old.messageOperationId);
  assert.equal(replacement.messageId,old.messageId);
  await assert.rejects(dispatchAcceptance(old,f.sender,f.deps));
  await dispatchAcceptance(replacement,sender,f.deps);
  await Promise.all(Array.from({length:4},()=>nextAcceptance(f.pool,route)));
  assert.equal((await f.entry(first.deliveryId)).state,"sent");
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM session_message")).rows[0].n,1);
  await f.pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE message_id=$1",[replacement.messageId]);
  const pending=await nextAcceptance(f.pool,route); assert.ok(pending);
  assert.equal(pending.deliveryId,second.deliveryId);
  const withdrawal={projectId:f.projectId,operationId:randomUUID(),deliveryId:pending.deliveryId,expectedVersion:1,action:"withdraw" as const,reason:"operator recovery"};
  await assert.rejects(changeAcceptance(f.pool,withdrawal,"leader"),{code:"VERSION_CONFLICT"});
  await changeAcceptance(f.pool,{...withdrawal,expectedVersion:(await f.entry(second.deliveryId)).version},"leader");
  await assert.rejects(dispatchAcceptance(pending,sender,f.deps));
  assert.equal((await f.entry(second.deliveryId)).state,"withdrawn");
});

test("a contradictory journal outcome stays reserved for reconciliation",async t=>{
  const f=await fixture(t);
  const {deliveryId}=await f.register();
  const job=await nextAcceptance(f.pool,f.route); assert.ok(job);
  await f.pool.query(`INSERT INTO operation_journal(project_id,operation_id,actor_id,command_type,command_hash,result,created_at)
    VALUES($1,$2,$3,'session.message.post',$4,$5,now())`,
    [f.projectId,job.messageOperationId,f.sender.actorId,"a".repeat(64),{status:"applied",entityId:randomUUID()}]);
  assert.equal(await nextAcceptance(f.pool,{...f.route,sender:"new-sender"}),null);
  const entry=await f.entry(deliveryId);
  assert.equal(entry.state,"reserved");
  assert.equal(entry.operation_id,job.operationId);
  assert.ok(entry.last_reason);
  await assert.rejects(changeAcceptance(f.pool,{projectId:f.projectId,deliveryId,operationId:randomUUID(),
    expectedVersion:entry.version,action:"withdraw",reason:"inspect"},"leader"),{code:"VERSION_CONFLICT"});
});

for (const target of ["business_session", "leader"] as const) {
  test(`${target} reconciles an alternate posted ID and claims that original operation only once`, async t => {
    const f = await fixture(t, target);
    const {taskId, deliveryId} = await f.register("release");
    const mark = () => f.command({type:"task.acceptancePrecondition.mark", taskId, deliveryId,
      evidence:"release checked", satisfiedAt:new Date().toISOString()});
    await mark();
    const job = await nextAcceptance(f.pool, f.route);
    assert.ok(job);
    await dispatchAcceptance(job, f.sender, f.deps);
    const actual = randomUUID();
    const receipt = await f.deps.workflow.execute(f.sender, {type:"session.message.post", projectId:f.projectId,
      operationId:job.messageOperationId, messageId:actual, target:{kind:"owned",sessionId:f.sessionId},
      context:{taskId,taskRevisionId:job.taskRevisionId}, content:"Review this fixed delivery"});
    assert.equal(receipt.status, "applied");
    const allowed = (sender = f.route.sender) => admitAutomaticAcceptance({
      ...f.deps, routes:async () => [{...f.route,sender}],
      qualify:async input => input.taskId === taskId && input.taskRevisionId === job.taskRevisionId ? null : "wrong task"
    }, f.projectId, actual, async () => {});
    assert.equal(await allowed(), false);
    await assert.rejects(f.claim(actual), {code:"ACCEPTANCE_SOURCE_SUPERSEDED"});
    await f.relay.tick([f.projectId]);
    assert.equal((await f.relay.list(f.projectId, taskId))[0].messageId, actual);
    assert.equal((await f.entry(deliveryId)).message_id, job.messageId);
    assert.equal(await allowed(), true);
    await f.command({type:"task.acceptancePrecondition.void",taskId,deliveryId,reason:"release withdrawn"});
    assert.equal(await allowed(), false);
    await assert.rejects(f.claim(actual), {code:"ACCEPTANCE_SOURCE_SUPERSEDED"});
    await mark();
    assert.equal(await allowed("replacement"), false);
    assert.equal(await f.messages.processing(f.projectId, actual), null);
    assert.equal(await allowed(), true);
    await f.claim(actual);
    await f.relay.tick([f.projectId]);
    await tickAcceptanceQueue(f.deps);
    assert.deepEqual((await f.pool.query("SELECT message_id,operation_id FROM session_message")).rows,
      [{message_id:actual,operation_id:job.messageOperationId}]);
    assert.deepEqual((await f.pool.query("SELECT message_id FROM session_message_processing")).rows, [{message_id:actual}]);
  });
}

for (const sample of ["absent", "proxy", "wrong kind", "signed used", "signed failed"] as const) {
  test(`waiting for release with ${sample} observation`, async t => {
    const f = await fixture(t);
    const {taskId,deliveryId} = await f.register("release");
    const signed = sample.startsWith("signed");
    if (sample !== "absent") {
      await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
        observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa',$5,$6,'checked','fixture',$7,now())`,
        [f.projectId,randomUUID(),taskId,deliveryId,sample === "wrong kind" ? "human" : "agent",
          sample === "signed failed" ? "failed" : "used",sample === "proxy" ? "narrator" : "qa"]);
    }
    await tickAcceptanceQueue(f.deps);
    assert.equal((await f.entry(deliveryId)).state, signed ? "superseded" : "waiting");
    assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount, 0);
    const timing = (await deliveryAcceptanceTiming(f.pool,f.projectId,taskId))[0];
    assert.equal(!!timing.signedAt, sample === "signed used");
    await f.command({type:"task.acceptancePrecondition.mark",taskId,deliveryId,evidence:"released",satisfiedAt:new Date().toISOString()});
    await tickAcceptanceQueue(f.deps);
    await tickAcceptanceQueue(f.deps);
    assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount, signed ? 0 : 1);
    assert.equal((await f.pool.query("SELECT 1 FROM consumer_observation")).rowCount, sample === "absent" ? 0 : 1);
  });
}

test("a relay reservation keeps a conflicting post receipt for reconciliation", async t => {
  const f = await fixture(t, "business_session");
  const {deliveryId} = await f.register();
  const job = await nextAcceptance(f.pool, f.route);
  assert.ok(job);
  await dispatchAcceptance(job, f.sender, f.deps);
  const unrelated = await f.register();
  const other = await f.deps.workflow.getTask(f.sender, f.projectId, unrelated.taskId);
  const actual = randomUUID();
  const receipt = await f.deps.workflow.execute(f.sender, {type:"session.message.post",projectId:f.projectId,
    operationId:job.messageOperationId,messageId:actual,target:{kind:"owned",sessionId:f.sessionId},
    context:{taskId:unrelated.taskId,taskRevisionId:other.revision.id},content:"Other fixed task"});
  assert.equal(receipt.status, "applied");
  await f.relay.tick([f.projectId]);
  assert.equal(await nextAcceptance(f.pool, f.route), null);
  const entry = await f.entry(deliveryId);
  assert.equal(entry.state, "reserved");
  assert.equal(entry.message_id, job.messageId);
  assert.equal(entry.last_reason, "原操作结果待核对");
  assert.equal(await admitAutomaticAcceptance(f.deps,f.projectId,actual,async()=>{}), false);
  await assert.rejects(f.claim(actual), {code:"ACCEPTANCE_SOURCE_SUPERSEDED"});
  assert.equal(await f.messages.processing(f.projectId,actual), null);
});

test("upgrading a 146 queue restores an invalid retirement and preserves signed and withdrawn deliveries", async t => {
  const f = await fixture(t, "named_agent", true);
  const proxy = await f.register("release"), own = await f.register("release"), withdrawn = await f.register("release");
  await changeAcceptance(f.pool, {projectId:f.projectId,deliveryId:withdrawn.deliveryId,expectedVersion:1,
    action:"withdraw",operationId:randomUUID(),reason:"deferred by operator"}, "leader");
  for (const [item, signer] of [[proxy, "narrator"], [own, "qa"]] as const) {
    await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
      observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa','agent','used','read','fixture',$5,now())`,
      [f.projectId,randomUUID(),item.taskId,item.deliveryId,signer]);
  }
  await tickAcceptanceQueue(f.deps);
  const replaced = await f.register("release");
  await replaced.deliver(randomUUID(), "passed");
  await tickAcceptanceQueue(f.deps);
  const states = () => Promise.all([proxy,own,withdrawn,replaced].map(async item => (await f.entry(item.deliveryId)).state));
  assert.deepEqual(await states(), ["superseded","superseded","withdrawn","superseded"]);
  for (let attempt = 0; attempt < 2; attempt++) {
    await migrate(process.env.TEST_DATABASE_URL!, f.schema);
    assert.deepEqual(await states(), ["waiting","superseded","withdrawn","superseded"]);
    assert.equal((await f.pool.query("SELECT 1 FROM consumer_observation")).rowCount, 2);
  }
});

for (const evidence of ["unwritten", "posted and claimed", "unmatched post receipt", "unmatched arrangement receipt"] as const) {
  test(`148 reconciles a 146 proxy retirement with a reserved session: ${evidence}`, async t => {
    const f = await fixture(t, "named_agent", true);
    const {taskId, deliveryId} = await f.register("release");
    const mark = () => f.command({type:"task.acceptancePrecondition.mark", taskId, deliveryId,
      evidence:"release checked", satisfiedAt:new Date().toISOString()});
    await mark();
    const job = await nextAcceptance(f.pool, f.route);
    assert.ok(job);
    if (evidence === "posted and claimed") {
      await dispatchAcceptance(job, f.sender, f.deps);
      await f.claim(job.messageId);
      f.advance(3000);
      await f.messages.bindTurn(f.projectId,job.messageId,{id:randomUUID(),status:"inProgress"});
    } else if (evidence !== "unwritten") {
      const operation = evidence === "unmatched post receipt" ? job.messageOperationId : job.operationId;
      await f.pool.query(`INSERT INTO operation_journal(project_id,operation_id,actor_id,command_type,command_hash,result,created_at)
        VALUES($1,$2,$3,'session.message.post',$4,$5,now())`,
        [f.projectId,operation,f.sender.actorId,"a".repeat(64),{status:"applied",entityId:randomUUID()}]);
    }
    await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
      observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa','agent','used','read','fixture','proxy',now())`,
      [f.projectId,randomUUID(),taskId,deliveryId]);
    // Use the obsolete decision of the installed 146 view and its original retirement reason.
    const retired = await f.pool.query(`UPDATE delivery_acceptance_queue q SET state='superseded',
      version=q.version+1,last_reason='已处理或交付已变更' FROM automatic_acceptance_source s
      WHERE q.project_id=s.project_id AND q.delivery_id=s.delivery_id AND s.obsolete AND q.state='reserved'`);
    assert.equal(retired.rowCount, 1);
    await f.command({type:"task.acceptancePrecondition.void", taskId, deliveryId, reason:"release withdrawn"});
    // Columns later migrations add (184's review_verdict) are not part of the rows that must stay unchanged.
    const observations = () => f.pool.query("SELECT * FROM consumer_observation").then(result =>
      result.rows.map(({ review_verdict: _added, ...row }) => row));
    const processing = () => f.pool.query("SELECT * FROM session_message_processing").then(result => result.rows);
    const priorObservations = await observations();
    const priorProcessing = await processing();
    const started = priorProcessing[0]?.native_start_observed_at?.toISOString() ?? null;
    assert.equal(Boolean(started), evidence === "posted and claimed");

    await migrate(process.env.TEST_DATABASE_URL!, f.schema);
    const restored = await f.entry(deliveryId);
    assert.equal(restored.state, evidence === "unwritten" ? "waiting" : "reserved");
    assert.equal(restored.message_operation_id, job.messageOperationId);
    await tickAcceptanceQueue(f.deps);
    if (evidence === "unwritten") assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount, 0);
    await mark();
    await tickAcceptanceQueue(f.deps);
    await migrate(process.env.TEST_DATABASE_URL!, f.schema);
    await tickAcceptanceQueue(f.deps);
    const final = await f.entry(deliveryId);
    // Migration 183 ran over this existing item: it is still a declared-consumer item with no seat, dispatched by recipient.
    assert.deepEqual([final.check_id, final.seat_session_id], ["", null]);
    const messages = (await f.pool.query("SELECT message_id,operation_id,session_id FROM session_message")).rows;
    if (evidence === "unwritten" || evidence === "posted and claimed") {
      assert.equal(final.state, "sent");
      assert.deepEqual(messages, [{message_id:job.messageId,operation_id:job.messageOperationId,session_id:f.sessionId}]);
    } else {
      assert.equal(final.state, "reserved");
      assert.equal(final.last_reason, "原操作结果待核对");
      assert.deepEqual(messages, []);
    }
    assert.equal(final.operation_id, job.operationId);
    assert.equal(final.message_operation_id, job.messageOperationId);
    assert.deepEqual(await observations(), priorObservations);
    assert.deepEqual(await processing(), priorProcessing);
    const [timing] = await deliveryAcceptanceTiming(f.pool, f.projectId, taskId);
    assert.equal(timing.signedAt, null);
    assert.equal(timing.startedAt, started);
  });
}

for (const rotated of [false, true]) {
  test(`148 retries a retired, rejected post with the ${rotated ? "replacement" : "original"} sender`, async t => {
    const f = await fixture(t, "named_agent", true);
    const {projectId, sessionId} = f;
    const {taskId, deliveryId} = await f.register("release");
    const mark = () => f.command({type:"task.acceptancePrecondition.mark", taskId, deliveryId,
      evidence:"release checked", satisfiedAt:new Date().toISOString()});
    await mark();
    const job = await nextAcceptance(f.pool, f.route);
    assert.ok(job);
    const original = await f.entry(deliveryId);

    await f.pool.query("UPDATE runtime_session SET state='unknown',version=version+1 WHERE session_id=$1", [sessionId]);
    await assert.rejects(dispatchAcceptance(job, f.sender, f.deps), {code:"SESSION_NOT_READY"});
    await f.pool.query("UPDATE runtime_session SET state='ready',version=version+1 WHERE session_id=$1", [sessionId]);
    await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
      observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa','agent','used','read','fixture','proxy',now())`,
      [projectId,randomUUID(),taskId,deliveryId]);
    const retired = await f.pool.query(`UPDATE delivery_acceptance_queue q SET state='superseded',
      version=q.version+1,last_reason='已处理或交付已变更' FROM automatic_acceptance_source s
      WHERE q.project_id=s.project_id AND q.delivery_id=s.delivery_id AND s.obsolete AND q.state='reserved'`);
    assert.equal(retired.rowCount, 1);
    await f.command({type:"task.acceptancePrecondition.void", taskId, deliveryId, reason:"release withdrawn"});
    await migrate(process.env.TEST_DATABASE_URL!, f.schema);
    const restored = await f.entry(deliveryId);
    assert.equal(restored.state, "waiting");
    assert.equal(restored.position, original.position);
    assert.notEqual(restored.message_operation_id, job.messageOperationId);
    const audit = await f.pool.query(`SELECT a.operation_id,a.session_id,a.message_id,j.actor_id,j.result,j.created_at
      FROM delivery_acceptance_retired_reservation a JOIN operation_journal j
        ON j.project_id=a.project_id AND j.operation_id=a.message_operation_id
      WHERE a.project_id=$1 AND a.delivery_id=$2`, [projectId,deliveryId]);
    assert.equal(audit.rowCount, 1);
    const receipt = audit.rows[0];
    assert.equal(receipt.operation_id, job.operationId);
    assert.equal(receipt.session_id, sessionId);
    assert.equal(receipt.message_id, job.messageId);
    assert.equal(receipt.actor_id, f.sender.actorId);
    assert.equal(receipt.result.operationId, job.messageOperationId);
    assert.equal(receipt.result.code, "SESSION_NOT_READY");
    assert.equal(restored.retry_after.getTime(), receipt.created_at.getTime() + 60_000);

    const sender = rotated ? {...f.sender, actorId:"new-dispatcher"} : f.sender;
    const deps = {...f.deps, routes:async () => [{...f.route, sender:sender.actorId}], principals:async () => [sender]};
    const poll = () => tickAcceptanceQueue(deps);
    await mark();
    await poll();
    assert.equal((await f.entry(deliveryId)).state, "waiting");
    await f.command({type:"task.acceptancePrecondition.void", taskId, deliveryId, reason:"release withdrawn again"});
    // Expire the backoff on the isolated queue row to check the prerequisite independently.
    await f.pool.query("UPDATE delivery_acceptance_queue SET retry_after=now() WHERE delivery_id=$1", [deliveryId]);
    await poll();
    assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount, 0);
    await mark();
    await poll();
    await f.claim(job.messageId);
    await migrate(process.env.TEST_DATABASE_URL!, f.schema);
    await poll();
    const delivered = await f.pool.query("SELECT message_id,operation_id,sender_actor_id FROM session_message");
    assert.deepEqual(delivered.rows, [{message_id:job.messageId, operation_id:restored.message_operation_id, sender_actor_id:sender.actorId}]);
    assert.equal((await f.pool.query("SELECT 1 FROM session_message_processing WHERE receiver_actor_id='qa'")).rowCount, 1);
    assert.equal((await f.entry(deliveryId)).state, "sent");
  });
}

// Record the real core rejection for a different packet under the reserved operation ID.
async function conflictingPost(f: Awaited<ReturnType<typeof fixture>>, job: NonNullable<Awaited<ReturnType<typeof nextAcceptance>>>) {
  await f.pool.query("UPDATE runtime_session SET state='unknown',version=version+1 WHERE session_id=$1", [f.sessionId]);
  const result = await f.deps.workflow.execute(f.sender, {type:"session.message.post",projectId:f.projectId,
    operationId:job.messageOperationId,messageId:job.messageId,target:{kind:"owned",sessionId:f.sessionId},
    context:{taskId:job.taskId,taskRevisionId:job.taskRevisionId},content:"Different review instructions"});
  assert.equal(result.status, "rejected");
  assert.ok(result.status === "rejected" && result.code === "SESSION_NOT_READY");
  await f.pool.query("UPDATE runtime_session SET state='ready',version=version+1 WHERE session_id=$1", [f.sessionId]);
  await assert.rejects(dispatchAcceptance(job,f.sender,f.deps), {code:"OPERATION_REUSED"});
  return result;
}

for (const stage of ["waiting","reserved","posted","dispatching","running"] as const) test(`156 preserves a conflicting 148 reservation at ${stage}`, async t => {
  const posted = ["posted","dispatching","running"].includes(stage);
  const f = await fixture(t,"named_agent",true);
  const {taskId,deliveryId} = await f.register("release");
  const mark = () => f.command({type:"task.acceptancePrecondition.mark",taskId,deliveryId,
    evidence:"release available",satisfiedAt:new Date().toISOString()});
  await mark();
  const job = await nextAcceptance(f.pool,f.route);
  assert.ok(job);
  const rejected = await conflictingPost(f,job);
  await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,
    observer_kind,result,evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'qa','agent','used','read','fixture','proxy',now())`,
    [f.projectId,randomUUID(),taskId,deliveryId]);
  await f.pool.query(`UPDATE delivery_acceptance_queue q SET state='superseded',version=q.version+1,last_reason='已处理或交付已变更'
    FROM automatic_acceptance_source s WHERE q.project_id=s.project_id AND q.delivery_id=s.delivery_id AND s.obsolete`);
  await f.command({type:"task.acceptancePrecondition.void",taskId,deliveryId,reason:"release withdrawn"});
  // On this schema the remaining migrations through 148 consist of the single 148 step.
  const applied = await migrateSteps(f.schema,1);
  assert.equal(applied.at(-1)?.name,"148_acceptance_message_source");
  const restored = await f.entry(deliveryId);
  assert.equal(restored.state,"waiting");
  assert.notEqual(restored.message_operation_id,job.messageOperationId);
  let pending: Awaited<ReturnType<typeof nextAcceptance>> = null;
  if (stage !== "waiting") {
    await mark();
    await f.pool.query("UPDATE delivery_acceptance_queue SET retry_after=now() WHERE delivery_id=$1", [deliveryId]);
    if (stage === "reserved") {
      pending = await nextAcceptance(f.pool,f.route);
      assert.ok(pending);
    } else {
      await tickAcceptanceQueue(f.deps);
      assert.equal((await f.entry(deliveryId)).state,"sent");
      if (stage === "dispatching" || stage === "running") await f.claim(job.messageId);
      if (stage === "running") await f.messages.bindTurn(f.projectId,job.messageId,{id:randomUUID(),status:"inProgress"});
    }
    await f.command({type:"task.acceptancePrecondition.void",taskId,deliveryId,reason:"release withdrawn again"});
  }
  const snapshot = async () => ({
    messages:(await f.pool.query("SELECT * FROM session_message")).rows,
    claims:(await f.pool.query("SELECT * FROM session_message_processing")).rows,
    receipts:(await f.pool.query("SELECT * FROM operation_journal WHERE operation_id=ANY($1::uuid[]) ORDER BY operation_id",
      [[job.messageOperationId,restored.message_operation_id]])).rows,
  });
  const before = await snapshot();
  // Migrations 154 and 190 add these nullable clocks to existing messages. Keep the full
  // 148 rows as evidence and also verify their values after the upgrade.
  const expected = {
    ...before,
    messages: before.messages.map(message => ({...message, unknown_since: null, retry_at: null})),
  };
  assert.equal(before.claims[0]?.state, stage === "running" || stage === "dispatching" ? stage : undefined);
  const beforeQueue = (await f.pool.query("SELECT to_jsonb(q) AS row FROM delivery_acceptance_queue q WHERE delivery_id=$1",[deliveryId])).rows[0].row;
  await migrate(process.env.TEST_DATABASE_URL!,f.schema);
  await mark();
  const sender = {...f.sender,actorId:"replacement"};
  const deps = {...f.deps,routes:async () => [{...f.route,sender:sender.actorId}],principals:async () => [sender]};
  await tickAcceptanceQueue(deps);
  await migrate(process.env.TEST_DATABASE_URL!,f.schema);
  await tickAcceptanceQueue(deps);
  const held = await f.entry(deliveryId);
  assert.equal(held.state,"reconciliation_required");
  assert.equal(held.operation_id,posted ? restored.operation_id : job.operationId);
  assert.equal(held.message_operation_id,posted ? restored.message_operation_id : job.messageOperationId);
  const archive = await f.pool.query("SELECT message_operation_id FROM delivery_acceptance_retired_reservation WHERE project_id=$1 AND delivery_id=$2",
    [f.projectId,deliveryId]);
  assert.equal(archive.rows[0].message_operation_id,job.messageOperationId);
  assert.equal(held.position,restored.position);
  const receipt = await f.pool.query("SELECT result FROM operation_journal WHERE project_id=$1 AND operation_id=$2",
    [f.projectId,job.messageOperationId]);
  assert.deepEqual(receipt.rows[0].result,rejected);
  assert.equal((await listAcceptanceQueue(f.pool,f.route))[0].state,held.state);
  assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount,posted ? 1 : 0);
  assert.deepEqual(held.reservation_before_reconciliation,beforeQueue);
  if (stage === "posted") await assert.rejects(f.claim(job.messageId), {code:"ACCEPTANCE_SOURCE_SUPERSEDED"});
  assert.deepEqual(await snapshot(),expected);
  if (pending) {
    await assert.rejects(dispatchAcceptance(pending,f.sender,f.deps), {code:"STORAGE_REJECTED"});
    const after = await snapshot();
    assert.deepEqual(after.messages,expected.messages);
    assert.deepEqual(after.claims,before.claims);
    const late = after.receipts.find(row => row.operation_id === pending.messageOperationId);
    assert.equal(late?.result.code,"STORAGE_REJECTED");
    assert.match(late.result.message,/acceptance reservation changed/);
    assert.deepEqual(after.receipts.filter(row => row !== late),before.receipts);
  }
});

for (const history of ["original conflict", "diagnosed conflict", "diagnosed ambiguous receipts", "diagnosed matching refusal"]) {
  test(`156 reconciles an unarchived 148 retry: ${history}`, async t => {
    const f = await fixture(t,"named_agent",true);
    assert.equal((await migrateSteps(f.schema,1)).at(-1)?.name,"148_acceptance_message_source");
    const {deliveryId} = await f.register();
    const job = await nextAcceptance(f.pool,f.route);
    assert.ok(job);
    const conflict = history !== "diagnosed matching refusal";
    if (conflict) await conflictingPost(f,job);
    if (!conflict || history === "diagnosed ambiguous receipts") {
      // The ambiguous case has a second, matching packet under a different ID at the same instant.
      await f.pool.query("UPDATE runtime_session SET state='unknown',version=version+1 WHERE session_id=$1",[f.sessionId]);
      const packet = conflict ? {...job,messageOperationId:randomUUID()} : job;
      await assert.rejects(dispatchAcceptance(packet,f.sender,f.deps),{code:"SESSION_NOT_READY"});
      await f.pool.query("UPDATE runtime_session SET state='ready',version=version+1 WHERE session_id=$1",[f.sessionId]);
    }
    const receipts = async () => (await f.pool.query(
      "SELECT * FROM operation_journal WHERE command_type='session.message.post' ORDER BY operation_id")).rows;
    const original = await receipts();

    // Persist the pre-156 poller's definite-refusal state. It replaced both operation IDs,
    // kept the message ID and wrote only the error code as evidence of the conflict.
    await f.pool.query(`UPDATE delivery_acceptance_queue q
      SET state='waiting',version=version+1,last_reason=$2,session_id=NULL,sender=NULL,
        task_version=NULL,retry_after=now()+interval '1 minute',operation_id=gen_random_uuid(),
        message_operation_id=gen_random_uuid()
      WHERE delivery_id=$1`,[deliveryId,conflict ? "OPERATION_REUSED" : "SESSION_NOT_READY"]);
    const peer = await f.register("release");
    const peerMark = {type:"task.acceptancePrecondition.mark",taskId:peer.taskId,deliveryId:peer.deliveryId,
      evidence:"peer ready",satisfiedAt:new Date().toISOString()};
    if (history !== "original conflict") {
      await f.command(peerMark);
      await tickAcceptanceQueue({...f.deps,principals:async()=>[]});
      assert.equal((await f.entry(deliveryId)).last_reason,"SENDER_IDENTITY_UNAVAILABLE");
      await f.command({type:"task.acceptancePrecondition.void",taskId:peer.taskId,deliveryId:peer.deliveryId,reason:"test only the retry"});
    }
    const {rows:[{snapshot}]} = await f.pool.query(
      "SELECT to_jsonb(q) AS snapshot FROM delivery_acceptance_queue q WHERE delivery_id=$1",[deliveryId]);
    assert.notEqual(snapshot.message_operation_id,job.messageOperationId);
    assert.equal((await f.pool.query("SELECT 1 FROM delivery_acceptance_retired_reservation")).rowCount,0);

    await migrate(process.env.TEST_DATABASE_URL!,f.schema);
    await migrate(process.env.TEST_DATABASE_URL!,f.schema);
    const held = await f.entry(deliveryId);
    assert.equal(held.state,conflict ? "reconciliation_required" : "waiting");
    assert.deepEqual(held.reservation_before_reconciliation,conflict ? snapshot : null);
    assert.equal((await f.entry(peer.deliveryId)).state,"waiting");
    assert.equal(held.message_operation_id,snapshot.message_operation_id);
    assert.equal(held.operation_id,snapshot.operation_id);
    assert.deepEqual(await receipts(),original);
    await f.pool.query("UPDATE delivery_acceptance_queue SET retry_after=now() WHERE delivery_id=$1",[deliveryId]);
    await tickAcceptanceQueue(f.deps);
    assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount,conflict ? 0 : 1);
    assert.equal((await f.pool.query("SELECT 1 FROM session_message_processing")).rowCount,0);
  });
}

for (const path of ["poll","post result"] as const) {
  test(`a live rejected packet with a conflicting hash stays held at ${path}`, async t => {
    const f = await fixture(t);
    const {deliveryId} = await f.register();
    const job = await nextAcceptance(f.pool,f.route);
    assert.ok(job);
    await conflictingPost(f,job);
    if (path === "post result") await deferAcceptance(f.pool,job,"OPERATION_REUSED");
    assert.equal(await nextAcceptance(f.pool,{...f.route,sender:"replacement"}),null);
    const held = await f.entry(deliveryId);
    assert.equal(held.state,"reconciliation_required");
    assert.equal(held.message_operation_id,job.messageOperationId);
    assert.equal(held.reservation_before_reconciliation.state,"reserved");
    assert.equal(held.reservation_before_reconciliation.message_operation_id,job.messageOperationId);
    assert.equal((await f.pool.query("SELECT 1 FROM session_message")).rowCount,0);
  });
}

/** As the coordinator builds them with no Flow and no private `automaticAcceptance` route: from the team and the Leader notice sender. */
async function teamRoutes(f: Awaited<ReturnType<typeof fixture>>) {
  await f.pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seat',now())",
    [f.projectId,{members:[{name:"check",actorId:"qa",sessionId:f.sessionId},{name:"outside",actorId:"requirements"}],routes:[]}]);
  return async () => mergeAcceptanceRoutes({flow:[],declared:await listDeclaredRecipients(f.pool),legacy:[],senders:[],
    leaderSenders:[{projectId:f.projectId,sender:f.sender.actorId}]}).routes;
}

for (const target of ["named_agent","business_session"] as const) test(`${target}: a passed delivery reaches its declared consumer's Session from the team alone, once, and its observation settles the item`, async t => {
  const f=await fixture(t,target), routes=await teamRoutes(f), deps={...f.deps,routes};
  const {taskId,deliveryId}=await f.register();
  await tickAcceptanceQueue(deps); await f.relay.tick([f.projectId]);
  const sent=await f.entry(deliveryId);
  assert.equal(sent.state,"sent",sent.last_reason);
  const received=async () => (await f.pool.query("SELECT message_id,content FROM session_message WHERE project_id=$1 AND session_id=$2",[f.projectId,f.sessionId])).rows;
  const [message,...more]=await received();
  assert.equal(more.length,0); assert.equal(message.message_id,sent.message_id); assert.ok(message.content.includes(deliveryId));
  assert.ok(await f.relay.messageAdmission(f.projectId,sent.message_id) && await admitAutomaticAcceptance(deps,f.projectId,sent.message_id,async reason=>assert.fail(reason)),
    "the route still stands when the sent message starts");
  await tickAcceptanceQueue(deps);
  assert.equal((await received()).length,1);
  // Somebody else already had it looked at: the waiting message is not started any more.
  await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'qa','agent','used','checked','fixture','qa',now())`,[f.projectId,randomUUID(),taskId,deliveryId]);
  if (target==="named_agent") {
    assert.equal(await admitAutomaticAcceptance(deps,f.projectId,sent.message_id,async()=>{}),false);
    assert.equal((await f.entry(deliveryId)).state,"superseded");
  }
});

test("items no route looks at: a settled one leaves the queue, one nobody can be sent stays and says why, and a routed one is left alone", async t => {
  const f=await fixture(t);
  const [settled,outside,nobody,routed]=[await f.register(),await f.register(),await f.register(),await f.register("release")];
  await f.pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'qa','agent','used','checked','fixture','qa',now())`,[f.projectId,randomUUID(),settled.taskId,settled.deliveryId]);
  for (const [item,recipient] of [[outside,"requirements"],[nobody,""]] as const)
    await f.pool.query("UPDATE delivery_acceptance_queue SET recipient=$2 WHERE delivery_id=$1",[item.deliveryId,recipient]);
  const routes=await (await teamRoutes(f))();
  assert.deepEqual(routes.map(r=>r.recipient),["qa"]);
  const seen=async (id:string)=>{ const e=await f.entry(id); return [e.state,e.last_reason?.split(":")[0] ?? null]; };
  // While it is not known who sends for the project, nobody is said to have no Session.
  await settleUnroutedAcceptance(f.pool,[],[f.projectId]);
  for (const item of [outside,routed]) assert.deepEqual(await seen(item.deliveryId),["waiting",null]);
  await settleUnroutedAcceptance(f.pool,routes); await settleUnroutedAcceptance(f.pool,routes);
  assert.deepEqual(await seen(settled.deliveryId),["superseded","已处理或交付已变更"]);
  assert.deepEqual(await seen(outside.deliveryId),["waiting","NO_ROUTE"]);
  assert.deepEqual(await seen(nobody.deliveryId),["waiting","NO_CONSUMER"]);
  assert.deepEqual(await seen(routed.deliveryId),["waiting",null]);
});
