// Built-app regression: 新建文档 opens and closes the two forms for a new document, and what was typed or chosen stays. The button was called
// 保存文档, and pressing it again took the forms down with the name, the text and the chosen file. Over the screenshot fixture.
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

test("closing 新建文档 and opening it again keeps the name, the text and the chosen file", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));

  await page.goto(`${fixture.base}/p/${projectId}/documents`);
  await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
  const toggle = page.getByRole("button", { name: "新建文档" });
  await toggle.click();
  const heading = page.getByRole("heading", { name: "新建文档" });
  await page.locator("summary", { hasText: "创建 Markdown 文档" }).click();
  const written = page.getByRole("form", { name: "创建 Markdown 文档" });
  await written.getByLabel("文档名称").fill("周计划");
  await written.getByLabel("完整 Markdown 正文").fill("# 这一周\n\n先做三件事。");
  const file = page.getByRole("form", { name: "导入过程文档" }).getByLabel("原件");
  await file.setInputFiles({ name: "plan.md", mimeType: "text/markdown", buffer: Buffer.from("# plan") });

  await toggle.click();
  await heading.waitFor({ state: "hidden" });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await toggle.click();
  await heading.waitFor();
  assert.equal(await written.getByLabel("文档名称").inputValue(), "周计划");
  assert.equal(await written.getByLabel("完整 Markdown 正文").inputValue(), "# 这一周\n\n先做三件事。");
  assert.equal(await file.evaluate((input: HTMLInputElement) => input.files?.length), 1);
  assert.deepEqual(errors, []);
});
