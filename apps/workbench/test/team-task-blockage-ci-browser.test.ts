import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const browserModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ?? process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
const screenshots = process.env.EVOLOOP_TEAM_BLOCKAGE_SCREENSHOT_DIR;
const fixturePath = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("the team card explains task prerequisites separately from session alerts", {
  skip: !required && !browserModule && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench",
}, async t => {
  assert.ok(browserModule);
  const { chromium } = (await import(pathToFileURL(browserModule).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(join(fixturePath, "server.mjs")).href);
  const { projectId, token, agentKey, agents, id, NOW } = await import(pathToFileURL(join(fixturePath, "common.mjs")).href);
  const { tasks } = await import(pathToFileURL(join(fixturePath, "work.mjs")).href);
  const { teamTaskBlockageIndex } = await import(pathToFileURL(join(fixturePath, "team.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const api = `**/api/projects/${projectId}`;
  const reason = "一条消息启动结果未知，恢复闸门挡住后续消息";

  for (const [width, height] of [[1440, 900], [390, 844]] as const) await t.test(`${width} CSS px`, async () => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(NOW));
      let scenario: "clear" | "attention" | "unread" = "clear";
      await page.route(`${api}/work-management/index?view=tasks&*`, route => route.fulfill({ json: teamTaskBlockageIndex() }));
      await page.route(`${api}/session-work?*`, async route => {
        const response = await route.fetch();
        const directory = await response.json();
        const items = directory.items.map((person: { key: string }) => scenario === "attention" && person.key === agentKey("docs")
          ? { ...person, dispatch: { usable: false, reasons: [{ code: "NATIVE_THREAD_UNAVAILABLE", reason: "原生会话未就绪" }] } }
          : person);
        await route.fulfill({ response, json: { ...directory, items } });
      });
      await page.route(`${api}/decisions-for-me`, route => {
        const changed = scenario === "attention";
        if (scenario === "unread") return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "读取暂不可用" } } });
        return route.fulfill({ json: { items: [], observedAt: NOW, sessionAttention: changed ? [{
          id: id(990), sessionId: agents.docs.sessionId, reason, startedAt: NOW, causeMessageId: id(991), nextStep: "核对原消息",
        }] : [] } });
      });
      const open = async () => {
        await page.goto(`${fixture.base}${root}/team`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
      };
      const main = page.locator("[data-team-page]");
      const person = main.locator("[data-team-person]").filter({ has: page.locator(`a[href="${root}/sessions?session=${encodeURIComponent(agentKey("dev"))}"]`) });
      const blocked = person.locator("[data-team-task]").filter({ has: page.getByRole("link", { name: tasks.t4.title, exact: true }) });
      const current = person.locator('[data-team-task="doing"]').getByRole("link", { name: tasks.t2.title, exact: true });
      const capture = async (label: string, card: typeof person) => {
        if (!screenshots) return;
        await card.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(screenshots, `team-${label}-${width}.png`), animations: "disabled" });
      };

      await open();
      await blocked.waitFor();
      await capture("blocked", person);
      assert.equal(await person.getAttribute("data-state"), "doing");
      await current.waitFor();
      await main.getByRole("link", { name: "手上 2 项", exact: true }).waitFor();
      assert.equal(await main.locator("[data-team-person][data-state=stopped]").count(), 0);
      assert.equal(await main.getByText("会话提醒这次没有读到。", { exact: true }).count(), 0);
      assert.doesNotMatch(await main.locator('[data-team-tile="现在"]').innerText(), /个停住了/);
      assert.match(await blocked.innerText(), /任务受阻[\s\S]*等待前置任务/);
      const dependency = blocked.getByRole("link", { name: tasks.t2.title, exact: true });
      assert.equal(await dependency.getAttribute("href"), `${root}/tasks/${tasks.t2.id}`);
      await dependency.click();
      await page.waitForURL(`**/tasks/${tasks.t2.id}`);
      await page.getByRole("heading", { name: tasks.t2.title, exact: true }).waitFor();

      scenario = "attention";
      await open();
      await blocked.waitFor();
      const stopped = main.locator('[data-team-person][data-state="stopped"]');
      await stopped.waitFor();
      assert.equal(await stopped.count(), 1);
      await stopped.getByText(reason, { exact: false }).waitFor();
      await stopped.getByText("原生会话未就绪", { exact: false }).waitFor();
      await stopped.getByText("会话停住了", { exact: true }).waitFor();
      assert.equal(await person.getAttribute("data-state"), "doing");
      assert.match(await main.locator('[data-team-tile="现在"]').innerText(), /1 个停住了/);
      await capture("session-attention", stopped);

      scenario = "unread";
      await open();
      await blocked.waitFor();
      await main.getByText("会话提醒这次没有读到。", { exact: true }).waitFor({ timeout: 12000 });
      assert.equal(await main.getByText(reason, { exact: false }).count(), 0);
      assert.equal(await main.locator("[data-team-person][data-state=stopped]").count(), 0);
      await capture("attention-unread", main.locator("#team-flagged-block"));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    } finally {
      await context.close();
    }
  });
});
