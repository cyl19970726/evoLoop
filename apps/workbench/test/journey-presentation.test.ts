// 目标与里程碑 in words: a stage's next step from its tasks, which tasks belong to which stage, how reviews stand.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StageReview } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import {
  checkSummary, defaultSelection, goalGaps, milestoneGapLine, goalTree, groupByStage, milestonePath, orderReviews, splitStageTasks, stageTaskTag, orderStageTasks, phaseCounts, reviewStanding, stageNextStep, stageStatus,
} from "../src/features/workflow/journeyPresentation.ts";
import { leaderPhaseLabel } from "../src/shared/leaderWorkLoad.ts";

type Row = Pick<LeaderWorkTask, "taskId" | "phase" | "taskState" | "stage" | "dates">;
const row = (taskId: string, phase: LeaderWorkTask["phase"], stageId: string | null, changed = "2026-11-09T00:00:00.000Z"): Row => ({
  taskId, phase, taskState: phase === "closed" ? "done" : phase === "cancelled" ? "cancelled" : phase === "running" ? "in_progress" : "todo",
  stage: stageId ? { stageId, deliverable: "交付" } : null,
  dates: { createdAt: changed, businessChangedAt: changed, startedAt: null, completedAt: null, observedAt: changed },
});

test("a stage's next step follows its state and its tasks, and never concludes from an unread or partial list", () => {
  assert.match(stageNextStep({ state: "proposed" }, []), /接受/);
  assert.match(stageNextStep({ state: "reviewed" }, null), /已回看/);
  assert.match(stageNextStep({ state: "active" }, null), /尚未读全/);
  assert.match(stageNextStep({ state: "active" }, [], false), /尚未读全/);
  assert.match(stageNextStep({ state: "active" }, []), /首项所属任务/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "unknown", "s"), row("b", "awaiting_acceptance", "s")]), /结果未知/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "running", "s"), row("b", "awaiting_acceptance", "s")]), /核对交付与实际使用/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "running", "s"), row("b", "blocked", "s")]), /受阻/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "running", "s")]), /继续执行/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "unassigned", "s")]), /安排承接/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "closed", "s"), row("b", "cancelled", "s")]), /里程碑回看/);
  assert.match(stageNextStep({ state: "active" }, [row("a", "closed", "s")], false), /没有读全，暂不能判断/, "a partial read never says every task has ended");
  assert.deepEqual(Object.values(stageStatus).map(item => item.label), ["待接受", "推进中", "已回看"]);
});

test("tasks group under the stages that were read; others are counted outside, open work first", () => {
  const tasks = [row("a", "closed", "s1"), row("b", "running", "s1"), row("c", "unknown", "s1"), row("d", "ready", null), row("e", "ready", "gone")];
  const groups = groupByStage(tasks, [{ id: "s1" }, { id: "s2" }]);
  assert.deepEqual(groups.byStage.get("s1")?.map(item => item.taskId), ["a", "b", "c"]);
  assert.equal(groups.byStage.has("s2"), false);
  assert.deepEqual(groups.outside.map(item => item.taskId), ["d", "e"]);
  assert.deepEqual(orderStageTasks(groups.byStage.get("s1")!).map(item => item.taskId), ["c", "b", "a"]);
  assert.equal(phaseCounts(groups.byStage.get("s1")!, phase => leaderPhaseLabel[phase]), "结果未知 1 · 运行中 1 · 已关闭 1");
});

test("the latest review is current only on a fresh read; earlier ones were replaced", () => {
  const review = (id: string, stageVersion: number, createdAt: string): StageReview => ({ projectId: "p", id, stageId: "s", stageVersion, supersedesReviewId: null,
    adopted: "", rejected: "", gap: "", nextChoice: "continue", evidence: "", reason: "", actorId: "a", createdAt });
  const ordered = orderReviews([review("late", 3, "2026-11-09T00:00:00Z"), review("early", 2, "2026-11-10T00:00:00Z"), review("mid", 3, "2026-11-08T00:00:00Z")]);
  assert.deepEqual(ordered.map(item => item.id), ["early", "mid", "late"]);
  assert.equal(reviewStanding(ordered[2]!, "late", true), "当前判断");
  assert.equal(reviewStanding(ordered[2]!, "late", false), "上次读回的判断");
  assert.equal(reviewStanding(ordered[0]!, "late", true), "已被后续回看替代");
});

test("the page opens on the first stage being worked on, lists stages under their goals and keeps orphans apart", () => {
  const goals = [{ id: "g1" }, { id: "g2" }];
  const stages = [{ id: "s1", goalId: "g1", state: "reviewed" as const }, { id: "s2", goalId: "g2", state: "active" as const }, { id: "s3", goalId: "gone", state: "proposed" as const }];
  assert.deepEqual(defaultSelection(goals, stages), { stageId: "s2" });
  assert.deepEqual(defaultSelection(goals, [stages[0]!]), { stageId: "s1" });
  assert.deepEqual(defaultSelection(goals, []), { goalId: "g1" });
  assert.equal(defaultSelection([], []), null);
  const tree = goalTree(goals, stages);
  assert.deepEqual(tree.items.map(item => [item.goal.id, item.stages.map(stage => stage.id)]), [["g1", ["s1"]], ["g2", ["s2"]]]);
  assert.deepEqual(tree.orphans.map(stage => stage.id), ["s3"]);
});

test("a Task under the chosen milestone is tagged by whose hands it is in, open ones first and closed ones apart", () => {
  const tag = (phase: LeaderWorkTask["phase"], taskState: LeaderWorkTask["taskState"] = "todo", sessionLine: LeaderWorkTask["sessionLine"] = null) => stageTaskTag({ phase, taskState, sessionLine });
  assert.deepEqual(tag("rework"), { label: "被打回", tone: "waiting" });
  assert.deepEqual(tag("awaiting_acceptance"), { label: "等验收", tone: "sky" });
  assert.deepEqual(tag("running", "in_progress"), { label: "在做", tone: "running" });
  assert.deepEqual(tag("unassigned"), { label: "没人接", tone: "idle" });
  assert.equal(tag("unassigned", "todo", { sessionId: "s", state: "queued" } as never).label, "等接手");
  assert.equal(tag("blocked").label, "受阻");
  assert.equal(tag("closed", "done").label, "已关闭");
  assert.equal(tag("cancelled", "cancelled").label, "已取消");
  assert.equal(tag("awaiting_close").label, "等关闭", "other open phases keep the task list's word");
  const { open, closed } = splitStageTasks([row("a", "closed", "s"), row("b", "unassigned", "s"), row("c", "rework", "s"), row("d", "cancelled", "s")]);
  assert.deepEqual(open.map(item => item.taskId), ["c", "b"]);
  assert.deepEqual(closed.map(item => item.taskId), ["a", "d"]);
});

test("the goal's milestones as a path by due date, and its gaps grouped into reviews waiting and milestones in work", () => {
  const m = (id: string, dueOn: string | null, group: "achieved" | "review" | "working" | "other", allClosed: boolean | null, shortStatus: string) =>
    ({ name: `里程碑 ${id}`, group, shortStatus, allClosed, stage: { id, dueOn } });
  const rows = [m("w", "2026-12-10", "working", false, "在做"), m("x", null, "other", null, "待接受"), m("r", "2026-12-04", "review", true, "等你回看"), m("a", "2026-12-03", "achieved", true, "已达成")];
  const path = milestonePath(rows);
  assert.deepEqual(path.points.map(point => point.label), ["里程碑 a", "里程碑 r", "里程碑 w", "里程碑 x"], "by due date, none last");
  assert.deepEqual(path.points.map(point => [point.note, point.tone, point.filled]), [
    ["12-03 · 已达成", "idle", true], ["12-04 · 等你回看", "waiting", true], ["12-10 · 在做", "running", false], ["未定 · 待接受", "idle", false]]);
  assert.equal(path.points[3]!.description, "任务数未登记");
  assert.match(path.label, /^4 个里程碑按到期日排开，1 个已达成、1 个等你回看、1 个在做、1 个其他状态；实心表示名下任务全部关闭$/);
  const gaps = goalGaps(rows);
  assert.deepEqual(gaps.review.map(row => row.stage.id), ["r"]);
  assert.deepEqual(gaps.working.map(row => row.stage.id), ["w", "x"]);
});

test("the chosen milestone's check method in one line, and a gap that says how long it is past due", () => {
  assert.equal(checkSummary(null), null);
  assert.equal(checkSummary("  "), null);
  assert.deepEqual(checkSummary("谁查：使用者本人；之前由需求会话准备。算到了：六个问题在页面上都答得出；其余不算。"), { short: "六个问题在页面上都答得出", cut: true });
  assert.deepEqual(checkSummary("由验收者写结论。另附记录。"), { short: "由验收者写结论。", cut: true });
  assert.deepEqual(checkSummary("一句话"), { short: "一句话", cut: false });
  assert.equal(checkSummary("长".repeat(120))!.short.length, 91);
  assert.equal(milestoneGapLine({ group: "review", late: 4, gap: "任务都做完了，等回看结论" }), "过期 4 天；任务都做完了，等回看结论");
  assert.equal(milestoneGapLine({ group: "working", late: 0, gap: "1 项任务未关闭（1 项未开始）" }), "1 项任务未关闭（1 项未开始）");
});
