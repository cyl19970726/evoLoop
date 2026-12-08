// Built-app regression for how a field is drawn (Input, Textarea, Select and the sign-in page's fields, lib/plainField.ts): a 1px
// --border-strong line round the field colour, 10px corners, 36px tall, so the box shows on each ground it sits on — the sign-in card,
// the new-task form's card, the task rail on the shell — in both palettes. The screenshots of #564 and of this round showed the sign-in
// token field and the new-task fields as nothing at all on their cards (the dark field colour is the card's own). Focus, an error and
// disabled still show. Over the screenshot fixture.
// Needs the built workbench and EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const screenshots = process.env.EVOLOOP_FIELD_FOCUS_SCREENSHOT_DIR;
const dist = resolve(import.meta.dirname, "../dist");
const frontend = resolve(import.meta.dirname, "../../../scripts/frontend");
const skip = !required && !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

test("a field has a 1px strong line on the card, the form card and the shell, in both palettes; focus, error and disabled still show", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const { tasks } = await import(pathToFileURL(`${frontend}/fixture/work.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const root = `/p/${projectId}`;

  // A token's value as the browser resolves it, as rgb(), to compare with computed colours.
  const tokenColor = (page: any, name: string) => page.evaluate((variable: string) => {
    const probe = document.createElement("span"); probe.style.color = `var(${variable})`; document.body.append(probe);
    const value = getComputedStyle(probe).color; probe.remove(); return value;
  }, name);
  // The line, the field's own colour, its size and corner, and the colour of the nearest painted ground behind it.
  const measure = (locator: any) => locator.evaluate((element: Element) => {
    const style = getComputedStyle(element);
    let ground = "", parent = element.parentElement;
    while (parent && !ground) { const bg = getComputedStyle(parent).backgroundColor; if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") ground = bg; parent = parent.parentElement; }
    return {
      widths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      colors: [...new Set([style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor])],
      fill: style.backgroundColor, radius: style.borderTopLeftRadius, height: element.getBoundingClientRect().height, ground,
    };
  });

  for (const theme of ["dark", "light"] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    await context.addInitScript((value: string) => { try { localStorage.setItem("evoloop.theme", value); } catch { /* default */ } }, theme);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));

    const check = async (label: string, locator: any, ground: string, height: number | null) => {
      const field = await measure(locator);
      assert.deepEqual(field.widths, ["1px", "1px", "1px", "1px"], `${label}: a 1px line on every side`);
      assert.deepEqual(field.colors, [await tokenColor(page, "--border-strong")], `${label}: the line is --border-strong`);
      assert.equal(field.fill, await tokenColor(page, "--surface-field"), `${label}: inside the line, the field colour`);
      assert.equal(field.radius, "10px", `${label}: 10px corners`);
      if (height !== null) assert.equal(field.height, height, `${label}: ${height}px tall`);
      assert.equal(field.ground, await tokenColor(page, ground), `${label}: it sits on ${ground}`);
      assert.notEqual(field.colors[0], field.ground, `${label}: the line is not the ground's colour, so the box shows`);
    };

    const tabTo = async (label: string, locator: any) => {
      await locator.waitFor();
      for (let index = 0; index < 50; index += 1) {
        await page.keyboard.press("Tab");
        if (await locator.evaluate((element: Element) => element === document.activeElement && element.matches(":focus-visible"))) return;
      }
      assert.fail(`${label}: reached with Tab`);
    };
    const checkFocus = async (label: string, locator: any, color = "--accent") => {
      await tabTo(label, locator);
      const style = await locator.evaluate((element: Element) => {
        const computed = getComputedStyle(element);
        return [computed.outlineWidth, computed.outlineStyle, computed.outlineOffset, computed.outlineColor, computed.boxShadow];
      });
      assert.deepEqual(style, ["2px", "solid", "-2px", await tokenColor(page, color), "none"],
        `${theme} ${label}: one inset outline without a shadow`);
    };

    // 1. The sign-in page: the token field on its card.
    await page.goto(`${fixture.base}${root}/tasks/new`);
    const tokenField = page.getByLabel("访问令牌");
    await check(`${theme} 登录 访问令牌`, tokenField, "--surface-raised", 36);
    assert.equal((await page.locator("html").getAttribute("data-theme")) ?? "light", theme);
    await checkFocus("登录 访问令牌", tokenField);
    if (screenshots) await tokenField.screenshot({ path: resolve(screenshots, `${theme}-sign-in.png`) });
    await tokenField.evaluate((element: HTMLInputElement) => { element.disabled = true; });
    assert.equal(await tokenField.evaluate((element: Element) => getComputedStyle(element).opacity), "0.5", `${theme} 登录: disabled fades the field`);
    await tokenField.evaluate((element: HTMLInputElement) => { element.disabled = false; });

    // The sign-in button still uses both insets of its focus-shadow token.
    await tokenField.fill(token);
    const enter = page.getByRole("button", { name: "进入", exact: true });
    await tabTo("登录 进入", enter);
    const buttonFocus = await enter.evaluate(async (element: Element) => {
      getComputedStyle(element).boxShadow;
      await Promise.all(element.getAnimations().map(animation => animation.finished));
      const computed = getComputedStyle(element);
      return { shadow: computed.boxShadow, outline: computed.outlineStyle, height: element.getBoundingClientRect().height };
    });
    assert.equal(buttonFocus.height, 38);
    assert.equal(buttonFocus.outline, "none", `${theme} 登录: the button still draws with its focus shadow`);
    assert.match(buttonFocus.shadow, /0px 0px 0px 2px inset.*0px 0px 0px 4px inset/);

    // 2. The new-task form: its name field and a text area on the form's card.
    await enter.press("Enter");
    await page.getByRole("heading", { name: "新建任务" }).waitFor({ timeout: 30000 });
    const name = page.getByLabel("任务名称");
    const why = page.getByRole("textbox", { name: /为什么要做/ });
    await check(`${theme} 新建任务 任务名称`, name, "--surface-raised", 36);
    await check(`${theme} 新建任务 为什么要做`, why, "--surface-raised", null);
    await checkFocus("新建任务 任务名称", name);
    if (screenshots) await name.screenshot({ path: resolve(screenshots, `${theme}-new-task.png`) });
    await checkFocus("新建任务 为什么要做", why);

    // Project settings uses the same text and select controls in the Git source form.
    await page.goto(`${fixture.base}${root}/settings`);
    await page.getByLabel("访问令牌").fill(token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByText("登记 Git 固定来源", { exact: true }).click();
    const repo = page.getByLabel("仓库标识", { exact: true });
    const path = page.getByLabel("相对路径", { exact: true });
    assert.equal(await repo.evaluate((element: Element) => element.getBoundingClientRect().height), 36);
    await checkFocus("项目设置 仓库标识", repo);
    await checkFocus("项目设置 相对路径", path);
    if (screenshots) await path.screenshot({ path: resolve(screenshots, `${theme}-settings.png`) });
    await path.fill("/guide.md"); // Leading slash fails the relative-path validator.
    assert.equal(await path.getAttribute("aria-invalid"), "true", `${theme} 项目设置: the invalid path is marked`);
    await checkFocus("项目设置 相对路径错误", path, "--danger");
    assert.deepEqual((await measure(path)).colors, [await tokenColor(page, "--danger")],
      `${theme} 项目设置: the error border stays red while focused`);

    // 3. The task rail on the shell (a task's own page): its search field (a toolbar field, 32px).
    // The token lives in the page's memory only, so a new address signs in again.
    await page.goto(`${fixture.base}${root}/tasks/${tasks.t1.id}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("[data-rail-tool=search]").click();
    const search = page.getByRole("searchbox", { name: "搜索任务" });
    await search.waitFor();
    await check(`${theme} 任务左栏 搜索`, search, "--surface-sunken", 32);

    // 4. A file field (保存文档's 原件): the same line, and still 38px with it counted in (its button and 5px above and below).
    await page.goto(`${fixture.base}${root}/documents`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: "保存文档" }).click();
    const file = page.getByRole("form", { name: "导入过程文档" }).getByLabel("原件");
    await file.waitFor();
    const fileField = await measure(file);
    assert.deepEqual([fileField.widths[0], fileField.colors, fileField.height], ["1px", [await tokenColor(page, "--border-strong")], 38], `${theme} 原件: a 1px line, 38px tall with it`);
    // The browser's own button differs by platform (35px tall on Linux, 38 on macOS): with its words made smaller or larger, the field stays 38.
    for (const size of ["9px", "18px"]) {
      await page.evaluate((value: string) => { const style = document.createElement("style"); style.dataset.probe = ""; style.textContent = `input::file-selector-button { font-size: ${value}; line-height: 1; }`; document.head.append(style); }, size);
      assert.equal((await measure(file)).height, 38, `${theme} 原件: still 38px with the button's words at ${size}`);
      await page.evaluate(() => document.querySelectorAll("style[data-probe]").forEach(style => style.remove()));
    }

    assert.deepEqual(errors, [], `${theme}: no page errors`);
    await context.close();
  }
});
