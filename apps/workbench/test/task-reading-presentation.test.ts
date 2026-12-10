import { acceptanceConditions, acceptanceLayout } from "@evoloop/contracts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { boundarySentence, conditionReviewSummary, firstSentence, goalName, isWholeConditionReview, matchConditionResults, relayCurrent, relayMarks, relayMarkWords, returnCount, shortTime } from "../src/features/workflow/taskReadingPresentation.ts";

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

test("an explicit checklist is numbered and legacy prose is one condition", () => {
  assert.deepEqual(acceptanceConditions("1. 打开**今天页**。\n2. 交截图\n   两种宽度\n3. `PR` 合并"), ["打开**今天页**。", "交截图 两种宽度", "`PR` 合并"]);
  assert.deepEqual(acceptanceConditions("- 一\r\n- 二"), ["一", "二"]);
  assert.deepEqual(acceptanceConditions("验收方交截图。PR 过门禁合并。"), ["验收方交截图。PR 过门禁合并。"]);
  assert.deepEqual(acceptanceConditions("## 条件\n- 一"), ["## 条件\n- 一"]);
  assert.deepEqual(acceptanceConditions(""), []);
});

test("numbered conditions keep unnumbered notes and fenced examples out of the count", () => {
  const before = "先看原图。\n\n```text\n1. 说明里的编号\n```";
  const after = "原图另附。";
  const text = `${before}\n\n1. 第一个条件\n   同一条的继续说明\n2. 第二个条件\n\n${after}`;
  assert.deepEqual(acceptanceLayout(text), {
    before, items: ["第一个条件 同一条的继续说明", "第二个条件"], after,
  });
  assert.deepEqual(acceptanceConditions(text), acceptanceLayout(text).items);
  assert.deepEqual(acceptanceLayout("1. 附图\n附图\n2. 核对"), {
    before: "", items: ["附图", "核对"], after: "附图",
  });
});

test("whole-text reviews are distinct from a new one-condition review and actual older marks", () => {
  const observation = {
    projectId: "project", id: "observation", taskId: "task", deliveryId: "delivery",
    observer: "reviewer", observerKind: "agent", result: "used", evidence: "已使用",
    actorId: "reviewer", createdAt: "2026-12-10T00:00:00Z",
  } as const;
  const recorded = { number: 1, condition: "整段验收。", result: "notChecked" } as const;
  const review = { taskRevisionId: "revision", results: [recorded] };
  assert.equal(isWholeConditionReview({ ...observation, conditionReview: review }), true);
  assert.equal(isWholeConditionReview({ ...observation, conditionReview: { ...review, format: "perCondition" } }), false);
  assert.equal(isWholeConditionReview({ ...observation, conditionReview: { ...review,
    results: [{ ...recorded, result: "passed" }],
  } }), false);
  assert.equal(isWholeConditionReview({ ...observation, conditionReview: { ...review,
    results: [{ ...recorded, condition: "1. 打开。\n2. 检查。\n原图另附。" }],
  } }), true);
  assert.equal(conditionReviewSummary([{ ...recorded, result: "passed" }, recorded, undefined]),
    "3 条里 1 条过了，1 条没核，1 条没有这次的结果");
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
  const merged = { value: "已满足：PR #622 已合并进主干", tone: "ok" } as const;
  assert.equal(boundarySentence(merged, false), "PR #622 已合并进主干。");
  assert.equal(boundarySentence(merged, true), "PR #622 已合并进主干，可以关闭。");
  assert.equal(boundarySentence({ value: "交付并被使用即可关闭", tone: "plain" }), null);
  assert.equal(boundarySentence(null), null);
});

test("condition results follow their text through reorder and changed conditions stay in history", () => {
  const reviewed = [
    { number: 1, condition: "打开", result: "passed" },
    { number: 2, condition: "读记录", result: "failed", reason: "不可读" },
    { number: 3, condition: "核对", result: "notChecked" },
  ] as const;
  assert.deepEqual(matchConditionResults(["核对", "打开", "读新记录"], reviewed), {
    current: [reviewed[2], reviewed[0], undefined], history: [reviewed[1]],
  });
});

test("duplicate text is matched in recorded order only if its count is unchanged", () => {
  const reviewed = [
    { number: 1, condition: "打开", result: "passed" },
    { number: 2, condition: "打开", result: "failed", reason: "第二项失败" },
  ] as const;
  assert.deepEqual(matchConditionResults(["打开", "打开"], reviewed), { current: reviewed, history: [] });
  assert.deepEqual(matchConditionResults(["打开"], reviewed), { current: [undefined], history: reviewed });
});
