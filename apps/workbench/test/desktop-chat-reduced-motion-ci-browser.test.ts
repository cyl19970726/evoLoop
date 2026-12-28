// A long conversation on the desktop client with the system's 减少动态效果 on. The list reads a row's size right after it has changed it, so a style
// that puts a change off, however briefly, makes it count from the old size. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { modulePath, skip, sessionKey, at, read, step, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

const lines = Array.from({ length: 30 }, (_, n) => words(`w${n}`, `第 ${n} 句话在这里`));
const answer = (n: number) => ({ ...words(`n${n}`, `新来的第 ${n} 段。`), role: "assistant", occurredAt: at(1), author: { kind: "session", id: "s", label: "开发甲" } });

/** The conversation at its end, the setting on, the pointer over it. */
async function talk(t: TestContext, dist: string) {
  const { page } = await open(t, dist, { chat: chatOf(lines, [turn()]) });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const list = page.getByRole("region", { name: "对话" });
  /** Where the list is once it has stopped moving: how far down, and how far short of its end. */
  const still = async (): Promise<{ top: number; short: number }> => {
    for (let last = "", same = 0, tries = 0; ; tries += 1) {
      assert.ok(tries < 100, "the conversation keeps moving");
      const now = await list.evaluate((element: Element) => ({ top: Math.round(element.scrollTop), short: Math.round(element.scrollHeight - element.clientHeight - element.scrollTop) }));
      same = JSON.stringify(now) === last ? same + 1 : 0; last = JSON.stringify(now);
      if (same === 3) return now;
      await page.waitForTimeout(100);
    }
  };
  await page.getByText("第 29 句话在这里").waitFor({ timeout: 5_000 });
  await page.evaluate(() => document.fonts.ready);
  assert.equal((await still()).short, 0);
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  /** One turn of the wheel upwards: how far the list went. */
  const up = async (): Promise<number> => {
    const before = (await still()).top;
    await page.mouse.wheel(0, -200);
    // The wheel is answered before the list moves, which on a busy machine can be later than the list takes to count as still.
    for (let tries = 0; tries < 50 && await list.evaluate((element: Element) => Math.round(element.scrollTop)) === before; tries += 1) await page.waitForTimeout(100);
    return before - (await still()).top;
  };
  return { page, still, up };
}

const about200 = (moved: number, which: string) => assert.ok(Math.abs(moved - 200) <= 5, `${which}: 200 of the wheel moved it ${moved}`);

test("the desktop pages: the long conversation with 减少动态效果 on", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("a turn of the wheel moves it as far as the wheel says", async t => {
    const { up } = await talk(t, dist);
    for (const turns of [1, 2, 3]) about200(await up(), `turn ${turns}`);
  });

  await t.test("what comes in is in sight, and going up from there does not run to the top", async t => {
    const { page, still, up } = await talk(t, dist);
    await push(page, "chat", { kind: "patches", patches: [1, 2, 3].map(n => ({ op: "entry", sessionKey, entry: answer(n), before: null })) });
    await page.getByText("新来的第 3 段。").waitFor({ timeout: 5_000 });
    assert.equal((await still()).short, 0, "the list stays at its end");
    for (const turns of [1, 2, 3]) about200(await up(), `turn ${turns}`);
  });
});

// The way a client was walked when it showed nothing but the day under the head: turns come in one at a time, each a question, three commands folded
// into one line and an answer (a word, a paragraph, or a list with a table and code); they are read up to the first at a wide window; then the
// window is made narrow and the conversation put at its top.
const sentence = "把这一段写长一点，读的人才看得出换行和间距。先说结论，再说依据，最后说接下来做什么。";
const answers = [
  "好了。",
  sentence.repeat(5),
  "问题不在设置页。登录页的容器高度用了 `100vh`，手机地址栏展开时会溢出。\n\n改法：\n\n1. 容器高度改成 `100dvh`\n2. 按钮跟随内容，不固定在底部\n\n| 宽度 | 改之前 | 改之后 |\n| --- | --- | --- |\n| 390 | 按钮超出屏幕 | 正常 |\n| 360 | 按钮超出屏幕 | 正常 |\n\n```css\n.login { min-height: 100dvh; }\n```",
];
function walked(count: number, when: string) {
  const turns = Array.from({ length: count }, (_, n) => turn({ id: `w${n}`, startedAt: when, completedAt: when }));
  const entries = turns.flatMap(({ id }, n) => [
    { ...words(`q${n}`, `第 ${n} 次问`, id), occurredAt: when },
    ...[1, 2, 3].map(k => ({ ...step(n * 10 + k, id), occurredAt: when })),
    { ...words(`r${n}`, `第 ${n} 段答。${answers[n % answers.length]}`, id), role: "assistant", occurredAt: when, author: { kind: "session", id: "s", label: "开发甲" } },
  ]);
  /** The conversation as it stood when `n` turns had come. */
  return (n: number) => chatOf(entries.slice(0, n * 5), turns.slice(0, n));
}

test("the desktop pages: scrolled to the top of a long conversation in a narrow window", { skip, timeout: 280_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  for (const count of [8, 14, 24]) for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await t.test(`its first words are there: ${count} turns, motion ${reducedMotion}`, async t => {
      const { page } = await open(t, dist, { chat: chatOf([], []) });
      await page.emulateMedia({ reducedMotion });
      const list = page.getByRole("region", { name: "对话" });
      /** Waits until the list has stopped moving and growing. */
      const still = async () => {
        for (let last = "", same = 0, tries = 0; same < 3; tries += 1) {
          assert.ok(tries < 100, "the conversation keeps moving");
          const now = await list.evaluate((element: Element) => `${element.scrollTop} ${element.scrollHeight}`);
          same = now === last ? same + 1 : 0; last = now;
          await page.waitForTimeout(100);
        }
      };
      /** What is in sight: each row's place, height, how much of it shows through, and how it begins. */
      const inSight = () => list.evaluate((element: Element) => {
        const view = element.getBoundingClientRect();
        const rows = [...element.querySelectorAll("[data-row]")].map(row => ({ row, at: row.getBoundingClientRect() })).filter(({ at }) => at.bottom > view.top && at.top < view.bottom);
        return { top: Math.round(element.scrollTop), of: element.scrollHeight, padding: element.querySelector("[data-row]")?.parentElement?.getAttribute("style"),
          rows: rows.map(({ row, at }) => {
            // Inline: a function given a name in here is wrapped by the compiler in a helper the page does not have.
            let shows = 1;
            for (let one: Element | null = row.querySelector("[data-said]") ?? row.firstElementChild; one; one = one.parentElement) shows *= Number(getComputedStyle(one).opacity);
            return { top: Math.round(at.top - view.top), height: Math.round(at.height), shows, words: row.textContent!.slice(0, 12) };
          }) };
      });
      const firstShows = (seen: Awaited<ReturnType<typeof inSight>>) => seen.rows.some((row: { words: string; shows: number }) => row.words.includes("第 0 次问") && row.shows > 0.9);

      const after = walked(count, new Date().toISOString());
      for (let n = 1; n <= count; n += 1) {
        await push(page, "chat", { kind: "snapshot", snapshot: read(after(n)) });
        await page.getByText(`第 ${n - 1} 段答。`).waitFor({ timeout: 5_000 });
      }
      await page.evaluate(() => document.fonts.ready);
      await still();

      // Read up to the first, a part of a screen at a time, so that every row is measured wide; then back to the newest.
      for (let tries = 0; !firstShows(await inSight()); tries += 1) {
        assert.ok(tries < 200, `the first words are not reached even wide: ${JSON.stringify(await inSight())}`);
        await list.evaluate((element: Element) => { element.scrollTop -= 500; });
        await page.waitForTimeout(60);
      }
      await list.evaluate((element: Element) => { element.scrollTop = element.scrollHeight; });
      await still();

      await page.setViewportSize({ width: 820, height: 700 });
      await page.waitForTimeout(800);
      await list.evaluate((element: Element) => { element.scrollTop = 0; });
      await page.waitForTimeout(5_000);
      const seen = await inSight();
      assert.ok(firstShows(seen), JSON.stringify(seen));
    });
  }
});
