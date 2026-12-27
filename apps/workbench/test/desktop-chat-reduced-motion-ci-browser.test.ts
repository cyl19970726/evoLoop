// A long conversation on the desktop client with the system's 减少动态效果 on. The list reads a row's size right after it has changed it, so a style
// that puts a change off, however briefly, makes it count from the old size. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, sessionKey, at, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

const lines = Array.from({ length: 30 }, (_, n) => words(`w${n}`, `第 ${n} 句话在这里`));
const answer = (n: number) => ({ ...words(`n${n}`, `新来的第 ${n} 段。`), role: "assistant", occurredAt: at(1), author: { kind: "session", id: "s", label: "开发甲" } });

test("the desktop pages: with 减少动态效果 on, the conversation stays at its end, and a turn of the wheel moves it that far", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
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
  await push(page, "chat", { kind: "patches", patches: [1, 2, 3].map(n => ({ op: "entry", sessionKey, entry: answer(n), before: null })) });
  await page.getByText("新来的第 3 段。").waitFor({ timeout: 5_000 });
  const end = await still();
  assert.equal(end.short, 0, "what came in is in sight");
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (const turns of [1, 2, 3]) {
    await page.mouse.wheel(0, -200);
    assert.equal((await still()).top, end.top - turns * 200, `after ${turns} of 200 up`);
  }
});
