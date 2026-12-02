// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const playwrightModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const taskRevisionId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const nextRunId = "77777777-7777-4777-8777-777777777777";
const documentId = "55555555-5555-4555-8555-555555555555";
const revisionId = "66666666-6666-4666-8666-666666666666";
const stamp = "2026-10-25T00:00:00.000Z";
const documentRoute = `/p/${projectId}/documents/${documentId}?revision=${revisionId}`;
const pageItems = { items: [], nextCursor: null };

test("document source run rereads after returning from the task and on manual refresh, retaining an explicitly stale last read on failure", {
  skip: !playwrightModule && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE",
}, async t => {
  const { chromium } = (await import(pathToFileURL(playwrightModule!).href)).default;
  let runState = "running", failRun = false, runReads = 0, originRunId = runId;
  let holdNextRun = false, heldRunReads = 0, releaseHeldRun: (() => void) | null = null;
  const task = { projectId, id:taskId, title:"来源任务 A", version:4, currentRevisionId:taskRevisionId, content:"正文", contentDocumentId:documentId,
    contentRevisionId:revisionId, kind:"implementation", acceptance:"核对交付", owner:"developer", state:"in_progress", createdAt:stamp };
  const revision = { projectId, id:revisionId, documentId, version:1, body:"报告正文", format:"markdown", contentHash:"a".repeat(64),
    previousRevisionId:null, author:"developer", actorId:"developer", reason:"报告", createdAt:stamp };
  const document = { projectId, id:documentId, version:1, currentRevisionId:revisionId, adoptedRevisionId:revisionId, title:"正式报告 A",
    kind:"report", status:"published", primaryTaskId:null, origin:{taskId,taskRevisionId,runId} };
  const taskRevision = {...task,id:taskRevisionId,taskId,version:4};
  const server = createServer(async (req,res) => {
    const url = new URL(req.url,"http://127.0.0.1");
    if (url.pathname === "/__fixture/complete") { runState = "completed"; res.end("ok"); return; }
    if (url.pathname === "/__fixture/reset") { runState = "running"; failRun = false; res.end("ok"); return; }
    if (url.pathname === "/__fixture/fail-run") { failRun = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/recover-run") { failRun = false; res.end("ok"); return; }
    if (url.pathname === "/__fixture/run-reads") { res.end(String(runReads)); return; }
    if (url.pathname === "/__fixture/hold-next-run") { holdNextRun = true; res.end("ok"); return; }
    if (url.pathname === "/__fixture/held-run-reads") { res.end(String(heldRunReads)); return; }
    if (url.pathname === "/__fixture/release-held-run") { releaseHeldRun?.(); res.end("ok"); return; }
    if (url.pathname === "/__fixture/change-origin") { originRunId = nextRunId; res.end("ok"); return; }
    if (url.pathname.startsWith("/api/")) {
      const p = `/api/projects/${projectId}`;
      let value: unknown = pageItems;
      if (url.pathname === "/api/session") value = {principal:{actorId:"developer",projectIds:[projectId],permissions:[]},capabilities:{}};
      else if (url.pathname === p) value = {id:projectId,title:"项目",createdAt:stamp};
      else if (url.pathname === `${p}/documents/${documentId}`) value = {document:{...document,origin:{...document.origin,runId:originRunId}},current:revision,adopted:revision};
      else if (url.pathname === `${p}/documents/${documentId}/revisions/${revisionId}`) value = revision;
      else if (url.pathname === `${p}/documents/${documentId}/tasks`) value = pageItems;
      else if (url.pathname === `${p}/tasks/${taskId}`) value = {task,revision:taskRevision,basis:null,links:[],impacts:[],decisions:[],
        deliveries:[{projectId,id:documentId,taskId,taskRevisionId,runId,technicalResult:"passed",technicalEvidence:"夹具检查",createdAt:stamp,
          actorId:"developer",artifactRef:documentRoute,artifactRevision:revisionId,contentHash:"a".repeat(64)}],observations:[],closures:[]};
      else if (url.pathname === `${p}/tasks/${taskId}/revisions/${taskRevisionId}`) value = {revision:taskRevision,basis:null};
      else if (url.pathname === `${p}/runtime/runs/${runId}` || url.pathname === `${p}/runtime/runs/${nextRunId}`) {
        runReads++;
        if (failRun) { res.writeHead(503,{"content-type":"application/json"});res.end(JSON.stringify({message:"来源运行暂不可读"}));return; }
        value = {projectId,id:url.pathname.endsWith(nextRunId) ? nextRunId : runId,taskId,taskRevisionId,basisSetId:taskRevisionId,sessionId:runId,operationId:runId,input:"固定输入",
          inputHash:"a".repeat(64),state:runState,version:runState === "running" ? 1 : 2,nativeTurnId:"turn",interruptRequested:false,
          // The two runs started on different days: the summary tells them apart by when, not by identifier.
          resultSummary:null,actorId:"developer",createdAt:url.pathname.endsWith(nextRunId) ? "2026-10-26T00:00:00.000Z" : stamp,updatedAt:stamp};
        if (holdNextRun) { holdNextRun = false; heldRunReads++;
          await new Promise<void>(resolve => { releaseHeldRun = resolve; }); }
      }
      else if (url.pathname === `${p}/runtime`) value = {available:false,error:null,allowedCwds:[],grants:[]};
      else if (url.pathname === `${p}/runtime/runs` || url.pathname === `${p}/runtime/sessions`) value = [];
      else if (url.pathname === `${p}/orchestration/work-status`) value = {items:[]};
      else if (url.pathname.startsWith(`${p}/references/`)) value = [];
      res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify(value));return;
    }
    const file = join(dist,/^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    try {const body=await readFile(file);res.writeHead(200,{"content-type":({".html":"text/html",".js":"text/javascript",".css":"text/css"})[extname(file)] ?? "application/octet-stream"});res.end(body);}
    catch {res.writeHead(404);res.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve)); t.after(()=>server.close());
  const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const browser=await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) }); t.after(()=>browser.close());
  // Fixed, not whatever zone the machine running this happens to be in: the fixture's stamp is a UTC instant, and
  // its expected local rendering (2026/10/25) only holds in a zone at or ahead of UTC.
  const page=await browser.newPage({viewport:{width:390,height:844}, timezoneId: "Asia/Shanghai"});
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => { if (errors.length) console.log("page errors:", errors); });
  const summary = page.locator("[data-origin-run] > summary");
  const facts = page.getByRole("button",{name:"版本与来源"});
  // On a phone the right column is a sheet; open it to read the source.
  const openFacts = async () => { if (!await summary.isVisible()) await facts.click(); await summary.waitFor(); };
  await page.goto(`${base}${documentRoute}`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button",{name:"进入",exact:true}).click();
  await page.getByRole("heading",{name:"正式报告 A",exact:true}).waitFor({timeout:8000}).catch(async cause => {
    assert.fail(`${String(cause)}; errors=${JSON.stringify(errors)}; body=${(await page.locator("body").innerText()).slice(0, 800)}`);
  });
  await openFacts();
  await summary.getByText(/运行中/).waitFor();
  // The run is said in words, when it started and where it stands; its identifiers are only under 完整标识.
  assert.match(await summary.innerText(),/^由一次运行产生 · 开始于 2026\/10\/25 \d{2}:00:00 · 运行中$/);
  assert.doesNotMatch(await summary.innerText(),/44444444/);
  await summary.click();
  const run = page.locator("[data-origin-run]");
  await run.getByText("在所属任务核对这次运行 →").waitFor();
  assert.doesNotMatch(await run.innerText(),/[0-9a-f]{8}-[0-9a-f]{4}-|a{64}/, "no run, revision or hash in the text");
  await run.locator("summary", { hasText: "完整标识" }).click();
  assert.match(await run.innerText(),new RegExp(`运行\\s*${runId}[\\s\\S]*执行的任务版本\\s*${taskRevisionId}[\\s\\S]*输入 SHA-256\\s*a{64}`));
  await summary.click();
  // Into the source task and back: the document reads its source run again.
  await page.getByRole("dialog").getByRole("link",{name:/来源任务 A · 第 4 版/}).click();
  await page.getByRole("heading",{name:"来源任务 A"}).first().waitFor();
  await fetch(`${base}/__fixture/complete`);
  await page.goBack();
  await page.getByRole("heading",{name:"正式报告 A",exact:true}).waitFor();
  await openFacts();
  await summary.getByText(/运行结束/).waitFor({timeout:5000});
  await page.getByRole("button",{name:"关闭右栏"}).click();
  // A manual reread on a fresh page.
  await fetch(`${base}/__fixture/reset`);
  const second=await browser.newPage({viewport:{width:390,height:844}, timezoneId: "Asia/Shanghai"});
  const secondSummary = second.locator("[data-origin-run] > summary");
  const reread = () => second.getByRole("button",{name:"重新读取当前文档"}).click();
  await second.goto(`${base}${documentRoute}`);
  await second.getByLabel("访问令牌").fill("fixture-token");
  await second.getByRole("button",{name:"进入",exact:true}).click();
  await second.getByRole("heading",{name:"正式报告 A",exact:true}).waitFor();
  // From 1100px the column sits beside the text, so the reread button stays reachable while the source is visible.
  await second.setViewportSize({width:1280,height:900});
  await second.getByRole("button",{name:"版本与来源"}).click();
  await secondSummary.getByText(/运行中/).waitFor();
  const before=Number(await (await fetch(`${base}/__fixture/run-reads`)).text());
  await fetch(`${base}/__fixture/complete`);
  await reread();
  await secondSummary.getByText(/运行结束/).waitFor({timeout:3000});
  assert.ok(Number(await (await fetch(`${base}/__fixture/run-reads`)).text()) > before);
  await fetch(`${base}/__fixture/fail-run`);
  await reread();
  await second.getByText(/来源运行本次回读失败.*上次状态.*不能视为当前/).waitFor({timeout:10000});
  assert.match(await secondSummary.innerText(),/上次读回/);
  await fetch(`${base}/__fixture/recover-run`);
  await reread();
  await secondSummary.getByText(/运行结束$/).waitFor();
  assert.doesNotMatch(await secondSummary.innerText(),/上次读回/);
  await fetch(`${base}/__fixture/hold-next-run`);
  await reread();
  for (let attempt=0; attempt<30 && await (await fetch(`${base}/__fixture/held-run-reads`)).text() !== "1"; attempt++)
    await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(await (await fetch(`${base}/__fixture/held-run-reads`)).text(),"1");
  // The held read keeps the reread in flight; the page marks the last answer once it renders that state.
  await secondSummary.getByText(/上次读回/).waitFor({timeout:3000});
  await fetch(`${base}/__fixture/change-origin`);
  await reread();
  await secondSummary.getByText(/开始于 2026\/10\/26 .*运行结束/).waitFor();
  await fetch(`${base}/__fixture/release-held-run`);
  await second.waitForTimeout(100);
  assert.match(await secondSummary.innerText(),/开始于 2026\/10\/26 .*运行结束/);
  assert.doesNotMatch(await secondSummary.innerText(),/2026\/10\/25|44444444|77777777/);
});
