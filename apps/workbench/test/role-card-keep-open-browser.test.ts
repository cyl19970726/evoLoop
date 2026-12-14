// Built-app fixture: saving the runtime form must not collapse the Role card. Runs only with a Playwright module.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(import.meta.dirname, "../dist");
const projectId = "30000001-0000-4000-8000-000000000001", roleId = "30000002-0000-4000-8000-000000000002";
const stamp = "2026-10-25T00:00:00.000Z";
const proposal = { title: "真实功能开发职责", roleClass: "business", templateKey: "functional-development", goal: "g", independentResponsibility: "r",
  ownerScope: "项目", inputs: ["任务"], writableAssets: [], deliverables: ["交付"], triggers: ["分派"], workflow: "w", handoffBoundary: "b",
  evidence: [], alternatives: [], firstTaskId: roleId, baseline: "旧", expectedEffect: "可用", costLimit: "有限", trialDays: 7, reviewAtUtc: stamp, exitCriteria: "c" };

test("role card shows accepted vs delivered descriptions and keeps the role selected after saving runtime settings", { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  let version = 2, revision = 0, accepted = 2, delivered = 2;
  let roleState = "trial";
  const role = () => ({ projectId, id: roleId, version, currentRevisionId: roleId, state: roleState, proposal, proposedBy: "r", createdAtUtc: stamp, trialStartedAtUtc: stamp, reviewAtUtc: stamp, mergeTargetRoleId: null });
  const runtime = () => ({ projectId, roleId, binding: revision ? { projectId, roleId, revision, provider: "codex", skills: { project: true, personal: true, builtin: true, add: [], remove: [] }, actorId: "a", reason: "x", operationId: null, createdAtUtc: stamp } : null,
    roleDescriptions: [{sessionId: "sample", name: "执行会话", currentVersion: accepted, deliveredVersion: delivered, deliveredAt: stamp}],
    history: [], provider: "codex", providerSource: "default", availableProviders: ["codex"], providerAvailable: true,
    selection: { project: true, personal: true, builtin: true, add: [], remove: [] }, selectionSource: "default", workDirectory: { cwd: "/w", source: "grant" },
    skillsReportedBy: "files", plugins: [], mcpServers: [], missing: [], notes: [], observedAtUtc: stamp, skills: [] });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1"); const root = `/api/projects/${projectId}`;
    if (url.pathname.startsWith("/api/")) {
      let value: unknown = { items: [], nextCursor: null };
      if (url.pathname === "/api/session") value = { principal: { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "p", createdAt: stamp };
      else if (url.pathname === `${root}/roles`) value = { items: [role()], nextCursor: null };
      else if (url.pathname === `${root}/roles/${roleId}/runtime`) value = runtime();
      else if (url.pathname === "/api/commands" && req.method === "POST") {
        const body = JSON.parse(await new Promise<string>(done => { let text = ""; req.on("data", chunk => { text += chunk; }); req.on("end", () => done(text)); })) as { operationId: string };
        version += 1; revision += 1; value = { status: "applied", operationId: body.operationId, entityId: roleId };
      }
      else if ([`${root}/role-templates`].includes(url.pathname)) value = { templates: [], roles: [], nextCursor: null };
      else if (url.pathname.endsWith("/hosts") || url.pathname.endsWith("/bindings")) value = [];
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    const file = join(dist, /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    try { const body = await readFile(file); res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extname(file)] ?? "application/octet-stream" }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r)); t.after(() => server.close());
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage();
  // The old address still opens 职责; the directory selects the Role, whose runtime and skills are under 可以查的.
  const directory = page.getByRole("navigation", { name: "职责目录" });
  async function openRole() {
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/p/${projectId}/runtime?view=roles`);
    await page.getByLabel("访问令牌").fill("fixture-token");
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await directory.getByRole("link", { name: /真实功能开发职责/ }).click();
    await page.locator(`#role-${roleId}`).waitFor();
    // Runtime and skills are folded under 可以查的 on the duty's page.
    await page.locator(`#role-${roleId}`).locator("summary", { hasText: "运行时与 skill" }).click();
  }
  await openRole();
  const panel = page.getByRole("region", { name: "运行时与 skill" });
  const delivery = panel.getByRole("region", {name: "职责说明送达情况"});
  const capture = async (name: string) => {
    const dir = process.env.EVOLOOP_ROLE_NOTICE_SCREENSHOT_DIR;
    if (dir) {
      await mkdir(dir, {recursive: true});
      await panel.screenshot({path: join(dir, name + ".png")});
    }
  };
  await delivery.getByText("执行会话").waitFor();
  assert.equal(await delivery.locator("time").getAttribute("datetime"), stamp);
  roleState = "candidate"; version = 3;
  await openRole();
  await delivery.getByText(/已送达第 2 版/).waitFor();
  assert.equal(await delivery.getByText(/待送达/).count(), 0);
  await capture("candidate");
  roleState = "trial"; version = 4; accepted = 4;
  await panel.getByRole("button", {name: "重新读取"}).click();
  await delivery.getByText("待送达第 4 版").waitFor();
  await delivery.getByText(/已送达第 2 版/).waitFor();
  await capture("accepted");
  delivered = 4;
  await panel.getByRole("button", {name: "重新读取"}).click();
  await delivery.getByText(/已送达第 4 版/).waitFor();
  assert.equal(await delivery.getByText(/待送达/).count(), 0);
  await capture("delivered");
  await panel.getByRole("button", { name: "绑定运行时并选择 skill" }).click();
  await panel.getByLabel(/理由/).fill("首次绑定");
  await panel.getByRole("button", { name: "绑定职责运行时" }).click();
  await panel.getByText("回读到第 1 次修订").waitFor();
  // Saving must not deselect the Role (#225): the address, the directory entry and the detail all keep it.
  assert.equal(new URL(page.url()).searchParams.get("role"), roleId);
  assert.equal(await directory.getByRole("link", { name: /真实功能开发职责/ }).getAttribute("aria-current"), "page");
  assert.equal(await page.locator(`#role-${roleId}`).isVisible(), true);
});
