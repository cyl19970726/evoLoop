import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
const dist = resolve(import.meta.dirname, "../dist");

/** What `work` answers within `ms`, or undefined. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  work.catch(() => {});
  try { return await Promise.race([work, new Promise<undefined>(done => { timer = setTimeout(done, ms); })]); }
  finally { clearTimeout(timer); }
}

/**
 * What the page is doing when a click has timed out, for the log of the run: how soon its main thread answers and the longest it was held, how many frames
 * it draws in a second, and what is animating. A click that waits "to be visible, enabled and stable" with no word after it got no two frames, and this says
 * whether the page or the machine held them. Only said: the test fails as it did.
 */
async function pageState(page: any): Promise<string> {
  try {
    const asked = Date.now();
    if (await within(page.evaluate("1"), 10_000) === undefined) return "页面 10 秒没应声";
    const answered = Date.now() - asked;
    // A string, so that nothing the test runner adds to functions goes to the page. The timer ends the counting even when no frame comes; a held thread makes
    // it late, so the time it really took is said. Only tasks over 50ms are reported as holding it.
    const seen = await within<any>(page.evaluate(`new Promise(done => {
      let frames = 0, held = 0;
      const from = performance.now();
      new PerformanceObserver(list => { for (const one of list.getEntries()) held = Math.max(held, one.duration); }).observe({ type: "longtask", buffered: true });
      const count = () => { frames++; requestAnimationFrame(count); };
      requestAnimationFrame(count);
      setTimeout(() => done({ frames, held: Math.round(held), ms: Math.round(performance.now() - from), visible: document.visibilityState,
        animations: document.getAnimations().filter(one => one.playState === "running").map(one => one.animationName || one.constructor.name) }), 1000);
    })`), 5_000);
    return `主线程 ${answered}ms 应声` + (seen ? `，${seen.held ? `最长一次被占住 ${seen.held}ms` : "没有超过 50ms 的占用"}；${seen.ms}ms 里出了 ${seen.frames} 帧；页面 ${seen.visible}；在跑的动画 ${seen.animations.join("、") || "没有"}` : "，但 5 秒没答出帧数");
  } catch (error) {
    return `问不出来：${String((error as Error).message).split("\n")[0]}`;
  }
}

test("the runtime and collaboration account pages have their own navigation and the recovery controls follow configuration", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(resolve(fixtureDir, "server.mjs")).href);
  const { agents, projectId, token } = await import(pathToFileURL(resolve(fixtureDir, "common.mjs")).href);
  const { runtime } = await import(pathToFileURL(resolve(fixtureDir, "team.mjs")).href);
  const { capabilities } = await import(pathToFileURL(resolve(fixtureDir, "configuration.mjs")).href);
  const { tasks } = await import(pathToFileURL(resolve(fixtureDir, "work.mjs")).href);
  const fixture = await startFixtureServer(dist);
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const root = `/p/${projectId}`;
  const apiRoot = `/api/projects/${projectId}/runtime`;
  for (const width of [1440, 390]) {
    const mobile = width === 390;
    for (const configured of [false, true]) {
      const page = await browser.newPage({ viewport: { width, height: mobile ? 844 : 900 }, locale: "zh-CN" });
      page.setDefaultTimeout(12_000);
      const main = page.locator("#workspace-main");
      const spaceLinks = page.locator(mobile ? "[data-shell=tabs] [data-tab-space]" : "[data-shell=sidebar] [data-entry]");
      const rail = page.locator(mobile ? ".mobile-navigation aside" : 'aside[aria-label="项目导航"]');
      const recovery = main.getByRole("button", { name: "受控恢复执行连接", exact: true });
      let available = false, recoveries = 0;
      try {
        // This deployment has the external sync switched on, so 协作回执 is in the account menu (the fixture's own service has it off).
        await page.route(url => url.pathname === `/api/projects/${projectId}/capabilities`, route => { const view = capabilities();
          return route.fulfill({ json: { ...view, items: view.items.map((item: { key: string }) => item.key === "feishu" ? { ...item, state: "configured", reason: null, callerGranted: true, callerReason: null } : item) } }); });
        await page.route(url => url.pathname === apiRoot, route => route.fulfill({ json: {
          ...runtime(), configured, available, error: available ? null : configured ? "执行连接已断开" : null,
        } }));
        await page.route(url => url.pathname === `${apiRoot}/recover`, route => {
          assert.equal(route.request().method(), "POST");
          recoveries++;
          available = true;
          return route.fulfill({ json: { available: true } });
        });
        const open = async (path: string) => {
          await page.goto(`${fixture.base}${path}`);
          const field = page.getByLabel("访问令牌");
          await Promise.race([field.waitFor(), main.waitFor()]);
          if (await field.isVisible()) {
            await field.fill(token);
            await page.getByRole("button", { name: "进入", exact: true }).click();
          }
        };
        const assertStandalone = async (managed: boolean) => {
          // The phone's tab bar has the three spaces; the sidebar has its entries (eight with 知识空间). None is the page the reader is on.
          const marks = await spaceLinks.evaluateAll((links: Element[]) => links.map(link => link.getAttribute("aria-current")));
          assert.ok(marks.length >= (mobile ? 3 : 7) && marks.every(mark => mark === null), `${width}: no space or entry is highlighted (${JSON.stringify(marks)})`);
          if (mobile) await page.getByRole("button", { name: "打开项目导航" }).click();
          else if (await page.locator("[data-shell=frame]").getAttribute("data-rail") !== "shown")
            await page.getByRole("button", { name: "展开项目导航" }).click();
          await rail.locator("[data-nav-group]").first().waitFor({ state: "attached" });
          assert.equal(await rail.locator("[data-today-rail]").count(), 0);
          if (managed) await rail.getByRole("link", { name: "运行总览与新建", exact: true }).waitFor();
          else assert.equal(await rail.getByRole("navigation", { name: "受管智能体" }).count(), 0);
          if (mobile) await page.getByRole("button", { name: "关闭导航", exact: true }).click().catch(async (error: Error) => {
            const state = `点不到“关闭导航”时的页面：${await pageState(page)}`;
            console.log(state);
            // The runs that repeat a test show the error's stack alone, and only its first lines: the line goes right under the first.
            const [first, ...rest] = String(error.stack).split("\n");
            error.stack = [first, state, ...rest].join("\n");
            throw error;
          });
        };

        await open(`${root}/runtime`);
        await main.getByRole("heading", { name: "运行与接入", exact: true }).waitFor({ state: "attached" });
        await assertStandalone(true);
        if (configured) {
          await recovery.click();
          await main.getByText(/执行服务已接通。/).waitFor();
          assert.equal(recoveries, 1);
        } else {
          await main.getByText("执行服务尚未配置。", { exact: true }).waitFor();
          assert.equal(await recovery.count(), 0, "unconfigured runtime has no recovery action");
        }

        available = false;
        const taskPath = `${root}/tasks/${tasks.t1.id}?tab=runtime`;
        await open(taskPath);
        const runTab = main.getByRole("tab", { name: /^运行与关联/, selected: true });
        await runTab.waitFor();
        if (configured) {
          await recovery.waitFor();
          assert.equal(await recovery.isEnabled(), true, "the Task also offers recovery for a configured disconnected service");
        } else {
          await main.getByText("执行服务尚未配置", { exact: true }).waitFor();
          assert.equal(await recovery.count(), 0, "the Task hides recovery when there is no configured service");
        }
        await page.getByRole("button", { name: mobile ? "我的：账号与设置" : "设置与账号", exact: true }).click();
        await page.getByRole("menuitem", { name: /^协作回执/ }).click();
        await main.getByRole("heading", { name: "协作回执", exact: true }).waitFor({ state: "attached" });
        await assertStandalone(false);
        await page.goBack();
        await runTab.waitFor();
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, taskPath);

        if (configured) {
          const sessionPath = `${root}/runtime?session=${agents.dev.sessionId}`;
          await open(sessionPath);
          const conversation = main.getByRole("link", { name: "在团队空间打开对话与活动", exact: true });
          await conversation.click();
          const back = main.getByRole("link", { name: "返回运行与接入", exact: true });
          assert.equal(await back.getAttribute("href"), sessionPath);
          await back.click();
          await conversation.waitFor();
        }
      } finally { await page.close(); }
    }
  }
});
