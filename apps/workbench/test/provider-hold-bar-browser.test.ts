// Opt-in built-app regression for Task 92ec6597: the "运行受阻" bar above every page is one line of plain words that names who is stopped and what the person
// has to do, links to the affected agent (one) or to 等你处理的 on 今天 (several, where the hold's row lists exactly as many agents as the line counts), is red
// only on an affected agent's own page, and is absent when nothing is held; the list puts what has content on top and folds the empty kinds into one line.
// All IDs and API responses are synthetic fixture data; the fixture is read-only. EVOLOOP_HOLD_SCREENSHOT_DIR=<dir> saves screenshots.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_HOLD_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "92000001-0000-4000-8000-000000000001";
const leader = "92000002-0000-4000-8000-000000000002", frontend = "92000003-0000-4000-8000-000000000003", idle = "92000004-0000-4000-8000-000000000004";
const holdId = "92000005-0000-4000-8000-000000000005";
const stamp = "2026-11-22T00:00:00.000Z";
const names: Record<string, string> = { [leader]: "统筹 Leader", [frontend]: "前端实现", [idle]: "不受影响的智能体" };
const cap = { available: true, reason: null };
const impact = (sessionId: string, blocked: boolean, queued: number) => ({ sessionId, gatePhase: blocked ? "blocked" : "open", blockedByQuotaFailure: blocked, queuedMessages: queued });
const hold = (impacts: ReturnType<typeof impact>[]) => ({ projectId, id: holdId, provider: "codex", state: "held", category: "quota_exhausted", causeSessionId: leader, causeMessageId: null,
  reason: "x", version: 4, openedAt: stamp, releasedAt: null, releasedBy: null, releaseReason: null, releaseSummary: null, impact: impacts, queuedMessages: impacts.reduce((n, i) => n + i.queuedMessages, 0) });
let holds: unknown[] = [];

test("the run-blocked bar is one plain line, goes to the affected object, and 等你处理的 folds what is empty", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      if (req.method !== "GET") { res.writeHead(405); res.end(); return; }
      const root = `/api/projects/${projectId}`, path = decodeURIComponent(url.pathname);
      let value: unknown = { items: [], nextCursor: null };
      if (path === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: [] }, capabilities: {} };
      else if (path === root) value = { id: projectId, title: "合成夹具项目", createdAt: stamp };
      else if (path === `${root}/runtime/provider-holds`) value = { items: holds, observedAtUtc: stamp };
      else if (path === `${root}/impacts`) value = [];
      else if (path === `${root}/work-management/index`) value = { items: [], nextCursor: null, total: 0, counts: {}, changeSequence: 1, observedAt: stamp, partial: false };
      // 今天's own 里程碑 card (ProjectContext.tsx → MilestoneBoard) reads this through react-query with its default
      // retry (shouldRetry: up to 2 attempts, exponential backoff) — the generic `{items:[],nextCursor:null}` fallback
      // below has no `stages` array, so stagesRead.ts's useStageProjection threw on every attempt and the card sat on
      // "正在读取里程碑…" for however long that retry cycle happened to still be running, a few seconds of its own —
      // independent of every wait this test does. That is what made today-runtime-1440.png unstable: whether the
      // screenshot landed before or after the retries gave up was a race, not a size this test ever chose. A
      // well-formed (if empty) answer here resolves on the first try, so the card's height is settled immediately.
      else if (path === `${root}/stages/milestones`) value = { asOf: stamp, today: "2026-11-22", timeZone: "Asia/Shanghai", stages: [], tasksNoStage: { unowned: 0, declared: 0 }, currentStageId: null, currentNote: null };
      else for (const [id, name] of Object.entries(names)) {
        if (path === `${root}/session-work/owned:${id}/profile`) value = { projectId, target: { kind: "owned", sessionId: id }, version: 1, displayName: name, purpose: null, membership: "current", tenure: "resident", actorId: "lead", reason: "fixture", updatedAt: stamp };
        if (path === `${root}/session-work/owned:${id}`) value = { session: { key: `owned:${id}`, title: name, target: { kind: "owned", sessionId: id }, profile: { displayName: name }, kind: "owned", roles: [], aliases: [], membership: "current", membershipReason: "fixture", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, lastProgressAt: null, identity: null, capabilities: { observe: cap, send: { ...cap, mode: "owned-conversation" }, open: { ...cap, ref: null }, interrupt: cap, close: cap }, source: {}, metadata: { limitations: [] } }, metadata: { limitations: [] } };
        if (path === `${root}/session-work/owned:${id}/timeline`) value = { sessionKey: `owned:${id}`, sessionTitle: name, entries: [], pending: [], turns: [], nextCursor: null, messagesCursor: null, observedAt: stamp, partial: false, limitations: [], unsupportedKinds: [], live: { cursor: null, active: false }, capabilities: { history: true, live: false, originalToolDetail: false, reason: null }, metadata: { limitations: [] } };
      }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    const file = join(dist, /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    if (!file.startsWith(`${dist}/`)) { res.writeHead(404); res.end(); return; }
    try { res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" }); res.end(await readFile(file)); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // Software raster, one thread, no LCD/subpixel text AA: otherwise two runs' screenshots differ byte for byte
  // (GPU/partial raster and subpixel glyph positioning round differently from run to run).
  const rasterFlags = ["--disable-gpu", "--disable-gpu-rasterization", "--disable-partial-raster", "--disable-skia-runtime-opts",
    "--disable-lcd-text", "--disable-font-subpixel-positioning", "--force-color-profile=srgb", "--disable-threaded-animation",
    "--disable-threaded-scrolling", "--disable-checker-imaging", "--run-all-compositor-stages-before-draw", "--num-raster-threads=1"];
  const browser = await chromium.launch({ headless: true, args: rasterFlags, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(() => browser.close());
  const open = async (page: Awaited<ReturnType<typeof browser.newPage>>, path: string) => {
    await page.goto(`${base}${path}`);
    await page.getByLabel("访问令牌").fill("fixture-token");
    await page.getByRole("button", { name: "进入", exact: true }).click();
  };
  const line = (page: Awaited<ReturnType<typeof browser.newPage>>) => page.locator("[data-provider-hold-line]");
  // The hold bar lives in the shell, outside the page's own Suspense boundary (App.tsx) — its text can be ready
  // (waited for above) while the routed page's own lazy chunk is still showing "正在打开页面…" under it, caught
  // mid-load especially at 900px. Wait for that fallback to clear too, not just the bar, before any screenshot.
  const settled = (page: Awaited<ReturnType<typeof browser.newPage>>) => page.waitForFunction(() => !document.body.textContent?.includes("正在打开页面"));
  // An address naming a row (`#waiting-runtime`) scrolls it into view once (WaitingList.tsx), as soon as 等你处理的's
  // own six reads settle — but how far that one scroll reaches depends on how much of the rest of 今天 (里程碑,
  // 当前工作, …, each its own independent read against this same fixture server) has rendered under it so far,
  // which is its own race the app never revisits once scrolled. Settling 等你处理的 does not settle that race —
  // measured directly: the row's position was already different, and already stable, within a few ms of
  // settling, on different runs (76px once, 158px three times). Asking for the same scroll again once the page
  // has actually finished loading is this test's own business, same as freezing the clock or killing animations
  // above — not a product behavior this screenshot is testing.
  const scrollWaitingRowIntoView = async (page: Awaited<ReturnType<typeof browser.newPage>>) => {
    await page.waitForFunction(() => !document.body.textContent?.includes("正在读取里程碑"));
    await page.evaluate(() => { delete (window as unknown as { __lastScrollHeight?: number }).__lastScrollHeight; });
    await page.waitForFunction(() => {
      const w = window as unknown as { __lastScrollHeight?: number };
      const current = document.documentElement.scrollHeight;
      if (w.__lastScrollHeight === current) return true;
      w.__lastScrollHeight = current;
      return false;
    });
    await page.locator("#waiting-runtime").evaluate(el => el.scrollIntoView({ block: "start" }));
  };
  const shot = async (page: Awaited<ReturnType<typeof browser.newPage>>, name: string) => { await settled(page); if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };

  for (const width of [1440, 900]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    // Fixed, so a relative-time read elsewhere in the shell does not drift between two runs' screenshots.
    await page.clock.setFixedTime(stamp);
    // No transitions, animations or blinking caret: otherwise the frame caught at screenshot time is a coin flip.
    await page.addInitScript(style => {
      document.addEventListener("DOMContentLoaded", () => { const el = document.createElement("style"); el.textContent = style; document.head.append(el); });
    }, "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;scroll-behavior:auto!important}");
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));

    // Two affected agents (a third is not touched by the hold): one line, plain words, the count, no command, number or version.
    holds = [hold([impact(leader, true, 0), impact(frontend, false, 3), impact(idle, false, 0)])];
    await open(page, `/p/${projectId}/work`);
    await page.getByText(/统筹 Leader 等 2 个智能体停着/).first().waitFor();
    const box = (await line(page).boundingBox())!;
    const maxHeight = width === 1440 ? 44 : 64; // The full recovery instructions may wrap once beside the rail.
    assert.ok(box.height <= maxHeight, `${width}: compact banner, measured ${box.height}px`);
    t.diagnostic(`bar height at ${width}: ${box.height}px (page 总高 ${await page.evaluate(() => document.documentElement.scrollHeight)})`);
    const text = await line(page).innerText();
    assert.match(text, /^模型服务 Codex 额度用完，统筹 Leader 等 2 个智能体停着：模型服务没有给出恢复时间，要账号所有者去看额度/);
    assert.doesNotMatch(text, /runtime\.providerHold|暂停编号|版本|92000005/, "the line has no command name, hold number or version");
    assert.equal(await page.locator("[data-provider-hold-bar]").getAttribute("data-here"), "false", "neutral on a page the hold does not touch");
    assert.equal(await page.locator("[data-provider-hold-link]").getAttribute("href"), `/p/${projectId}/overview#waiting-runtime`, "several affected agents go to the runtime problems of 等你处理的 on 今天");
    await shot(page, `hold-bar-neutral-${width}`);
    // Unfolded: the source layer has the full identifiers and the release command.
    await page.locator("[data-provider-hold-line]").click({ position: { x: 4, y: 4 } });
    const detail = page.locator("[data-provider-hold-detail]");
    await detail.waitFor();
    await detail.getByText("来源与完整标识").click();
    assert.match(await detail.innerText(), /runtime\.providerHold\.release[\s\S]*|暂停编号/);
    assert.match(await detail.innerText(), new RegExp(holdId));
    await shot(page, `hold-bar-open-${width}`);
    await page.locator("[data-provider-hold-line]").click({ position: { x: 4, y: 4 } });

    // The link opens the hold's row of 等你处理的 on 今天, which lists exactly the agents the line counts; what is empty is one line.
    await page.locator("[data-provider-hold-link]").click();
    const holdRow = page.locator("[data-today-block=waiting] [data-waiting-row=runtime]").first();
    const rows = holdRow.locator('ul[aria-label="受影响的智能体"] > li');
    await rows.first().waitFor();
    // The runtime row itself only needs the hold read, one of six 等你处理的 reads the list waits on together
    // before it calls itself settled (data-waiting-settled, from total.settled in WaitingList.tsx) — the other
    // five are independent fetches against this same fixture server with no fixed order between them. The
    // scroll-to-row effect below waits for that same `settled`, so without this the previous line's wait can
    // already be satisfied while that one is still pending by anywhere from zero to a few of its own fetches'
    // worth of real local-server round trips — not a fixed number of frames.
    await page.locator('[data-today-block="waiting"][data-waiting-settled="true"]').waitFor();
    assert.equal(new URL(page.url()).hash, "#waiting-runtime");
    assert.equal(await rows.count(), 2, "the list has as many rows as the line says");
    assert.match(await rows.first().innerText(), /统筹 Leader/);
    assert.equal((await holdRow.locator("[data-waiting-title]").innerText()).trim(), (await line(page).innerText()).trim().split("\n")[0], "the row says the bar's own sentence");
    const emptyLine = page.locator("[data-waiting-folded]");
    await emptyLine.waitFor();
    assert.match(await emptyLine.innerText(), /待我决定.*待我验收.*等我使用的交付.*依据变化.*用量与上下文告警/);
    assert.doesNotMatch(await emptyLine.innerText(), /只有你能办的运行问题/, "the kind with content is not folded");
    assert.equal(await page.locator("[data-today-block=waiting] [data-waiting-row]").first().getAttribute("data-waiting-row"), "runtime", "the runtime problem is first");
    await scrollWaitingRowIntoView(page);
    await shot(page, `today-runtime-${width}`);

    // One affected agent: the link goes straight to it; on its own page the line is red, on another agent's page it stays neutral.
    holds = [hold([impact(leader, true, 0)])];
    await open(page, `/p/${projectId}/work`);
    await page.getByText(/统筹 Leader 停着/).first().waitFor();
    assert.equal(await page.locator("[data-provider-hold-link]").getAttribute("href"), `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${leader}`)}`);
    await open(page, `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${leader}`)}`);
    await page.locator('[data-provider-hold-bar][data-here="true"]').waitFor();
    assert.equal((await line(page).boundingBox())!.height <= maxHeight, true, `${width}: compact when red`);
    await shot(page, `hold-bar-red-${width}`);
    await open(page, `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${idle}`)}`);
    await page.locator('[data-provider-hold-bar][data-here="false"]').waitFor();

    // Nothing held: no bar, and 等你处理的 with every kind empty says so once.
    holds = [];
    await open(page, `/p/${projectId}/overview`);
    await page.getByRole("link", { name: "全部待处理" }).click();
    await page.locator("[data-waiting-empty]").waitFor();
    assert.equal(await page.locator("[data-provider-hold-bar]").count(), 0, "no hold, no bar");
    assert.match(await page.locator("[data-waiting-empty]").innerText(), /现在没有等你处理的事。/);
    assert.equal(await page.locator("[data-today-block=waiting] [data-waiting-count]").innerText(), "0");
    await shot(page, `today-empty-${width}`);
    assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
    await page.close();
  }
});
