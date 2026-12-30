import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSession, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import { ownState } from "../src/renderer/shell/state";
import { workShown } from "../src/shared/work";

interface Case { who?: string | null; versions?: number | null; failures?: number; why?: string; activity?: ProjectSessionState; turn?: string }
const of = (step: OwnSessionWorkStep, { who = "独立体验", versions = 1, failures = 0, why, activity = "idle", turn }: Case = {}) =>
  workShown({ step, failures, why: why ?? null }, who, versions, activity, turn);
const rows = (all: Array<[OwnSessionWorkStep, Case, string, string, Array<string | null>]>) => {
  for (const [step, given, words, tone, marks] of all) {
    const got = of(step, given)!;
    assert.deepEqual([step, given, got.words, got.tone, got.marks], [step, given, words, tone, marks]);
  }
};
const none = [null, null, null, null];

test("each step has its words and its four marks: made, tried, out, used", () => rows([
  ["not_registered", {}, "还没登记成任务", "idle", ["done", null, null, null]],
  ["checks_running", {}, "在跑检查", "working", ["now", null, null, null]],
  ["trying", {}, "独立体验在试", "working", ["done", "now", null, null]],
  // Nobody is said to merge it unless whose turn it is says so, and either way it stands there.
  ["to_merge", {}, "试过了", "idle", ["done", "done", "stop", null]],
  ["to_merge", { turn: "统筹" }, "试过了，等统筹", "idle", ["done", "done", "stop", null]],
  ["asks_owner", {}, "等你一句", "yours", ["done", "done", "yours", null]],
  ["to_install", {}, "合了，等装上", "working", ["done", "done", "now", null]],
  ["owner_only", {}, "装上了，只有你看得到", "done", ["done", "done", "done", null]],
  ["to_use", {}, "独立体验在再看一遍", "working", ["done", "done", "done", "now"]],
  ["used", {}, "用过了，都对", "done", ["done", "done", "done", "done"]],
  ["closed", {}, "PR 关了", "idle", ["done", null, null, null]],
]));

test("在改 is said only while the session is doing something", () => rows([
  ["checks_failed", { activity: "working" }, "检查没过，它在改", "working", ["red", null, null, null]],
  ["checks_failed", {}, "检查没过", "idle", ["red", null, null, null]],
  ["conflict", { activity: "starting" }, "和主线冲突，它在改", "working", ["red", null, null, null]],
  ["conflict", { activity: "closed" }, "和主线冲突", "idle", ["red", null, null, null]],
  ["fixing", { activity: "working", failures: 2 }, "在改，第 2 次", "working", ["done", "red", null, null]],
  ["fixing", { activity: "working" }, "在改", "working", ["done", "red", null, null]],
  ["fixing", { activity: "blocked", failures: 1 }, "没过，第 1 次", "idle", ["done", "red", null, null]],
  ["fixing", {}, "没过", "idle", ["done", "red", null, null]],
  ["used_bad", { activity: "working" }, "在改", "working", ["done", "done", "done", "red"]],
  ["used_bad", {}, "上线后不对", "idle", ["done", "done", "done", "red"]],
]));

test("what is not sure is neither ticked nor drawn as failed", () => rows([
  // Three times sent back: the one time the Leader is certainly looking, and the trial certainly failed.
  ["leader", { failures: 3 }, "组长在看", "working", ["done", "red", null, null]],
  // Stopped: at the trial where something was handed in, before it where nothing was, and nowhere while that is not known.
  ["leader", { failures: 2 }, "停住了", "stopped", ["done", "stop", null, null]],
  ["leader", {}, "停住了", "stopped", ["done", "stop", null, null]],
  ["leader", { versions: 0 }, "停住了", "stopped", ["stop", null, null, null]],
  ["leader", { versions: null }, "停住了", "stopped", none],
  // Said why: the checks are not running, or it was merged without the trial having come out right.
  ["checks_running", { why: "PR 又改成草稿了，标成可以看了再接着。" }, "还没到试", "idle", ["now", null, null, null]],
  ["to_install", { why: "没等试完就合了。" }, "合了，等装上", "working", ["done", null, "now", null]],
]));

test("a new version under trial is said; who is not known is left out; a step this client does not know is not guessed at", () => {
  assert.equal(of("trying", { versions: 2 })!.words, "在试新的一版");
  assert.equal(of("trying", { who: null })!.words, "在试");
  assert.equal(of("to_use", { who: null })!.words, "在再看一遍");
  assert.equal(of("a_newer_one" as OwnSessionWorkStep), null);
});

test("a session that is held stands as every stop does: a red dot, 停住了", () => {
  assert.deepEqual(ownState({ state: "open", activity: "blocked" } as unknown as OwnSession, false, false, "昨天"), { dot: "bg-destructive", side: "停住了" });
});

test("in the list, 用过了 stands where the day would, and never over what the session is doing now", () => {
  const list = (activity: string, state = "open") => ownState({ state, activity, work: { step: "used" } } as unknown as OwnSession, false, false, "昨天").side;
  assert.equal(list("idle"), "用过了");
  assert.equal(list("closed"), "用过了");
  assert.notEqual(list("working"), "用过了");
  assert.equal(list("idle", "kept"), "先留着");
  assert.equal(list("idle", "ending"), "正在结束");
});

test("its Turn is over and a helper it opened still writes: it is working, whatever it has replied", () => {
  const said = (more: object, asks = false, offline = false) => { const { dot, side } = ownState({ state: "open", activity: "idle", helpersAtWork: true, ...more } as unknown as OwnSession, asks, offline, "昨天", true); return `${dot} ${side}`; };
  assert.equal(said({}), "bg-running 运行中");
  assert.equal(said({ work: { step: "used" } }), "bg-running 运行中");
  assert.equal(said({ helpersAtWork: undefined }), "bg-foreground 回完了", "none at work: as before");
  assert.equal(said({}, false, true), "bg-idle 离线", "with no connection it is not known to go on");
  // What the person has to do about it is said first.
  assert.equal(said({}, true), "bg-warning 等你");
  assert.equal(said({ activity: "blocked" }), "bg-destructive 停住了");
  assert.equal(said({ state: "ending" }), "bg-idle 正在结束");
});
