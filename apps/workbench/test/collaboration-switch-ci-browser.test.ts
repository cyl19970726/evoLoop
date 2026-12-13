// Built-app regression: 协作回执 follows the deployment's own switch (shared/collaborationSwitch.ts). Over the screenshot fixture, whose service has
// the external sync off: the account menu has no such entry, 项目设置 › 当前能力 has no such row, 结果未知的操作 does not link to it, and the old address
// opens a plain notice that never names the product. With the same fixture answering "switched on", the entry, the row, the link and the page
// are all there as before.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("协作回执 takes a place only where the deployment has the external sync switched on", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const { capabilities } = await import(pathToFileURL(`${frontend}/fixture/configuration.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;
  assert.deepEqual(capabilities().items.filter((item: any) => item.key === "feishu").map((item: any) => item.reason), ["feishu_disabled"], "the fixture's service has the sync off");

  const open = async (path: string, width: number, on: boolean) => {
    const context = await browser.newContext({ viewport: { width, height: width < 760 ? 844 : 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    if (on) await page.route(/\/api\/projects\/[^/]+\/capabilities(\?.*)?$/, (route: any) => {
      const view = capabilities();
      return route.fulfill({ json: { ...view, items: view.items.map((item: any) => item.key === "feishu" ? { ...item, state: "configured", reason: null, callerGranted: true, callerReason: null } : item) } });
    });
    await page.goto(`${fixture.base}${path}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("main").waitFor({ timeout: 30_000 });
    return { page, context, errors };
  };
  const menuLabels = async (page: any, width: number) => {
    await page.getByRole("button", { name: width < 760 ? "我的：账号与设置" : "设置与账号" }).click();
    const menu = page.getByRole("menu");
    await menu.locator("[data-menu-version]").getByText(/构建/).waitFor(); // the menu's own reads are back
    const labels = await menu.getByRole("menuitem").evaluateAll((items: Element[]) => items.map(item => (item.querySelector("[data-menu-label]") ?? item).textContent?.trim() ?? ""));
    await page.keyboard.press("Escape");
    return labels;
  };

  for (const width of [1440, 390]) {
    // Off (the fixture as it is): no entry, no row, no link; the old address says so without naming the product.
    {
      const { page, context, errors } = await open(`${root}/settings`, width, false);
      const capabilityList = page.locator("[data-capability]");
      await capabilityList.first().waitFor({ state: "attached" });
      const keys = await capabilityList.evaluateAll((rows: Element[]) => rows.map(row => row.getAttribute("data-capability")));
      assert.ok(keys.includes("wechat") && !keys.includes("feishu"), `${width}: 当前能力 lists the others and not the sync (${keys.join(", ")})`);
      assert.doesNotMatch(await page.locator("body").innerText(), /飞书/, `${width}: 项目设置 never names it`);
      const labels = await menuLabels(page, width);
      assert.deepEqual(labels.slice(0, 3), ["项目设置", "运行与接入", "微信连接"], `${width}: the menu's pages`);
      assert.ok(!labels.includes("协作回执"), `${width}: no 协作回执 in the menu`);
      assert.deepEqual(errors, []); await context.close();
    }
    {
      const { page, context, errors } = await open(`${root}/operations`, width, false);
      await page.getByText("发给智能体的消息").first().waitFor();
      assert.equal(await page.locator("#workspace-main").getByText("协作回执").count(), 0, `${width}: 结果未知的操作 does not send the reader there`);
      assert.doesNotMatch(await page.locator("body").innerText(), /飞书/, `${width}: 结果未知的操作 never names it`);
      assert.deepEqual(errors, []); await context.close();
    }
    {
      const { page, context, errors } = await open(`${root}/collaboration`, width, false);
      const gate = page.locator("[data-collaboration-gate=off]");
      await gate.getByText("这个部署没有开启任务的外部同步").waitFor();
      assert.equal(await gate.getByRole("link", { name: "回到今天" }).getAttribute("href"), `${root}/overview`);
      assert.doesNotMatch(await page.locator("body").innerText(), /飞书|找不到这个页面/, `${width}: the old address opens, and names nothing`);
      assert.ok(!(await menuLabels(page, width)).includes("协作回执"), `${width}: being on the address does not bring the entry back`);
      assert.deepEqual(errors, []); await context.close();
    }
    // On: everything is where it was.
    {
      const { page, context, errors } = await open(`${root}/settings`, width, true);
      await page.locator('[data-capability="feishu"]').waitFor({ state: "attached" });
      assert.match(await page.locator('[data-capability="feishu"]').innerText(), /本项目已配置/);
      assert.deepEqual((await menuLabels(page, width)).slice(0, 4), ["项目设置", "运行与接入", "微信连接", "协作回执"], `${width}: switched on, the entry is back`);
      assert.deepEqual(errors, []); await context.close();
    }
    {
      const { page, context, errors } = await open(`${root}/operations`, width, true);
      const link = page.locator("#workspace-main").getByRole("link", { name: /协作回执/ });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), `${root}/collaboration`);
      assert.deepEqual(errors, []); await context.close();
    }
    {
      const { page, context, errors } = await open(`${root}/collaboration`, width, true);
      await page.locator(".collaboration-page").getByRole("heading", { name: "协作回执", exact: true }).waitFor();
      assert.equal(await page.locator("[data-collaboration-gate]").count(), 0, `${width}: the page itself, not the notice`);
      assert.deepEqual(errors, []); await context.close();
    }
  }
});
