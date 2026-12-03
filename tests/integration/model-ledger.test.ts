import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import { buildModelLedger, collectModelLedgerData } from "../../scripts/model-ledger.mjs";
import { withReadOnlyMetrics } from "../../scripts/lib/metrics-read-only.mjs";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("Dedicated TEST_DATABASE_URL required");
const schema = `el_model_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const scopedUrl = new URL(databaseUrl);
scopedUrl.searchParams.set("options", `-c search_path=${schema}`);
const project = randomUUID();
const otherProject = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const task = randomUUID(), taskRevision = randomUUID(), document = randomUUID(), documentRevision = randomUUID();
const controlTask = randomUUID(), controlRevision = randomUUID();
const controlDocument = randomUUID(), controlDocumentRevision = randomUUID();
const atDay = "2026-11-16T19:00:00.000Z";
const nextDay = "2026-11-17T19:00:00.000Z";
const earlier = "2026-11-16T18:59:59.999Z";
const later = "2026-11-17T18:59:59.999Z";
const old = "2026-11-12T00:00:00.000Z";
const period = {start: atDay, end: nextDay, dates: ["2026-11-17"]};
const sha = "a".repeat(64);
const runIds = {before:randomUUID(), start:randomUUID(), inside:randomUUID(), end:randomUUID(), other:randomUUID(), control:randomUUID()};
const deliveryIds = {before:randomUUID(), used:randomUUID(), rejected:randomUUID(), original:randomUUID(), control:randomUUID()};

before(async () => {
  await migrate(databaseUrl, schema);
  const seed = new pg.Client({ connectionString: scopedUrl.href });
  await seed.connect();
  try {
    await seed.query("BEGIN");
    // Synthetic history under the real migrated schema. Lifecycle write guards are covered elsewhere.
    await seed.query("SET LOCAL session_replication_role = replica");
    for (const scope of [project, otherProject]) {
      await seed.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Ledger fixture',$2)", [scope,old]);
    }
    const header = "领域：脚本；大小：小；建议模型：label-model";
    for (const [scope, id, revision, doc, docRevision, body] of [
      [project,task,taskRevision,document,documentRevision,header],
      [otherProject,task,taskRevision,document,documentRevision,header],
      [otherProject,controlTask,controlRevision,controlDocument,controlDocumentRevision,`${header}；对照：${task}`],
    ]) {
      await seed.query(`INSERT INTO document_revision(project_id,document_id,revision_id,revision_number,body,format,content_hash,author,created_at,reason)
        VALUES($1,$2,$3,1,$4,'markdown',$5,'fixture',$6,'seed')`,
      [scope,doc,docRevision,body,sha,old]);
      await seed.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,actor_id,reason,created_at,kind,content_document_id,content_revision_id)
        VALUES($1,$2,$3,1,'Ledger fixture','Read it','role','todo','fixture','seed',$4,'implementation',$5,$6)`,
      [scope,id,revision,old,doc,docRevision]);
    }
    for (const [session, initialModel] of [[author,"snapshot-model"],[reviewer,"review-model"]]) {
      await seed.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,model,sandbox,approval_policy,state,version,operation_id,actor_id,created_at,updated_at)
        VALUES($1,$2,'role','/tmp','fixture','current-model','danger-full-access','never','reserved',1,$3,'fixture',$4,$4)`,
      [project,session,randomUUID(),old]);
      await seed.query(`INSERT INTO session_execution_profile_revision(project_id,session_id,revision_id,version,model,reasoning_effort,sandbox,approval_policy,cwd,authorization_scope,provenance,operation_id,actor_id,reason,created_at)
        VALUES($1,$2,$3,1,$4,'high','danger-full-access','never','/tmp','fixture','reserved',$5,'fixture','seed',$6)`,
      [project,session,randomUUID(),initialModel,randomUUID(),old]);
    }
    for (const [scope, id, start, end, model, ownTask = task, ownRevision = taskRevision] of [
      [project,runIds.before,earlier,atDay,"before-window"], [project,runIds.start,atDay,"2026-11-16T19:02:00Z","snapshot-model"],
      [project,runIds.inside,"2026-11-17T08:00:00Z","2026-11-17T08:04:00Z","snapshot-model"], [project,runIds.end,nextDay,nextDay,"at-end"],
      [otherProject,runIds.other,atDay,atDay,"other-project"],
      [otherProject,runIds.control,atDay,atDay,"control-model",controlTask,controlRevision],
    ]) {
      await seed.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,native_turn_id,actor_id,created_at,updated_at,execution_profile_snapshot,usage,cost_usd)
        VALUES($1,$2,$3,$4,$5,$6,$7,'seed',$8,'completed',1,$9,'fixture',$10,$11,$12,$13,$14)`,
      [scope,id,ownTask,ownRevision,randomUUID(),author,randomUUID(),sha,`turn-${id}`,start,end,
        JSON.stringify({model,reasoningEffort:"high"}),id === runIds.start ? JSON.stringify({inputTokens:30,outputTokens:7}) : null,
        id === runIds.start ? "0.125000" : null]);
    }
    for (const [id, run, when, result, reason, scope = project, ownTask = task, ownRevision = taskRevision,
      observedAt = when] of [
      [deliveryIds.before,runIds.before,earlier,"failed","旧观察"],
      [deliveryIds.used,runIds.start,"2026-11-17T02:00:00Z","used","验收通过"],
      [deliveryIds.rejected,runIds.inside,later,"failed","没有分类前缀"],
      [deliveryIds.original,runIds.other,later,"used","验收通过",otherProject,task,taskRevision,nextDay],
      [deliveryIds.control,runIds.control,later,"failed","没有分类前缀",otherProject,controlTask,controlRevision],
    ]) {
      await seed.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,run_id,artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at)
        VALUES($1,$2,$3,$4,$5,'fixture:ledger','r1',$6,'passed','seed','seed','fixture',$7)`,
      [scope,id,ownTask,ownRevision,run,sha,when]);
      const observation = randomUUID();
      await seed.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
        VALUES($1,$2,$3,$4,'reviewer','agent',$5,'seed',$6,'reviewer',$7)`,
      [scope,observation,ownTask,id,result,reason,observedAt]);
      if (id !== deliveryIds.used) continue;
      const relay = randomUUID();
      await seed.query(`INSERT INTO task_acceptance_relay(project_id,relay_id,operation_id,request_hash,task_id,task_revision_id,delivery_id,stage,scope_key,scope_description,reason,mode,recipient_actor_id,session_id,native_thread_id,role_id,sender_actor_id,message_id,message_operation_id,state,arranged_by,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'candidate','fixture','seed','seed','session','reviewer',$8,'native','role','lead',$9,$10,'linked','lead',$11,$11)`,
      [project,relay,randomUUID(),sha,task,taskRevision,id,reviewer,randomUUID(),randomUUID(),when]);
      await seed.query(`INSERT INTO task_acceptance_observation_link(project_id,relay_id,observation_id,operation_id,actor_id,evidence_level,linked_at)
        VALUES($1,$2,$3,$4,'reviewer','actor_message_turn',$5)`, [project,relay,observation,randomUUID(),when]);
    }
    await seed.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,evidence,reason,actor_id,created_at)
      VALUES($1,$2,$3,$4,'reviewer','agent','used','seed','验收通过','reviewer',$5)`,
    [otherProject,randomUUID(),controlTask,deliveryIds.control,nextDay]);
    await seed.query(`INSERT INTO session_usage_daily(project_id,session_id,day,input_tokens,output_tokens,cached_input_tokens,cost_usd,cost_reported)
      VALUES($1,$2,'2026-11-17',90,18,4,0,false)`, [project,reviewer]);
    await seed.query("COMMIT");
  } catch (error) {
    await seed.query("ROLLBACK");
    throw error;
  } finally {
    await seed.end();
  }
});

after(async () => {
  const cleanup = new pg.Client({ connectionString: databaseUrl });
  await cleanup.connect();
  try { await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await cleanup.end(); }
});

test("read-only collector includes the lower boundary, excludes the upper, and keeps the Run model", async () => {
  const data = await collectModelLedgerData(scopedUrl.href, project, period);
  assert.deepEqual(data.runs.map(run => run.run_id), [runIds.start,runIds.inside]);
  const ledger = buildModelLedger({ projectId: project, period, data });
  assert.equal(ledger.rows.length, 1);
  const [row] = ledger.rows;
  assert.equal(row.model, "snapshot-model");
  assert.deepEqual([row.effort,row.kind,row.domain,row.size], ["high","implementation","脚本","小"]);
  assert.deepEqual([row.runs,row.tasks,row.deliveries,row.accepted,row.rejected,row.rejectRate], [2,1,2,1,1,.5]);
  assert.equal(row.medianDeliveriesUntilAccepted, 2);
  assert.equal(row.medianRunSeconds, 180);
  assert.equal(row.rejectReasons["未分类"], 1);
  assert.deepEqual(row.usage, {inputTokens:{total:30,reported:1}, outputTokens:{total:7,reported:1}, costUsd:{total:.125,reported:1}});
  assert.deepEqual(ledger.reviewerModels, [{model:"review-model",reviews:1,accepted:1,rejected:0}]);
  assert.deepEqual(ledger.usageByModel, [{model:"review-model",sessions:1,sessionDays:1,
    inputTokens:90,outputTokens:18,cachedInputTokens:4,costUsd:null,completeCost:false}]);
});

test("query helper enforces read-only mode and statement timeout", async () => {
  const [settings] = await withReadOnlyMetrics(scopedUrl.href, query => query(`SELECT
    current_setting('transaction_read_only') AS read_only,current_setting('statement_timeout') AS timeout`, []));
  assert.deepEqual(settings, {read_only:"on",timeout:"30s"});
});

function cliForProject(projectId: string) {
  return spawnSync(process.execPath, ["scripts/model-ledger.mjs", "--project", projectId,
    "--start", period.dates[0], "--end", period.dates[0], "--format", "json"],
    { encoding:"utf8", env:{...process.env,EVOLOOP_METRICS_DATABASE_URL:scopedUrl.href} });
}

test("normal CLI emits the model ledger JSON for a populated window", () => {
  const command = cliForProject(project);
  assert.equal(command.status, 0, command.stderr);
  const ledger = JSON.parse(command.stdout);
  assert.equal(ledger.kind, "model-ledger");
  assert.equal(ledger.rows[0]?.model, "snapshot-model");
  assert.equal(ledger.rows[0]?.rejectRate, .5);
});

test("comparison outcomes exclude observations at the end while the main row still counts them", () => {
  const command = cliForProject(otherProject);
  assert.equal(command.status, 0, command.stderr);
  const {comparisons, rows} = JSON.parse(command.stdout);
  assert.equal(comparisons.length, 1);
  assert.equal(comparisons[0].control.passed, false);
  assert.equal(comparisons[0].original.passed, null);
  assert.deepEqual(rows.map(row => [row.model,row.deliveries,row.accepted]), [["other-project",1,1]]);
});

test("normal CLI exits nonzero with no table when the selected project has no Run", () => {
  const command = cliForProject(randomUUID());
  assert.equal(command.status, 2, command.stderr);
  assert.equal(command.stdout, "");
  assert.deepEqual(JSON.parse(command.stderr), { error:{code:"NO_RUNS",message:"这段时间没有读到运行"} });
});
