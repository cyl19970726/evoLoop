// Built-app regression: 运行环境与诊断 on a phone. Two cards read only once the fold is open — 运行环境 (the agents' runtime list and the model
// catalogue) and 它能用的资料 (what the duty's runtime loads) — and grow when the answer comes. What stands under them must not be drawn and then
// pushed away under the finger (CI run 52013425814: a press on 记录、来源与原始标识 landed on 它能用的资料).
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

type Places = Record<string, number[]>;

/** Reads held back until the test lets them go; `asked` counts the ones waiting. */
function held() {
  let open!: () => void;
  const gate = new Promise<void>(done => { open = done; });
  return { asked: 0, gate, open };
}

async function until(happened: () => boolean, what: string) {
  for (let i = 0; i < 600 && !happened(); i++) await new Promise(done => setTimeout(done, 25));
  assert.ok(happened(), what);
}

test("what stands under a card that reads late is not pushed away on a phone", { skip }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${frontend}/fixture/server.mjs`).href);
  const { token, projectId, agentKey } = await import(pathToFileURL(`${frontend}/fixture/common.mjs`).href) as Record<string, any>;
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 840 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  await context.clock.install();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));

  let models = held();
  const skills = held();
  await page.route(/\/runtime\/(sessions|models)(\?|$)/, async (route: any) => { models.asked++; await models.gate; await route.fallback(); });
  await page.route(/\/roles\/[^/]+\/runtime(\?|$)/, async (route: any) => { skills.asked++; await skills.gate; await route.fallback(); });
  // Where each thing that can be pressed stands inside the diagnostics, on every frame it is drawn: one place each, or it moved. Plain text, so that
  // nothing the test's own transform adds to functions has to exist in the page.
  await page.addInitScript(`
    window.__places = {};
    requestAnimationFrame(function frame() {
      const panel = document.getElementById("session-information-panel");
      if (panel) {
        const top = panel.getBoundingClientRect().top;
        const records = [...panel.querySelectorAll("button")].find(button => button.textContent.includes("记录、来源与原始标识"));
        for (const [name, element] of [["records", records], ["duty", panel.querySelector("[data-material=duty] a")]]) if (element) {
          const at = Math.round(element.getBoundingClientRect().top - top), list = window.__places[name] ??= [];
          if (list.at(-1) !== at) list.push(at);
        }
      }
      requestAnimationFrame(frame);
    });
  `);
  const painted = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const places = () => page.evaluate(() => (window as unknown as { __places: Places }).__places);

  await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(agentKey("verify"))}`);
  await page.getByLabel("访问令牌").fill(token);
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { level: 1 }).filter({ visible: true }).first().waitFor();
  await page.locator("[data-agent-menu]").filter({ visible: true }).first().click();
  await page.getByRole("menuitem", { name: /运行环境与诊断/ }).click();

  const fold = page.locator("[data-agent-diagnostics]").filter({ visible: true }).first();
  const environment = fold.locator("section[aria-label=运行环境]");
  const records = fold.getByRole("button", { name: "记录、来源与原始标识" });
  await environment.waitFor();
  await until(() => models.asked >= 2, "the runtime list and the model catalogue are asked for");
  // While the rows are not in yet their place says so (a read that hangs takes a while to give up), with nothing to press.
  const waiting = fold.locator("[role=status][aria-busy=true]");
  await waiting.waitFor();
  assert.equal(await records.count(), 0, "no row to press while the model catalogue is on its way");
  assert.equal(await waiting.getByRole("button").count(), 0);
  await painted();
  models.open();
  await environment.getByText(/不能调整：/).waitFor();
  await until(() => skills.asked >= 1, "the duty's runtime is asked for its skills");
  assert.equal(await waiting.count(), 1, "still waiting for the skills");
  await painted();
  skills.open();
  await fold.locator("[data-material=skill]").first().waitFor();
  await records.waitFor();
  await waiting.waitFor({ state: "detached" });
  await painted();
  const first = await places();
  assert.equal(first.records?.length, 1, `记录、来源与原始标识 stood at ${first.records?.join(" then ")}`);
  assert.equal(first.duty?.length, 1, `职责说明 stood at ${first.duty?.join(" then ")}`);
  await records.click();
  assert.equal(await records.getAttribute("aria-expanded"), "true", "a press on it opens it");

  // Opening the fold again later reads both again: the reason already known stays while the reads are on their way.
  const trigger = fold.getByRole("button", { name: /^运行环境与诊断/ });
  await trigger.click();
  await records.waitFor({ state: "detached" });
  await context.clock.fastForward(11_000);
  models = held();
  await page.evaluate(() => { const all = (window as unknown as { __places: Places }).__places; for (const name of Object.keys(all)) delete all[name]; });
  await trigger.click();
  await records.waitFor();
  await until(() => models.asked >= 2, "both are read again");
  await painted();
  const answered = page.waitForResponse((response: any) => /\/runtime\/models(\?|$)/.test(response.url()));
  models.open();
  await answered;
  await painted();
  const again = await places();
  assert.equal(again.records?.length, 1, `read again, 记录、来源与原始标识 stood at ${again.records?.join(" then ")}`);
  assert.deepEqual(errors, []);
});
