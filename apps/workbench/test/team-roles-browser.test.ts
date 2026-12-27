// Opt-in built-app regression: build workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE.
// 职责 and 运行与接入: the directory selects a Role whose detail fills the center and whose trial facts, runtime and
// skills fill the right column; decisions, external chats and history read and write from there. 运行与接入 lists the
// managed agents, names every close blocker, sends a close only when none is found, and old runtime links land in
// their new place. Screenshots at 1440 / 1024 / 390 with EVOLOOP_TEAM_ROLES_SCREENSHOT_DIR.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { initialRoleTemplates } from "@evoloop/contracts/roles";

// The browser to drive: the same variable as every other browser test (none downloads a browser).
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_TEAM_ROLES_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "35000001-0000-4000-8000-000000000001";
const id = (n: number) => `35000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = "2026-11-09T08:00:00.000Z";
const proposal = (title: string, roleClass: "business" | "system") => ({ title, roleClass, goal: `${title}的目标`, independentResponsibility: "需要持续判断交付边界",
  ownerScope: "前端页面", inputs: ["任务", "设计文档"], writableAssets: ["apps/workbench"], deliverables: ["页面"], triggers: ["任务分派"], workflow: "读、改、验证、交付",
  handoffBoundary: "后端接口归后端职责", evidence: [{ kind: "rework", observation: "三次返工", sourceRef: "task://1", observedAtUtc: stamp },
    { kind: "effect", observation: "返工减少", sourceRef: "task://2", observedAtUtc: stamp }, { kind: "cost", observation: "两个工作日", sourceRef: "task://3", observedAtUtc: stamp }],
  alternatives: [{ kind: "method", assessment: "不足", estimatedCost: "低" }, { kind: "knowledge", assessment: "不足", estimatedCost: "低" },
    { kind: "another-instance", assessment: "无实例", estimatedCost: "中" }, { kind: "temporary-assignment", assessment: "不持续", estimatedCost: "中" }],
  firstTaskId: id(90), baseline: "每周返工三次", expectedEffect: "每周不超过一次", costLimit: "两周", trialDays: 14, reviewAtUtc: stamp, exitCriteria: "返工未减少" });
// The one still waiting keeps a review date ahead of the wall clock: past it the service refuses an accept, and the page does not offer one.
const ahead = new Date(Date.now() + 5 * 86_400_000).toISOString();
const role = (n: number, title: string, state: string, roleClass: "business" | "system") => ({ projectId, id: id(n), version: 3, currentRevisionId: id(n),
  state, proposal: proposal(title, roleClass), proposedBy: "lead", createdAtUtc: stamp, trialStartedAtUtc: state === "candidate" ? null : stamp, reviewAtUtc: state === "candidate" ? ahead : stamp, mergeTargetRoleId: null });
const roles = [role(1, "前端实现", "trial", "business"), role(2, "测试验收", "candidate", "business"), role(3, "统筹", "active", "system")];
const session = (n: number, state: string) => ({ projectId, id: id(n), roleId: id(1), cwd: "/work/repo", authorizationScope: "前端任务", model: "gpt-6-sol",
  sandbox: "danger-full-access", approvalPolicy: "never", state, version: 4, nativeThreadId: "thread", nativeSessionId: "native", operationId: id(n + 50),
  actorId: "lead", createdAt: stamp, updatedAt: stamp });
const sessions = [session(11, "ready"), session(12, "ready")];
const deliveryLines = [
  { sessionId: id(11), name: "前端甲", currentVersion: 3, deliveredVersion: 3, deliveredAt: stamp, lastWorkedAt: stamp, lastWorkedKind: "message", lastWorkedVersion: 3, sameTextAsRole: true },
  { sessionId: id(12), name: "前端乙", currentVersion: 3, deliveredVersion: null, deliveredAt: null, lastWorkedAt: null, lastWorkedKind: null, lastWorkedVersion: null, sameTextAsRole: true },
];
const runs = [{ projectId, id: id(21), taskId: id(90), taskRevisionId: id(91), basisSetId: id(92), sessionId: id(11), operationId: id(21), input: "做", inputHash: "a",
  state: "running", version: 2, nativeTurnId: "turn", interruptRequested: false, resultSummary: null, actorId: "lead", createdAt: stamp, updatedAt: stamp }];
const runtimeView = { projectId, roleId: id(1), binding: null, history: [], provider: "codex", providerSource: "default", availableProviders: ["codex"], providerAvailable: true,
  selection: { project: true, personal: false, builtin: true, add: [], remove: [] }, selectionSource: "default", workDirectory: { cwd: "/work/repo", source: "grant" },
  skills: [{ name: "evoloop-workflow", source: "evoloop", selected: true, reason: "business", description: "Use the evoLoop business CLI to take an authorized project assignment through fixed evidence.", location: ".agents/skills/evoloop-workflow", contentHash: null, delivery: "role_context" }],
  missing: [], skillsReportedBy: "files", plugins: [], mcpServers: [], notes: [], observedAtUtc: stamp };
const grant = { projectId, actorId: "lead", roleId: id(1), authorizationScope: "前端任务", cwd: "/work/repo", sandbox: "danger-full-access", approvalPolicy: "never", networkAccess: true, models: ["gpt-6-sol"] };

test("职责 and 运行与接入 read and write in the shell layout, and old runtime links land in place", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const commands: Array<Record<string, unknown>> = [];
  let available = true, recovered = 0, firstSessionClosed = false;
  // Later in the test: a reader who may write but not review, and a Role list with a second page that fails once.
  let permissions = ["task", "document", "session", "management"], paged = false, failNextPage = true, human = true;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      const scoped = req.headers.authorization === "Bearer scoped-token";
      let value: unknown = { items: [], nextCursor: null };
      // A person reads the page first: a decision (决定是否试行) needs a human identity or an explicit decision grant (hasDecisionAuthority); the second
      // reader below is an agent identity without that grant.
      if (url.pathname === "/api/session") value = { principal: { actorId: scoped ? "reader" : "lead", identityKind: human ? "human" : "agent", decisions: false, projectIds: [projectId],
        ...(scoped ? { permissions: ["session"], sessionIds: [id(99)] } : { permissions }) }, capabilities: {} };
      // Agents are named by their registered profile (never by the identifier's first characters).
      else if (url.pathname.startsWith(`${root}/session-work/`) && url.pathname.endsWith("/profile")) {
        const sessionKey = decodeURIComponent(url.pathname.split("/").at(-2)!);
        value = { projectId, sessionKey, displayName: sessionKey === `owned:${id(11)}` ? "前端甲" : "前端乙", version: 1, updatedAt: stamp };
      }
      // An agent is named from its directory record (agentDisplayName), with the registered name.
      else if (url.pathname.startsWith(`${root}/session-work/`) && url.pathname.split("/").length === 6) {
        const sessionKey = decodeURIComponent(url.pathname.split("/").at(-1)!);
        // The snapshot's session carries its target, as the service sends it (the page refuses a snapshot without one).
        value = { session: { key: sessionKey, kind: "owned", target: { kind: "owned", sessionId: sessionKey.slice("owned:".length) }, title: "前端", roles: [],
          profile: { displayName: sessionKey === `owned:${id(11)}` ? "前端甲" : "前端乙" } },
          observationCursor: "0", currentWork: null };
      }
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        let body = ""; for await (const chunk of req) body += String(chunk);
        const command = JSON.parse(body) as Record<string, unknown>; commands.push(command);
        value = { status: "applied", operationId: command.operationId, entityId: command.roleId ?? command.sessionId ?? command.linkId };
      }
      else if (url.pathname === root) value = { id: projectId, title: "团队深化项目", createdAt: stamp };
      else if (url.pathname === `${root}/roles` && url.searchParams.get("cursor") === "page-2") {
        if (failNextPage) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ message: "下一页暂不可读" })); return; }
        value = { items: [role(4, "第二页职责", "active", "business")], nextCursor: null };
      }
      else if (url.pathname === `${root}/roles`) value = { items: roles, nextCursor: paged ? "page-2" : null };
      else if (url.pathname === `${root}/role-templates`) value = { templates: initialRoleTemplates.map(item => item.key === "functional-development"
        ? { ...item, state: "established", roleIds: [id(1)] } : { ...item, state: "not-established", roleIds: [] }), roles: [{ ...roles[0], proposal: { ...roles[0]!.proposal, templateKey: "functional-development" } }], nextCursor: null };
      else if (url.pathname === `${root}/roles/${id(1)}/hosts`) value = [];
      else if (url.pathname === `${root}/domains`) value = [];
      else if (url.pathname === `${root}/roles/${id(1)}/runtime`) value = runtimeView;
      else if (url.pathname === `${root}/roles/${id(1)}/revisions`) value = [{ projectId, roleId: id(1), id: id(31), version: 3, state: "trial", proposal: roles[0]!.proposal, actorId: "lead", reason: "接受有限试行", createdAtUtc: stamp, reviewAtUtc: stamp, mergeTargetRoleId: null }];
      else if (url.pathname === `${root}/roles/${id(1)}/reviews`) value = [];
      // The live standing: who accepted the text in force, which version each agent has and last worked with, the work of the window.
      else if (url.pathname === `${root}/roles/${id(1)}/standing`) value = { projectId, roleId: id(1), windowDays: 7, sinceUtc: stamp,
        effective: { revisionId: id(31), version: 3, state: "trial", decision: "accept-trial", actorId: "lead", reason: "证据充分，先试两周", atUtc: stamp }, pending: null,
        sessionScope: scoped ? "restricted" : "project", sessions: scoped ? [] : deliveryLines.slice(firstSessionClosed ? 1 : 0),
        closedSessions: !scoped && firstSessionClosed ? deliveryLines.slice(0, 1) : [],
        evidence: { firstTask: { id: id(90), title: "首项任务", state: "in_progress" }, tasks: { in_progress: 1, todo: 1 }, runs: scoped ? {} : { completed: 2, failed: 1 },
          deliveries: scoped ? { count: 0, tasks: 0, reworkedTasks: 0, used: 0 } : { count: 2, tasks: 2, reworkedTasks: 0, used: 1 } } };
      else if (url.pathname === `${root}/roles/${id(3)}/standing`) value = { projectId, roleId: id(3), windowDays: 7, sinceUtc: stamp,
        effective: { revisionId: id(33), version: 3, state: "active", decision: "activate", actorId: "lead", reason: "持续职责", atUtc: stamp }, pending: null,
        sessionScope: scoped ? "restricted" : "project", sessions: [], closedSessions: [],
        evidence: { firstTask: null, tasks: {}, runs: {}, deliveries: { count: 0, tasks: 0, reworkedTasks: 0, used: 0 } } };
      else if (url.pathname === `${root}/roles/${id(2)}/standing`) value = { projectId, roleId: id(2), windowDays: 7, sinceUtc: stamp, effective: null,
        pending: { revisionId: id(41), version: 3, state: "candidate", proposedBy: "lead", proposedAtUtc: stamp, reason: "proposed", deferred: null }, sessions: [],
        evidence: { firstTask: null, tasks: {}, runs: {}, deliveries: { count: 0, tasks: 0, reworkedTasks: 0, used: 0 } } };
      else if (url.pathname === `${root}/roles/${id(2)}/revisions`) value = [{ projectId, roleId: id(2), id: id(41), version: 3, state: "candidate", proposal: roles[1]!.proposal, actorId: "lead", reason: "proposed", createdAtUtc: stamp, reviewAtUtc: stamp, mergeTargetRoleId: null }];
      else if (url.pathname === `${root}/roles/${id(1)}/handoffs`) value = [{ projectId, id: id(32), roleId: id(1), kind: "task", sourceRef: id(90), targetRoleId: id(3), observedTaskVersion: 2, state: "prepared", preparedAtUtc: stamp, acknowledgedAtUtc: null }];
      else if (url.pathname === `${root}/roles/${id(1)}/bindings`) value = [{ projectId, id: id(33), roleId: id(1), sessionId: id(11), roleRevisionId: id(31), actorId: "lead", note: "主承载", createdAtUtc: stamp }];
      else if (url.pathname.startsWith(`${root}/roles/`)) value = roles.find(item => url.pathname.endsWith(item.id)) ?? [];
      else if (url.pathname === `${root}/runtime`) value = { available, error: available ? null : "执行服务未连接", allowedCwds: [], grants: [grant] };
      else if (url.pathname === `${root}/runtime/recover` && req.method === "POST") { recovered += 1; available = true; value = { available: true }; }
      else if (url.pathname === `${root}/runtime/models`) value = { status: "available", models: ["gpt-6-sol"] };
      else if (url.pathname === `${root}/runtime/sessions`) value = sessions;
      else if (url.pathname === `${root}/runtime/runs`) value = runs;
      else if (url.pathname === `${root}/resident-queues`) value = [];
      else if (url.pathname === `${root}/orchestration/status`) value = { state: "active", running: false, busy: false, faults: [], lastError: null };
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    try {
      const path = /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname;
      const body = await readFile(join(dist, path));
      res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(path)] ?? "application/octet-stream" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const noOverflow = () => page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1");

  // An old 职责 link lands on /roles with the Role selected.
  await page.goto(`${base}/p/${projectId}/runtime?view=roles&role=${id(1)}`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  const detail = page.locator(`#role-${id(1)}`);
  await detail.getByRole("heading", { name: "前端实现" }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, `/p/${projectId}/roles?role=${id(1)}`);
  const directory = page.getByRole("navigation", { name: "职责目录" });
  assert.equal(await directory.getByRole("link", { name: /前端实现/ }).getAttribute("aria-current"), "page");
  assert.match(await detail.locator("header").innerText(), /前端实现.*业务职责.*试行中/s);
  // The three questions, at the head: who confirmed it, whether it took effect, whether it stays in effect.
  assert.deepEqual(await detail.locator("[data-tile]").evaluateAll((tiles: HTMLElement[]) => tiles.map(tile => tile.dataset.tile)), ["谁确认的", "有没有生效", "一直生效吗", "回看"]);
  assert.match(await detail.locator("[data-tile=有没有生效]").innerText(), /1 \/ 2[\s\S]*个按第 3 版在做[\s\S]*1 个还没跟上/);
  const took = detail.getByRole("region", { name: "现在谁按哪一版在做" });
  assert.deepEqual(await took.locator("[data-session-line]").evaluateAll((rows: HTMLElement[]) => rows.map(row => row.dataset.sessionLine)), ["undelivered", "current"],
    "the agent that has not received the text comes first");
  await took.getByText("前端甲").waitFor();
  const confirmed = detail.getByRole("region", { name: "这份职责书怎么定下来的" });
  assert.match(await confirmed.locator("[data-confirm-decision]").innerText(), /接受试行[\s\S]*证据充分，先试两周/);
  await confirmed.locator("summary", { hasText: "当初为什么要这项职责" }).click();
  const comparison = confirmed.locator("details").filter({ has: page.locator("summary", { hasText: "当初为什么要这项职责" }) });
  assert.match(await comparison.innerText(), /反复返工.*三次返工/s);
  const instanceOption = comparison.locator("dt").filter({ hasText: /^同职责增实例$/ });
  assert.equal(await instanceOption.count(), 1, "应展示同职责增实例的备选条目");
  assert.equal(await instanceOption.locator("+ dd").innerText(), "无实例；估计成本 中");
  assert.doesNotMatch(await detail.innerText(), /\brework\b|another-instance/, "service values never reach the screen raw");
  const effect = detail.getByRole("region", { name: "在这项职责下做了什么" });
  assert.match(await effect.locator("[data-effect=执行]").innerText(), /3\s*次/);
  // The text as a Role file: read only until 用 YAML 提修订.
  const text = detail.getByRole("region", { name: "职责书" });
  await text.getByRole("tab", { name: "YAML" }).click();
  assert.match(await text.locator("pre").innerText(), /^# 前端实现 · 第 3 版[\s\S]*kind: Role[\s\S]*expectedVersion: 3/);
  // Right column: the trial and what its review compares.
  const side = page.getByRole("complementary", { name: "右栏" });
  await side.getByRole("region", { name: "试行与回看" }).getByText("每周不超过一次").waitFor();
  // 可以查的: runtime and skills, presence, history, folded.
  await detail.locator("summary", { hasText: "运行时与 skill" }).click();
  const runtime = detail.getByRole("region", { name: "运行时与 skill" });
  await runtime.getByText(/Codex · 未绑定/).waitFor();
  // A skill says in Chinese what it is for; its SKILL.md description (English here) is folded under 原文与位置.
  await runtime.getByText(/用 evoLoop 业务命令行承接已授权的工作/).waitFor();
  assert.doesNotMatch(await runtime.innerText(), /Use the evoLoop business CLI/);
  await runtime.locator("summary", { hasText: "原文与位置" }).first().click();
  await runtime.getByText(/^Use the evoLoop business CLI/).waitFor();
  // History on request, with the prepared handoff's confirmation form and the binding's agent link.
  await detail.locator("summary", { hasText: "历次修订" }).click();
  const history = detail.getByRole("region", { name: "修订与交接历史" });
  await history.getByRole("button", { name: "阅读修订与交接历史" }).click();
  await history.getByText("第 3 版 · 试行中").waitFor();
  await history.getByText("未完成任务 · 待接收确认").waitFor();
  assert.equal(await history.getByRole("link", { name: "受管智能体 · 前端甲" }).getAttribute("href"), `/p/${projectId}/runtime?session=${id(11)}`);
  assert.doesNotMatch(await history.innerText(), /受管智能体 35000000/, "the binding names the agent, not its identifier");
  // Register an external chat (a live Role only).
  await detail.locator("summary", { hasText: "承载与业务领域" }).click();
  const presence = detail.getByRole("region", { name: "承载与业务领域" });
  await presence.getByText("尚无已登记的承载或业务领域。").waitFor();
  await presence.getByText("登记已有 Codex 聊天").click();
  await presence.getByLabel("原聊天完整引用").fill("01a158d7-f842-7ca3-9899-ce1efc33c030");
  await presence.getByLabel("理由与依据").fill("人工核对过原聊天");
  await presence.getByRole("button", { name: "登记外部聊天" }).click();
  for (let i = 0; i < 50 && !commands.some(item => item.type === "host.register"); i++) await page.waitForTimeout(50);
  const host = commands.find(item => item.type === "host.register")!;
  assert.deepEqual([host.roleId, host.expectedRoleVersion, (host.host as { ref: string }).ref], [id(1), 3, "codex://threads/01a158d7-f842-7ca3-9899-ce1efc33c030"]);
  if (shots) await page.screenshot({ path: `${shots}/team-role-1440.png`, fullPage: true });

  // A proposal waiting for a decision is the first thing on its page; the decision is sent with the Role's version and a reason.
  await directory.getByRole("link", { name: /测试验收/ }).click();
  const candidate = page.locator(`#role-${id(2)}`);
  await candidate.getByRole("heading", { name: "测试验收", level: 1 }).waitFor();
  const pending = candidate.getByRole("region", { name: "等你定的修订" });
  await pending.getByRole("heading", { name: /提出的新职责/ }).waitFor();
  assert.equal(await candidate.locator("summary", { hasText: "决定是否试行" }).count(), 0, "one place decides");
  await pending.getByRole("radio", { name: "接受" }).click();
  await pending.getByLabel("你的理由（会写进这一版）").fill("证据充分，接受两周试行");
  await pending.getByRole("button", { name: "接受这一版" }).click();
  for (let i = 0; i < 50 && !commands.some(item => item.type === "role.decide"); i++) await page.waitForTimeout(50);
  const decide = commands.find(item => item.type === "role.decide")!;
  assert.deepEqual([decide.roleId, decide.expectedVersion, decide.decision, decide.reason], [id(2), 3, "accept-trial", "证据充分，接受两周试行"]);

  // The way back is 团队 (`/roles` with no duty opens it); the strip's 提一项新职责 opens the overview with the proposal
  // form already open: base templates, every Role, and the form.
  assert.equal(new URL(await page.getByRole("link", { name: "团队", exact: true }).first().getAttribute("href") ?? "", "http://x").pathname, `/p/${projectId}/team`);
  await page.getByRole("navigation", { name: "职责目录" }).getByRole("link", { name: "提一项新职责" }).click();
  await page.getByRole("heading", { name: "职责", exact: true }).waitFor();
  await page.getByRole("region", { name: "提出有证据的职责试行" }).getByLabel("职责名称").waitFor();
  assert.equal(await page.locator("button[aria-pressed]").filter({ hasText: "提出职责试行" }).getAttribute("aria-pressed"), "true");
  const templates = page.getByRole("region", { name: "基础职责" });
  await templates.getByRole("link", { name: "前端实现" }).waitFor();
  assert.equal(await templates.getByRole("listitem").count(), 7);
  if (shots) await page.screenshot({ path: `${shots}/team-roles-overview-1440.png` });

  // 1024: the right column is a drawer that never opens on its own; 390: no horizontal overflow.
  await page.goto(`${base}/p/${projectId}/roles?role=${id(1)}`);
  await page.getByLabel("访问令牌").fill("fixture-token").catch(() => undefined);
  if (await page.getByRole("button", { name: "进入", exact: true }).count()) await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.locator(`#role-${id(1)}`).waitFor();
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole("dialog").count(), 0, "the drawer does not open by itself");
  if (shots) await page.screenshot({ path: `${shots}/team-role-1024.png` });
  await page.getByRole("button", { name: "展开右栏" }).click();
  await page.getByRole("dialog").getByRole("region", { name: "试行与回看" }).waitFor();
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: `${shots}/team-role-1024-drawer.png` });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(`#role-${id(1)}`).waitFor();
  assert.equal(await noOverflow(), true, "no horizontal overflow at 390px on 职责");
  if (shots) await page.screenshot({ path: `${shots}/team-role-390.png`, fullPage: true });

  // 运行与接入: agents listed; the busy one names its blocker; the idle one sends a close.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(hash => { location.hash = hash; }, `/p/${projectId}/runtime`);
  await page.getByRole("heading", { name: "运行与接入", exact: true }).waitFor();
  const agents = page.getByRole("navigation", { name: "受管智能体" });
  await agents.getByRole("link", { name: /前端实现/ }).first().waitFor();
  assert.equal(await page.locator("[data-session-id]").count(), 2);
  await page.locator(`[data-run-id="${id(21)}"]`).waitFor();
  if (shots) await page.screenshot({ path: `${shots}/team-runtime-1440.png`, fullPage: true });
  await page.locator(`[data-session-id="${id(11)}"]`).getByRole("link").click();
  const busy = page.locator(`#runtime-session-${id(11)}`);
  await busy.waitFor();
  const blockers = busy.locator("[data-close-blockers]");
  await blockers.getByText("仍有在途或结果未知的运行（1 项）").waitFor();
  assert.equal(await busy.getByRole("button", { name: "请求关闭受管智能体" }).count(), 0);
  await page.getByRole("complementary", { name: "右栏" }).getByRole("region", { name: "受管智能体" }).getByText("1 项已登记").waitFor();
  if (shots) await page.screenshot({ path: `${shots}/team-agent-1440.png`, fullPage: true });
  assert.equal(await agents.getByText(/35000000/).count(), 0, "the rail names agents, not identifiers");
  await agents.getByRole("link", { name: /前端乙/ }).click();
  const idle = page.locator(`#runtime-session-${id(12)}`);
  await idle.waitFor();
  await idle.getByText(/没有发现在途运行或占用/).waitFor();
  await idle.getByLabel("关闭理由与核对依据").fill("工作已全部交付");
  await idle.getByRole("button", { name: "请求关闭受管智能体" }).click();
  for (let i = 0; i < 50 && !commands.some(item => item.type === "runtime.session.close"); i++) await page.waitForTimeout(50);
  const close = commands.find(item => item.type === "runtime.session.close")!;
  assert.deepEqual([close.sessionId, close.expectedVersion], [id(12), 4]);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await noOverflow(), true, "no horizontal overflow at 390px on 运行与接入");
  if (shots) await page.screenshot({ path: `${shots}/team-agent-390.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Recovering the execution connection when it is down.
  available = false;
  await page.evaluate(hash => { location.hash = hash; }, `/p/${projectId}/runtime`);
  await page.getByRole("button", { name: "读取运行状态" }).click();
  await page.getByRole("button", { name: "受控恢复执行连接" }).click();
  await page.getByText("执行服务已接通。", { exact: false }).waitFor();
  assert.equal(recovered, 1);

  // Old runtime links: a conversation key opens the agents space; a bare id selects the agent here.
  await page.evaluate(hash => { location.hash = hash; }, `/p/${projectId}/runtime?session=owned%3A${id(11)}&tab=queue`);
  await page.waitForURL(url => url.pathname === `/p/${projectId}/sessions`);
  assert.equal(new URL(page.url()).searchParams.get("session"), `owned:${id(11)}`);
  assert.equal(new URL(page.url()).searchParams.get("tab"), "queue");
  await page.evaluate(hash => { location.hash = hash; }, `/p/${projectId}/runtime?session=${id(12)}`);
  await page.locator(`#runtime-session-${id(12)}`).waitFor();

  firstSessionClosed = true;
  const openRole = async (roleId: string, token: string, width: number) => {
    const view = await browser.newPage({viewport: {width, height: 900}});
    view.on("pageerror", error => errors.push(error.message));
    await view.clock.setFixedTime(new Date(stamp));
    await view.goto(`${base}/p/${projectId}/roles?role=${roleId}`);
    await view.getByLabel("访问令牌").fill(token);
    const readback = view.waitForResponse(response => response.url().includes(`/roles/${roleId}/standing?`) && response.ok());
    await view.getByRole("button", {name: "进入", exact: true}).click();
    return {view, standing: await (await readback).json()};
  };
  for (const width of [1440, 390]) {
    const [owner, reader, empty] = await Promise.all([
      openRole(id(1), "fixture-token", width), openRole(id(1), "scoped-token", width), openRole(id(3), "fixture-token", width),
    ]);
    assert.deepEqual(owner.standing.sessions.map((row: {sessionId: string}) => row.sessionId), [id(12)]);
    assert.deepEqual(owner.standing.closedSessions.map((row: {sessionId: string}) => row.sessionId), [id(11)]);
    assert.equal(owner.standing.evidence.deliveries.count, 2);
    assert.equal(reader.standing.sessionScope, "restricted");
    assert.deepEqual([reader.standing.sessions, reader.standing.closedSessions], [[], []]);
    assert.equal(empty.standing.sessionScope, "project");
    await owner.view.locator("[data-tile=有没有生效]").getByText("0 / 1", {exact: true}).waitFor();
    const history = owner.view.locator("summary", {hasText: "已关闭会话的送达记录"});
    await history.click();
    await owner.view.getByRole("table", {name: "已关闭会话收到的版本"}).getByText("前端甲", {exact: true}).waitFor();
    assert.match(await owner.view.locator("[data-session-line=closed]").innerText(), /已关闭.*第 3 版/s);
    const restricted = reader.view.locator("[data-no-sessions]");
    await restricted.getByText("当前权限范围内没有可见的承担会话").waitFor();
    assert.doesNotMatch(await reader.view.locator("[data-duty-page]").innerText(), /前端甲|前端乙|当前还没有智能体担这项职责/);
    await empty.view.locator("[data-no-sessions]").getByText("当前还没有智能体担这项职责").waitFor();
    for (const [scenario, view] of [["closed", owner.view], ["scoped", reader.view], ["empty", empty.view]] as const) {
      assert.equal(await view.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), true);
      if (shots) {
        await view.screenshot({path: `${shots}/role-standing-${scenario}-${width}.png`, fullPage: true});
        const {standing} = scenario === "closed" ? owner : scenario === "scoped" ? reader : empty;
        await writeFile(`${shots}/role-standing-${scenario}-${width}.json`, JSON.stringify(standing, null, 2));
      }
      await view.close();
    }
  }

  // A reader with the management class but no decision authority can propose a Role (role.propose is non-decision)
  // but not decide it.
  permissions = ["management"]; paged = true; human = false;
  const writer = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  writer.on("pageerror", error => errors.push(error.message));
  await writer.goto(`${base}/p/${projectId}/roles?propose=1`);
  await writer.getByLabel("访问令牌").fill("fixture-token");
  await writer.getByRole("button", { name: "进入", exact: true }).click();
  const all = writer.getByRole("region", { name: "全部职责" });
  await all.getByRole("link", { name: /前端实现/ }).waitFor();
  // Loading more reads only the next page; when it fails the Roles already shown stay and the failure is its own.
  await all.getByRole("button", { name: "加载更多职责" }).click();
  await writer.getByText(/下一页职责未读回/).waitFor();
  assert.equal(await all.getByRole("link", { name: /前端实现/ }).count(), 1);
  assert.match(await writer.getByRole("status").filter({ hasText: "职责读于" }).innerText(), /已读 3 项，还有更多/);
  failNextPage = false;
  await all.getByRole("button", { name: "重新加载下一页" }).click();
  await all.getByRole("link", { name: /第二页职责/ }).waitFor();
  assert.equal(await all.getByRole("link", { name: /前端实现/ }).count(), 1);
  // `?propose=1` opened the proposal form already.
  const proposalForm = writer.getByRole("region", { name: "提出有证据的职责试行" });
  await proposalForm.getByLabel("职责名称").waitFor();
  assert.equal(await proposalForm.getByRole("button", { name: "提出职责试行" }).isEnabled(), true, "the management class is enough to propose");
  assert.equal(await proposalForm.getByText("当前身份没有这些对象类别的决定权限。").count(), 0);
  await writer.getByRole("navigation", { name: "职责目录" }).getByRole("link", { name: /测试验收/ }).click();
  const decision = writer.locator(`#role-${id(2)}`).getByRole("region", { name: "等你定的修订" });
  await decision.getByText("当前身份没有这些对象类别的决定权限。").waitFor();
  assert.equal(await decision.getByRole("button", { name: "接受这一版" }).isDisabled(), true, "deciding still needs decision authority");
  assert.deepEqual(errors, []);
});
