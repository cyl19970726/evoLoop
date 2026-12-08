import assert from "node:assert/strict";
import { test } from "node:test";
import { boundarySentence, conditionItems, firstSentence, goalName, relayCurrent, relayMarks, relayMarkWords, returnCount, shortTime } from "../src/features/workflow/taskReadingPresentation.ts";

test("谁交给谁 places the task on the step its phase or reader state names", () => {
  assert.equal(relayCurrent({ state: "in_progress", phase: "rework", reader: null }), "执行");
  assert.equal(relayCurrent({ state: "todo", phase: "unassigned", reader: null }), "安排");
  assert.equal(relayCurrent({ state: "in_progress", phase: "awaiting_acceptance", reader: null }), "验收");
  assert.equal(relayCurrent({ state: "in_progress", phase: "running", reader: "acceptance" }), "验收");
  assert.equal(relayCurrent({ state: "done", phase: "closed", reader: "followed" }), "关闭后");
  assert.equal(relayCurrent({ state: "done", phase: "closed", reader: null }), null);
  assert.deepEqual(relayMarks("执行", "in_progress"), ["done", "done", "now", "todo", "todo"]);
  assert.deepEqual(relayMarks(null, "done"), ["done", "done", "done", "done", "todo"]);
  assert.deepEqual(relayMarks(null, "in_progress"), ["done", "unread", "unread", "unread", "unread"]);
  // A cancelled task's state is known: proposed, then stopped; none of the later steps is "unread".
  assert.equal(relayCurrent({ state: "cancelled", phase: "closed", reader: null }), null);
  assert.deepEqual(relayMarks(null, "cancelled"), ["done", "cancelled", "cancelled", "cancelled", "cancelled"]);
  assert.equal(relayMarkWords.cancelled, "已取消");
  assert.equal(returnCount([{ result: "failed" }, { result: "used" }, { result: "notUsed" }]), 2);
});

test("the acceptance conditions come one per line, or as written when they are structured otherwise", () => {
  assert.deepEqual(conditionItems("1. 打开**今天页**。\n2. 交截图\n   两种宽度\n3. `PR` 合并"), ["打开**今天页**。", "交截图 两种宽度", "`PR` 合并"]);
  assert.deepEqual(conditionItems("验收方交截图。PR 过门禁合并。"), ["验收方交截图。", "PR 过门禁合并。"]);
  assert.equal(conditionItems("## 条件\n- 一"), null);
  assert.equal(conditionItems("- 一\n\n| a | b |"), null);
  assert.deepEqual(conditionItems(""), []);
  assert.equal(conditionItems("先核对固定报告。\n\n- 说明现状。\n- 提出建议。"), null, "a preamble before a list is shown as written");
});

test("sentences, goal names, times and the completion boundary read as words", () => {
  assert.equal(firstSentence("打回原因：两页不一致\n今天页写的不一样。其余通过。"), "两页不一致 今天页写的不一样", "the label goes, the first line stays");
  assert.equal(goalName("到 12-10，用自己把自己开发下去：改版全部在实例上。"), "到 12-10，用自己把自己开发下去");
  const now = new Date(2026, 11, 8, 12, 0);
  assert.equal(shortTime(new Date(2026, 11, 8, 4, 4).toISOString(), now), "今天 04:04");
  assert.equal(shortTime(new Date(2026, 11, 7, 23, 10).toISOString(), now), "昨天 23:10");
  assert.equal(shortTime(new Date(2026, 11, 1, 9, 30).toISOString(), now), "12-01 09:30");
  assert.equal(shortTime(null, now), "时间未记录");
  assert.equal(boundarySentence({ value: "未满足：PR #622 还没有合并进主干", tone: "wait" }), "PR #622 还没有合并进主干，合并后才能关闭。");
  assert.equal(boundarySentence({ value: "交付并被使用即可关闭", tone: "plain" }), null);
  assert.equal(boundarySentence(null), null);
});
