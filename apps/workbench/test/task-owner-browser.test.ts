// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const playwrightModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "20000001-0000-4000-8000-000000000001";
const roleId = "20000002-0000-4000-8000-000000000002";
const unknownOwner = "20000003-0000-4000-8000-000000000003";
const taskId = "20000004-0000-4000-8000-000000000004";
const otherTaskId = "20000005-0000-4000-8000-000000000005";
const sessionId = "20000006-0000-4000-8000-000000000006";
const mismatchedSessionId = "20000007-0000-4000-8000-000000000007";
const queueId = "20000008-0000-4000-8000-000000000008";
const stamp = "2026-10-25T00:00:00.000Z";
const page = {items:[],nextCursor:null};

test("Task owner resolves one real Role and only verified bound agent links at 390px", {skip:!playwrightModule && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE"}, async t => {
  const {chromium} = (await import(pathToFileURL(playwrightModule!).href)).default;
  let roleFailure = false, roleReads = 0, roleListReads = 0;
  let holdNextRole = false, heldRoles = 0, releaseHeldRole: (()=>void)|null = null;
  let includeForeignSession = false;
  const server = createServer(async (req,res) => {
    const url = new URL(req.url,"http://127.0.0.1");
    if (url.pathname === "/__fixture/fail-role") { roleFailure = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/reads") { res.end(JSON.stringify({roleReads,roleListReads})); return; }
    if (url.pathname === "/__fixture/hold-role") { holdNextRole = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/held-role-count") { res.end(String(heldRoles)); return; }
    if (url.pathname === "/__fixture/release-held-role") { releaseHeldRole?.(); res.end("ok"); return; }
    if (url.pathname === "/__fixture/foreign-session") { includeForeignSession = true; res.end("ok"); return; }
    if (url.pathname.startsWith("/api/")) {
      const p = `/api/projects/${projectId}`;
      let value:unknown = page, status = 200;
      if (url.pathname === "/api/session") value = {principal:{actorId:"reader",projectIds:[projectId],permissions:[]},capabilities:{}};
      else if (url.pathname === p) value = {id:projectId,title:"夹具项目",createdAt:stamp};
      else if (url.pathname === `${p}/tasks/${taskId}` || url.pathname === `${p}/tasks/${otherTaskId}`) {
        const id = url.pathname.endsWith(otherTaskId) ? otherTaskId : taskId;
        const owner = id === taskId ? roleId : unknownOwner;
        const task = {projectId,id,version:2,currentRevisionId:id,title:id === taskId ? "负责人可读" : "未知负责人",content:"正文",contentDocumentId:id,
          contentRevisionId:id,kind:"implementation",acceptance:"已核对",owner,state:"in_progress",createdAt:stamp};
        value = {task,revision:{...task,id,taskId:id,actorId:"reader",reason:"夹具",createdAt:stamp},basis:null,links:[],impacts:[],decisions:[],deliveries:[],observations:[],closures:[]};
      }
      else if (url.pathname === `${p}/roles`) {
        roleListReads++;
        // Other page areas may read this list. Its stale entry must never stand in
        // for the Task owner's exact Role read, especially when that read fails.
        value = {items:[{projectId,id:roleId,version:1,currentRevisionId:roleId,state:"active",
          proposal:{title:"过期列表职责"},proposedBy:"reader",createdAtUtc:stamp,
          trialStartedAtUtc:stamp,reviewAtUtc:stamp,mergeTargetRoleId:null}],nextCursor:null};
      }
      else if (url.pathname.startsWith(`${p}/work-management/tasks/`)) { status=404; value={message:"Leader 投影未登记"}; }
      else if (url.pathname === `${p}/roles/${roleId}`) {
        roleReads++;
        if (holdNextRole) { holdNextRole = false; heldRoles++; await new Promise<void>(resolve=>{releaseHeldRole=resolve;}); }
        if (roleFailure) { status=503; value={message:"职责暂不可读"}; }
        else value={projectId,id:roleId,version:2,currentRevisionId:roleId,state:"active",proposal:{title:"开发流程职责"},proposedBy:"reader",createdAtUtc:stamp,trialStartedAtUtc:stamp,reviewAtUtc:stamp,mergeTargetRoleId:null};
      }
      else if (url.pathname === `${p}/roles/${unknownOwner}`) { roleReads++; status=404; value={message:"Role not found"}; }
      else if (url.pathname === `${p}/roles/${roleId}/bindings`) value = [
        {projectId,id:sessionId,roleId,sessionId,roleRevisionId:roleId,actorId:"reader",note:"已绑定",createdAtUtc:stamp},
        {projectId,id:mismatchedSessionId,roleId,sessionId:mismatchedSessionId,roleRevisionId:roleId,actorId:"reader",note:"旧关联",createdAtUtc:stamp},
      ];
      else if (url.pathname === `${p}/runtime/sessions`) value = [
        {projectId,id:sessionId,roleId,state:"ready",authorizationScope:"固定开发任务",cwd:"/tmp/session-a",sandbox:"workspace-write",nativeThreadId:"native-a"},
        {projectId,id:mismatchedSessionId,roleId:unknownOwner,state:"ready",authorizationScope:"其他任务",cwd:"/tmp/session-b",sandbox:"workspace-write",nativeThreadId:"native-b"},
        ...(includeForeignSession ? [{projectId:"20000099-0000-4000-8000-000000000099",id:"20000009-0000-4000-8000-000000000009",roleId,state:"ready"}] : []),
      ];
      else if (url.pathname === `${p}/session-work/${encodeURIComponent(`owned:${sessionId}`)}/profile`)
        value = {projectId,sessionKey:`owned:${sessionId}`,displayName:"前端实现",version:1,updatedAt:stamp};
      // An agent is named from its directory record (agentDisplayName), with the registered name.
      else if (url.pathname === `${p}/session-work/${encodeURIComponent(`owned:${sessionId}`)}`)
        value = {session:{key:`owned:${sessionId}`,kind:"owned",target:{kind:"owned",sessionId},title:"开发流程职责",roles:[],profile:{displayName:"前端实现"}},observationCursor:"0",currentWork:null};
      else if (url.pathname.endsWith("/profile")) { status=404; value={message:"未登记"}; }
      else if (url.pathname === `${p}/runtime/runs`) value = [];
      else if (url.pathname === `${p}/runtime`) value = {available:true,error:null,allowedCwds:[],grants:[]};
      else if (url.pathname === `${p}/resident-queues`) value = [{projectId,id:queueId,version:2,adoptedVersion:2,maxRuns:6,reason:"先验收当前任务",actorId:"reader",entries:[
        {projectId,queueId,id:taskId,taskId,taskRevisionId:taskId,sourceInputJson:"{}",sessionId,roleId,position:0,dependsOn:[],consumerId:"consumer",useRequired:true,releaseRule:"accepted",state:"claimed",holdCode:null,holdReason:null,claimId:taskId,version:2},
        {projectId,queueId,id:otherTaskId,taskId:otherTaskId,taskRevisionId:otherTaskId,sourceInputJson:"{}",sessionId:mismatchedSessionId,roleId:unknownOwner,position:1,dependsOn:[],consumerId:"consumer",useRequired:true,releaseRule:"accepted",state:"queued",holdCode:null,holdReason:null,claimId:null,version:1},
      ]}];
      else if (url.pathname === `${p}/resident-queues/${queueId}`) value = {projectId,id:queueId,version:2,adoptedVersion:2,maxRuns:6,reason:"先验收当前任务",actorId:"reader",entries:[
        {projectId,queueId,id:taskId,taskId,taskRevisionId:taskId,sourceInputJson:"{}",sessionId,roleId,position:0,dependsOn:[],consumerId:"consumer",useRequired:true,releaseRule:"accepted",state:"claimed",holdCode:null,holdReason:null,claimId:taskId,version:2},
      ]};
      else if (url.pathname === `${p}/resident-queues/${queueId}/attempts`) value = [{entryId:taskId,claimId:taskId,attempts:[]}];
      else if (url.pathname === `${p}/orchestration/status`) value = {state:"active",running:false,busy:false,faults:[],lastError:null};
      else if (url.pathname === `${p}/orchestration/loops`) value = {items:Array.from({length:9},(_,index)=>({projectId,id:`20000010-0000-4000-8000-${String(index+10).padStart(12,"0")}`,goalId:taskId,stageId:null,cognitiveRoleId:roleId,allowedBusinessRoleIds:[roleId],state:"stopped",createdAtUtc:stamp,
        sourceAfter:{createdAtUtc:stamp,eventId:null},enrolledBy:"reader",bootstrapEventId:taskId,maxRuns:6,maxConcurrent:1,dispatchCount:1})),nextCursor:null};
      else if (url.pathname.startsWith(`${p}/references/tasks/`)) value = [];
      res.writeHead(status,{"content-type":"application/json"}); res.end(JSON.stringify(value)); return;
    }
    const file=join(dist,/^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    try {const body=await readFile(file);res.writeHead(200,{"content-type":({".html":"text/html",".js":"text/javascript",".css":"text/css"})[extname(file)] ?? "application/octet-stream"});res.end(body);}
    catch {res.writeHead(404);res.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve)); t.after(()=>server.close());
  const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const browser=await chromium.launch({headless:true,...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? {executablePath:process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH}:{})}); t.after(()=>browser.close());
  const pageBrowser=await browser.newPage({viewport:{width:390,height:844}});
  const pageErrors:string[]=[]; pageBrowser.on("pageerror",error=>pageErrors.push(error.stack ?? error.message));
  await pageBrowser.goto(`${base}/p/${projectId}/tasks/${taskId}`);
  await pageBrowser.getByLabel("访问令牌").fill("fixture-token");
  await pageBrowser.getByRole("button",{name:"进入",exact:true}).click();
  // 负责职责与同职责的其他智能体 sits at the end of 进展与讨论 on the task's overview.
  await pageBrowser.locator("[data-task-more]:visible > summary").click();
  await pageBrowser.locator(`[data-page-key="task:${taskId}:::"] [data-task-owner] > summary`).click();
  const owner=pageBrowser.locator(`[data-page-key="task:${taskId}:::"] [data-task-owner-facts]`);
  await owner.getByRole("link",{name:"开发流程职责"}).waitFor({timeout:5000}).catch(async () => {
    assert.fail(`Role label missing: ${await pageBrowser.locator("body").innerText()} ${pageErrors.join(" | ")}`);
  });
  await owner.getByRole("link",{name:/^前端实现（就绪）$/}).waitFor({timeout:5000}).catch(async()=>assert.fail(`Bound Session missing: ${await owner.innerText()} ${pageErrors.join(" | ")}`));
  assert.match(await owner.innerText(),/职责绑定不表示此任务正由该智能体运行/);
  assert.match(await owner.innerText(),/部分绑定记录未能核对/);
  assert.equal(await owner.getByRole("link",{name:/20000007/}).count(),0);
  assert.equal(await owner.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
  const header=pageBrowser.locator(`[data-page-key="task:${taskId}:::"] [data-task-header]`);
  assert.equal(await header.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
  // Check the wide reading column on its own first visit so the mobile shell state cannot affect the measurement.
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
  await desktop.goto(`${base}/p/${projectId}/tasks/${taskId}`);
  await desktop.getByLabel("访问令牌").fill("fixture-token");
  await desktop.getByRole("button", { name: "进入", exact: true }).click();
  const desktopHeader = desktop.locator(`[data-task-page="${taskId}"] [data-task-header]`);
  const desktopFacts = desktop.getByRole("complementary", { name: "右栏" });
  await desktopHeader.waitFor();
  await desktopFacts.waitFor();
  const narrativeWidth = (await desktopHeader.boundingBox())?.width ?? 0;
  const factsWidth = (await desktopFacts.boundingBox())?.width ?? 0;
  assert.ok(narrativeWidth >= 640, `1440 Task narrative is too narrow: ${narrativeWidth}px`);
  assert.ok(factsWidth >= 280 && factsWidth <= 560.5, `1440 right column outside 280–560px: ${factsWidth}px`);
  await desktop.close();
  if (process.env.EVOLOOP_TASK_OWNER_SCREENSHOT)
    await header.screenshot({path:process.env.EVOLOOP_TASK_OWNER_SCREENSHOT});
  assert.ok((await (await fetch(`${base}/__fixture/reads`)).json()).roleReads >= 1,"Task owner must verify the exact Role record");
  assert.equal((await owner.getByRole("link",{name:/^前端实现（就绪）$/}).getAttribute("href"))?.split("&return=")[0],
    `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${sessionId}`)}`,
    "the verified owned Session opens through the sole Sessions directory route");
  const ownerAgentBack = new URLSearchParams((await owner.getByRole("link",{name:/^前端实现（就绪）$/}).getAttribute("href"))!.split("?")[1]);
  assert.equal(ownerAgentBack.get("return")?.split("?")[0],`/p/${projectId}/tasks/${taskId}`,"the agent page comes back to this task");
  assert.equal(ownerAgentBack.get("returnTitle"),"负责人可读");
  await pageBrowser.evaluate(({projectId,taskId})=>{location.hash=`/p/${projectId}/tasks/${taskId}`;},{projectId,taskId});
  await owner.getByRole("link",{name:"开发流程职责"}).waitFor();
  const exactReadsBeforeFailure = (await (await fetch(`${base}/__fixture/reads`)).json()).roleReads as number;
  await fetch(`${base}/__fixture/fail-role`);
  await pageBrowser.getByRole("button",{name:"重新读取当前任务"}).click();
  await owner.getByText(/职责暂不可核对：职责暂不可读/).waitFor();
  assert.ok((await (await fetch(`${base}/__fixture/reads`)).json()).roleReads > exactReadsBeforeFailure,
    "Task reread must request the exact Role even when a Role list is available");
  assert.equal(await owner.getByRole("link").count(),0,"failed exact Role read must not fall back to a stale list entry or its Session links");
  assert.doesNotMatch(await owner.innerText(),/过期列表职责/);
  await pageBrowser.evaluate(({projectId,otherTaskId})=>{location.hash=`/p/${projectId}/tasks/${otherTaskId}`;},{projectId,otherTaskId});
  const otherPage = pageBrowser.locator(`[data-page-key="task:${otherTaskId}:::"]`);
  await otherPage.locator("[data-task-more] > summary").click();
  await otherPage.locator("[data-task-owner] > summary").click();
  const unknown=pageBrowser.locator(`[data-page-key="task:${otherTaskId}:::"] [data-task-owner-facts]`);
  await unknown.getByText(/未找到已登记职责/).waitFor();
  // The raw identifier stays in the full-identifier layer, not in the reading text.
  assert.doesNotMatch(await unknown.innerText(),new RegExp(unknownOwner));
  assert.equal(await unknown.locator("code",{hasText:unknownOwner}).count(),1);
  assert.equal(await unknown.getByRole("link").count(),0);
});
