import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ownState } from "../src/renderer/shell/state";
import { workShown } from "../src/shared/work";

const of = (step: OwnSessionWorkStep, who: string | null = "独立体验", versions = 1, failures = 0) => workShown({ step, failures }, who, versions);

test("each step has its words and its four marks: made, tried, out, used", () => {
  const rows: Array<[OwnSessionWorkStep, string, Array<string | null>]> = [
    ["not_registered", "还没登记成任务", ["done", null, null, null]],
    ["checks_running", "在跑检查", ["now", null, null, null]],
    ["checks_failed", "检查没过，它在改", ["red", null, null, null]],
    ["conflict", "和主线冲突，它在改", ["red", null, null, null]],
    ["trying", "独立体验在试", ["done", "now", null, null]],
    ["fixing", "在改", ["done", "red", null, null]],
    ["leader", "组长在看", ["done", "red", null, null]],
    ["to_merge", "试过了，等合并", ["done", "done", "now", null]],
    ["asks_owner", "等你一句", ["done", "done", "yours", null]],
    ["to_install", "合了，等装上", ["done", "done", "now", null]],
    ["owner_only", "装上了，只有你看得到", ["done", "done", "done", null]],
    ["to_use", "独立体验在再看一遍", ["done", "done", "done", "now"]],
    ["used_bad", "在改", ["done", "done", "done", "red"]],
    ["used", "用过了，都对", ["done", "done", "done", "done"]],
    ["closed", "PR 关了", ["done", null, null, null]],
  ];
  for (const [step, words, marks] of rows) assert.deepEqual([step, of(step)!.words, of(step)!.marks], [step, words, marks]);
});

test("waiting on the person is the only yellow one; used is green, and what nobody is on is grey", () => {
  assert.equal(of("asks_owner")!.tone, "yours");
  assert.equal(of("used")!.tone, "done");
  assert.equal(of("closed")!.tone, "idle");
  assert.equal(of("not_registered")!.tone, "idle");
  assert.equal(of("fixing")!.tone, "working");
});

test("a new version under trial and a count of failures are said; who is not known is left out", () => {
  assert.equal(of("trying", "独立体验", 2)!.words, "在试新的一版");
  assert.equal(of("fixing", null, 1, 3)!.words, "在改，第 3 次");
  assert.equal(of("trying", null)!.words, "在试");
  assert.equal(of("to_use", null)!.words, "在再看一遍");
});

test("a step this client does not know is not guessed at", () => {
  assert.equal(of("a_newer_one" as OwnSessionWorkStep), null);
});

test("with the Leader, not tried is not drawn as failed: never handed in, it is the making that is red", () => {
  assert.deepEqual(of("leader", null, 1, 0)!.marks, ["done", "red", null, null]);
  assert.deepEqual(of("leader", null, 0, 2)!.marks, ["done", "red", null, null]);
  assert.deepEqual(of("leader", null, 0, 0)!.marks, ["red", null, null, null]);
  // Before the Task is read neither is known, and no mark is made up.
  assert.deepEqual(workShown({ step: "leader", failures: 0 }, null, null)!.marks, [null, null, null, null]);
});

test("in the list, 用过了 stands where the day would, and never over what the session is doing now", () => {
  const list = (activity: string, state = "open") => ownState({ state, activity, work: { step: "used" } } as unknown as OwnSession, false, false, "昨天").side;
  assert.equal(list("idle"), "用过了");
  assert.equal(list("closed"), "用过了");
  assert.notEqual(list("working"), "用过了");
  assert.equal(list("idle", "kept"), "先留着");
  assert.equal(list("idle", "ending"), "正在结束");
});
