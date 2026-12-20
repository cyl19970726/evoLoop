// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { lateStartRule, withoutLateStartRule, PgTaskTimingQueries, PgTaskTimingStore, TaskTimingTickPartialError } from "../src/task-timing.ts";
import { taskTimingScopeId } from "@evoloop/contracts/task-timing";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Task timing tests require a dedicated evoloop test database");
const schema = `el_task_timing_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({connectionString:url,options:`-c search_path=${schema}`});
const projectId = randomUUID(), roleId = randomUUID(), actorId = "timing-reviewer";
const first = "2026-11-07T00:00:00.000Z";
const second = "2026-11-08T00:00:00.000Z";
const third = "2026-11-09T00:00:00.000Z";
/** A generated copy carries the late-start rule after the template text; the rest of the text is unchanged. */
const withRule=(content:string,plannedAtUtc:string)=>content+lateStartRule(plannedAtUtc,"Asia/Taipei").content;
const acceptWithRule=(acceptance:string,plannedAtUtc:string)=>`${acceptance}\n${lateStartRule(plannedAtUtc,"Asia/Taipei").acceptance}`;
const hash = (s:string) => createHash("sha256").update(s).digest("hex");

async function task(title:string,content:string,priority:number|null=null,convention?:{target:string;precondition:string;purpose?:"opinion"|"acceptance"},acceptance="accept"):Promise<string> {
  const taskId=randomUUID(),revisionId=randomUUID(),documentId=randomUUID(),contentId=randomUUID();
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status)
      VALUES($1,$2,$3,1,$4,'task','draft')`,[projectId,documentId,title,contentId]);
    await client.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,
      author,created_at,reason,media_type,original_name,assets_manifest)
      VALUES($1,$2,$3,$4,'markdown',$5,$6,$7,'test','text/markdown','task.md','[]'::jsonb)`,
      [projectId,documentId,contentId,content,hash(content),actorId,"2026-11-06T00:00:00.000Z"]);
    await client.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,
      content_document_id,content_revision_id) VALUES($1,$2,1,$3,$4,$8,$5,'todo',$6,$7)`,
      [projectId,taskId,revisionId,title,roleId,documentId,contentId,acceptance]);
    await client.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,
      state,content_document_id,content_revision_id,actor_id,reason,created_at)
      VALUES($1,$2,$3,1,$4,$10,$5,'todo',$6,$7,$8,'test',$9)`,
      [projectId,taskId,revisionId,title,roleId,documentId,contentId,actorId,"2026-11-06T00:00:00.000Z",acceptance]);
    await client.query(`INSERT INTO task_proposal(project_id,task_id,task_revision_id,consumer,use_required,
      acceptance_mode,evidence,stop_condition,created_at,acceptance_target,acceptance_precondition,acceptance_purpose)
      VALUES($1,$2,$3,'consumer',true,$4,'source','','2026-11-06T00:00:00.000Z',$5,$6,$7)`,
      [projectId,taskId,revisionId,convention?.target==="human" ? "human_required" : "independent_agent",
        convention?.target??null,convention?.precondition??null,convention?.purpose??null]);
    if(priority!==null) await client.query(`INSERT INTO task_work_plan(project_id,task_id,version,
      priority,actor_id,reason,updated_at) VALUES($1,$2,1,$3,$4,'test','2026-11-06T00:00:00.000Z')`,
      [projectId,taskId,priority,actorId]);
    await client.query("COMMIT");return taskId;
  } catch(e) {await client.query("ROLLBACK");throw e;} finally {client.release();}
}
async function queries<T>(run:(q:PgTaskTimingQueries)=>Promise<T>):Promise<T> {
  const client=await pool.connect();
  try {await client.query("BEGIN");const result=await run(new PgTaskTimingQueries(client,projectId));
    await client.query("COMMIT");return result;
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
}
const timing=(executeAtUtc:string,repeat:"none"|"daily"="daily")=>({executeAtUtc,timezone:"Asia/Taipei",repeat});
const tick=(rootTaskId:string,rule=true)=>({tick:(projectId:string,nowUtc:string,actorId:string,roleId:string)=>
  new PgTaskTimingStore(pool,{lateStartRuleFor:()=>rule}).tick(projectId,nowUtc,actorId,roleId,taskTimingScopeId(rootTaskId))});
before(async()=>{
  await migrate(url!,schema);
  const client=await pool.connect();
  try {await client.query("BEGIN");
    await client.query(`INSERT INTO project(project_id,title,created_at) VALUES($1,'Timing','2026-11-06T00:00:00.000Z')`,[projectId]);
    const roleRevision=randomUUID();
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,
      proposed_by,created_at_utc,review_at_utc) VALUES($1,$2,1,$3,'active',$4,
      '2026-11-06T00:00:00.000Z','2026-12-06T00:00:00.000Z')`,[projectId,roleId,roleRevision,actorId]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,
      actor_id,reason,created_at_utc,review_at_utc) VALUES($1,$2,$3,1,'active','{}'::jsonb,
      $4,'test','2026-11-06T00:00:00.000Z','2026-12-06T00:00:00.000Z')`,[projectId,roleId,roleRevision,actorId]);
    await client.query("COMMIT");
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});
after(async()=>{
  await pool.end();const client=new pg.Client({connectionString:url!});await client.connect();
  try{await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);}finally{await client.end();}
});

test("root due once, open A/B do not prevent independent B/C and tick is idempotent",async()=>{
  const a=await task("Architecture review","Review current architecture",3);
  await queries(q=>q.create(a,timing(first),actorId,"2026-11-06T00:00:00.000Z"));
  assert.deepEqual(await tick(randomUUID()).tick(projectId,first,actorId,roleId),[],"another scope cannot materialize this series");
  assert.deepEqual(await tick(a).tick(projectId,first,"other-actor",roleId),[]);
  const root=await tick(a).tick(projectId,first,actorId,roleId);
  assert.deepEqual(root.map(r=>[r.taskId,r.created]),[[a,false]]);
  assert.deepEqual(await tick(a).tick(projectId,first,actorId,roleId),[]);
  const b=(await tick(a).tick(projectId,second,actorId,roleId))[0]!;
  assert.equal(b.created,true);assert.notEqual(b.taskId,a);
  // A series-made Task gets an explicit "not part of any stage" ownership row (milestones-design.md §6), with its history.
  const bStage=(await pool.query(`SELECT stage_id,no_stage_reason,version FROM task_stage WHERE project_id=$1 AND task_id=$2`,[projectId,b.taskId])).rows;
  assert.deepEqual(bStage.map(r=>[r.stage_id,r.no_stage_reason,r.version]),[[null,"不属于阶段（日程例行）",1]]);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM task_stage_history WHERE project_id=$1 AND task_id=$2`,[projectId,b.taskId])).rows[0].n,1);
  const bSource=(await pool.query(`SELECT current_revision_id FROM task WHERE project_id=$1 AND task_id=$2`,
    [projectId,b.taskId])).rows[0].current_revision_id;
  await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:b.taskId,
    expectedTaskVersion:1,expectedTimingVersion:1,scope:"future",...timing(first),
    content:"Prompt from B",reason:"B revises future"},"replacement-reviewer","2026-11-08T01:00:00.000Z"));
  assert.deepEqual(await tick(a).tick(projectId,third,actorId,roleId),[]);
  const c=(await tick(a).tick(projectId,third,"replacement-reviewer",roleId))[0]!;
  assert.equal(c.created,true);assert.notEqual(c.taskId,b.taskId);
  assert.equal((await queries(q=>q.get(c.taskId)))?.previousTaskId,b.taskId);
  const check=await pool.query(`SELECT t.state,t.title,dr.body,p.consumer,p.acceptance_mode,w.priority,
    w.planned_start_at FROM task t JOIN document_revision dr ON dr.project_id=t.project_id
      AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id
    JOIN task_proposal p ON p.project_id=t.project_id AND p.task_id=t.task_id
      AND p.task_revision_id=t.current_revision_id
    JOIN task_work_plan w ON w.project_id=t.project_id AND w.task_id=t.task_id
    WHERE t.project_id=$1 AND t.task_id=$2`,[projectId,b.taskId]);
  assert.equal(check.rows[0].state,"todo");assert.equal(check.rows[0].body,withRule("Review current architecture",second));
  assert.equal(check.rows[0].priority,3);assert.equal(check.rows[0].consumer,"consumer");
  assert.equal(new Date(check.rows[0].planned_start_at).toISOString(),second);
  const cSource=await pool.query(`SELECT r.source_task_id,r.source_task_revision_id,r.template->>'content' AS content
    FROM task_timing_occurrence o JOIN task_timing_series_revision r ON r.project_id=o.project_id
      AND r.series_id=o.series_id AND r.revision_id=o.series_revision_id
    WHERE o.project_id=$1 AND o.task_id=$2`,[projectId,c.taskId]);
  assert.equal(cSource.rows[0].source_task_id,b.taskId);
  assert.equal(cSource.rows[0].source_task_revision_id,bSource);
  assert.equal(cSource.rows[0].content,"Prompt from B");
  const receipts=await pool.query(`SELECT j.command_type,e.kind FROM operation_journal j JOIN outbox_event e
    ON e.project_id=j.project_id AND e.operation_id=j.operation_id
    WHERE j.project_id=$1 AND j.command_type='task.timing.due'`,[projectId]);
  assert.equal(receipts.rows.length,3);assert.ok(receipts.rows.every(r=>r.kind==="task"));
  assert.deepEqual(await tick(a).tick(projectId,third,"replacement-reviewer",roleId),[]);
});

test("this-only time and prose edits keep future template and audit previous slot",async()=>{
  const a=await task("Original","Original prompt");
  await queries(q=>q.create(a,timing(first),actorId,"2026-11-06T00:00:00.000Z"));
  const moved="2026-11-07T01:00:00.000Z";
  const view=await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:a,
    expectedTaskVersion:1,expectedTimingVersion:1,scope:"this",...timing(moved),
    title:"This edition",content:"This prompt",acceptance:"This acceptance",reason:"Only today"},
    actorId,"2026-11-06T01:00:00.000Z"));
  assert.equal(view.version,2);assert.equal(view.executeAtUtc,moved);
  assert.equal(view.futureTemplate.content,"Original prompt");
  const audit=await pool.query(`SELECT previous_at_utc,next_at_utc FROM task_timing_occurrence_revision
    WHERE project_id=$1 AND task_id=$2`,[projectId,a]);
  assert.equal(audit.rows.length,1);assert.equal(new Date(audit.rows[0].previous_at_utc).toISOString(),first);
  await tick(a).tick(projectId,moved,actorId,roleId);
  const b=(await tick(a).tick(projectId,second,actorId,roleId))[0]!;
  const body=await pool.query(`SELECT dr.body FROM task t JOIN document_revision dr ON dr.project_id=t.project_id
    AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id
    WHERE t.project_id=$1 AND t.task_id=$2`,[projectId,b.taskId]);
  assert.equal(body.rows[0].body,withRule("Original prompt",second));
  const rootView=await queries(q=>q.get(a));
  assert.equal(rootView?.nextTaskId,b.taskId);
  assert.equal(rootView?.nextAtUtc,third);
});

test("future template revision, stop and latest outage are bounded",async()=>{
  const a=await task("Daily","Old prompt");
  await queries(q=>q.create(a,timing(first),actorId,"2026-11-06T00:00:00.000Z"));
  await tick(a).tick(projectId,first,actorId,roleId);
  const revised=await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:a,
    expectedTaskVersion:1,expectedTimingVersion:1,scope:"future",...timing(first),
    title:"Revised",content:"New prompt",reason:"Next occurrences"},actorId,"2026-11-07T01:00:00.000Z"));
  assert.equal(revised.futureTemplate.content,"New prompt");
  const late="2026-11-13T00:00:00.000Z";
  const b=(await tick(a).tick(projectId,late,actorId,roleId)).find(x=>x.seriesId===revised.seriesId)!;
  assert.equal(b.plannedAtUtc,late);
  const count=await pool.query(`SELECT count(*)::int n FROM task_timing_occurrence WHERE project_id=$1 AND series_id=$2`,[projectId,revised.seriesId]);
  assert.equal(count.rows[0].n,2);
  const body=await pool.query(`SELECT dr.body FROM task t JOIN document_revision dr ON dr.project_id=t.project_id
    AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id WHERE t.project_id=$1 AND t.task_id=$2`,
    [projectId,b.taskId]);assert.equal(body.rows[0].body,withRule("New prompt",late));
  const stopped=await queries(q=>q.stop({type:"task.timing.stop",projectId,operationId:randomUUID(),
    taskId:a,expectedTimingVersion:2,reason:"End series"},actorId,late));
  assert.equal(stopped.seriesState,"stopped");
  assert.equal(stopped.nextTaskId,b.taskId);
  assert.equal(stopped.nextAtUtc,null);
  assert.equal((await queries(q=>q.get(b.taskId)))?.nextAtUtc,null);
  assert.equal((await tick(a).tick(projectId,"2026-11-14T00:00:00.000Z",actorId,roleId))
    .filter(item=>item.seriesId===revised.seriesId).length,0);
});

test("once uses the root Task even when late, without making a copy",async()=>{
  const owner="once-reviewer",a=await task("One review","One prompt");
  await queries(q=>q.create(a,timing(first,"none"),owner,"2026-11-06T00:00:00.000Z"));
  const due=await tick(a).tick(projectId,third,owner,roleId);
  assert.deepEqual(due.map(item=>[item.taskId,item.created]),[[a,false]]);
  assert.deepEqual(await tick(a).tick(projectId,"2026-11-14T00:00:00.000Z",owner,roleId),[]);
  const view=await queries(q=>q.get(a));
  assert.equal(view?.nextAtUtc,null);
  assert.equal(view?.occurrences.length,1);
});

test("Role timing tick handles newly created series without inheriting another actor's authority",async()=>{
  const own=await task("Ordinary daily","Own prompt");
  const other=await task("Another actor daily","Other prompt");
  await queries(q=>q.create(own,timing(first),actorId,"2026-11-06T00:00:00.000Z"));
  await queries(q=>q.create(other,timing(first),"other-writer","2026-11-06T00:00:00.000Z"));
  const store=new PgTaskTimingStore(pool);
  assert.deepEqual(await store.tick(projectId,first,"other-writer",randomUUID(),"task-timing:*"),[]);
  const due=await store.tick(projectId,first,actorId,roleId,"task-timing:*");
  assert.deepEqual(due.map(item=>item.taskId),[own]);
  assert.equal((await queries(q=>q.get(other)))?.occurrences.length,1);
  assert.deepEqual(await store.tick(projectId,first,actorId,roleId,"task-timing:*"),[]);
});

test("this and future changes current prose and later copy, retaining the old Task revision",async()=>{
  const owner="both-reviewer",a=await task("Before","Before prompt");
  await queries(q=>q.create(a,timing(first),owner,"2026-11-06T00:00:00.000Z"));
  const original=(await pool.query(`SELECT current_revision_id FROM task WHERE project_id=$1 AND task_id=$2`,
    [projectId,a])).rows[0].current_revision_id;
  const view=await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:a,
    expectedTaskVersion:1,expectedTimingVersion:1,scope:"this_and_future",...timing(first),
    title:"After",content:"After prompt",acceptance:"After acceptance",reason:"Improve repeated work"},
    owner,"2026-11-06T01:00:00.000Z"));
  assert.equal(view.version,2);assert.equal(view.futureTemplate.content,"After prompt");
  const old=await pool.query(`SELECT title FROM task_revision WHERE project_id=$1 AND task_id=$2
    AND revision_id=$3`,[projectId,a,original]);assert.equal(old.rows[0].title,"Before");
  await tick(a).tick(projectId,first,owner,roleId);
  const b=(await tick(a).tick(projectId,second,owner,roleId))[0]!;
  const copy=await pool.query(`SELECT t.title,t.acceptance,dr.body FROM task t JOIN document_revision dr
    ON dr.project_id=t.project_id AND dr.document_id=t.content_document_id
      AND dr.revision_id=t.content_revision_id WHERE t.project_id=$1 AND t.task_id=$2`,
    [projectId,b.taskId]);
  assert.deepEqual([copy.rows[0].title,copy.rows[0].acceptance,copy.rows[0].body],
    ["After",acceptWithRule("After acceptance",second),withRule("After prompt",second)]);
});

const copyText=async(taskId:string)=>(await pool.query(`SELECT t.acceptance,dr.body FROM task t JOIN document_revision dr
  ON dr.project_id=t.project_id AND dr.document_id=t.content_document_id AND dr.revision_id=t.content_revision_id
  WHERE t.project_id=$1 AND t.task_id=$2`,[projectId,taskId])).rows[0] as {acceptance:string;body:string};

test("the late-start rule is off unless the project turns it on: the copy is the template, word for word",async()=>{
  const owner="rule-off-reviewer",a=await task("Plain","Plain prompt");
  await queries(q=>q.create(a,timing(first),owner,"2026-11-06T00:00:00.000Z"));
  await tick(a,false).tick(projectId,first,owner,roleId);
  const b=(await tick(a,false).tick(projectId,second,owner,roleId))[0]!;
  const text=await copyText(b.taskId);
  assert.equal(text.body,"Plain prompt");assert.equal(text.acceptance,"accept");
});

test("a copy edited with this-and-future goes back to a template without the system rule, so the rule never stacks and carries no old time",async()=>{
  const owner="rule-stack-reviewer",a=await task("Stack","Stack prompt");
  await queries(q=>q.create(a,timing(first),owner,"2026-11-06T00:00:00.000Z"));
  await tick(a).tick(projectId,first,owner,roleId);
  const b=(await tick(a).tick(projectId,second,owner,roleId))[0]!;
  assert.equal((await copyText(b.taskId)).body,withRule("Stack prompt",second));
  const before=(await queries(q=>q.get(a)))!;
  const view=await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:b.taskId,
    expectedTaskVersion:1,expectedTimingVersion:before.version,scope:"this_and_future",...timing(second),
    reason:"Same words, edit scope only"},owner,"2026-11-08T01:00:00.000Z"));
  assert.equal(view.futureTemplate.content,"Stack prompt","the template is the author's words");
  assert.equal(view.futureTemplate.acceptance,"accept");
  const c=(await tick(a).tick(projectId,third,owner,roleId))[0]!;
  const text=await copyText(c.taskId);
  assert.equal(text.body,withRule("Stack prompt",third));
  assert.equal(text.body.split("迟启规则（系统附加）").length,2,"exactly one rule");
  assert.equal(text.body.includes("2026/11/08"),false,"no earlier planned time");
  assert.deepEqual(withoutLateStartRule({content:text.body,acceptance:text.acceptance}),{content:"Stack prompt",acceptance:"accept"});
});

test("the acceptance line is added to a paragraph or a numbered list, never to a bare bullet list whose conditions it would merge",async()=>{
  const owner="rule-layout-reviewer";
  for(const [acceptance,added] of [["Report is written",true],["1. one\n2. two",true],["- one\n- two",false]] as const){
    const a=await task("Layout "+acceptance.length,"Layout prompt",null,undefined,acceptance);
    await queries(q=>q.create(a,timing(first),owner,"2026-11-06T00:00:00.000Z"));
    await tick(a).tick(projectId,first,owner,roleId);
    const b=(await tick(a).tick(projectId,second,owner,roleId))[0]!;
    const text=await copyText(b.taskId);
    assert.equal(text.acceptance.includes("迟启规则"),added,acceptance);
    assert.equal(text.body.includes("迟启规则（系统附加）"),true,"the body always carries the rule");
    if(!added)assert.equal(text.acceptance,acceptance,"the bullet conditions are exactly the author's");
  }
});

test("an ineligible linked document blocks only its own series",async()=>{
  const owner="isolation-reviewer",good=await task("Eligible","Do it"),bad=await task("Needs review","Do other");
  const documentId=randomUUID(),revisionId=randomUUID(),decisionId=randomUUID();
  const client=await pool.connect();
  try{await client.query("BEGIN");
    await client.query(`INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,
      adopted_revision_id,kind,status) VALUES($1,$2,'Reference',1,$3,$3,'spec','published')`,
      [projectId,documentId,revisionId]);
    await client.query(`INSERT INTO document_revision(project_id,document_id,revision_id,body,format,
      content_hash,author,created_at,reason,media_type,original_name,assets_manifest)
      VALUES($1,$2,$3,'Reference body','markdown',$4,$5,'2026-11-06T00:00:00.000Z',
      'fixed','text/markdown','reference.md','[]'::jsonb)`,
      [projectId,documentId,revisionId,hash("Reference body"),owner]);
    await client.query(`INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,
      actor_id,reason,created_at) VALUES($1,$2,$3,$4,$5,'adopt',
      '2026-11-06T00:00:00.000Z')`,[projectId,decisionId,documentId,revisionId,owner]);
    await client.query(`INSERT INTO task_document_link(project_id,link_id,task_id,document_id,
      actor_id,created_at) VALUES($1,$2,$3,$4,$5,'2026-11-06T00:00:00.000Z')`,
      [projectId,randomUUID(),bad,documentId,owner]);
    await client.query("COMMIT");
  }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
  await queries(q=>q.create(good,timing(first),owner,"2026-11-06T00:00:00.000Z"));
  await queries(q=>q.create(bad,timing(first),owner,"2026-11-06T00:00:00.000Z"));
  await tick(good).tick(projectId,first,owner,roleId);
  await tick(bad).tick(projectId,first,owner,roleId);
  await pool.query(`UPDATE process_document SET version=2,adopted_revision_id=NULL,status='draft'
    WHERE project_id=$1 AND document_id=$2`,[projectId,documentId]);
  let partial:TaskTimingTickPartialError|null=null;
  await tick(good).tick(projectId,second,owner,roleId);
  try{await tick(bad).tick(projectId,second,owner,roleId);}catch(error){
    if(error instanceof TaskTimingTickPartialError) partial=error; else throw error;
  }
  assert.ok(partial);assert.equal(partial.failures.length,1);
  assert.match(partial.failures[0]!.reason,/not adopted/);
  assert.equal(partial.completed.length,0);
  assert.equal((await queries(q=>q.get(good)))?.occurrences.length,2);
  assert.equal((await queries(q=>q.get(bad)))?.occurrences.length,1);
});

test("the project list shows one-time, daily and stopped series with their latest Task, and never an untimed Task",async()=>{
  const owner="list-reviewer";
  const plain=await task("LIST plain task","No timing");
  const once=await task("LIST one-time","Once prompt");
  const daily=await task("LIST daily","Daily prompt");
  const ended=await task("LIST ended","Ended prompt");
  const t0="2026-11-06T00:00:00.000Z";
  await queries(q=>q.create(once,timing(first,"none"),owner,t0));
  await queries(q=>q.create(daily,timing(first),owner,t0));
  await queries(q=>q.create(ended,timing(first),owner,t0));
  for(const root of [once,daily,ended]) await tick(root).tick(projectId,first,owner,roleId);
  const copy=(await tick(daily).tick(projectId,second,owner,roleId)).find(item=>item.created)!;
  await tick(ended).tick(projectId,second,owner,roleId);
  await queries(q=>q.stop({type:"task.timing.stop",projectId,operationId:randomUUID(),taskId:ended,expectedTimingVersion:1,reason:"Done"},owner,"2026-11-08T02:00:00.000Z"));
  // Read through pages of one: the cursor must visit every series exactly once.
  const seen:Awaited<ReturnType<PgTaskTimingQueries["list"]>>["items"]=[];
  let cursor:string|undefined;
  for(let guard=0;guard<50;guard++){
    const page=await queries(q=>q.list(1,cursor));
    seen.push(...page.items);
    if(!page.nextCursor)break;
    cursor=page.nextCursor;
  }
  assert.equal(new Set(seen.map(item=>item.seriesId)).size,seen.length,"no series is listed twice");
  const mine=seen.filter(item=>item.title.startsWith("LIST "));
  assert.deepEqual(mine.map(item=>item.title).sort(),["LIST daily","LIST ended","LIST one-time"]);
  assert.ok(!seen.some(item=>item.rootTaskId===plain||item.latestTask.taskId===plain),"an untimed Task is not listed");
  const byTitle=Object.fromEntries(mine.map(item=>[item.title,item]));
  assert.deepEqual([byTitle["LIST one-time"]!.repeat,byTitle["LIST one-time"]!.seriesState,byTitle["LIST one-time"]!.nextAtUtc,byTitle["LIST one-time"]!.latestTask.taskId],["none","active",null,once]);
  const d=byTitle["LIST daily"]!;
  assert.deepEqual([d.repeat,d.seriesState,d.timezone,d.executeAtUtc,d.occurrenceCount,d.latestTask.taskId,d.latestTask.state,d.latestTask.plannedAtUtc],
    ["daily","active","Asia/Taipei",first,2,copy.taskId,"todo",second]);
  assert.equal(d.nextAtUtc,third);
  const e=byTitle["LIST ended"]!;
  assert.deepEqual([e.seriesState,e.nextAtUtc,e.occurrenceCount],["stopped",null,2]);
  await assert.rejects(queries(q=>q.list(10,"not-a-cursor")),/invalid task timing cursor/);
});

test("a timing the store cannot accept is INVALID_TASK_TIMING with the accepted form, never a conflict",async()=>{
  const a=await task("Bad timing","Needs a canonical time",3);
  const bad=[{...timing(first),executeAtUtc:"2026-11-12T04:00:00Z"},{...timing(first),timezone:"Mars/Base"},
    {...timing(first),repeat:"daily" as const,executeAtUtc:"2026-11-12T04:00:30.000Z"}];
  for(const value of bad){
    const rejected=async(run:Promise<unknown>)=>assert.rejects(run,(error:{code:string;message:string})=>
      error.code==="INVALID_TASK_TIMING"&&/2026-11-12T04:00:00\.000Z/.test(error.message));
    await rejected(queries(q=>q.create(a,value,actorId,"2026-11-06T00:00:00.000Z")));
    await rejected(queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:a,expectedTaskVersion:1,
      expectedTimingVersion:0,scope:"this",...value,reason:"bad"},actorId,"2026-11-06T00:00:00.000Z")));
  }
});

test("a copy of a Task keeps its declared acceptance target and precondition, on a daily instance and on an edited revision",async()=>{
  const a=await task("Direct acceptance","Check the release",null,{target:"named_agent",precondition:"release"});
  await queries(q=>q.create(a,timing(first),actorId,"2026-11-06T00:00:00.000Z"));
  await tick(a).tick(projectId,first,actorId,roleId);
  const b=(await tick(a).tick(projectId,second,actorId,roleId))[0]!;
  assert.equal(b.created,true);
  const convention=async(taskId:string)=>(await pool.query(`SELECT p.acceptance_target,p.acceptance_precondition FROM task t
    JOIN task_proposal p ON p.project_id=t.project_id AND p.task_id=t.task_id AND p.task_revision_id=t.current_revision_id
    WHERE t.project_id=$1 AND t.task_id=$2`,[projectId,taskId])).rows[0];
  assert.deepEqual(await convention(b.taskId),{acceptance_target:"named_agent",acceptance_precondition:"release"},"the daily instance");
  // Editing the instance's prose makes a new Task revision; its proposal must not lose the convention.
  await queries(q=>q.set({type:"task.timing.set",projectId,operationId:randomUUID(),taskId:b.taskId,
    expectedTaskVersion:1,expectedTimingVersion:1,scope:"this",...timing(second),
    content:"Edited prompt",reason:"edit this instance"},actorId,"2026-11-08T02:00:00.000Z"));
  assert.deepEqual(await convention(b.taskId),{acceptance_target:"named_agent",acceptance_precondition:"release"},"the edited revision");
});

test("an occurrence and its text revision keep the separately declared human purpose", async () => {
  const root = await task("Opinion request", "The purpose is a proposal fact", null,
    { target: "human", precondition: "none", purpose: "opinion" });
  await queries(q => q.create(root, timing(first), actorId, "2026-11-06T00:00:00.000Z"));
  await tick(root).tick(projectId, first, actorId, roleId);
  const occurrence = (await tick(root).tick(projectId, second, actorId, roleId))[0]!;
  assert.equal(occurrence.created, true);
  await queries(q => q.set({ type: "task.timing.set", projectId, operationId: randomUUID(), taskId: occurrence.taskId,
    expectedTaskVersion: 1, expectedTimingVersion: 1, scope: "this", ...timing(second),
    content: "A new description of the same request", reason: "Update wording" }, actorId, "2026-11-08T02:00:00.000Z"));
  const saved = await pool.query(`SELECT acceptance_purpose FROM task_proposal WHERE project_id=$1 AND task_id=$2`,
    [projectId, occurrence.taskId]);
  assert.deepEqual(saved.rows.map(row => row.acceptance_purpose), ["opinion", "opinion"]);
});
