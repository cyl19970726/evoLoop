// A table in an agent's answer, in a real browser: all of it is seen beside the words, and one of many columns shows that there is more. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, step, words, turn, chatOf, stood, open, pages } from "./desktop-pages-harness.ts";

const row = (...cells: string[]) => `| ${cells.join(" | ")} |`;
const table = (...rows: string[][]) => [row(...rows[0]!), row(...rows[0]!.map(() => "---")), ...rows.slice(1).map(cells => row(...cells))].join("\n");
const counted = table(["哪种", "怎么算", "合计"],
  ["甲种", "打开 120 页，每页等 0.4 秒，一次只开一页，再加上最后合并要用的 12 秒，从头到尾 **60 秒**", "1,234,560"],
  ["乙种", "一次开四页，同样 120 页，每页等 0.5 秒，合并照旧 12 秒，从头到尾 **27 秒**，改的是 `apps/desktop/src/renderer/pages/agent/export-all-of-the-pages-at-once.ts`", "987,650"]);
const many = table(["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月"].map(month => `${month}里做完的`),
  Array.from({ length: 10 }, (_, index) => `第 ${index + 1} 列里写着一句不算短的话`));

const names = ["rows.ts", "workspace.json", "Markdown.tsx"];
const files = table(["文件", "改了什么"], ...names.map(name => [`\`${name}\``, "一组步骤写的用时改成最后一步结束减第一步开始，缺时刻的不写，叠着的只算一次，测试也跟着补了"]));

/** How the table stands in the chat: what can be seen of it, and on how many lines the words of each cell are. */
const look = (page: any) => page.locator("table").evaluate((found: HTMLTableElement) => {
  const box = found.parentElement!, room = box.getBoundingClientRect(), words = box.parentElement!.getBoundingClientRect();
  return { over: box.scrollWidth - box.clientWidth, wider: room.right - words.right, bar: box.offsetHeight - box.clientHeight - 2, page: document.documentElement.scrollWidth - innerWidth,
    hidden: [...found.querySelectorAll("td, th")].filter(cell => cell.getBoundingClientRect().right > room.right + 1).length,
    lines: [...found.querySelectorAll("tbody tr")].map(line => [...line.children].map(cell => {
      const range = document.createRange(); range.selectNodeContents(cell);
      // Code and the words beside it end a pixel or two apart, and are on one line.
      const ends = [...range.getClientRects()].map(rect => rect.bottom).sort((a, b) => a - b);
      return ends.filter((end, index) => !index || end - ends[index - 1]! > 8).length;
    })),
    least: Math.min(...[...found.querySelectorAll("th")].map(cell => cell.getBoundingClientRect().width)) };
});
const shoot = async (page: any, name: string) => { if (process.env.EVOLOOP_TABLE_SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.EVOLOOP_TABLE_SHOTS}/${name}.png` }); } };

test("the desktop pages: a table in an answer", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const answered = (body: string) => ({ bars: true, chat: chatOf([words("q", "哪种快？把过程讲清楚。"),
    { ...step(1), name: "File change", nativeKind: "fileChange", exitCode: null, files: names.map(name => ({ path: `src/${name}`, kind: "update", added: 1, removed: 1 })) }, { ...words("a", `按现在这样算，乙种更快。\n\n${body}\n\n只差合并那一步没量过。`), role: "assistant" }], [turn()]) });

  await t.test("the words of a cell go on below, and all of the table is seen, in a wide chat and in a narrow one", async t => {
    const { page } = await open(t, dist, answered(counted));
    for (const width of [760, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await stood(page);
      const seen = await look(page);
      await shoot(page, `words-${width}`);
      assert.deepEqual([seen.over, seen.hidden, seen.bar, seen.wider <= 0, seen.page], [0, 0, 0, true, 0], `${width}: ${JSON.stringify(seen)}`);
      // What is short is whole, and so is a number: neither stands one letter under the other. Only narrow is there no room for the sentences.
      for (const [name, how, sum] of seen.lines) assert.deepEqual([name, width > 760 || how > 1, sum], [1, true, 1], `${width}: ${JSON.stringify(seen.lines)}`);
    }
  });

  await t.test("the name of a file is not cut in two by the long words beside it, also where it opens the file", async t => {
    const { page } = await open(t, dist, answered(files));
    await page.setViewportSize({ width: 760, height: 800 });
    await stood(page);
    const seen = await look(page);
    await shoot(page, "files");
    assert.equal(await page.locator("td button svg").count(), names.length, "each is a file this chat changed: it opens, and has the mark of one before it");
    assert.deepEqual([seen.over, seen.hidden, ...seen.lines.map(([name]: number[]) => name)], [0, 0, 1, 1, 1], JSON.stringify(seen));
  });

  await t.test("numbers that fit side by side are not dragged", async t => {
    const { page } = await open(t, dist, answered(table(Array.from({ length: 11 }, (_, index) => `${index + 1} 月`), Array.from({ length: 11 }, () => "1,234,560"))));
    await stood(page);
    const seen = await look(page);
    await shoot(page, "numbers");
    assert.deepEqual([seen.over, new Set(seen.lines.flat()).size, seen.lines[0][0]], [0, 1, 1], JSON.stringify(seen));
  });

  await t.test("a table of many columns is dragged sideways, by a bar that is there before anybody touches it", async t => {
    const { page } = await open(t, dist, answered(many));
    await stood(page);
    const seen = await look(page);
    await shoot(page, "many");
    assert.ok(seen.over > 100 && seen.least >= 100, `no column is squeezed until its words cannot be read: ${JSON.stringify(seen)}`);
    assert.deepEqual([seen.bar, seen.wider <= 0, seen.page], [10, true, 0], JSON.stringify(seen));
    await page.locator("table").evaluate((found: HTMLElement) => { found.parentElement!.scrollLeft = 10_000; });
    assert.equal((await look(page)).hidden, 0, "its last column can be reached");
  });
});
