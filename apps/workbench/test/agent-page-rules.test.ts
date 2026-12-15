// The agent page's rules after the 12-15 acceptance with real data: 卡住 only when every reading agrees, one clock for the stage, no id fragment
// in a task's shown title, and the line above the composer in plain words (busy is not blocked).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isStuck, sinceActivity, stuckAfterMs } from "../src/features/sessions/agentPagePresentation.ts";
import { executionReading, messageOutlook } from "../src/features/sessions/composerPresentation.ts";
import { shownTaskTitle } from "../src/shared/taskTitle.ts";

const hour = 60 * 60 * 1000;

test("卡住 needs the stage unchanged and nothing from the agent for two hours, and no delivery since the stage began", () => {
  const long = stuckAfterMs + hour;
  const base = { hasTask: true, working: false, elapsedMs: 52 * hour, sinceActivityMs: long, deliveredSinceStage: false };
  assert.equal(isStuck(base), true);
  // A standing task: its stage has not moved for 52 hours, but the seat delivered today.
  assert.equal(isStuck({ ...base, deliveredSinceStage: true }), false, "a delivery since the stage began");
  assert.equal(isStuck({ ...base, sinceActivityMs: 10 * 60_000 }), false, "activity ten minutes ago");
  assert.equal(isStuck({ ...base, sinceActivityMs: null }), false, "no reading of its last activity: not said");
  assert.equal(isStuck({ ...base, elapsedMs: null }), false, "no reading of the stage: not said");
  assert.equal(isStuck({ ...base, working: true }), false);
  assert.equal(isStuck({ ...base, hasTask: false }), false);
});

test("the last sign is never older than the start of the stage", () => {
  assert.equal(sinceActivity(2 * 60_000, 60_000), 60_000, "an activity before the stage began counts from the stage's start");
  assert.equal(sinceActivity(30_000, 60_000), 30_000);
  assert.equal(sinceActivity(null, 60_000), null);
  assert.equal(sinceActivity(5 * 60_000, null), 5 * 60_000);
});

test("a leading 8-character id fragment is left out of a shown task title", () => {
  assert.equal(shownTaskTitle("8c87d4cd 发布复核：核对发布前的三项"), "发布复核：核对发布前的三项");
  assert.equal(shownTaskTitle("8C87D4CD：发布复核"), "发布复核");
  assert.equal(shownTaskTitle("#705 验收"), "#705 验收", "a task number stays");
  assert.equal(shownTaskTitle("deadbeef"), "deadbeef", "a title that is only the fragment is kept");
  assert.equal(shownTaskTitle("cafebabe1 不是八位"), "cafebabe1 不是八位");
  assert.equal(shownTaskTitle("修复 8c87d4cd 的回归"), "修复 8c87d4cd 的回归", "only a leading fragment");
  assert.equal(shownTaskTitle(null), null);
});

test("busy is not blocked, and a blocked cause is said in plain words, never the service's operator sentence", () => {
  assert.deepEqual(executionReading({ state: "blocked", reasonCode: "SESSION_BUSY" }), { state: "unverified", cause: null });
  assert.deepEqual(executionReading({ state: "blocked", reasonCode: "MESSAGE_GRANT_MISSING" }), { state: "blocked", cause: "还没有允许它处理你发的消息，要找值守开通" });
  assert.deepEqual(executionReading({ state: "blocked", reasonCode: "SOMETHING_NEW" }), { state: "blocked", cause: null });
  assert.deepEqual(executionReading(null), { state: "unknown", cause: null });
  const facts = { kind: "owned" as const, disabledReason: null, blocked: false, held: null, running: false, taskTitle: null, replying: false,
    enter: "post" as const, modEnter: "post" as const, stopNote: null, steerNote: null };
  const blocked = messageOutlook({ ...facts, execution: { state: "blocked", reasonCode: "MESSAGE_GRANT_MISSING", reason: "当前发送人与接收会话没有完整的精确授权。" } });
  assert.doesNotMatch(Object.values(blocked).join(" "), /精确授权|接收会话|发送人/);
  assert.match(blocked.above, /会存下，但它现在处理不了/);
});
