import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && process.env.EVOLOOP_BROWSER_TEST_REQUIRED !== "1" && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";

// Opening a step scrolls it into sight, and a moment later 回到最新内容 takes a row from the conversation, which moves it again. A press that straddles a
// move is no click, so what is pressed is first seen to stay where it is, for a count of frames: a slow machine draws them slowly too.
async function atRest(target: { scrollIntoViewIfNeeded(): Promise<void>; evaluate(read: (element: Element) => Promise<void>): Promise<void> }) {
  await target.scrollIntoViewIfNeeded();
  await target.evaluate(async element => {
    for (let frames = 0, still = 0, was = ""; still < 20; frames++) {
      if (frames > 600) throw new Error("it never came to rest");
      await new Promise(drawn => requestAnimationFrame(drawn));
      const { x, y } = element.getBoundingClientRect(), now = `${x},${y}`;
      still = now === was ? still + 1 : 0;
      was = now;
    }
  });
}

test("conversation previews, reasoning and image groups respect detail permissions and fit desktop and phone", { skip }, async t => {
  assert.ok(modulePath);
  const { chromium } = (await import(pathToFileURL(modulePath).href)).default;
  const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
  const { startFixtureServer } = await import(pathToFileURL(resolve(fixtureDir, "server.mjs")).href);
  const { agents, projectId, token } = await import(pathToFileURL(resolve(fixtureDir, "common.mjs")).href);
  const fixture = await startFixtureServer(resolve(import.meta.dirname, "../dist"));
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const shots = process.env.EVOLOOP_TIMELINE_STEPS_SCREENSHOT_DIR;
  const previous = process.env.FIXTURE_TIMELINE_STEPS;
  t.after(() => { if (previous === undefined) delete process.env.FIXTURE_TIMELINE_STEPS; else process.env.FIXTURE_TIMELINE_STEPS = previous; });
  const timelinePath = `/api/projects/${projectId}/session-work/${encodeURIComponent(`owned:${agents.dev.sessionId}`)}/timeline`;
  const toolPath = `${timelinePath}/items/steps-command?turnId=steps-fixture-turn`;

  for (const width of [1440, 390]) {
    for (const permitted of [true, false]) {
      process.env.FIXTURE_TIMELINE_STEPS = permitted ? "1" : "reader";
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, locale: "zh-CN" });
      page.setDefaultTimeout(10_000);
      try {
        let detailReads = 0;
        page.on("request", request => { if (new URL(request.url()).pathname.includes("/timeline/items/steps-")) detailReads++; });
        await page.goto(`${fixture.base}/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${agents.dev.sessionId}`)}`);
        await page.getByLabel("访问令牌").fill(token);
        await page.getByRole("button", { name: "进入", exact: true }).click();
        await page.getByText("完成了这轮步骤预览演示。", { exact: true }).waitFor();
        // A round's steps start folded to one line (owner-approved drawing of 2026-12-15); the reader opens them.
        const folded = page.locator(".workspace-tools-toggle[aria-expanded=false]").filter({ visible: true });
        while (await folded.count()) await folded.first().click();
        const card = page.locator("[data-activity-card]");
        const command = card.locator('[data-workspace-entry="steps-command"]');
        const commandPreview = command.locator("[data-step-target]");
        const getStep = (id: string) => card.locator(`[data-workspace-entry="steps-${id}"]`);
        // A thought is one line among the steps (or on its own before the first step); one nobody can read has no line.
        const thoughts = page.locator("[data-thought], [data-thought-row]");
        const single = page.getByRole("article", { name: "看了图片", exact: true });
        const images = page.getByRole("article", { name: "看了 5 张图片", exact: true });

        // The same command run again and again is one row with its count, so the long list is short (list item 25).
        assert.ok(await card.locator("[data-step-repeat]").count() >= 1, "repeated steps are merged into one row");
        assert.match(await command.innerText(), /(evoloop work list|执行命令).*退出码 7/s);
        assert.doesNotMatch(await command.innerText(), /\b0 秒/);
        // The records give three reasoning items in a row; they are one thought, one line. Its unreadable part takes no room of its own.
        assert.equal(await thoughts.count(), 1, "one line for the thoughts in a row");
        assert.equal(await page.getByText("这里是来源提供的推理摘要。", { exact: true }).count(), 0);
        assert.equal(await page.locator("[data-image-views]").count(), 2);
        assert.equal(await page.getByText("来源没有提供可公开的正文。", { exact: true }).count(), 0);
        assert.equal(detailReads, 0);

        if (permitted) {
          assert.match(await commandPreview.innerText(), /^evoloop work list/);
          assert.doesNotMatch(await commandPreview.innerText(), /\/bin\/|\/example\//);
          assert.match(await getStep("change").innerText(), /改了.*3 个文件.*App.tsx.*SessionTimeline.tsx/s);
          assert.match(await getStep("tool").innerText(), /调用\s*lookup/);
          if (width === 390) {
            const measured = await commandPreview.evaluate((el: HTMLElement) => ({ overflow: getComputedStyle(el).textOverflow, outer: el.clientWidth, inner: el.scrollWidth }));
            assert.equal(measured.overflow, "ellipsis");
            assert.ok(measured.outer > 0 && measured.inner > measured.outer);
          }
          if (shots) await card.screenshot({ path: resolve(shots, `steps-${width}.png`) });

          // Click the preview itself: the row opens and reads the original once.
          await commandPreview.click();
          const detail = command.getByRole("region", { name: "执行命令详情" });
          // The command is written once at the top of the detail, the output follows (list item 26).
          await detail.locator("[data-command-line]").getByText(/\/bin\/zsh -lc /).waitFor();
          await detail.getByText(/输出结尾/s).first().waitFor();
          const output = detail.locator("pre").first();
          assert.doesNotMatch(await output.innerText(), /输出中段证据/);
          assert.match(await output.innerText(), /输出结尾/, "a long output opens at its end");
          const more = detail.getByRole("button", { name: /展开$/ });
          await atRest(more);
          await more.click();
          assert.match(await output.innerText(), /输出中段证据/);
          assert.equal(detailReads, 1);
          if (shots) await detail.screenshot({ path: resolve(shots, `tool-detail-${width}.png`) });
          await command.getByRole("button", { name: "收起工具详情：执行命令" }).click();
          assert.equal(await detail.count(), 0);

          await thoughts.first().getByRole("button").first().click();
          await page.getByText("这里是来源提供的推理摘要。", { exact: true }).waitFor();
          assert.match((await thoughts.allInnerTexts()).join("\n"), /只返回标题/);
          assert.equal(await page.getByText(/来源未提供可读摘要。/).count(), 0);
          assert.doesNotMatch((await thoughts.allInnerTexts()).join("\n"), /推理 token|回合 /, "no wording meant for programmers");

          const imageButton = images.getByRole("button");
          assert.match(await imageButton.innerText(), /看了 5 张图片.*fixture-compare-1.png.*fixture-compare-2.png/s);
          assert.doesNotMatch(await imageButton.innerText(), /fixture-compare-3.png/);
          await imageButton.click();
          assert.deepEqual(await images.getByRole("listitem").allInnerTexts(), Array.from({ length: 5 }, (_, i) => `fixture-compare-${i + 1}.png`));
          assert.match(await single.innerText(), /看了图片.*fixture-single.png/s);
          const api = await page.request.get(fixture.base + timelinePath,
            { headers: { Authorization: `Bearer ${token}` } });
          const imageRecords = (await api.json()).entries.filter((entry: { nativeKind: string }) => entry.nativeKind === "imageView");
          assert.equal(imageRecords.length, 6);
          assert.doesNotMatch(JSON.stringify(imageRecords), /[\\/][^"]+\.png/);
          if (shots) {
            await thoughts.first().screenshot({ path: resolve(shots, `reasoning-${width}.png`) });
            await images.screenshot({ path: resolve(shots, `images-${width}.png`) });
          }
        } else {
          const feed = await page.request.get(fixture.base + timelinePath,
            { headers: { Authorization: `Bearer ${token}` } });
          assert.equal(feed.status(), 200);
          const entries = (await feed.json()).entries;
          const legacyChange = entries.find((entry: { id: string }) => entry.id === "steps-change");
          const legacyTool = entries.find((entry: { id: string }) => entry.id === "steps-tool");
          assert.equal(legacyChange.summary, "Changed src/App.tsx, src/SessionTimeline.tsx, src/LegacyOnly.ts");
          assert.equal(legacyTool.name, "fixture/lookup");
          assert.equal(legacyTool.summary, "fixture/lookup");
          assert.equal(legacyChange.preview, undefined);
          assert.equal(legacyTool.preview, undefined);
          assert.equal(await commandPreview.count(), 0);
          const restricted = /evoloop work list|App\.tsx|SessionTimeline\.tsx|LegacyOnly\.ts|fixture\/lookup/;
          assert.doesNotMatch(await card.innerText(), restricted, `${width}: legacy names and summaries stay out of the step rows`);
          assert.equal(await card.locator("[data-step-target]").count(), 0);
          assert.doesNotMatch(await images.innerText() + await single.innerText(), /\.png/);
          assert.equal(await images.getByRole("button").count(), 0);
          for (const [id, kind] of [["command", "执行命令"], ["change", "修改文件"], ["tool", "调用工具"]] as const) {
            const step = getStep(id);
            await step.getByText(kind, { exact: true }).waitFor();
            await step.getByRole("button", { name: new RegExp(`^(查看工具详情|看报错)：${kind}$`) }).click();   // a failed step offers 看报错
            const inspector = step.getByRole("region", { name: `${kind}详情` });
            await inspector.getByText(/原始输入与输出未获授权/).waitFor();
            assert.doesNotMatch(await inspector.innerText(), restricted);
            await step.getByRole("button", { name: `收起工具详情：${kind}` }).click();
          }
          assert.equal(detailReads, 0);
          const api = await page.request.get(fixture.base + toolPath, { headers: { Authorization: `Bearer ${token}` } });
          assert.equal(api.status(), 403);
          assert.doesNotMatch(await api.text(), /evoloop work list|输出开头/);
          if (shots) await card.screenshot({ path: resolve(shots, `restricted-${width}.png`) });
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      } finally { await page.close(); }
    }
  }
});
