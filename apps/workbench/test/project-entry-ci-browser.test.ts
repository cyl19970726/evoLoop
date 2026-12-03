import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
const shots = process.env.EVOLOOP_PROJECT_ENTRY_SCREENSHOT_DIR;

test("project entry distinguishes missing, forbidden and unavailable reads before loading project pages", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(resolve(fixtureDir, "server.mjs")).href);
  const { projectId, token, project } = await import(pathToFileURL(resolve(fixtureDir, "common.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const projectPath = `/api/projects/${projectId}`;

  for (const width of [1440, 390]) {
    for (const [status, title, switcher, destination] of [
      [404, "项目尚未建立", "尚未建立", width === 1440 ? "sessions" : "work"],
      [403, "无权访问项目", "无访问权限", "settings"],
      [503, "项目暂不可读取", "暂不可用", "overview"],
      [0, "项目暂不可读取", "暂不可用", "work"],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, locale: "zh-CN" });
      page.setDefaultTimeout(8000);
      const release = Promise.withResolvers<void>();
      const requests: string[] = [];
      let recovered = false;
      try {
        page.on("request", request => {
          const path = new URL(request.url()).pathname;
          if (path === projectPath || path.startsWith(`${projectPath}/`) || path === "/api/instance/drain") requests.push(path);
        });
        await page.route(`**${projectPath}`, async route => {
          if (recovered) return route.continue();
          await release.promise;
          if (status === 0) return route.abort("failed");
          await route.fulfill({ status, json: { message: `fixture ${status}` } });
        });
        await page.goto(`${fixture.base}/p/${projectId}/${destination}`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        const switchLink = page.locator("[data-project-switch]");
        await switchLink.getByText("正在读取项目…", { exact: true }).waitFor({ timeout: 5000 });
        release.resolve();
        const notice = page.getByRole("main").getByText(title, { exact: true });
        await notice.waitFor({ timeout: 5000 });
        assert.equal(await page.getByText(title, { exact: true }).count(), 1, `${width}: one explanation for ${status}`);
        assert.equal(await switchLink.getByText(switcher, { exact: true }).isVisible(), true);
        assert.deepEqual(requests, [projectPath], `${width}: project children were requested for ${status}`);
        const back = page.getByRole("link", { name: "返回项目列表", exact: true });
        assert.equal(await back.isVisible(), true);
        const bounds = await notice.boundingBox();
        assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height < (width === 390 ? 844 : 900));
        if (shots) await page.screenshot({ path: resolve(shots, `project-entry-${status}-${width}.png`) });

        const retry = page.getByRole("button", { name: "重试读取项目", exact: true });
        if (status === 0 || status === 503) {
          recovered = true;
          await retry.click();
          await page.getByRole("heading", { name: destination === "overview" ? "今天" : "任务", exact: true, level: 1 }).waitFor({ state: "attached" });
          if (width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
          await switchLink.getByText(project.title, { exact: true }).waitFor();
          assert.equal(await notice.count(), 0);
          assert.deepEqual(requests.slice(0, 2), [projectPath, projectPath]);
          assert.ok(requests.some(path => path.startsWith(`${projectPath}/`)), "the recovered page starts its own reads");
          assert.equal(new URL(page.url()).pathname, `/p/${projectId}/${destination}`);
        } else {
          assert.equal(await retry.count(), 0);
          await (status === 404 ? back : switchLink).click();
          await page.getByRole("heading", { name: "你的项目" }).waitFor();
          assert.equal(new URL(page.url()).pathname, "/");
        }
      } finally {
        release.resolve();
        await page.close();
      }
    }
  }
});
