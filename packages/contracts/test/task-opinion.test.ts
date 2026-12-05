import assert from "node:assert/strict";
import test from "node:test";
import { taskOpinionPrompt } from "../src/task-opinion.ts";

test("only a complete explicit first section is a Task opinion prompt", () => {
  const block = "## 请你给意见\n\n决定：先试当前分工。\n\n问题：你希望先改哪一项？";
  const expected = { context: "先试当前分工。", question: "你希望先改哪一项？" };
  assert.deepEqual(taskOpinionPrompt(block), expected);
  assert.deepEqual(taskOpinionPrompt(("\n" + block + "\n\n## 背景\n\n更多信息").replaceAll("\n", "\r\n")), expected);
  for (const content of [
    "# 旧任务\n\n请确认下一步做什么。",
    "# 已批准\n\n" + block,
    "    " + block,
    "~~~markdown\n" + block + "\n~~~",
    block.replace("问题：你希望先改哪一项？", "问题： \t"),
    block.replace("决定：先试当前分工。", ""),
    block.replace("\n\n问题", "\n补充一行\n\n问题"),
    block + "\n后续行没有分段",
  ]) assert.equal(taskOpinionPrompt(content), null, content);
});
