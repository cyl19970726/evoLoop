// CI browser test (Task 0f8c7a15, redone for the team page of 2026-12-11): who does what is on 团队 and nowhere else; 运行与接入 says so in one
// sentence with a link; every old address still opens somewhere sensible (统筹安排 and the bare directory open 团队, 复盘 opens in 文档). At 1440x900 and 390x844.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { id, projectId, serve } from "./arrangement-fixture.ts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const shots = process.env.EVOLOOP_ARRANGEMENT_SCREENSHOT_DIR;

test("团队 is the one page that says who does what; 运行与接入 points to it; old links open",
  { skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
    const { base } = await serve(t);
    const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
    const browser = await chromium.launch({ headless: true, executablePath: process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE ?? process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH }); t.after(() => browser.close());
    const errors: string[] = [];
    // Inside the app (a link click), as a reader moves: a reload would drop the token the fixture login keeps in memory.
    const go = (page: import("playwright-core").Page, target: string) => page.evaluate(to => { const link = Object.assign(document.createElement("a"), { href: to }); document.body.append(link); link.click(); link.remove(); }, target);
    const teamFacts = /出了状况的|职责和人|这周分工改了什么|花了多少|冲突与风险|各智能体的安排|安排看板/;
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      const page = await browser.newPage({ viewport: { width, height } });
      page.on("pageerror", error => errors.push(error.message));
      const path = () => new URL(page.url()).pathname + new URL(page.url()).search;
      const teamHeading = () => page.getByRole("heading", { name: "团队", exact: true, level: 1 }).waitFor();

      // 1. The old 统筹安排 address opens 团队, with its blocks; its entry is the one marked.
      await page.goto(`${base}/p/${projectId}/arrangement`);
      await page.getByLabel("访问令牌").fill("fixture-token");
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await teamHeading();
      assert.equal(path(), `/p/${projectId}/team`, "/arrangement opens 团队");
      for (const name of ["出了状况的", "职责和人", "这周分工改了什么", "花了多少"]) await page.getByRole("heading", { name: new RegExp(`^${name}`) }).first().waitFor();
      assert.equal(await page.getByRole("heading", { name: "编排与队列" }).count(), 0, "编排与队列 is not on 团队");
      if (width >= 760) assert.deepEqual(await page.locator("[data-shell=sidebar] a[data-entry][aria-current=page]").evaluateAll((links: Element[]) => links.map(link => link.getAttribute("data-entry"))), ["team"]);
      if (shots) await page.screenshot({ path: `${shots}/team-${width}.png` });

      // 2. 运行与接入: the sentence, the link, and none of the team facts.
      await go(page, `/p/${projectId}/runtime`);
      await page.getByRole("heading", { name: "运行与接入", exact: true }).waitFor({ timeout: 6000 }).catch(async () => assert.fail(`${page.url()} :: ${(await page.locator("body").innerText()).slice(0, 300)} :: ${errors.join(" | ")}`));
      const runtimeRole = page.locator("[data-page-key]:not([hidden]) [data-page-role]");
      assert.match(await runtimeRole.innerText(), /谁在做什么看团队/);
      assert.equal(await runtimeRole.locator("a", { hasText: "团队" }).getAttribute("href"), `/p/${projectId}/team`);
      await page.getByRole("heading", { name: "执行服务" }).first().waitFor();
      assert.doesNotMatch(await page.locator("[data-page-key]:not([hidden])").innerText(), teamFacts, "运行与接入 shows no arrangement");
      await runtimeRole.locator("a", { hasText: "团队" }).click();
      await teamHeading();
      assert.equal(path(), `/p/${projectId}/team`, "the sentence's link opens 团队");

      // 3. Old addresses: each opens (no 404) and lands where it belongs.
      for (const old of ["sessions", "roles"]) {
        await go(page, `/p/${projectId}/${old}`);
        await teamHeading();
        assert.equal(path(), `/p/${projectId}/team`, `/${old} with nothing chosen opens 团队`);
      }
      await go(page, `/p/${projectId}/runtime?session=owned:${id(2)}`);
      await page.waitForFunction(() => location.pathname.endsWith("/sessions"));
      assert.equal(decodeURIComponent(path()), `/p/${projectId}/sessions?session=owned:${id(2)}`, "an old runtime conversation link opens the agent");
      await go(page, `/p/${projectId}/runtime?session=${id(2)}`);
      await page.locator("[data-page-key]:not([hidden]) [data-session-target]").waitFor();  // the fixture has no managed agents: the page says so instead of failing
      assert.equal(new URL(page.url()).pathname, `/p/${projectId}/runtime`, "a managed-agent link stays on 运行与接入");
      assert.equal(await page.getByRole("heading", { level: 1, name: "找不到这个页面" }).count(), 0);
      await go(page, `/p/${projectId}/sessions?session=owned:${id(2)}`);
      await page.waitForFunction(() => document.querySelector("[data-shell=frame]") !== null);
      assert.equal(await page.getByRole("heading", { level: 1, name: "找不到这个页面" }).count(), 0, "an agent link keeps opening the agent");
      // 复盘 opens as the 复盘 filter of 文档; 仓库规范 opens inside 项目设置.
      await go(page, `/p/${projectId}/reviews`);
      await page.waitForFunction(() => location.pathname.endsWith("/documents"));
      assert.equal(path(), `/p/${projectId}/documents?kind=organization_review`, "复盘 opens in 文档");
      await go(page, `/p/${projectId}/repository`);
      await page.waitForFunction(() => location.pathname.endsWith("/settings"));
      assert.equal(new URL(page.url()).hash, "#settings-repository", "仓库规范 opens inside 项目设置");
      await page.close();
    }
    assert.deepEqual(errors, []);
  });
