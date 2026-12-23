import assert from "node:assert/strict";
import test from "node:test";
import { saysWhatWasSeen, stripAcceptanceBlock, writeWhatWasSeen } from "../src/live-use.js";

test("a short sentence that says what was on the screen is taken", () => {
  for (const seen of ["列表出来了", "返回 200", "按钮变灰", "弹出确认框", "页面打开了", "金额是 0", "标题正确", "没有报错",
    "可以正常打开订单页", "白屏", "返回 200 OK", "支付测试通过"])
    assert.equal(saysWhatWasSeen(seen), true, seen);
});

test("a verdict with nothing seen is not taken: nothing, or one character, is left once the stock phrases are off", () => {
  for (const seen of [undefined, "", "好", "ok", "通过", "通过了", "已验证通过", "pass ✓", "见上", "见上面", "好的，OK。", "没问题，通过",
    "没有任何问题", "没有问题了", "已经确认过", "功能测试全部完成", "测试通过", "验收通过", "功能正常", "全部通过", "已确认，确认无误。",
    "验证通过", "测试已通过", "所有测试通过", "全部测试通过", "全部正常", "看起来没问题", "All tests passed.", "Looks good"])
    assert.equal(saysWhatWasSeen(seen), false, String(seen));
  assert.doesNotMatch(writeWhatWasSeen, /6 个字/);
});

test("only the generated block is taken out of a body: the author's own words and examples stay", () => {
  const START = "[//]: # (evoloop:acceptance)", END = "[//]: # (/evoloop:acceptance)";
  const block = `${START}\n\n## 怎样算完成\n\n| # | 怎么试 | 应该看到 |\n| --- | --- | --- |\n| 1 | a | b |\n\n${END}`;
  assert.equal(stripAcceptanceBlock(`正文\n\n${block}\n`), "正文");
  const unpaired = `前文\n${START}\n作者自己写的一段`;
  assert.equal(stripAcceptanceBlock(`${unpaired}\n\n${block}\n`), unpaired, "an unpaired opening marker takes nothing with it");
  const fenced = `标记长这样：\n\n\`\`\`md\n${block}\n\`\`\`\n\n后文`;
  assert.equal(stripAcceptanceBlock(fenced), fenced, "an example in a code block is the author's");
  assert.equal(stripAcceptanceBlock(`${fenced}\n\n${block}`), fenced);
  const indented = `看这个：\n\n    ${START}\n\n    ## 怎样算完成\n\n    ${END}`;
  assert.equal(stripAcceptanceBlock(indented), indented);
  const noHeading = `${START}\n手写的一段\n${END}`;
  assert.equal(stripAcceptanceBlock(noHeading), noHeading, "without the generated heading it is not the generated block");
});
