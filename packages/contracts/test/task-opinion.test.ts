import assert from "node:assert/strict";
import test from "node:test";
import { hasTaskOpinionRequest, taskOpinionPrompt } from "../src/task-opinion.ts";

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

test("an older explicit request to give an opinion still needs the author to supply the question", () => {
  const body = "# 验收步骤\n\n请本人对下一轮排班方案给意见。具体待答问题由产品开发补充。\n\n关闭后下一步：无。";
  const acceptance = "指定本人就当前排班方案给意见，提出人须先给出具体问题和背景，再由本人答复。";
  assert.equal(hasTaskOpinionRequest(body, acceptance), true);
  assert.equal(taskOpinionPrompt(body), null, "the instructions cannot supply a question");
  assert.equal(hasTaskOpinionRequest("## 请你给意见"), true);
  assert.equal(hasTaskOpinionRequest(body, "开固定报告，核两个月总数，再登记验收。"), false);
  assert.equal(hasTaskOpinionRequest("## 核对报告\n\n开固定报告，核两个月总数，再登记验收。", acceptance), false);
  assert.equal(hasTaskOpinionRequest("## 已完成\n\n原决定已落实。\n\n" + body, acceptance), false);
  assert.equal(hasTaskOpinionRequest(body.replace("请本人", "无需请本人"), acceptance), false);
  assert.equal(hasTaskOpinionRequest(body.replace("具体待答问题由产品开发补充。", ""), acceptance), false);
});
