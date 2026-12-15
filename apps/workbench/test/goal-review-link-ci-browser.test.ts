import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const screenshots = process.env.EVOLOOP_GOAL_REVIEW_SCREENSHOT_DIR;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1";
const fixture = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");

test("open a pending review for the selected goal on desktop and mobile", { skip }, async t => {
  assert.ok(modulePath, "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench");
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const { projectId, token } = await import(pathToFileURL(resolve(fixture, "common.mjs")).href);
  const { goalRecord, stageRecord, stageProjection } = await import(pathToFileURL(resolve(fixture, "work.mjs")).href);
  const { startFixtureServer } = await import(pathToFileURL(resolve(fixture, "server.mjs")).href);
  const server = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const oldGoal = goalRecord("g2");
  const otherGoal = goalRecord("g1");
  const first = { ...stageRecord("s4"), goalId: oldGoal.id, state: "active", deliverable: "旧目标第一项回看" };
  const second = { ...stageRecord("s3"), goalId: oldGoal.id, state: "active", deliverable: "旧目标第二项回看" };
  const api = `**/api/projects/${projectId}`;
  const journey = `/p/${projectId}/journey`;

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await t.test(`review links at ${width}×${height}`, async t => {
      const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN" });
      t.after(() => context.close());
      const page = await context.newPage();
      const commands: unknown[] = [];
      let canDecide = true;
      let pending = [first];
      const replace = async (pattern: string, value: () => unknown) => page.route(pattern, route => route.fulfill({ json: value() }));
      await replace(`${api}/stages`, () => [stageRecord("s1"), first, second]);
      await replace(`${api}/stages/milestones*`, () => {
        const projection = stageProjection();
        return { ...projection, stages: [projection.stages[0], ...[first, second].map(stage => ({
          ...projection.stages[0], ...stage, shortName: stage.deliverable,
          status: pending.includes(stage) ? "overdue_awaiting_review" : "in_progress",
          statusLabel: pending.includes(stage) ? "已到期待回看" : "推进中",
        }))] };
      });
      await replace(`${api}/decisions-for-me`, () => ({ items: [], observedAt: stageProjection().asOf }));
      await page.route("**/api/session", async route => {
        const original = await route.fetch();
        const value = await original.json();
        await route.fulfill({ response: original, json: { ...value,
          principal: { ...value.principal, identityKind: canDecide ? "human" : "agent", decisions: canDecide } } });
      });
      await page.route("**/api/commands", async route => {
        const command = route.request().postDataJSON();
        commands.push(command);
        await route.fulfill({ json: { status: "applied", operationId: command.operationId, entityId: command.stageId, version: first.version + 1 } });
      });
      const open = async (path: string) => {
        await page.goto(server.base + path);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
      };
      const goalCard = page.getByRole("region", { name: "目标", exact: true });
      const card = goalCard.and(page.locator(`[data-goal="${oldGoal.id}"]`));
      const gap = card.locator("[data-goal-gaps=review]");
      const today = `/p/${projectId}/overview`;
      const decideCount = page.locator("[data-today-figure=decisions]");
      const singleAction = gap.getByRole("link", { name: "记录里程碑回看", exact: true });
      const openReview = async (stage: typeof first) => {
        const form = page.locator(`[data-stage-detail="${stage.id}"]`).getByRole("form", { name: "记录里程碑回看" });
        await form.waitFor();
        assert.equal(new URL(page.url()).pathname, journey);
        assert.equal(new URL(page.url()).searchParams.get("stage"), stage.id);
        assert.ok(await card.isVisible(), "the same old goal remains selected");
        assert.equal(await goalCard.and(page.locator(`[data-goal="${otherGoal.id}"]`)).count(), 0);
        return form;
      };

      await open(today);
      // 待你回看 (the owner's 12-15 decision): a milestone waiting for the look-back counts in 要你决定 and opens the look-back.
      await decideCount.filter({ hasText: /1\s*件/ }).waitFor();
      const todayReview = page.locator(`[data-today-review="${first.id}"]`);
      assert.equal(await todayReview.getByRole("link").getAttribute("href"), `${journey}?stage=${first.id}&action=review`);
      assert.match(await page.locator("[data-today-reviews] h3").innerText(), /待你回看\s*·\s*1/);
      await open(`${journey}?goal=${oldGoal.id}`);
      await gap.waitFor();
      assert.equal(await singleAction.count(), 1, "the old decision-area shortcut is replaced by the review action");
      if (screenshots) {
        await singleAction.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${screenshots}/review-start-${width}.png` });
      }
      await singleAction.click();
      const form = await openReview(first);
      await page.waitForFunction(() => [...document.querySelectorAll("form[aria-label='记录里程碑回看']")].some(form => {
        const position = form.getBoundingClientRect();
        return form.checkVisibility() && position.top < innerHeight && position.bottom > 0;
      }));
      if (screenshots) await page.screenshot({ path: `${screenshots}/review-entry-${width}.png` });
      await form.locator('button[type="submit"]:enabled').waitFor();
      assert.deepEqual(commands, [], "opening the form is read-only");
      if (width === 1440) {
        const answers = [
          ["采用的认识与支持证据", "合成观察"], ["被推翻或仍不能成立的解释", "合成反例"],
          ["目标差距与未知", "合成差距"], ["交付、实际使用与反例证据", "合成证据"], ["理由与依据", "合成理由"],
        ];
        for (const [label, value] of answers) await form.getByLabel(label).fill(value);
        await form.getByLabel("下一选择").selectOption("stop");
        await form.getByRole("button", { name: "记录回看", exact: true }).click();
        await form.getByText(/已保存|已应用/).first().waitFor();
        assert.equal(commands.length, 1);
        assert.deepEqual(Object.fromEntries(Object.entries(commands[0] as object).filter(([key]) => key !== "operationId")), {
          type: "stage.review", projectId, stageId: first.id, expectedVersion: first.version,
          adopted: "合成观察", rejected: "合成反例", gap: "合成差距", nextChoice: "stop", evidence: "合成证据", reason: "合成理由",
        });
        commands.length = 0;
      }

      pending = [first, second];
      await open(`${journey}?goal=${oldGoal.id}`);
      await gap.waitFor();
      for (const stage of pending) {
        await gap.locator(`[data-goal-gap="${stage.id}"]`).getByRole("link").click();
        await openReview(stage);
      }
      if (screenshots) await page.screenshot({ path: `${screenshots}/review-second-${width}.png` });
      await page.goBack();
      await openReview(first);

      pending = [];
      await open(`${journey}?goal=${oldGoal.id}`);
      await card.locator("[data-goal-progress]").waitFor();
      assert.equal(await gap.count(), 0);

      pending = [first];
      canDecide = false;
      await open(`${journey}?goal=${oldGoal.id}`);
      await gap.waitFor();
      assert.equal(await singleAction.count(), 0, "a reader has a detail link only");
      await gap.locator(`[data-goal-gap="${first.id}"]`).getByRole("link").click();
      assert.equal(new URL(page.url()).searchParams.get("action"), null);
      const detail = page.getByRole("article", { name: first.deliverable }).and(page.locator(`[data-stage-detail="${first.id}"]`));
      await detail.locator("summary").filter({ hasText: "回看记录" }).first().click();
      await detail.getByText("记录里程碑回看", { exact: true }).click();
      assert.equal(await detail.getByRole("button", { name: "记录回看", exact: true }).isDisabled(), true);
      assert.deepEqual(commands, []);
      await open(today);
      await decideCount.filter({ hasText: /0\s*件/ }).waitFor();
    });
  }
});
