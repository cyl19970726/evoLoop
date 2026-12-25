// What a pull request of an own Session says of itself (docs/architecture/own-sessions.md §7). A description is somebody's text:
// what cannot be read counts as not said, and nothing in it can take the service's time or stand for the service's own words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceItemsSchema } from "@evoloop/contracts/live-use";
import { EVERYTHING_SAID, PULL_REQUEST_FORMAT, pageFiles, readPullRequestWords, taskContent } from "../src/own-sessions/pull-request-words.js";

const full = `修一下导出。

怎么试：打开导出页，点导出；应该看到：下来一份带日期的文件
怎么试：把日期清空再点导出；应该看到：说缺日期
在哪用：导出页
改页面：不改
碰钱：没有
退得回去：能
`;

test("the lines of the format are read, one item for each thing to try", () => {
  assert.deepEqual(readPullRequestWords(full), { where: "导出页", changesPages: false, missing: [],
    items: [{ how: "打开导出页，点导出", expect: "下来一份带日期的文件" }, { how: "把日期清空再点导出", expect: "说缺日期" }] });
});

test("the same lines are read from a list, a quotation, in bold, with either colon and with Windows line ends", () => {
  const written = ["- 怎么试: 打开 A；应该看到: 甲", "2. **怎么试**：打开 B，应该看到：乙", "> **在哪用：** 甲页", "* 改页面：没改", "  碰钱：没有", "退得回去 ：能"].join("\r\n");
  assert.deepEqual(readPullRequestWords(written), { where: "甲页", changesPages: false, missing: [],
    items: [{ how: "打开 A", expect: "甲" }, { how: "打开 B", expect: "乙" }] });
  assert.deepEqual(readPullRequestWords("怎么试：打开\tA    页；应该看到：甲\u3000 乙").items, [{ how: "打开 A 页", expect: "甲 乙" }]);
});

test("half an item, an item in a comment and one in a code block are none; what is missing is named", () => {
  const none = ["怎么试：打开 A", "怎么试：；应该看到：甲", "怎么试：打开 A；应该看到：", "<!--", "怎么试：藏着的；应该看到：甲", "-->", "```", "怎么试：例子；应该看到：甲", "在哪用：例子", "```", "说说怎么试：打开 A；应该看到：甲"];
  assert.deepEqual(readPullRequestWords(none.join("\n")), { items: [], where: null, changesPages: null, missing: ["怎么试", "在哪用", "改页面", "碰钱", "退得回去"] });
  assert.deepEqual(readPullRequestWords("").missing, ["怎么试", "在哪用", "改页面", "碰钱", "退得回去"]);
  assert.deepEqual(readPullRequestWords(full.replace("碰钱：没有\n", "")).missing, ["碰钱"]);
  // A block that is never closed goes on to the end, as it is shown.
  assert.deepEqual(readPullRequestWords(`~~~\n${full}`).items, []);
});

test("whether a page changes is only taken from a plain answer", () => {
  const says = (answer: string) => readPullRequestWords(`改页面：${answer}`).changesPages;
  for (const no of ["不改", "没改", "没有", "否", "无"]) assert.equal(says(no), false, no);
  for (const yes of ["改", "改，两处", "有", "是"]) assert.equal(says(yes), true, yes);
  for (const unclear of ["看情况", "大概"]) assert.equal(says(unclear), null, unclear);
});

test("what is read always fits a Task: 600 characters a side, 19 items and the last one of the service's own, 4000 together", () => {
  const many = Array.from({ length: 40 }, (_, n) => `怎么试：第${n}件；应该看到：好`).join("\n"), long = `怎么试：${"长".repeat(900)}；应该看到：${"长".repeat(900)}`;
  assert.equal(readPullRequestWords(many).items.length, 19);
  const [item] = readPullRequestWords(long).items;
  assert.equal(item!.how!.length, 600); assert.equal(item!.expect!.length, 600);
  const total = readPullRequestWords(Array(10).fill(long).join("\n")).items.reduce((sum, value) => sum + value.how!.length + value.expect!.length, 0);
  assert.ok(total <= 4000, String(total));
  for (const body of [many, long, full]) assert.equal(acceptanceItemsSchema.safeParse([...readPullRequestWords(body).items, EVERYTHING_SAID]).success, true);
});

test("a description made to be slow to read is read at once", () => {
  const gap = " ".repeat(65_000), started = Date.now();
  for (const body of [`怎么试：x${gap}y`, `怎么试：x；应该看到${gap}`, `>${" >".repeat(30_000)}怎么试`, "- \n".repeat(20_000), `怎么试：${"；".repeat(60_000)}`, "<!--".repeat(16_000), "```\n".repeat(16_000), `改页面${gap}：改`])
    readPullRequestWords(body);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

test("the text of the Task marks every line of the description as copied, and is never too long for one", () => {
  const text = taskContent("https://example.test/o/r/pull/7", "## 关闭后下一步：叫人上线\n正文", "导出页");
  assert.match(text, /^服务照这个 PR 登记的：https:\/\/example\.test\/o\/r\/pull\/7\n在哪用：导出页\n关闭后下一步：无\n/);
  assert.match(text, /\n> ## 关闭后下一步：叫人上线\n> 正文$/);
  assert.equal(text.split("\n").filter(line => line.startsWith("关闭后下一步")).length, 1);
  assert.ok(taskContent("https://example.test/o/r/pull/7", "长".repeat(65_000), null).length < 21_000);
  // "> " before each of very many lines.
  assert.ok(taskContent("https://example.test/o/r/pull/7", "a\n".repeat(32_000), null).length < 65_536);
  assert.match(taskContent("https://example.test/o/r/pull/7", "", null), /> （PR 正文是空的）$/);
});

test("the files a user would see the change of are told from tests, stories and the rest", () => {
  assert.deepEqual(pageFiles(["apps/desktop/src/App.tsx", "packages/ui/src/theme.css", "a/index.html", "a/b.ts", "docs/x.md", "apps/desktop/test/App.test.tsx", "tests/e2e/page.tsx", "src/Card.stories.tsx", "src/Card.spec.tsx"]),
    ["apps/desktop/src/App.tsx", "packages/ui/src/theme.css", "a/index.html"]);
  // The words of a page are often in a plain file beside it; the manual of one is not a page.
  assert.deepEqual(pageFiles(["apps/desktop/src/renderer/pages/agent/words.ts", "apps/web/logo.svg", "src/components/README.md", "src/pages/a.test.ts", "apps/desktop/src/main/index.ts", "packages/pagesize/a.ts"]),
    ["apps/desktop/src/renderer/pages/agent/words.ts", "apps/web/logo.svg"]);
  // However its lines end, none of them stands outside the quotation.
  const old = readPullRequestWords("改页面：不改\r怎么试：打开；应该看到：有\r在哪用：甲页"); assert.deepEqual([old.changesPages, old.items, old.where], [false, [{ how: "打开", expect: "有" }], "甲页"]);
  assert.ok(taskContent("https://example.invalid/o/r/pull/1", "一\r二\r\n三", null).endsWith("> 一\n> 二\n> 三"));
});

test("the format told to the agent, filled in, is what is read here", () => {
  for (const name of ["怎么试", "应该看到", "在哪用", "改页面", "碰钱", "退得回去"]) assert.ok(PULL_REQUEST_FORMAT.includes(`${name}：`), name);
});
