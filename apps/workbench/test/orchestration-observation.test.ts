import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ApiError } from "../src/shared/api.ts";
import { mergePage, orchestrationClient } from "../src/shared/orchestrationClient.ts";
import {
  decisionHeading, deliveryMeaning, dispatchStateLabel, emptyLoopsText, inboxStateLabel, loopName, scopeText, scopeTitleOf, sealReasonLabel, sourceTriggerLabel, storyTitle,
  submissionStateLabel, taskTitleText,
} from "../src/features/orchestration/presentation.ts";
import { currentChainSummary, hasTerminalIntentGap, hasUnreadChainPages, inTaskContext, nextAction, orderDispatches, readableOutcome, storyNextAction } from "../src/features/orchestration/summary.ts";
import { navigateTaskTab, scrollToTaskSection, taskRunFromHash, taskSectionFromHash, taskSectionHref } from "../src/shared/taskNavigation.ts";
import type { OrchestrationDispatch, OrchestrationEvent, OrchestrationInbox, OrchestrationLoop, OrchestrationSourceFact, OrchestrationSubmission, OrchestrationWorkerDecision } from "@evoloop/contracts/orchestration";
import type { TaskDetail } from "@evoloop/contracts";
import type { WorkTaskStatus } from "../src/shared/workStatusPresentation.ts";

const projectId = "11111111-1111-4111-8111-111111111111", loopId = "22222222-2222-4222-8222-222222222222";
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

test("observer uses scoped pagination and preserves the server's more-pages signal", async () => {
  const paths: string[] = [];
  const fetch = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost"); paths.push(url.pathname + url.search);
    return response({ items: [{ id: loopId }], nextCursor: "opaque/+next" });
  });
  try {
    const client = orchestrationClient("private", projectId);
    const first = await client.loops();
    const second = await client.part(loopId, "dispatches", first.nextCursor!);
    assert.equal(first.nextCursor, "opaque/+next"); assert.equal(second.nextCursor, "opaque/+next");
    assert.deepEqual(paths, [`/api/projects/${projectId}/orchestration/loops?limit=50`,
      `/api/projects/${projectId}/orchestration/loops/${loopId}/dispatches?limit=50&cursor=opaque%2F%2Bnext`]);
    const merged = mergePage({ items: [{ id: "one", version: 1 }], nextCursor: "next" },
      { items: [{ id: "one", version: 2 }, { id: "two", version: 1 }], nextCursor: null });
    assert.deepEqual(merged.items.map(item => [item.id, item.version]), [["one", 2], ["two", 1]]);
    assert.equal(merged.nextCursor, null);
  } finally { fetch.mock.restore(); }
});

test("disabled status is explicit and a malformed page never looks complete", async () => {
  let missing = true;
  const fetch = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) =>
    String(input).endsWith("/status") ? response({ code: "NOT_FOUND" }, 404) :
      missing ? response({ code: "NOT_FOUND" }, 404) : response({ items: [] }));
  try {
    const client = orchestrationClient("private", projectId);
    assert.deepEqual(await client.status(), { state: "disabled" });
    assert.deepEqual(await client.overview(), { status: { state: "disabled" }, loops: { items: [], nextCursor: null } });
    missing = false;
    await assert.rejects(client.loops(), error => error instanceof ApiError && /分页状态/.test(error.message));
  } finally { fetch.mock.restore(); }
});

test("explicit disabled status and an empty overview do not depend on 404 fallbacks", async () => {
  const paths: string[] = [];
  const fetch = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost"); paths.push(url.pathname + url.search);
    return url.pathname.endsWith("/status")
      ? response({ state: "disabled", running: false, busy: false, faults: [], lastError: null })
      : response({ items: [], nextCursor: null });
  });
  try {
    const client = orchestrationClient("private", projectId);
    assert.deepEqual(await client.overview(), {
      status: { state: "disabled", running: false, busy: false, faults: [], lastError: null },
      loops: { items: [], nextCursor: null },
    });
    assert.deepEqual(paths, [`/api/projects/${projectId}/orchestration/status`,
      `/api/projects/${projectId}/orchestration/loops?limit=50`]);
  } finally { fetch.mock.restore(); }
});

test("presentation keeps Run, submission, sealed Delivery and use separate", () => {
  assert.equal(inboxStateLabel.pending, "待处理");
  assert.equal(inboxStateLabel.acknowledged, "已接收待决定");
  assert.equal(dispatchStateLabel.unknown, "派发结果未知");
  assert.equal(submissionStateLabel.sealed, "已封存交付");
  const submission = { state: "submitted", deliveryId: null } as OrchestrationSubmission;
  assert.match(deliveryMeaning(submission), /尚不能视为正式交付/);
  assert.match(deliveryMeaning({ ...submission, state: "unknown" }), /不可推定交付失败/);
  assert.match(deliveryMeaning({ ...submission, state: "sealed", deliveryId: loopId }), /仍须另行观察使用与任务验收/);
  assert.match(sealReasonLabel("AUTHORITATIVE_DELIVERY"), /原交付操作读回/);
});

test("human summary distinguishes signed intent, actual delivery and human use", () => {
  const dispatch={id:"a",taskId:"task",sourceEventId:"source",parentDispatchId:null,state:"accepted",runtimeRunId:"run",outcome:null} as OrchestrationDispatch;
  const submitted={dispatchId:"a",state:"submitted",deliveryId:null} as OrchestrationSubmission;
  assert.match(readableOutcome(dispatch,submitted,undefined),/等待正式封存/);
  assert.match(nextAction(undefined,dispatch,submitted),/等待交付封存/);
  const sealed={...submitted,state:"sealed",deliveryId:"delivery"} as OrchestrationSubmission;
  const detail={deliveries:[{id:"delivery",artifactRef:"固定报告"}],observations:[]} as TaskDetail;
  assert.match(readableOutcome(dispatch,sealed,detail),/尚无可确认的人类使用记录/);
  assert.match(readableOutcome(dispatch,sealed,{...detail,observations:[{deliveryId:"delivery",observerKind:"agent",result:"used"}]} as TaskDetail),/尚无可确认的人类使用记录/);
  assert.match(readableOutcome(dispatch,sealed,{...detail,observations:[{deliveryId:"delivery",observerKind:"human",result:"used"}]} as TaskDetail),/有人记录实际使用/);
  assert.match(readableOutcome({...dispatch,state:"unknown"},sealed,detail),/不能认定没有执行/);
  assert.match(nextAction({state:"pending"} as OrchestrationInbox,undefined,undefined),/核对入站来源/);
});

test("task story follows server-verified dispatch IDs and an explicit upstream parent, never a shared source alone", () => {
  const direct={id:"a",taskId:"task",sourceEventId:"source",parentDispatchId:null} as OrchestrationDispatch;
  const sameSource={id:"b",taskId:"other",sourceEventId:"source",parentDispatchId:null} as OrchestrationDispatch;
  const child={id:"c",taskId:"third",sourceEventId:"later",parentDispatchId:"a"} as OrchestrationDispatch;
  const unrelated={id:"d",taskId:"unrelated",sourceEventId:"unrelated",parentDispatchId:null} as OrchestrationDispatch;
  const context={loopId,sourceEventIds:["source"],dispatchIds:["a"],parentDispatchIds:[]};
  assert.equal(inTaskContext(direct,context),true);
  assert.equal(inTaskContext(sameSource,context),false);
  assert.equal(inTaskContext(child,{...context,dispatchIds:["a","c"]}),true);
  assert.equal(inTaskContext(unrelated,context),false);
  const feedback={...unrelated,id:"next-cognition",sourceEventId:"outcome-event",parentDispatchId:null};
  assert.equal(inTaskContext(feedback,{...context,sourceEventIds:["source","outcome-event"]}),false);
  assert.equal(inTaskContext(feedback,{...context,dispatchIds:["a","next-cognition"]}),true);
  assert.equal(inTaskContext(sameSource,{...context,parentDispatchIds:["b"]}),true);
});

test("three Task links select fixed history, runtime and delivery without crossing Task scope", () => {
  const taskId="33333333-3333-4333-8333-333333333333", revisionId="44444444-4444-4444-8444-444444444444";
  const fixed=taskSectionHref(projectId,taskId,{revisionId});
  const runtime=taskSectionHref(projectId,taskId,{tab:"runtime"});
  const delivery=taskSectionHref(projectId,taskId,{tab:"delivery"});
  assert.equal(taskSectionFromHash(fixed,projectId,taskId),"history");
  assert.equal(taskSectionFromHash(runtime,projectId,taskId),"runtime");
  assert.equal(taskSectionFromHash(delivery,projectId,taskId),"delivery");
  assert.equal(new Set([fixed,runtime,delivery]).size,3);
  assert.equal(taskSectionFromHash(runtime,projectId,"55555555-5555-4555-8555-555555555555"),null);
  assert.equal(taskSectionFromHash(runtime,loopId,taskId),null);
  assert.equal(taskSectionFromHash(`${runtime}&tab=history`,projectId,taskId),"overview");
  const runId="66666666-6666-4666-8666-666666666666";
  assert.equal(taskRunFromHash(`${runtime}&run=${runId}`,projectId,taskId),runId);
  assert.equal(taskRunFromHash(`${runtime}&run=${runId}`,projectId,"55555555-5555-4555-8555-555555555555"),null);
  assert.equal(taskRunFromHash(delivery,projectId,taskId),null);
});

test("deep-linked delivery clears the header with its tab row, and hidden cached routes cannot scroll", () => {
  const taskId="33333333-3333-4333-8333-333333333333";
  const calls:string[]=[];
  let hidden=false;
  const deliveryPanel={hidden:false,closest:()=>({hidden})} as unknown as HTMLElement;
  const tabs={scrollLeft:0,scrollIntoView:(options:{block:string})=>calls.push(options.block),getBoundingClientRect:()=>({left:0,right:390})} as unknown as HTMLElement;
  const selected={getBoundingClientRect:()=>({left:440,right:550})} as unknown as HTMLElement;
  const elements:Record<string,HTMLElement>={
    [`task-panel-${projectId}-${taskId}-current-delivery`]:deliveryPanel,
    [`task-tabs-${projectId}-${taskId}-current`]:tabs,
    [`task-tab-${projectId}-${taskId}-current-delivery`]:selected,
  };
  const getElement=(id:string)=>elements[id] ?? null;
  assert.equal(scrollToTaskSection(projectId,taskId,"delivery",undefined,getElement),true);
  assert.deepEqual(calls,["start"]);
  assert.equal(tabs.scrollLeft,160,"the selected mobile tab becomes fully visible without another page scroll");
  hidden=true;
  assert.equal(scrollToTaskSection(projectId,taskId,"delivery",undefined,getElement),false);
  assert.deepEqual(calls,["start"]);
  hidden=false;
  assert.equal(scrollToTaskSection(projectId,taskId,"runtime",undefined,getElement),false);
  assert.equal(scrollToTaskSection(projectId,taskId,"history",loopId,()=>null),false);
  assert.deepEqual(calls,["start"]);
});

test("internal Task tab updates the URL so a later same-Task delivery link changes route and Back restores runtime", () => {
  const taskId="33333333-3333-4333-8333-333333333333";
  const delivery=taskSectionHref(projectId,taskId,{tab:"delivery"});
  const runtime=taskSectionHref(projectId,taskId,{tab:"runtime"});
  const location={path:delivery};
  assert.equal(navigateTaskTab(projectId,taskId,"runtime",location),true);
  assert.equal(location.path,runtime);
  assert.equal(taskSectionFromHash(location.path,projectId,taskId),"runtime");
  assert.notEqual(location.path,delivery,"the story link is now a real hash navigation");
  location.path=delivery;
  assert.equal(taskSectionFromHash(location.path,projectId,taskId),"delivery");
  assert.equal(navigateTaskTab(projectId,taskId,"delivery",location),false);
  location.path=runtime;
  assert.equal(taskSectionFromHash(location.path,projectId,taskId),"runtime");
});

test("Task tab navigation retains a verified Session return and its filter through a refresh", () => {
  const taskId="33333333-3333-4333-8333-333333333333";
  const returnRoute=`/p/${projectId}/sessions?session=owned%3A44444444-4444-4444-8444-444444444444&tab=queue&filter=active`;
  const location={path:`${taskSectionHref(projectId,taskId)}?${new URLSearchParams({return:returnRoute,actor:"reader",returnTitle:"临时开发"})}`};
  assert.equal(navigateTaskTab(projectId,taskId,"runtime",location,"reader"),true);
  assert.equal(taskSectionFromHash(location.path,projectId,taskId),"runtime");
  const query=new URLSearchParams(location.path.split("?")[1]);
  assert.equal(query.get("return"),returnRoute);
  assert.equal(query.get("actor"),"reader");
  assert.equal(query.get("returnTitle"),"临时开发");
  assert.equal(taskSectionFromHash(location.path,projectId,taskId),"runtime","reloading the URL restores the tab");
  assert.equal(navigateTaskTab(projectId,taskId,"delivery",location,"reader"),true);
  assert.equal(new URLSearchParams(location.path.split("?")[1]).get("return"),returnRoute);
  const wrongActor={path:`${taskSectionHref(projectId,taskId)}?${new URLSearchParams({return:returnRoute,actor:"other",returnTitle:"冒名 Session"})}`};
  navigateTaskTab(projectId,taskId,"runtime",wrongActor,"reader");
  assert.equal(wrongActor.path,taskSectionHref(projectId,taskId,{tab:"runtime"}));
  const ordinary={path:taskSectionHref(projectId,taskId)};
  navigateTaskTab(projectId,taskId,"runtime",ordinary,"reader");
  assert.equal(ordinary.path,taskSectionHref(projectId,taskId,{tab:"runtime"}));
  const workList=`/p/${projectId}/work?filter=mine&sort=recent`;
  const fromWork={path:`${taskSectionHref(projectId,taskId)}?${new URLSearchParams({list:workList})}`};
  navigateTaskTab(projectId,taskId,"history",fromWork,"reader");
  assert.equal(new URLSearchParams(fromWork.path.split("?")[1]).get("list"),workList);
});

test("story trigger uses formal source kind and leaves complete reasons to expanded evidence", () => {
  const source=(kind:string)=>({kind} as OrchestrationSourceFact);
  assert.match(sourceTriggerLabel(source("worker.outcome")),/工作结果/);
  assert.match(sourceTriggerLabel(source("observation.record")),/实际使用反馈/);
  assert.match(sourceTriggerLabel(source("dispatch.gap")),/缺少署名结果/);
  assert.match(sourceTriggerLabel(undefined),/尚未读回/);
  assert.doesNotMatch(sourceTriggerLabel(source("worker.outcome")),/[0-9a-f]{8}-[0-9a-f]{4}/);
});

test("loaded chain uses formal parent, outcome and sealed observation edges before stable time ties", () => {
  const dispatch=(id:string,time:string,sourceEventId=id,parentDispatchId:string|null=null)=>
    ({id,taskId:id,sourceEventId,parentDispatchId,createdAtUtc:time} as OrchestrationDispatch);
  const first=dispatch("first","2026-10-23T09:00:00Z");
  const business=dispatch("business","2026-10-23T10:00:00Z","from-first");
  const feedback=dispatch("feedback","2026-10-23T08:00:00Z","use-report");
  const gap=dispatch("gap","2026-10-23T11:00:00Z","from-feedback");
  const unrelated=dispatch("unrelated","2026-10-23T09:30:00Z","shared-but-unverified");
  const sources=[{id:"from-first",kind:"worker.outcome",originDispatchId:"first"},
    {id:"use-report",kind:"observation.record",deliveryId:"fixed-delivery"},
    {id:"from-feedback",kind:"dispatch.gap",originDispatchId:"feedback"}] as OrchestrationSourceFact[];
  const submissions=[{dispatchId:"business",state:"sealed",deliveryId:"fixed-delivery"},
    {dispatchId:"unrelated",state:"submitted",deliveryId:"other-delivery"}] as OrchestrationSubmission[];
  const ordered=orderDispatches([gap,unrelated,feedback,business,first],sources,submissions);
  assert.deepEqual(ordered.ordered.map(item=>item.id),["first","unrelated","business","feedback","gap"]);
  assert.deepEqual([...ordered.hasLater].sort(),["business","feedback","first"]);
  assert.equal(hasUnreadChainPages([{nextCursor:null},{nextCursor:"next"}]),true);
  assert.equal(hasUnreadChainPages([{nextCursor:null},{nextCursor:null}]),false);
});

test("terminal intent gap requires its formal event; an old waiting instruction is never current", () => {
  const gap={kind:"dispatch.gap",entityId:"dispatch-1"} as OrchestrationEvent;
  assert.equal(hasTerminalIntentGap("dispatch-1",[gap],undefined,undefined),true);
  assert.equal(hasTerminalIntentGap("other",[gap],undefined,undefined),false);
  assert.equal(hasTerminalIntentGap("dispatch-1",[],undefined,undefined),false);
  assert.equal(hasTerminalIntentGap("dispatch-1",[gap],{id:"submission"} as OrchestrationSubmission,undefined),false);
  assert.equal(hasTerminalIntentGap("dispatch-1",[gap],undefined,{id:"decision"} as OrchestrationWorkerDecision),false);
  const waiting={outcome:"waiting",state:"completed"} as OrchestrationDispatch;
  assert.match(storyNextAction(undefined,waiting,undefined,false),/当时记录为等待/);
  assert.match(storyNextAction(undefined,waiting,undefined,true),/已有正式来源或父子派发接续/);
});

test("human cognition title requires this dispatch's exact projection and never promotes an event UUID", () => {
  const dispatch={id:"current",taskId:"task",purpose:"cognition"} as OrchestrationDispatch;
  const source={kind:"observation.record"} as OrchestrationSourceFact;
  const stale={dispatchId:"old",sourceTaskTitle:"Business report",sourceTaskId:"source"} as WorkTaskStatus;
  const sourceBusiness={cognition:false} as WorkTaskStatus;
  assert.doesNotMatch(storyTitle(dispatch,"Cognition: event 1234",source,stale,sourceBusiness,"固定报告目标"),/Business report|Cognition: event/);
  assert.match(storyTitle(dispatch,"Cognition: event 1234",source,{...stale,dispatchId:"current"},sourceBusiness,"固定报告目标"),/Business report/);
  assert.equal(storyTitle({...dispatch,purpose:"business"},"普通调研任务",source,undefined,undefined,"固定报告目标"),"普通调研任务");
  const longGoal="固定目标".repeat(30);
  const compact=storyTitle(dispatch,"Cognition: event 1234",source,undefined,undefined,longGoal);
  assert.ok(compact.length < longGoal.length);
  assert.ok(compact.endsWith("…"));
  assert.equal(decisionHeading(false),"派发决定");
  assert.equal(decisionHeading(true),"执行方署名判定");
});

test("current chain summary separates signed stop, Agent use and unclosed business Task", () => {
  const loop={state:"stopped"} as OrchestrationLoop;
  const dispatch={id:"decision-dispatch",taskId:"business-task",purpose:"business",state:"completed",outcome:"no_action"} as OrchestrationDispatch;
  const decision={id:"decision",dispatchId:dispatch.id,kind:"stop",createdAtUtc:"2026-10-23T12:00:00Z"} as OrchestrationWorkerDecision;
  const submission={dispatchId:dispatch.id,state:"sealed",deliveryId:"delivery"} as OrchestrationSubmission;
  const task={task:{id:dispatch.taskId,state:"in_progress"},closures:[],observations:[{deliveryId:"delivery",result:"used",observerKind:"agent"}]} as TaskDetail;
  const lines=currentChainSummary(loop,[dispatch],[submission],[decision],[task],dispatch.taskId,true).join(" ");
  assert.match(lines,/署名停止决定/);assert.match(lines,/智能体使用/);assert.match(lines,/尚未登记验收/);
  assert.doesNotMatch(lines,/人类使用记录/);
  assert.doesNotMatch(currentChainSummary(loop,[dispatch],[submission],[decision],[task],dispatch.taskId,false).join(" "),/已按署名停止决定/);
  assert.doesNotMatch(currentChainSummary(loop,[],[],[],[],dispatch.taskId).join(" "),/尚未登记验收|智能体使用/);
});

test("task context and decision reads use scoped routes instead of scanning the first loop page", async () => {
  const paths:string[]=[];
  const fetch=mock.method(globalThis,"fetch",async(input:RequestInfo|URL)=>{
    const url=new URL(String(input),"http://localhost");paths.push(url.pathname+url.search);
    return response(url.pathname.endsWith("/context") ? {items:[{loopId,sourceEventIds:[],dispatchIds:[],parentDispatchIds:[]}],nextCursor:null} : {id:loopId,reason:"signed decision"});
  });
  try {
    const client=orchestrationClient("private",projectId);
    assert.equal((await client.taskContext("task")).items[0]?.loopId,loopId);
    assert.equal((await client.decision("decision")).reason,"signed decision");
    assert.deepEqual(paths,[`/api/projects/${projectId}/orchestration/tasks/task/context?limit=50`,
      `/api/projects/${projectId}/orchestration/decisions/decision`]);
  } finally {fetch.mock.restore();}
});

test("loop labels read exact Goal and Stage rather than guessing from UUIDs", async () => {
  const paths:string[]=[];
  const fetch=mock.method(globalThis,"fetch",async(input:RequestInfo|URL)=>{
    const url=new URL(String(input),"http://localhost");paths.push(url.pathname);
    return response(url.pathname.includes("/goals/") ? {id:loopId,outcome:"Readable Goal"} : {id:loopId,deliverable:"Readable Stage"});
  });
  try {
    const client=orchestrationClient("private",projectId);
    assert.equal((await client.goal(loopId)).outcome,"Readable Goal");
    assert.equal((await client.stage(loopId)).deliverable,"Readable Stage");
    assert.deepEqual(paths,[`/api/projects/${projectId}/goals/${loopId}`,`/api/projects/${projectId}/stages/${loopId}`]);
  } finally {fetch.mock.restore();}
});

test("a loop's goal and stage say whether they are being read, could not be read, or are not there",()=>{
  const ok=<T>(value:T)=>({status:"fulfilled" as const,value});
  const fail=(status:number)=>({status:"rejected" as const,reason:{status}});
  const notFound=(cause:unknown)=>(cause as {status?:number}).status===404;
  assert.equal(scopeText(undefined),"目标与里程碑待读取");
  assert.deepEqual(scopeTitleOf(ok({outcome:"发布说明"}),ok({deliverable:"初稿"}),notFound),{state:"named",title:"发布说明 · 初稿"});
  assert.deepEqual(scopeTitleOf(ok({outcome:"发布说明"}),null,notFound),{state:"named",title:"发布说明"});
  assert.deepEqual(scopeTitleOf(ok({outcome:"发布说明"}),fail(503),notFound),{state:"named",title:"发布说明 · 里程碑暂不可读取"});
  assert.equal(scopeText(scopeTitleOf(fail(503),null,notFound)),"目标与里程碑暂不可读取");
  assert.equal(scopeText(scopeTitleOf(fail(404),fail(404),notFound)),"目标与里程碑未找到");
  assert.equal(scopeText(scopeTitleOf(fail(404),fail(503),notFound)),"目标与里程碑暂不可读取","one part that could not be read is not called missing");
  assert.equal(loopName(scopeTitleOf(fail(503),null,notFound)),"目标与里程碑暂不可读取");
});

test("a dispatched task is named, waits for unread pages, could not be read, or is not there",()=>{
  assert.equal(taskTitleText("整理接口",{more:false,failed:false}),"整理接口");
  assert.equal(taskTitleText(undefined,{more:true,failed:false}),"任务（名称待读取）");
  assert.equal(taskTitleText(undefined,{more:true,failed:true}),"任务（名称暂不可读）","the shared wording, as nameText says it");
  assert.equal(taskTitleText(undefined,{more:false,failed:false}),"任务（未找到）");
});

test("a task's loops read as not configured only when the status says so; with loops configured a 404 stays an answer", async () => {
  const answer=(status:()=>Response,context:()=>Response)=>mock.method(globalThis,"fetch",async(input:RequestInfo|URL)=>{
    const url=new URL(String(input),"http://localhost");
    return url.pathname.endsWith("/status") ? status() : context();
  });
  // Not configured: the coordinator registers none of the routes, so the status and the task context both answer 404.
  let fetch=answer(()=>response({error:"not found"},404),()=>response({error:"not found"},404));
  try {
    const read=await orchestrationClient("private",projectId).taskOverview("task");
    assert.equal(read.status.state,"disabled");
    assert.deepEqual(read.contexts,{items:[],nextCursor:null});
    assert.equal(emptyLoopsText(true,read.status),"自动循环未配置或尚未启用，没有可观察的循环。");
  } finally {fetch.mock.restore();}
  // Configured: a 404 is the coordinator's own answer (the task is not found), reported as it is.
  fetch=answer(()=>response({running:true}),()=>response({error:"not found"},404));
  try {
    await assert.rejects(orchestrationClient("private",projectId).taskOverview("task"),(error:unknown)=>error instanceof ApiError&&error.status===404);
  } finally {fetch.mock.restore();}
  fetch=answer(()=>response({running:true}),()=>response({error:"boom"},500));
  try {
    await assert.rejects(orchestrationClient("private",projectId).taskOverview("task"),"any other failure stays a failure");
  } finally {fetch.mock.restore();}
  assert.equal(emptyLoopsText(true,{state:"disabled"}),"自动循环未配置或尚未启用，没有可观察的循环。");
  assert.equal(emptyLoopsText(true,{running:true}),"没有读到这项任务关联的自动循环。");
  assert.equal(emptyLoopsText(false,{state:"disabled"}),"自动循环未配置或尚未启用，没有可观察的循环。");
  assert.equal(emptyLoopsText(false,{running:true}),"还没有登记自动循环。");
});
