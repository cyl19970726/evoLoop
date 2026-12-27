// A long conversation on the desktop client with the system's 减少动态效果 on. The list reads a row's size right after it has changed it, so a style
// that puts a change off, however briefly, makes it count from the old size. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { modulePath, skip, sessionKey, at, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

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

// Turns whose rows are much taller in a narrow window than in a wide one.
const long = "把这一段写长一点，读的人才看得出换行和间距。先说结论，再说依据，最后说接下来做什么。".repeat(6);
const talked = Array.from({ length: 8 }, (_, n) => [words(`q${n}`, `第 ${n} 次问`), { ...words(`r${n}`, `第 ${n} 段答。${long}`), role: "assistant", author: { kind: "session", id: "s", label: "开发甲" } }]).flat();

test("the desktop pages: scrolled to the top of a long conversation in a narrow window", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await t.test(`its first words are there, motion: ${reducedMotion}`, async t => {
      const { page } = await open(t, dist, { chat: chatOf(talked, [turn()]) });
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
      await page.getByText("第 7 段答。").waitFor({ timeout: 5_000 });
      await page.evaluate(() => document.fonts.ready);
      await still();
      await page.setViewportSize({ width: 820, height: 700 });
      await still();
      await list.evaluate((element: Element) => { element.scrollTop = 0; });
      await still();
      // What is in sight, and where the rows that are drawn stand: a red says which of the two is wrong.
      const seen = await list.evaluate((element: Element) => {
        const view = element.getBoundingClientRect();
        const said = [...element.querySelectorAll("[data-said]")].filter(one => { const at = one.getBoundingClientRect(); return at.bottom > view.top && at.top < view.bottom; });
        const rows = [...element.children].find(one => (one as HTMLElement).style.paddingTop !== "") as HTMLElement | undefined;
        return { said: said.map(one => one.textContent!.slice(0, 40)), top: Math.round(element.scrollTop), of: element.scrollHeight, padding: rows?.getAttribute("style"),
          drawn: [...rows?.children ?? []].slice(0, 4).map(row => [Math.round(row.getBoundingClientRect().top - view.top), Math.round(row.getBoundingClientRect().height)]) };
      });
      assert.ok(seen.said[0]?.includes("第 0 次问"), JSON.stringify(seen));
    });
  }
});
