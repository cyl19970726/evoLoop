// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelinePage } from "./session-timeline-fixtures";

const playwrightModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "00000000-0000-4000-8000-000000000001";
const taskId = "00000000-0000-4000-8000-000000000002";
const otherTaskId = "00000000-0000-4000-8000-000000000008";
const oldId = "11111111-0000-4000-8000-000000000003";
const newId = "22222222-0000-4000-8000-000000000004";
const runId = "33333333-0000-4000-8000-000000000005";
const otherRunId = "44444444-0000-4000-8000-000000000009";
const goalId = "00000000-0000-4000-8000-000000000006";
const stageId = "00000000-0000-4000-8000-000000000007";
const createdAt = "2026-10-25T00:00:00.000Z";
const page = (items: unknown[]) => ({ items, nextCursor: null });
const cachedSessionKey = `owned:${taskId}`;
const sessionMetadata = { generatedAt: createdAt, sourceObservedAt: createdAt, partial: false, limitations: [] };
const cachedSession = { key: cachedSessionKey, target: { kind: "owned", sessionId: taskId }, aliases: [], title: "布局回归 Session",
  profile: null, kind: "owned", roles: [], membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false,
  currentTask: null, latestBusinessRun: null, lastProgressAt: null,
  capabilities: { observe: { available: false, reason: "fixture" }, send: { available: true, reason: null, mode: "owned-conversation" },
    open: { available: false, reason: "fixture", ref: null }, interrupt: { available: false, reason: "fixture" }, close: { available: false, reason: "fixture" } },
  source: { kind: "session", id: taskId, revision: null, evidence: "project-record", href: "" }, metadata: sessionMetadata };
const cachedSessionResources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const cachedSessionSnapshot = { session: cachedSession, observationCursor: "0", currentWork: null, assignments: [], roleTasks: [],
  queue: [], results: [], questions: [], activity: [], resources: cachedSessionResources, metadata: sessionMetadata };
const long = "夹具范围说明".repeat(24);
// An automatic run's worker credential (apps/coordinator/src/workers/credentials.ts): `worker-<UUID>`.
const workerActor = "worker-66666666-1111-4222-8333-444444444444";
const uuidText = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const task = { projectId, id:taskId, version:8, currentRevisionId:taskId, title:"同一任务续跑", content:"任务正文", contentDocumentId:taskId,
  contentRevisionId:taskId, kind:"validation", acceptance:"有证据", owner:"owner", state:"in_progress" };
const context = (loopId: string, dispatchId: string) => ({ loopId, dispatchIds:[dispatchId],parentDispatchIds:[],sourceEventIds:[] });
const loop = (id: string, state: string) => ({projectId,id,version:1,goalId,stageId,bootstrapEventId:taskId,cognitiveRoleId:"owner",
  allowedBusinessRoleIds:["owner"],sourceAfter:{createdAtUtc:createdAt,eventId:null},maxRuns:6,maxConcurrent:1,dispatchCount:state === "stopped" ? 4 : 1,
  state,enrolledBy:"owner",createdAtUtc:createdAt,updatedAtUtc:createdAt});

test("built Task page selects the current Loop, preserves manual history and fits 390px", {skip:!playwrightModule && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE"}, async t => {
  const { chromium } = (await import(pathToFileURL(playwrightModule!).href)).default;
  let failWorkStatus = false, failRunList = false, failSessionList = false, exactRunReads = 0, runState = "running", workRunState = "running";
  const server = createServer(async (req,res) => {
    const url = new URL(req.url,"http://127.0.0.1");
    if (url.pathname === "/__fixture/fail-status" && req.method === "POST") { failWorkStatus = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/run-completed" && req.method === "POST") { runState = "completed"; res.end("ok"); return; }
    if (url.pathname === "/__fixture/status-completed" && req.method === "POST") { workRunState = "completed"; res.end("ok"); return; }
    if (url.pathname === "/__fixture/status-ready" && req.method === "POST") { failWorkStatus = false; res.end("ok"); return; }
    if (url.pathname === "/__fixture/fail-run-list") { failRunList = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/restore-run-list") { failRunList = false; res.end("ok"); return; }
    if (url.pathname === "/__fixture/fail-session-list") { failSessionList = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/exact-run-reads") { res.end(String(exactRunReads)); return; }
    if (url.pathname.startsWith("/api/")) {
      const p = `/api/projects/${projectId}`;
      let value: unknown = page([]), status = 200;
      if (url.pathname === "/api/session") value = {principal:{actorId:"owner",projectIds:[projectId],permissions:[]},capabilities:{}};
      else if (url.pathname === p) value = {id:projectId,title:"夹具项目",createdAt};
      else if (url.pathname === `${p}/tasks/${taskId}` || url.pathname === `${p}/tasks/${otherTaskId}`) {
        const currentTask = url.pathname.endsWith(otherTaskId) ? {...task,id:otherTaskId,currentRevisionId:otherTaskId,title:"另一项任务"} : task;
        value = {task:currentTask,revision:{...currentTask,taskId:currentTask.id,id:currentTask.id,actorId:"owner",reason:"夹具",createdAt},basis:null,
        links:[],impacts:[],decisions:[],proposal:{stageId},judgements:[],deliveries:currentTask.id === taskId ? [{
          projectId,id:"55555555-0000-4000-8000-000000000010",taskId,taskRevisionId:taskId,runId,
          technicalResult:"passed",technicalEvidence:"已核对",actorId:workerActor,createdAt,
          artifactRef:"https://example.test/report",artifactRevision:"v1",contentHash:"a".repeat(64),
        }] : [],observations:[],closures:[]};
      }
      else if (url.pathname === `${p}/runtime`) value = {available:true,error:null,allowedCwds:[],grants:[]};
      else if (url.pathname === `${p}/session-work`) value = {items:[cachedSession],nextCursor:null,observationCursor:"0",metadata:sessionMetadata,
        totals:{current:1,historical:0,unclassified:0},attention:{unansweredQuestions:0,pendingMessages:0,pendingAcceptance:null,unclassifiedSessions:0}};
      else if (url.pathname === `${p}/session-work/changes`) value = {items:[],nextCursor:"0",hasMore:false,resetRequired:false,metadata:sessionMetadata};
      else if (url.pathname === `${p}/session-work/${encodeURIComponent(cachedSessionKey)}`) value = cachedSessionSnapshot;
      else if (url.pathname === `${p}/session-work/${encodeURIComponent(cachedSessionKey)}/timeline`)
        value = timelinePage(cachedSessionKey, { title: cachedSession.title, cursor: "0" });
      else if (url.pathname.endsWith("/timeline/updates")) value = {cursor:"0",resetRequired:false,entries:[],turns:[],freshness:"live",limitations:[]};
      else if (url.pathname === `${p}/tasks/${taskId}/revisions/${taskId}`) value = {
        revision:{...task,taskId,id:taskId,actorId:"owner",reason:"固定历史夹具",createdAt},basis:null,
      };
      else if (url.pathname === `${p}/runtime/sessions`) { if (failSessionList) { status=413; value={message:"RESULT_TOO_LARGE"}; } else value=[]; }
      else if (url.pathname === `${p}/references/tasks/${taskId}` || url.pathname === `${p}/references/tasks/${otherTaskId}`) value = [];
      else if (url.pathname === `${p}/runtime/runs`) {
        if (failRunList) { status = 413; value = {message:"RESULT_TOO_LARGE"}; }
        else {
        const second = url.searchParams.get("taskId") === otherTaskId;
        value = [{projectId,id:second ? otherRunId : runId,taskId:second ? otherTaskId : taskId,taskRevisionId:second ? otherTaskId : taskId,basisSetId:taskId,sessionId:taskId,
          operationId:taskId,input:"",inputHash:"",state:second ? "running" : runState,version:1,nativeTurnId:null,interruptRequested:false,resultSummary:"list version one",actorId:"owner",createdAt,updatedAt:createdAt}];
        }
      }
      else if (url.pathname === `${p}/runtime/runs/${runId}`) { exactRunReads++; value = {projectId,id:runId,taskId,taskRevisionId:taskId,basisSetId:taskId,sessionId:taskId,
        operationId:taskId,input:"",inputHash:"",state:"completed",version:2,nativeTurnId:null,interruptRequested:false,resultSummary:"exact version two",actorId:"owner",createdAt,updatedAt:createdAt};
      }
      else if (url.pathname === `${p}/orchestration/status`) value = {state:"active",running:true,busy:false,faults:[],lastError:null};
      else if (url.pathname === `${p}/orchestration/tasks/${taskId}/context` || url.pathname === `${p}/orchestration/tasks/${otherTaskId}/context`) value = page([context(oldId,"old-dispatch"),context(newId,"new-dispatch")]);
      else if (url.pathname === `${p}/orchestration/work-status`) {
        if (failWorkStatus) { status=503; value={message:"正式派发读取失败"}; }
        else value = {items:[{taskId:url.searchParams.get("taskIds"),dispatchId:"new-dispatch",runId:url.searchParams.get("taskIds") === otherTaskId ? otherRunId : runId,
          runState:url.searchParams.get("taskIds") === otherTaskId ? "running" : workRunState}]};
      }
      else if (url.pathname.startsWith(`${p}/work-management/tasks/`)) { status=404; value={message:"Leader 投影未登记"}; }
      else if (url.pathname === `${p}/orchestration/loops/${oldId}`) value = loop(oldId,"stopped");
      else if (url.pathname === `${p}/orchestration/loops/${newId}`) value = loop(newId,"active");
      else if (url.pathname === `${p}/goals/${goalId}`) value = {id:goalId,outcome:long};
      else if (url.pathname === `${p}/stages/${stageId}`) value = {id:stageId,deliverable:long};
      // An audit event the automatic run's worker recorded on this task's dispatch.
      else if (url.pathname === `${p}/orchestration/loops/${newId}/events`) value = page([{ projectId, id:"77777777-1111-4222-8333-444444444444", loopId:newId,
        entityType:"dispatch", entityId:"new-dispatch", operationId:"88888888-1111-4222-8333-444444444444", kind:"dispatch.state", actorId:workerActor,
        detail:{ dispatchId:"new-dispatch" }, createdAtUtc:createdAt }]);
      else if (url.pathname.startsWith(`${p}/orchestration/loops/`)) value = page([]);
      res.writeHead(status,{"content-type":"application/json"}); res.end(JSON.stringify(value)); return;
    }
    const file = join(dist,/^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    if (!file.startsWith(dist+"/")) { res.writeHead(404); res.end(); return; }
    try { const body=await readFile(file); res.writeHead(200,{"content-type":({".html":"text/html",".js":"text/javascript",".css":"text/css"})[extname(file)] ?? "application/octet-stream"}); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const browser = await chromium.launch({headless:true,...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? {executablePath:process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH} : {})}); t.after(() => browser.close());
  const baselinePage = await browser.newPage({viewport:{width:1280,height:720}});
  await baselinePage.goto(`${base}/p/${projectId}/tasks/${taskId}?revision=${taskId}`);
  await baselinePage.getByLabel("访问令牌").fill("fixture-token");
  await baselinePage.getByRole("button",{name:"进入",exact:true}).click();
  await baselinePage.getByRole("heading",{name:"固定历史任务修订"}).waitFor();
  const taskShellBaseline = await baselinePage.locator("[data-shell=frame]").evaluate(element => ({
    rail: element.getAttribute("data-rail"),
    columns: getComputedStyle(element).gridTemplateColumns.split(" ").slice(0, 2),
  }));
  assert.deepEqual(taskShellBaseline, { rail: "shown", columns: ["68px", "284px"] }, "a fresh Task page uses 工作's own 284px rail (f33ab839), not the 264px every other space gets");
  const pageBrowser = await browser.newPage({viewport:{width:1280,height:720}});
  const pageErrors: string[] = [];
  pageBrowser.on("pageerror", error => pageErrors.push(error.stack ?? error.message));
  await pageBrowser.clock.install();
  await pageBrowser.goto(`${base}/p/${projectId}/sessions?session=${encodeURIComponent(cachedSessionKey)}`);
  await pageBrowser.getByLabel("访问令牌").fill("fixture-token");
  await pageBrowser.getByRole("button",{name:"进入",exact:true}).click();
  await pageBrowser.getByRole("heading",{name:"布局回归 Session"}).waitFor({timeout:5000}).catch(async () => {
    assert.fail(`selected Session fixture did not render: route=${pageBrowser.url()}, errors=${pageErrors.join(" | ")}, body=${(await pageBrowser.locator("body").innerText()).slice(0,900)}`);
  });
  const readShell = async (target = pageBrowser) => target.locator("[data-shell=frame]").evaluate(element => ({
    rail: element.getAttribute("data-rail"),
    columns: getComputedStyle(element).gridTemplateColumns.split(" ").slice(0, 2),
  }));
  const sessionShell = await readShell();
  assert.deepEqual(sessionShell, { rail: "shown", columns: ["68px", "264px"] },
    "a selected Session uses the same shape of frame as a Task, but 智能体 keeps the 264px every space but 工作 gets (f33ab839), not 工作's own 284px");
  const assertDefaultTaskShell = async () => {
    const viewport = pageBrowser.viewportSize();
    if (viewport) {
      await baselinePage.setViewportSize(viewport);
      // The frame's data-rail follows a media query listener, so it settles a render after the resize; read it then.
      await baselinePage.waitForFunction(narrow => (document.querySelector("[data-shell=frame]")?.getAttribute("data-rail") === "drawer") === narrow, viewport.width < 760);
    }
    const baseline = await readShell(baselinePage);
    const shell = await readShell();
    assert.deepEqual(shell, baseline,
      `Task routes restore the fresh Task shell after a Session visit (initial=${JSON.stringify(taskShellBaseline)}, viewportBaseline=${JSON.stringify(baseline)}, current=${JSON.stringify(shell)})`);
  };
  await pageBrowser.evaluate(({projectId,taskId}) => { location.hash = `/p/${projectId}/tasks/${taskId}?revision=${taskId}`; },{projectId,taskId});
  const historicalPage = pageBrowser.locator(`[data-page-key="task:${taskId}:${taskId}::"]`);
  await historicalPage.getByRole("heading",{name:"固定历史任务修订"}).waitFor();
  await assertDefaultTaskShell();
  await pageBrowser.evaluate(({projectId,taskId}) => { location.hash = `/p/${projectId}/tasks/${taskId}?tab=runtime`; },{projectId,taskId});
  await pageBrowser.getByRole("tab",{name:"运行与关联"}).waitFor();
  const panel = pageBrowser.getByRole("region",{name:"自动循环观察"});
  // Loops are named by their goal and stage; which one is shown and which one the task's run belongs to are attributes.
  const shownLoop = (target = panel) => target.locator("[data-loop-observation]").getAttribute("data-loop-observation");
  const association = (kind: string, loopId: string, runId?: string) =>
    panel.locator(`[data-association="${kind}"][data-association-loop="${loopId}"]${runId ? `[data-association-run="${runId}"]` : ""}`);
  await association("current",newId,runId).waitFor();
  assert.equal(await shownLoop(),newId);
  // The audit event names who recorded it in words: the worker credential is 自动执行方, its value under 完整标识.
  const sources = panel.locator("details").filter({ has: pageBrowser.locator("summary", { hasText: "来源：入站、派发、提交与审计原记录" }) }).first();
  await sources.locator(":scope > summary").click();
  const audit = sources.getByRole("region",{name:"审计事件"});
  await audit.getByText("记录者 自动执行方").waitFor();
  assert.doesNotMatch(await audit.innerText(),uuidText,"no identifier in the audit events' text");
  assert.doesNotMatch(await audit.innerText(),/worker-/);
  await audit.getByText("来源与完整标识").click();
  assert.match(await audit.innerText(),new RegExp(`记录者\\s*${workerActor}`));
  await sources.locator(":scope > summary").click();
  assert.match(await panel.locator(`[data-loop-id="${oldId}"]`).innerText(),/创建.*2026/);
  const pickerTexts = await panel.getByRole("group",{name:"选择循环"}).getByRole("button").allInnerTexts();
  assert.equal(pickerTexts.every(text => text.length < 70),true);
  assert.equal(pickerTexts.some(text => /11111111|22222222/.test(text)),false,"loops are not named by identifiers");
  await fetch(`${base}/__fixture/run-completed`,{method:"POST"});
  await pageBrowser.clock.fastForward(5000);
  await panel.getByText(/当前循环未确认/).waitFor();
  assert.equal(await shownLoop(),newId);
  await fetch(`${base}/__fixture/status-completed`,{method:"POST"});
  await pageBrowser.clock.fastForward(5000);
  await association("recent",newId).waitFor();
  await panel.locator(`[data-loop-id="${oldId}"]`).click();
  assert.equal(await shownLoop(),oldId);
  await panel.getByRole("button",{name:"重新读取",exact:true}).first().click();
  await panel.locator(`[data-manual-loop="${oldId}"]`).waitFor();
  assert.equal(await shownLoop(),oldId);
  await pageBrowser.setViewportSize({width:390,height:844});
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth),true);
  await fetch(`${base}/__fixture/fail-status`,{method:"POST"});
  await panel.getByRole("button",{name:"重新读取",exact:true}).first().click();
  await panel.getByText(/自动循环读取未完成/).waitFor();
  assert.equal(await panel.locator('[data-association="current"]').count(),0);
  await panel.locator(`[data-association="unresolved"][data-shown-loop="${oldId}"]`).getByText(/显示上次读回的循环/).waitFor();
  assert.equal(await shownLoop(),oldId);
  await fetch(`${base}/__fixture/status-ready`,{method:"POST"});
  await pageBrowser.evaluate(({projectId,otherTaskId}) => { location.hash = `/p/${projectId}/tasks/${otherTaskId}?tab=runtime`; },{projectId,otherTaskId});
  const nextPanel = pageBrowser.locator(`[data-page-key="task:${otherTaskId}:::"]`).getByRole("region",{name:"自动循环观察"});
  await nextPanel.locator(`[data-association="current"][data-association-loop="${newId}"][data-association-run="${otherRunId}"]`).waitFor();
  await assertDefaultTaskShell();
  assert.equal(await shownLoop(nextPanel),newId);
  assert.equal(await (await fetch(`${base}/__fixture/exact-run-reads`)).text(),"0", "hidden Delivery tab must not prefetch historical Runs");
  await pageBrowser.evaluate(({projectId,taskId}) => { location.hash = `/p/${projectId}/tasks/${taskId}?tab=delivery`; },{projectId,taskId});
  const currentTaskPage = pageBrowser.locator(`[data-page-key="task:${taskId}:::"]`);
  await assertDefaultTaskShell();
  const currentRun = currentTaskPage.locator(`#runtime-run-${taskId}-${runId}`);
  const currentOpenRun = currentTaskPage.locator(`#runtime-run-${taskId}-${runId}[open]`);
  const runTitleClearsHeader = ({taskId,runId}:{taskId:string;runId:string}) => {
    const run=document.querySelector(`[data-page-key="task:${taskId}:::"] #runtime-run-${taskId}-${runId}`);
    const title=run?.querySelector(":scope > summary");
    // Only the narrow layout has a sticky header; on wide screens the title just has to be in view.
    const header=document.querySelector("[data-shell=mobile-header]");
    if (!title) return false;
    const titleRect=title.getBoundingClientRect(), top=header ? header.getBoundingClientRect().bottom+8 : 0;
    return titleRect.top>=top && titleRect.bottom<window.innerHeight;
  };
  const exactRunLink = currentTaskPage.getByRole("link",{name:"核对这次运行 →"});
  await exactRunLink.waitFor();
  // The delivery tab names its recorder the same way; no identifier in its text.
  const deliveryRecord = currentTaskPage.locator('[data-delivery="55555555-0000-4000-8000-000000000010"]');
  assert.match(await deliveryRecord.innerText(),/登记者 自动执行方/);
  assert.doesNotMatch(await deliveryRecord.innerText(),uuidText,"no identifier in the delivery's text");
  assert.doesNotMatch(await deliveryRecord.innerText(),/worker-/);
  assert.equal(await exactRunLink.getAttribute("href"),`/p/${projectId}/tasks/${taskId}?tab=runtime&run=${runId}`);
  assert.equal((await currentTaskPage.getByRole("link",{name:"查看对应智能体 →"}).getAttribute("href"))?.split("&return=")[0],
    `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${taskId}`)}`);
  const deliveryAgentBack = new URLSearchParams((await currentTaskPage.getByRole("link",{name:"查看对应智能体 →"}).getAttribute("href"))!.split("?")[1]);
  assert.equal(deliveryAgentBack.get("return")?.split("?")[0],`/p/${projectId}/tasks/${taskId}`,"the agent page comes back to this task");
  assert.equal(new URLSearchParams(deliveryAgentBack.get("return")!.split("?")[1]).get("tab"),"delivery","…on its 交付与使用 tab");
  assert.equal(deliveryAgentBack.get("returnTitle"),"同一任务续跑");
  await exactRunLink.focus();
  await exactRunLink.press("Enter");
  await currentOpenRun.waitFor();
  assert.equal(await historicalPage.evaluate(el => el.getClientRects().length),0,"historical Task page stays mounted but hidden");
  await currentRun.getByText(/exact version two/).waitFor();
  await pageBrowser.waitForFunction(runTitleClearsHeader,{taskId,runId});
  await pageBrowser.evaluate(() => window.scrollTo(0,0));
  await pageBrowser.waitForTimeout(5500);
  assert.equal(await pageBrowser.evaluate(() => window.scrollY),0,"polling must not reclaim manual scrolling");
  assert.equal(await currentRun.getByText(/list version one/).count(),0);
  await pageBrowser.setViewportSize({width:1280,height:720});
  await pageBrowser.evaluate(({projectId,taskId}) => { location.hash = `/p/${projectId}/tasks/${taskId}?tab=delivery`; },{projectId,taskId});
  await fetch(`${base}/__fixture/fail-run-list`);
  await fetch(`${base}/__fixture/fail-session-list`);
  await currentTaskPage.getByRole("link",{name:"核对这次运行 →"}).click();
  await currentOpenRun.waitFor();
  await pageBrowser.waitForFunction(runTitleClearsHeader,{taskId,runId});
  await currentTaskPage.getByText(/运行列表暂不可读取/).waitFor();
  await currentTaskPage.getByText(/智能体列表暂不可读取/).waitFor();
});
