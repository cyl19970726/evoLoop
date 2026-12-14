// Dedicated PostgreSQL only. Pump scheduling is advanced explicitly so tests need no sleeps.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { listAcceptanceQueue, changeAcceptance, deliveryAcceptanceTiming } from "@evoloop/adapter-postgres/acceptance-queue";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { admitAutomaticAcceptance, tickAcceptanceQueue } from "../../apps/coordinator/src/acceptance-relay/automatic.js";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

test("registration queues independent acceptance immediately; Leader changes order before dispatch and timing follows the actual recipient", async t => {
  const database = process.env.TEST_DATABASE_URL;
  assert.ok(database);
  const schema = "accept_queue_" + randomUUID().replaceAll("-","");
  await migrate(database,schema);
  const pool = new pg.Pool({connectionString:database,options:`-c search_path=${schema}`});
  t.after(async () => {
    await pool.end();
    const admin = new pg.Client({connectionString:database});
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), sessionId = randomUUID();
  const sender: Principal = {actorId:"dispatcher",projectIds:[projectId],permissions:["task","session","document","management"],decisions:true};
  const workflow = new WorkflowService({uow:new PostgresUnitOfWork(pool),clock:{now:()=>new Date().toISOString()},
    ids:{next:randomUUID},hasher:{hash:s=>createHash("sha256").update(s).digest("hex")}});
  const issue = async (input: Record<string,unknown>) => {
    const result = await workflow.execute(sender,{...input,projectId,operationId:randomUUID()} as never);
    assert.equal(result.status,"applied",JSON.stringify(result));
  };
  await issue({type:"project.create",title:"test queues"});
  const role = fixtureRoleId("reviewer");
  await seedFixtureRole(pool,projectId,role);
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,
    sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/acceptance-queue-test','project','danger-full-access','never','ready',1,$4,$5,$6,'reviewer',now(),now())`,
    [projectId,sessionId,role,randomUUID(),randomUUID(),randomUUID()]);
  const route = {projectId,sessionId,recipient:"reviewer",sender:sender.actorId};
  const relay = new AcceptanceRelayService({pool,workflow,messages:{} as never,principals:async()=>[sender],
    canWrite:()=>true,leaderSession:async()=>null,qualify:async()=>null,capabilities:async()=>[]});
  const deps = {pool,workflow,relay,routes:async()=>[route],canWrite:()=>true,principals:async()=>[sender],qualify:async()=>null};
  const token = randomUUID(), otherToken = randomUUID();
  const app = await buildServer({service:workflow,acceptanceRelay:relay,acceptanceQueue:{...deps,leader:async()=>"leader"},
    credentials:[{...sender,actorId:"leader",token},{...sender,token:otherToken}]});
  t.after(()=>app.close());
  const base = `/api/projects/${projectId}`;
  const headers = {authorization:`Bearer ${token}`};
  const register = async (target = "named_agent", acceptancePrecondition = "none") => {
    const taskId = randomUUID(), deliveryId = randomUUID();
    await issue({type:"task.create",taskId,title:"Delivery for review",content:"Review fixed evidence",acceptance:"Use independently",
      owner:role,consumer:"reviewer",acceptanceTarget:target,acceptancePrecondition});
    const task = await workflow.getTask(sender,projectId,taskId);
    await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,
      artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,submitted_by_actor_id,created_at)
      VALUES($1,$2,$3,$4,'fixture:report','1',$5,'passed','checked','ready','author','author',now())`,
      [projectId,deliveryId,taskId,task.task.currentRevisionId,"a".repeat(64)]);
    return {taskId,deliveryId};
  };
  const first = await register(), second = await register(), third = await register();
  await register("human");
  const ids = async () => (await listAcceptanceQueue(pool,route)).map(row=>row.deliveryId);
  assert.deepEqual(await ids(),[first.deliveryId,second.deliveryId,third.deliveryId]);
  const move = {projectId,deliveryId:third.deliveryId,operationId:randomUUID(),expectedVersion:1,action:"first" as const,reason:"Urgent"};
  const queueRead = await app.inject({url:`${base}/runtime/sessions/${sessionId}/acceptance-queue`,headers});
  assert.deepEqual(queueRead.json().items.map((row: {deliveryId:string})=>row.deliveryId),await ids());
  const post = {method:"POST" as const,url:`${base}/acceptance-queue/${third.deliveryId}/change`,headers,payload:move};
  assert.equal((await app.inject({...post,headers:{authorization:`Bearer ${otherToken}`}})).statusCode,403);
  for (let retry=0; retry<2; retry++) {
    const reply = await app.inject(post);
    assert.equal(reply.statusCode,200,reply.body);
    assert.equal(reply.json().operationId,move.operationId);
  }
  await changeAcceptance(pool,{...move,operationId:randomUUID(),action:"withdraw",deliveryId:second.deliveryId},"leader");
  assert.deepEqual(await ids(),[third.deliveryId,first.deliveryId]);
  const ordinaryMessages = () => pool.query("SELECT * FROM session_message WHERE project_id=$1 ORDER BY created_at",[projectId]);
  await Promise.all([tickAcceptanceQueue(deps),tickAcceptanceQueue(deps)]);
  await tickAcceptanceQueue(deps);
  const messages = (await ordinaryMessages()).rows;
  assert.equal(messages.length,1);
  assert.equal(messages[0].session_id,sessionId);
  assert.equal(messages[0].context_task_id,third.taskId);
  assert.ok(messages[0].content.includes(third.deliveryId));
  assert.deepEqual(await ids(),[first.deliveryId]);
  const timing = async () => (await deliveryAcceptanceTiming(pool,projectId,third.taskId))[0];
  const pending = await timing();
  assert.equal(pending.startedAt,null);
  assert.equal(pending.signedAt,null);
  const start = new Date(Date.parse(pending.registeredAt)+63000), signed = new Date(start.getTime()+125000);
  await pool.query("UPDATE session_message SET state='processing',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2",[projectId,messages[0].message_id]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
    native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at,native_start_observed_at)
    VALUES($1,$2,$3,$4,$5,'reviewer','completed',$6,$7,1,$8,$8,$8)`,
    [projectId,randomUUID(),messages[0].message_id,sessionId,randomUUID(),randomUUID(),"a".repeat(64),start]);
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'reviewer','agent','used','verified','used fixed delivery','reviewer',$5)`,
    [projectId,randomUUID(),third.taskId,third.deliveryId,signed]);
  const expectedTiming = {...pending,startedAt:start.toISOString(),signedAt:signed.toISOString()};
  assert.deepEqual(await timing(),expectedTiming);
  const onPage = await app.inject({url:`${base}/tasks/${third.taskId}/acceptance-relay`,headers});
  assert.deepEqual(onPage.json().timings,[expectedTiming],onPage.body);
  await pool.query("UPDATE session_message SET state='completed_without_reply',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2",[projectId,messages[0].message_id]);
  await tickAcceptanceQueue(deps);
  const dispatched = (await ordinaryMessages()).rows;
  assert.deepEqual(dispatched.map(r=>r.context_task_id),[third.taskId,first.taskId]);
  const admission = (messageId:string) => admitAutomaticAcceptance(deps,projectId,messageId,async()=>{});
  assert.equal(await admission(dispatched[1].message_id),true);
  // The reviewer finished by another authorized path while the automatic message was still queued.
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
    VALUES($1,$2,$3,$4,'reviewer','agent','used','verified','used fixed delivery','reviewer',now())`,
    [projectId,randomUUID(),first.taskId,first.deliveryId]);
  assert.equal(await admission(dispatched[1].message_id),false);
  assert.equal((await ordinaryMessages()).rows[1].state,"cancelled");
  const gated = await register("named_agent","release");
  await tickAcceptanceQueue(deps);
  assert.deepEqual(await ids(),[gated.deliveryId]);
  const markId = randomUUID();
  await pool.query(`INSERT INTO task_acceptance_precondition_mark(project_id,mark_id,task_id,delivery_id,actor_id,evidence,created_at)
    VALUES($1,$2,$3,$4,'publisher','released',now())`,[projectId,markId,gated.taskId,gated.deliveryId]);
  await tickAcceptanceQueue(deps);
  const gatedMessage = (await ordinaryMessages()).rows.at(-1);
  assert.equal(gatedMessage.context_task_id,gated.taskId);
  assert.equal(await admission(gatedMessage.message_id),true);
  await pool.query(`INSERT INTO task_acceptance_precondition_mark_void(project_id,mark_id,task_id,delivery_id,actor_id,reason,created_at)
    VALUES($1,$2,$3,$4,'publisher','wrong release',now())`,[projectId,markId,gated.taskId,gated.deliveryId]);
  assert.equal(await admission(gatedMessage.message_id),false);
});
