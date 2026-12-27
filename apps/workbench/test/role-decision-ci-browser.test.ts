// Built-app regression for deciding a duty's pending revision (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE):
// an accept without a reason says so, one the service would refuse for its review date is not offered, and 还有 N 项 reaches every duty.
// Every duty here is invented: the screenshot fixture (scripts/frontend/fixture/) answers the reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
// Playwright is not a dependency (it is loaded from the module path above), so its pages and routes go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;
const day = 86_400_000;

async function start(t: { after: (fn: () => unknown) => void }) {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const common = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const team = await import(pathToFileURL(`${fixtureDir}/team.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  async function open(path: string, at: number, before?: (page: Browserless) => Promise<unknown>) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await context.clock.setFixedTime(at);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    const sent: Array<{ type: string; decision?: string }> = [];
    await page.route("**/api/commands", (route: Browserless) => {
      const body = route.request().postDataJSON(); sent.push(body);
      return route.fulfill({ json: { status: "applied", projectId: body.projectId, operationId: body.operationId, entityId: body.roleId, version: 4 } });
    });
    if (before) await before(page);
    await page.goto(`${fixture.base}/p/${common.projectId}/${path}`);
    await page.getByLabel("访问令牌").fill(common.token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
    return { page, errors, sent };
  }
  return { common, team, open };
}

test("an accept without a reason says so and sends nothing", { skip }, async t => {
  const { common, open } = await start(t);
  const { page, errors, sent } = await open(`roles?role=${common.roles.docs.id}`, common.NOW);
  const pending = page.getByRole("region", { name: "等你定的修订" });
  await pending.getByRole("button", { name: "接受这一版", exact: true }).click();
  await pending.getByText("先写理由。").waitFor({ timeout: 30000 });
  assert.equal(sent.length, 0);
  await pending.getByLabel("你的理由（会写进这一版）").fill("同意，先试两周");
  await pending.getByText("先写理由。").waitFor({ state: "detached", timeout: 30000 });
  assert.deepEqual(errors, []);
});

test("past the review date the accept is not offered, nothing is chosen for the person, and the page says why", { skip }, async t => {
  const { common, open } = await start(t);
  const { page, errors, sent } = await open(`roles?role=${common.roles.docs.id}`, common.NOW + 6 * day);
  const pending = page.getByRole("region", { name: "等你定的修订" });
  await pending.getByText(/回看日 .+ 已过，接受不了：改过回看日再提一版。/).waitFor({ timeout: 30000 });
  assert.equal(await pending.getByRole("radio", { name: "接受" }).isDisabled(), true);
  // A reason written and a click sends nothing until one of the choices left has been picked.
  await pending.getByLabel("你的理由（会写进这一版）").fill("等改过日期");
  assert.equal(await pending.getByRole("radio", { checked: true }).count(), 0);
  assert.equal(await pending.getByRole("button", { name: "决定这一版", exact: true }).isDisabled(), true);
  await pending.getByRole("radio", { name: "暂缓" }).click();
  await pending.getByRole("button", { name: "暂缓", exact: true }).click();
  for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(100);
  assert.deepEqual([sent[0]?.type, sent[0]?.decision], ["role.decide", "defer"]);
  assert.deepEqual(errors, []);
});

test("还有 N 项 on a duty's page reaches the list of every duty", { skip }, async t => {
  const { common, team, open } = await start(t);
  const records = Object.keys(common.roles).map(key => team.roleRecord(key));
  const items = [...records, ...Array.from({ length: 6 }, (_, n) => ({ ...records[0], id: crypto.randomUUID(), proposal: { ...records[0].proposal, title: `多出来的职责 ${n + 1}` } }))];
  const { page, errors } = await open(`roles?role=${common.roles.docs.id}`, common.NOW, page =>
    page.route(/\/api\/projects\/[^/]+\/roles(\?.*)?$/, (route: Browserless) => route.fulfill({ json: { items, nextCursor: null, observedAt: new Date(common.NOW).toISOString() } })));
  await page.getByRole("link", { name: /^还有 \d+ 项$/ }).click();
  await page.getByRole("heading", { name: "全部职责" }).waitFor({ timeout: 30000 });
  await page.getByRole("list", { name: /.+/ }).getByText("多出来的职责 6").first().waitFor({ timeout: 30000 });
  assert.deepEqual(errors, []);
});

test("versions that could not be read are said to be unread, not absent", { skip }, async t => {
  const { common, open } = await start(t);
  const { page, errors } = await open(`roles?role=${common.roles.docs.id}`, common.NOW, page =>
    page.route(/\/roles\/[^/]+\/(revisions|standing)(\?.*)?$/, (route: Browserless) => route.fulfill({ status: 500, json: { code: "INTERNAL", message: "unavailable" } })));
  const duty = page.locator("[data-duty-page]");
  await duty.getByText("这次没读到这项职责的记录，谁确认的、哪一版在生效看不出来。").waitFor({ timeout: 60000 });
  assert.doesNotMatch(await duty.innerText(), /还没有人接受|还没有生效的版本/);
  assert.deepEqual(errors, []);
});

// The YAML tests use a duty whose stored template key is a real one: a file exported with `templateKey: null` is not read back.
async function openEditor(page: Browserless) {
  const duty = page.locator("[data-duty-page]");
  await duty.getByRole("tab", { name: "YAML", exact: true }).click();
  await duty.getByRole("button", { name: "用 YAML 提修订", exact: true }).click();
  return duty.getByLabel("职责书 YAML");
}

test("a YAML revision being written is still there after looking elsewhere", { skip }, async t => {
  const { common, open } = await start(t);
  const { page, errors } = await open(`roles?role=${common.roles.docs.id}`, common.NOW);
  const duty = page.locator("[data-duty-page]");
  const editor = await openEditor(page);
  await editor.fill(`${await editor.inputValue()}# 写到一半\n`);
  await duty.getByRole("tab", { name: "读", exact: true }).click();
  await duty.getByRole("tab", { name: "YAML", exact: true }).click();
  assert.match(await editor.inputValue(), /# 写到一半/);
  // Another duty and back, by the strip on the page.
  const strip = duty.getByRole("navigation", { name: "职责目录" });
  await strip.getByRole("link").filter({ hasText: common.roles.design.title }).click();
  await page.getByRole("heading", { name: common.roles.design.title, level: 1 }).waitFor({ timeout: 30000 });
  await strip.getByRole("link").filter({ hasText: common.roles.docs.title }).click();
  await editor.waitFor({ timeout: 30000 });
  assert.match(await editor.inputValue(), /# 写到一半/);
  // Given up, it is gone.
  await duty.getByRole("button", { name: "放弃", exact: true }).click();
  await editor.waitFor({ state: "detached", timeout: 30000 });
  assert.deepEqual(errors, []);
});

test("keeping my text after somebody else changed the duty asks for a new preview, and the old file is refused", { skip }, async t => {
  const { common, team, open } = await start(t);
  let version = 3;
  const records = () => Object.keys(common.roles).map(key => ({ ...team.roleRecord(key), ...(key === "design" ? { version } : {}) }));
  const { page, errors } = await open(`roles?role=${common.roles.design.id}`, common.NOW, async page => {
    await page.route(/\/api\/projects\/[^/]+\/roles(\?.*)?$/, (route: Browserless) => route.fulfill({ json: { items: records(), nextCursor: null, observedAt: new Date(common.NOW).toISOString() } }));
    // Somebody else got there first: the service refuses the version, and the next read shows theirs.
    await page.route("**/api/commands", (route: Browserless) => {
      const body = route.request().postDataJSON(); version = 4;
      return route.fulfill({ json: { status: "rejected", projectId: body.projectId, operationId: body.operationId, code: "VERSION_CONFLICT", message: "role revision changed", currentVersion: 4 } });
    });
  });
  const duty = page.locator("[data-duty-page]");
  const editor = await openEditor(page);
  await editor.fill((await editor.inputValue()).replace('reason: ""', "reason: 交付前多读一遍").replace("workflow: ", "workflow: 先核对，"));
  await duty.getByRole("button", { name: "预览", exact: true }).click();
  await duty.getByRole("button", { name: "提交为待定的第 4 版", exact: true }).click();
  await duty.getByRole("button", { name: "保留我的修改", exact: true }).click();
  assert.equal(await duty.locator("[data-yaml-preview]").count(), 0);
  assert.match(await editor.inputValue(), /交付前多读一遍/);
  await duty.getByRole("button", { name: "预览", exact: true }).click();
  await duty.getByText("文件照抄的是第 3 版，职责现在是第 4 版：先看看别人改了什么，再按新版本重新导出").waitFor({ timeout: 30000 });
  assert.deepEqual(errors, []);
});

test("review records that could not be read are said to be unread, and nothing is classified without them", { skip }, async t => {
  const { common, open } = await start(t);
  const { page, errors } = await open(`roles?role=${common.roles.dev.id}`, common.NOW, page =>
    page.route(/\/roles\/[^/]+\/reviews(\?.*)?$/, (route: Browserless) => route.fulfill({ status: 500, json: { code: "INTERNAL", message: "unavailable" } })));
  const duty = page.locator("[data-duty-page]");
  await duty.getByText("回看记录这次没读到，走到哪一步先不写。").waitFor({ timeout: 60000 });
  await duty.getByText("回看记录这次没读到，各版是哪一类先不写。").waitFor({ timeout: 30000 });
  assert.equal(await duty.getByLabel("职责的各版").count(), 0);
  assert.deepEqual(errors, []);
  // With the live standing unread too, no version is said to be the one in force, not even beside the title.
  const blind = await open(`roles?role=${common.roles.dev.id}`, common.NOW, page =>
    page.route(/\/roles\/[^/]+\/(reviews|standing)(\?.*)?$/, (route: Browserless) => route.fulfill({ status: 500, json: { code: "INTERNAL", message: "unavailable" } })));
  await blind.page.locator("[data-duty-page]").getByText("这次没读到这项职责的记录，谁确认的、哪一版在生效看不出来。").waitFor({ timeout: 60000 });
  assert.doesNotMatch(await blind.page.locator("[data-role-facts]").innerText(), /版生效/);
  assert.match(await blind.page.locator("[data-role-facts]").innerText(), /第 \d+ 版/);
  assert.deepEqual(blind.errors, []);
});

test("the YAML cannot be changed while it is being checked, so what is sent is what was checked", { skip }, async t => {
  const { common, open } = await start(t);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const { page, errors } = await open(`roles?role=${common.roles.design.id}`, common.NOW, page =>
    page.route(/\/api\/projects\/[^/]+\/tasks\/[^/?]+(\?.*)?$/, async (route: Browserless) => { await held; await route.continue(); }));
  const duty = page.locator("[data-duty-page]");
  const editor = await openEditor(page);
  await duty.getByRole("button", { name: "预览", exact: true }).click();
  await duty.getByRole("button", { name: "正在核对…", exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await editor.isEditable(), false);
  release();
  await duty.locator("[data-yaml-preview]").waitFor({ timeout: 30000 });
  assert.equal(await editor.isEditable(), true);
  assert.deepEqual(errors, []);
});
