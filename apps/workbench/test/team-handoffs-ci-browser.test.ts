import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Build the workbench and set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const shots = process.env.EVOLOOP_TEAM_HANDOFF_SCREENSHOTS;
const title = "核对团队页画稿";

test("Team shows only the signed-in recipient's current handoffs and returns to Team without responding", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(join(fixtureDir, "server.mjs")).href);
  const { projectId, actorId, token, id, NOW } = await import(pathToFileURL(join(fixtureDir, "common.mjs")).href);
  const { personalTask, projection, taskDetail } = await import(pathToFileURL(join(fixtureDir, "work.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const base = `**/api/projects/${projectId}`;
  const url = `${fixture.base}/p/${projectId}`;
  const dispatcher = "handoff-dispatcher";

  for (const width of [1440, 390]) {
    const subject = { ...personalTask, title };
    const detail = taskDetail(subject);
    const item = projection(subject);
    let record = { ...detail.personalHandoff, assignedBy: dispatcher, state: "assigned", version: 1 };
    let behavior: "normal" | "failed" | "pages" = "normal";
    const writes: string[] = [];
    const assignment = () => ({ ...item, phase: record.state === "assigned" ? "awaiting_assignment" : record.state === "accepted" ? "ready" : "unassigned",
      personalHandoff: { ...record, ...(["submitted", "returned"].includes(record.state) ? { reviewBy: dispatcher } : {}) } });
    async function open(reader: string, permissions: string[] = ["task", "document"], path = "/team") {
      const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 844 }, locale: "zh-CN", colorScheme: "dark" });
      page.setDefaultTimeout(8000);
      await page.clock.setFixedTime(NOW);
      await page.route("**/api/session", async route => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, principal: { ...body.principal, actorId: reader, permissions, decisions: false } } });
      });
      await page.route(base + "/handoffs/inbox?*", route => {
        if (behavior === "failed") return route.fulfill({ status: 503, json: { message: "读取暂不可用" } });
        let items = reader === actorId && ["assigned", "accepted"].includes(record.state)
          ? [{ ...record, title, stale: false }, { ...record, taskId: id(901), title: "旧版交接", stale: true }] : [];
        const cursor = new URL(route.request().url()).searchParams.get("cursor");
        if (behavior === "pages" && reader === actorId) {
          if (!cursor) return route.fulfill({ json: { items, nextCursor: id(901) } });
          assert.equal(cursor, id(901));
          items = [{ ...record, state: "accepted", taskId: id(902), title: "第二页交接", stale: false },
            { ...record, taskId: id(903), title: "他人的标题", stale: false, recipientActorId: dispatcher }];
        }
        return route.fulfill({ json: { items, nextCursor: null } });
      });
      await page.route(base + "/tasks?limit=50", async route => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, items: [detail.task, ...body.items] } });
      });
      await page.route(base + "/work-management/index?view=tasks&*", async route => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, total: body.total + 1, items: [assignment(), ...body.items] } });
      });
      await page.route(base + "/tasks/" + subject.id, route => route.fulfill({ json: { ...detail, personalHandoff: record } }));
      await page.route(base + "/work-management/tasks/" + subject.id, route => route.fulfill({ json: assignment() }));
      await page.route("**/api/commands", route => {
        const cmd = route.request().postDataJSON();
        assert.equal(reader, actorId);
        assert.deepEqual([cmd.type, cmd.taskId, cmd.expectedVersion], ["task.handoff.respond", subject.id, record.version]);
        writes.push(cmd.action);
        record = { ...record, state: { accept: "accepted", submit: "submitted", return: "returned" }[String(cmd.action)]!, version: record.version + 1 };
        return route.fulfill({ json: { status: "applied", operationId: cmd.operationId, entityId: subject.id, version: record.version } });
      });
      const readInbox = path === "/team" ? page.waitForResponse(response => response.url().includes("/handoffs/inbox?")) : undefined;
      await page.goto(url + path);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await readInbox;
      if (readInbox) {
        await page.locator("#team-flagged").waitFor();
        await page.waitForFunction(() => {
          const reload = document.querySelector<HTMLButtonElement>('[aria-label="重新读取"]');
          return reload && !reload.disabled;
        });
      }
      return page;
    }
    const page = await open(actorId);
    const handoffs = page.locator("[data-team-my-handoffs]");
    const own = handoffs.getByRole("link", { name: title, exact: true });
    await own.waitFor();
    await handoffs.getByText("待确认接手", { exact: true }).waitFor();
    assert.deepEqual(await page.locator("[data-team-tiles] + *, [data-team-tiles] + * + *").evaluateAll(nodes =>
      nodes.map(node => node.matches("[data-team-my-handoffs]") ? "handoffs" : node.querySelector("#team-flagged") ? "flags" : "other")), ["handoffs", "flags"]);
    assert.equal(await handoffs.getByText("旧版交接").count(), 0);
    assert.equal(await page.locator("#team-flagged-block").getByText(title).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (shots) {
      if (width === 390) await handoffs.evaluate(node => node.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: join(shots, `team-${width}.png`) });
    }

    const baseline = await page.locator("[data-team-tile]").allTextContents();
    const flagged = await page.locator("#team-flagged").textContent();
    for (const [reader, permissions] of [[dispatcher, ["task"]], ["fixture-admin", ["task", "session", "management"]], ["same-duty", ["task"]]] as const) {
      const other = await open(reader, [...permissions]);
      assert.equal(await other.locator("[data-team-my-handoffs]").count(), 0);
      assert.deepEqual(await other.locator("[data-team-tile]").allTextContents(), baseline);
      assert.equal(await other.locator("#team-flagged").textContent(), flagged);
      await other.close();
    }

    await own.click();
    const card = page.getByRole("region", { name: "个人交接" });
    await card.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches("[data-personal-handoff]"));
    assert.equal(await card.getAttribute("data-personal-handoff"), "assigned");
    await page.getByRole("link", { name: "返回团队" }).click();
    await own.waitFor();
    await handoffs.getByText("待确认接手", { exact: true }).waitFor();
    assert.deepEqual(writes, []);

    // The handoff is ready when it is visible, even when animation frames are delayed.
    // Then release the workspace frame without letting it observe the handoff's focusin.
    await own.focus();
    await page.evaluate(`(() => {
      const requestFrame = window.requestAnimationFrame;
      const cancelFrame = window.cancelAnimationFrame;
      const pending = new Map();
      let nextFrame = -1;
      const hideHandoffFocus = event => {
        if (event.target.matches("[data-personal-handoff]")) event.stopImmediatePropagation();
      };
      document.addEventListener("focusin", hideHandoffFocus, true);
      window.requestAnimationFrame = callback => {
        const id = nextFrame--;
        pending.set(id, callback);
        return id;
      };
      window.cancelAnimationFrame = id => {
        if (id < 0) pending.delete(id);
        else cancelFrame.call(window, id);
      };
      document.addEventListener("test:resume-animation-frames", () => {
        window.requestAnimationFrame = requestFrame;
        window.cancelAnimationFrame = cancelFrame;
        for (const callback of pending.values()) callback(performance.now());
        document.removeEventListener("focusin", hideHandoffFocus, true);
      }, { once: true });
    })()`);
    await page.keyboard.press("Enter");
    await card.waitFor();
    assert.deepEqual(await card.evaluate(node => {
      const beforeFrames = document.activeElement;
      document.dispatchEvent(new Event("test:resume-animation-frames"));
      return [beforeFrames, document.activeElement].map(element =>
        element === node ? node.getAttribute("data-personal-handoff") : element?.id || element?.tagName);
    }), ["assigned", "assigned"], `${width}px: focus lands before animation frames and stays after they run`);
    await page.getByRole("link", { name: "返回团队" }).click();
    await own.waitFor();
    assert.deepEqual(writes, []);

    behavior = "pages";
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await handoffs.getByRole("link", { name: "第二页交接" }).waitFor();
    await handoffs.getByText("待交证据", { exact: true }).waitFor();
    assert.equal(await handoffs.getByText("他人的标题").count(), 0);
    await handoffs.locator("summary").click();
    assert.equal(await own.isVisible(), false);
    await handoffs.locator("summary").click();
    await own.waitFor();

    behavior = "failed";
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await handoffs.getByText("个人交接未读到", { exact: true }).waitFor();
    assert.equal(await handoffs.getByRole("link").count(), 0);
    assert.equal(await handoffs.getByRole("heading").count(), 0);
    behavior = "normal";
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await own.waitFor();

    const responseAction = width === 1440 ? "submit" : "return";
    if (responseAction === "submit") {
      await own.click();
      await card.getByRole("textbox").fill("确认收到交接");
      await card.getByRole("button", { name: "提交回应" }).click();
      await card.getByRole("radio", { name: "提交证据" }).waitFor();
      await page.getByRole("link", { name: "返回团队" }).click();
      await handoffs.getByText("待交证据", { exact: true }).waitFor();
    }
    await own.click();
    if (responseAction === "return") await card.getByRole("radio", { name: "退回补充" }).check();
    await card.getByRole("textbox").fill("本轮回应的证据");
    await card.getByRole("button", { name: "提交回应" }).click();
    await page.waitForFunction(state => document.querySelector("[data-personal-handoff]")?.getAttribute("data-personal-handoff") === state,
      responseAction === "submit" ? "submitted" : "returned");
    await page.getByRole("link", { name: "返回团队" }).click();
    await handoffs.waitFor({ state: "detached" });
    assert.deepEqual(writes, responseAction === "submit" ? ["accept", "submit"] : ["return"]);
    await page.close();

    const reviewer = await open(dispatcher, ["task", "document"], "/work");
    await reviewer.getByRole("button", { name: /待我核对\s*1/ }).click();
    await reviewer.locator(`[data-task-row="${subject.id}"]`).getByRole("link", { name: title, exact: true }).waitFor();
    await reviewer.close();
  }
});
