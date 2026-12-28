// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// What the agent did, on the agent page (canvas ChatSteps): a command run four times is one row ×4, a thought is one line among the steps, an edit shows
// +added −removed and opens as files with red and green lines, a tool call is named in words with its raw data put away, a search shows what was searched,
// the process words are quieter than the conclusion, and the step running now carries its own clock and the newest lines it printed.
// EVOLOOP_AGENT_SCREENSHOT_DIR saves a screenshot per state and width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timelineAssistant, timelineMessage, timelinePage, timelineTool } from "./session-timeline-fixtures";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_AGENT_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "97000001-0000-4000-8000-000000000001";
const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = id(2);
const stamp = new Date(Date.now() - 64_000).toISOString();
const metadata = { generatedAt: stamp, sourceObservedAt: stamp, partial: false, limitations: [] };
const unavailable = { available: false, reason: "未开放" };
const resources = Object.fromEntries(["configuredModel", "actualModel", "inputTokens", "outputTokens", "cost", "processMemory"]
  .map(key => [key, { value: null, unit: "", source: null, scope: "session", observedAt: null, interval: null, unavailableReason: "未记录" }]));
const agent = (busy: boolean) => ({ key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, aliases: [], title: "前端实现", profile: null, identity: null, kind: "owned",
  roles: [{ id: id(21), title: "前端实现", state: "active", roleClass: "business", templateKey: null, responsibility: "前端实现职责" }],
  membership: "current", membershipReason: "fixture", runtimeState: "ready", busy, currentTask: null, latestBusinessRun: null, lastProgressAt: stamp,
  capabilities: { observe: { available: true, reason: null }, send: { available: true, reason: null, mode: "owned-conversation" }, open: { ...unavailable, ref: null }, interrupt: unavailable, close: unavailable,
    ordinaryExecution: { state: "unverified", reasonCode: "fixture", reason: "执行前仍须核验。", observedAt: stamp } },
  source: { kind: "session", id: sessionId, revision: null, evidence: "project-record", href: "" }, metadata });


const turn = "turn-3";
const thought = (item: string, text: string, extra: Record<string, unknown> = {}) => ({ id: `native:${item}`, kind: "reasoning", turnId: turn, nativeItemId: item, nativeKind: "reasoning", source: "summary", readable: true, body: text,
  unavailableReason: null, state: "completed", author: { kind: "session", id: null, label: "Agent" }, origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false, ...extra }) as unknown as WorkspaceEntry;
const command = (item: string, text: string, extra: Record<string, unknown> = {}) => timelineTool(item, "Command", text, "completed", { turnId: turn, preview: text, durationMs: 4000, exitCode: 0, occurredAt: stamp, ...extra } as never);
const diff = "@@ -10,3 +10,3 @@\n context\n-const old = 1;\n+const next = 2;\n tail";
const details: Record<string, unknown> = {
  ...Object.fromEntries(["same-1", "same-2", "same-3", "same-4"].map(item => [item, { input: "npm run test:unit", output: "ok 214 tests\nall passed", error: null, resources: [] }])),
  "bad-1": { input: "evoloop work list --limit 3", output: "line a\nline b", error: "boom: unknown flag", resources: [] },
  "edit-1": { input: JSON.stringify([{ path: "src/features/sessions/Composer.tsx", kind: "update", diff }, { path: "docs/frontend/pages/sessions.md", kind: "update", diff: "-a\n+b" }]), output: null, error: null, resources: [] },
  "call-1": { input: JSON.stringify({ id: "1042", view: "full" }), output: JSON.stringify({ title: "任务列表与筛选", state: "进行中" }), error: null, resources: [] },
};

test("steps: repeats merged, thoughts among them, each kind in its own words, details by kind, process words quiet, the running step with its clock and output", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let running = false;
  const began = () => new Date(Date.now() - 8_000).toISOString();
  const finished: WorkspaceEntry[] = [
    timelineMessage("m3", "跑一下测试，再改一下。", { turnId: turn, occurredAt: stamp }),
    timelineAssistant("said-1", "我先跑一遍现有的测试。", { turnId: turn }),
    thought("th-1", "**核对输入与输出**\n\n先看测试挂在哪个参数上。"),
    ...["same-1", "same-2", "same-3", "same-4"].map(item => command(item, "npm run test:unit")),
    thought("th-2", "测试报了错，先看一下 work list 的参数。"),
    command("bad-1", "evoloop work list --limit 3", { state: "failed", exitCode: 7, durationMs: 1200 }),
    timelineTool("edit-1", "File change", "Changed Composer.tsx", "completed", { turnId: turn, nativeKind: "fileChange", durationMs: 600,
      changeTotals: { files: 2, added: 128, removed: 31 }, files: [{ path: "src/features/sessions/Composer.tsx", kind: "update", added: 126, removed: 30 }, { path: "docs/frontend/pages/sessions.md", kind: "update", added: 2, removed: 1 }] } as never),
    timelineTool("call-1", "evoloop/work_show", "evoloop/work_show", "completed", { turnId: turn, nativeKind: "mcpToolCall", durationMs: 300 }),
    timelineTool("web-1", "Web search", "Web search", "completed", { turnId: turn, nativeKind: "webSearch", search: { action: "search", query: "composer draft", queries: null, url: null, pattern: null } } as never),
    thought("th-3", "", { readable: false, unavailableReason: "加密", source: "none" }),
    timelineAssistant("final-1", "改好了，测试都过了。", { turnId: turn }),
  ];
  const liveEntries: WorkspaceEntry[] = [
    timelineMessage(id(8), "再看一下注册页。", { turnId: "turn-9", state: "running" }),
    timelineTool("run-1", "Command", "pnpm test:e2e", "running", { turnId: "turn-9", freshness: "live", preview: "pnpm test:e2e", occurredAt: began(), outputTail: "✓ today page answers a request\n✓ agent page keeps the draft\n○ agent page sends while running\n" } as never),
  ];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null, metadata }, status = 200;
      const item = /\/timeline\/items\/([^/]+)$/.exec(url.pathname)?.[1];
      if (url.pathname === "/api/session") value = { principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "步骤测试项目", createdAt: stamp };
      else if (item && details[decodeURIComponent(item)]) value = { ...[...finished].find(entry => entry.id === decodeURIComponent(item) || (entry as { nativeItemId?: string }).nativeItemId === decodeURIComponent(item)), detail: details[decodeURIComponent(item)] };
      else if (url.pathname.endsWith("/direct-input-capability")) value = { available: false, mode: null, expectedTurnId: null, reasonCode: "DIRECT_STEER_DISABLED", observedAt: stamp };
      else if (url.pathname === `${root}/session-work`) value = { items: [agent(running)], nextCursor: null, observationCursor: "1", metadata,
        totals: { current: 1, historical: 0, unclassified: 0 }, attention: { unansweredQuestions: 0, pendingMessages: 0, pendingAcceptance: null, unclassifiedSessions: 0 } };
      else if (/\/session-work\/[^/]+$/.test(url.pathname)) value = { session: agent(running), observationCursor: "1", currentWork: null, assignments: [], roleTasks: [], queue: [], results: [], questions: [], activity: [],
        resources: { ...resources }, metadata };
      else if (/\/session-work\/[^/]+\/timeline$/.test(url.pathname)) value = timelinePage(`owned:${sessionId}`, { title: "前端实现",
        entries: running ? [...finished, ...liveEntries] : finished,
        turns: [{ id: turn, state: "failed", startedAt: stamp, completedAt: stamp, origin: { kind: "message", id: "m3", taskId: null, taskRevisionId: null, initiatingActorId: "reader" },
          failure: { category: "rate_limit", summary: "额度用完了", message: "usage limit", httpStatus: 429, providerCode: "usage_limit" } } as never,
        ...(running ? [{ id: "turn-9", state: "running", startedAt: began(), completedAt: null, origin: { kind: "message", id: id(8), taskId: null, taskRevisionId: null, initiatingActorId: "reader" } } as never] : [])],
        liveTurns: running ? [{ id: "turn-9", state: "running", startedAt: began(), completedAt: null, origin: { kind: "message", id: id(8), taskId: null, taskRevisionId: null, initiatingActorId: "reader" } } as never] : [], activeTurnId: running ? "turn-9" : null });
      else if (url.pathname.endsWith("/timeline/updates")) value = { cursor: "1", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: running ? "turn-9" : null };
      else if (url.pathname.endsWith("/recovery")) { status = 404; value = { message: "无恢复记录" }; }
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname === `${root}/resident-queues`) value = [];
      else if (url.pathname === `${root}/runtime`) value = { available: true, error: null, allowedCwds: [], grants: [] };
      else if (url.pathname.startsWith(`${root}/work-management/tasks/`)) { status = 404; value = { message: "未登记" }; }
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    try {
      const file = /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname;
      const content = await readFile(join(dist, file));
      res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" });
      res.end(content);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(() => browser.close());

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 800 }, { width: 390, height: 844 }]) {
    running = false;
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const open = async () => {
      await page.goto(`${base}/p/${projectId}/sessions?${new URLSearchParams({ session: `owned:${sessionId}` })}`);
      if (await page.getByLabel("访问令牌").isVisible().catch(() => false)) {
        await page.getByLabel("访问令牌").fill("fixture-token"); await page.getByRole("button", { name: "进入", exact: true }).click();
      }
      await page.getByRole("heading", { name: "前端实现" }).waitFor();
      if (viewport.width < 760) { const talk = page.getByRole("tab", { name: "对话" }); if (await talk.isVisible().catch(() => false)) await talk.click(); }
    };
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `steps-${name}-${viewport.width}.png`) }); };
    // The whole of an element is inside the conversation's visible area, clear of the 回到最新内容 button (list item 9: an opened step is brought into sight).
    const inSight = async (selector: string) => {
      await page.waitForTimeout(500);   // the detail eases open and the list follows it
      return page.locator(".workspace-timeline-scroll").evaluate((box: HTMLElement, wanted: string) => {
        const el = document.querySelector(wanted); if (!el) return "missing";
        const view = box.getBoundingClientRect(), at = el.getBoundingClientRect();
        return at.top >= view.top - 1 && (at.bottom <= view.bottom - 40 || at.top <= view.top + 24) ? "yes" : `no: ${Math.round(at.top - view.top)}..${Math.round(at.bottom - view.top)} of ${Math.round(view.height)}`;
      }, selector);
    };
    // Readable, not faded: opacity 1 and a colour that stands off the background.
    const opaque = async (selector: string) => { await page.waitForTimeout(400); return page.locator(selector).first().evaluate((el: HTMLElement) => {
      let node: HTMLElement | null = el, opacity = 1;
      const faded: string[] = [];
      while (node) { const own = Number(getComputedStyle(node).opacity); if (own < 1) faded.push(`${node.tagName}.${String(node.className).slice(0, 50)}=${own}`); opacity *= own; node = node.parentElement; }
      return faded.length ? faded.join(" | ") : 1;
    }); };
    await open();
    await page.getByText("展开步骤").first().click();
    await page.waitForTimeout(400);   // the card opens over 200ms

    // 1. Four runs of one command are one row; the thoughts stand among the steps; a thought nobody can read has no line.
    const repeat = page.locator("[data-step-repeat='4']");
    await repeat.waitFor();
    assert.equal((await repeat.locator("[data-step-count]").innerText()).trim(), "×4");
    assert.match(await repeat.innerText(), /全过 · 共 16 秒/);
    // The first thought comes before any step and stands on its own line; the second sits among the steps.
    assert.equal(await page.locator("[data-thought], [data-thought-row]").count(), 2, "two readable thoughts, the unreadable one has no line");
    assert.match(await page.locator("[data-thought]").innerText(), /想了.*核对输入与输出/);
    assert.match(await page.locator("[data-thought-row]").innerText(), /想了.*work list/);
    await shot("list");

    // 2. Each kind says its own thing.
    const edit = page.locator("[data-workspace-entry='edit-1']");
    assert.match(await edit.locator("[data-step-delta]").innerText(), /\+128\s+−31/);
    assert.match(await edit.innerText(), /2 个文件/);
    assert.match(await page.locator("[data-workspace-entry='call-1']").innerText(), /查任务/, "a tool call says what it did in words");
    assert.ok(!/evoloop\/work_show/.test(await page.locator("[data-workspace-entry='call-1']").innerText()), "no internal tool name on the row");
    assert.match(await page.locator("[data-workspace-entry='web-1']").innerText(), /搜了\s*「composer draft」/);
    const bad = page.locator("[data-workspace-entry='bad-1']");
    assert.match(await bad.innerText(), /退出码 7 · 1\.2 秒/);
    // A command row is the command itself (the icon says it is one), so a narrow row keeps it; the row's point always shows, at full strength.
    assert.match(await repeat.locator("[data-step-target]").innerText(), /^npm run test:unit$/);
    assert.ok(!/执行命令/.test(await repeat.innerText()), "no 执行命令 label in front of the command");
    assert.ok((await repeat.locator("[data-step-target]").evaluate((el: HTMLElement) => el.getBoundingClientRect().width)) > 80, "the command keeps its room");
    assert.equal(await opaque("[data-step-repeat='4'] [data-step-meta]"), 1, "全过 · 共 16 秒 is not faded");
    // A failed step has a red frame and 看报错.
    assert.ok(await bad.getByRole("button", { name: /看报错/ }).isVisible(), "看报错 on the failed step");

    // 3. The words said on the way are quieter than the conclusion.
    assert.equal(await page.locator("[data-process-words]").count(), 1);
    assert.match(await page.locator("[data-process-words]").innerText(), /我先跑一遍/);

    // 4. A row is a control: a click on the row opens the command (written once, exit code and time first), Enter closes it.
    await repeat.locator("[role=button]").click();
    const cmd = page.locator("[data-command-detail]");
    await cmd.waitFor();
    assert.equal(await cmd.locator("[data-command-line]").count(), 1, "the command is written once");
    assert.match(await cmd.innerText(), /npm run test:unit/);
    assert.equal(await cmd.locator("[data-exit-chip=ok]").count(), 1);
    assert.ok(await cmd.getByRole("button", { name: /自动换行|不换行/ }).isVisible(), "a wrap switch");
    assert.ok(await cmd.getByRole("button", { name: "复制" }).isVisible());
    assert.equal(await opaque("[data-command-detail] pre"), 1, "the output is not faded");
    assert.equal(await inSight("[data-command-detail]"), "yes", "the opened command is in sight");
    await shot("command");
    await repeat.locator("[role=button]").focus();
    await page.keyboard.press("Enter");
    await cmd.waitFor({ state: "detached" });

    // 5. An edit opens as files with red and green lines. The page scrolls the opened step into sight by itself, which is not the reader reading down:
    // the 现在 card above stays as it was, even with a key just pressed in the list. Folding it moves everything under it while it is being pressed.
    const folds = () => page.locator("[data-now-fold]").evaluateAll(all => all.map(el => el.getAttribute("data-now-fold")));
    const folded = await folds();
    assert.ok(folded.length, "the 现在 card is there");
    await page.keyboard.press("Shift");
    await edit.locator("[role=button]").click();
    await page.locator("[data-change-detail]").waitFor();
    assert.equal(await page.locator("[data-file-row]").count(), 2);
    await page.locator("[data-file-row]").first().click();
    await page.locator("[data-diff]").waitFor();
    assert.ok(await page.locator("[data-diff] span").count() >= 5);
    const colors = await page.locator("[data-diff] span").evaluateAll(nodes => nodes.map(node => [node.textContent, getComputedStyle(node).backgroundColor]));
    const plus = colors.find(([text]) => String(text).startsWith("+"))?.[1], minus = colors.find(([text]) => String(text).startsWith("-"))?.[1], plain = colors.find(([text]) => String(text).includes("context"))?.[1];
    assert.ok(plus !== minus && plus !== plain && minus !== plain, `green, red and plain lines differ: ${JSON.stringify([plus, minus, plain])}`);
    assert.equal(await inSight("[data-change-detail]"), "yes", "the opened edit is in sight");
    assert.deepEqual(await folds(), folded, "bringing the opened step into sight does not fold the 现在 card");
    await shot("edit");
    await edit.locator("[role=button]").click();

    // 6. A tool call is what was asked and what came back; the raw data is put away.
    await page.locator("[data-workspace-entry='call-1'] [role=button]").click();
    const call = page.locator("[data-call-detail]");
    await call.waitFor();
    assert.match(await call.locator("[data-call-title]").innerText(), /^查任务$/);
    assert.match(await call.locator("[data-call-asked]").innerText(), /^任务 #1042$/);
    assert.match(await call.locator("[data-call-got]").innerText(), /任务列表与筛选/);
    assert.equal(await call.locator("pre").count(), 0, "the raw data is put away");
    assert.equal(await inSight("[data-call-detail]"), "yes", "the opened call is in sight");
    // What is above the conversation can give way just after (a card folding): the list moves up the page at the same height, and the opened step must
    // not be put back to where the list stood before it was brought into sight. Done by hand here; left to the page's own timing it is a rare race.
    const list = page.locator(".workspace-timeline-scroll");
    await list.evaluate((box: HTMLElement) => {
      box.style.cssText = `flex:none;height:${box.getBoundingClientRect().height}px;min-height:0`;
      for (let part = box.closest(".session-workspace")!.firstElementChild as HTMLElement; !part.contains(box); part = part.nextElementSibling as HTMLElement)
        part.style.cssText = "height:0;min-height:0;padding:0;margin:0;overflow:hidden";
    });
    assert.equal(await inSight("[data-call-detail]"), "yes", "the opened call stays in sight when the page above it moves");
    await list.evaluate((box: HTMLElement) => { for (const part of [box, ...box.closest(".session-workspace")!.children] as HTMLElement[]) part.removeAttribute("style"); });
    await shot("call");
    await call.getByRole("button", { name: "看原始数据" }).click();
    await call.locator("pre").first().waitFor();
    await page.locator("[data-workspace-entry='call-1'] [role=button]").click();

    // 6b. 看报错 opens the failed step on its error lines, in sight.
    await bad.getByRole("button", { name: /看报错/ }).click();
    const failure = bad.locator("[data-tool-detail]");
    await failure.waitFor();
    assert.equal(await failure.locator("[data-detail-tab=error]").getAttribute("aria-selected"), "true", "the error is the first thing shown");
    assert.match(await failure.locator("pre").innerText(), /boom: unknown flag/);
    assert.equal(await inSight("[data-workspace-entry='bad-1'] [data-tool-detail]"), "yes", "the error lines are in sight");
    await shot("error");
    await bad.locator("[role=button]").first().click();

    // 7. A turn that failed says why, in the words the service recorded.
    assert.match(await page.locator("[data-workspace-entry='final-1']").locator("xpath=following::*[contains(., '额度用完了')][1]").innerText().catch(() => ""), /额度用完了/);

    // 8. The step running now has its own clock and the newest lines it printed.
    running = true;
    await open();
    const row = page.locator("[data-workspace-entry='run-1']");
    await row.waitFor();
    // On a slow machine the test reaches this later than a minute after the step began.
    assert.match(await row.locator("[data-step-meta]").innerText(), /^(\d+ 分( \d+ 秒)?|\d+(\.\d)? 秒)$/);
    await page.waitForTimeout(400);
    assert.equal(await inSight("[data-workspace-entry='run-1']"), "yes", "opening the page shows the step running now");
    assert.equal(await row.locator("[data-step-state=running]").count(), 1, "it turns");
    const tail = await page.locator("[data-running-tail]").innerText();
    assert.deepEqual(tail.trim().split("\n"), ["✓ today page answers a request", "✓ agent page keeps the draft", "○ agent page sends while running"]);
    await shot("running");
    assert.deepEqual(errors, []);
    await context.close();
  }
});
