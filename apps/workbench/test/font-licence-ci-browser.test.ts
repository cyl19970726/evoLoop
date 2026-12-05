// Built-app regression for the fonts' licence (apps/workbench/THIRD_PARTY.md: Barlow and Barlow Semi Condensed, SIL Open Font License 1.1):
// its full text travels with the build (dist/licenses/, byte for byte the text kept beside the font files in @evoloop/ui), is not part of the
// first load, and can be read from the page: 项目设置 → 线上版本 → 第三方许可 opens a dialog with both texts. Over the screenshot fixture.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const dist = resolve(import.meta.dirname, "../dist");
const fonts = resolve(import.meta.dirname, "../../../packages/ui/src/fonts");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const licences = [["OFL-barlow.txt", "OFL-barlow.txt"], ["OFL-barlow-semi-condensed.txt", "OFL.txt"]] as const;

test("the build carries the fonts' licence in full, outside the first load", { skip: !existsSync(join(dist, "index.html")) && "build the workbench first" }, () => {
  for (const [built, source] of licences) {
    const path = join(dist, "licenses", built);
    assert.ok(existsSync(path), `dist/licenses/${built} is there`);
    assert.equal(readFileSync(path, "utf8"), readFileSync(join(fonts, source), "utf8"), `dist/licenses/${built} is ${source} unchanged`);
    assert.match(readFileSync(path, "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const first = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map(match => readFileSync(join(dist, "assets", match[1]!), "utf8")).join("");
  assert.doesNotMatch(first, /SIL OPEN FONT LICENSE/, "the text is not in the first load");
});

const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
test("项目设置 → 线上版本 → 第三方许可 reads both fonts' licences and supports keyboard scrolling", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.goto(`${fixture.base}/p/${projectId}/settings`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    const link = page.locator("[data-settings-version]").getByRole("button", { name: "第三方许可" });
    await link.press("Enter");
    const dialog = page.getByRole("dialog", { name: "第三方许可" });
    await dialog.locator("pre").nth(1).waitFor();
    const texts = await dialog.locator("pre").allTextContents();
    assert.deepEqual(texts, licences.map(([, source]) => readFileSync(join(fonts, source), "utf8")), `${width}: both texts in full`);
    assert.deepEqual(await dialog.locator("h3").allTextContents(), ["Barlow界面里的拉丁字母和数字", "Barlow Semi Condensed图形里的日期和计数"]);
    const box = await dialog.boundingBox();
    assert.ok(box && box.width <= width - 32 && box.height <= (width === 390 ? 844 : 900) - 32, `${width}: the dialog fits the screen and its texts scroll inside`);
    const region = dialog.getByRole("region", { name: "许可全文" });
    assert.match(await dialog.ariaSnapshot(), /region "许可全文"/, `${width}: the scroll area has an accessible name`);
    assert.equal(await region.getAttribute("tabindex"), "0", `${width}: explicitly tabbable across browsers`);
    const focused = () => region.evaluate((element: Element) => element === document.activeElement && element.matches(":focus-visible"));
    // Move through the dialog's tab order even if opening it already placed focus in the region.
    await page.keyboard.press("Tab");
    for (let tab = 0; tab < 3 && !await focused(); tab++) await page.keyboard.press("Tab");
    assert.ok(await focused(), `${width}: Tab reaches the named scroll area`);
    for (const key of ["ArrowDown", "PageDown"]) {
      const before = await region.evaluate((element: HTMLElement) => element.scrollTop);
      await page.keyboard.press(key);
      await page.waitForFunction((target: number) => {
        const area = document.querySelector("[data-licence-texts]");
        return !!area && area.scrollTop >= target;
      }, before + (key === "PageDown" ? 100 : 1), { timeout: 5000 });
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await link.and(page.locator(":focus")).waitFor({ timeout: 10000 });
    assert.deepEqual(errors, []);
    await page.close();
  }
});
