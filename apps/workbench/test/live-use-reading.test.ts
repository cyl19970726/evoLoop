import assert from "node:assert/strict";
import test from "node:test";
import { contentWithAcceptance, stripAcceptanceBlock } from "../../../packages/core/src/live-use.ts";
import { boundarySentence, whyParagraph } from "../src/features/workflow/taskReadingPresentation.ts";
import { progressEvents } from "../src/features/workflow/taskPagePresentation.ts";
import { completionBoundaryFact } from "../src/features/workflow/acceptanceConventionPresentation.ts";
import { boardRows } from "../src/features/stages/milestonePresentation.ts";
import { journeyMilestones } from "../src/features/stages/journeyMilestones.ts";
import { originLabels } from "../src/shared/taskSource.ts";
import { dispatchLabel } from "../src/features/sessions/roundPresentation.ts";

const content = contentWithAcceptance("# 订单页\n\n使用者打不开订单页。", [{ how: "打开订单页", expect: "看到列表" }], "白屏不算");

test("the task page takes the generated acceptance block, markers and all, out of the body and out of 为什么做", () => {
  assert.equal(stripAcceptanceBlock(content), "# 订单页\n\n使用者打不开订单页。");
  assert.doesNotMatch(stripAcceptanceBlock(content), /evoloop:acceptance|\| --- \|/);
  assert.equal(whyParagraph(content), "使用者打不开订单页。");
  assert.equal(whyParagraph(contentWithAcceptance("订单页打不开", [{ how: "a", expect: "b" }], undefined)), "订单页打不开");
  const example = `正文\n\n\`\`\`\n${content.slice(content.indexOf("[//]"))}\`\`\`\n\n后文`;
  assert.equal(stripAcceptanceBlock(example), example, "the page and the service share one rule");
  const unclosed = "[//]: # (evoloop:acceptance)\n作者自己写的";
  assert.equal(stripAcceptanceBlock(unclosed), unclosed, "an opening marker with no end is the author's own text");
});

test("a merged `used` task says what the service says, never 合并后才能关闭", () => {
  const reason = "交了，等真用：约了 person，在 2026-12-25 10:00（北京时间）之前到任务页用一次";
  const fact = completionBoundaryFact("used", { met: false, pullRequest: 12, reason, handedOver: {} as never });
  assert.equal(boundarySentence(fact), `${reason}。`);
});

test("a record of real use is a step of the task: after a bad one the last step is not the acceptance", () => {
  const events = progressEvents({ revisions: null, assignments: null, deliveries: [], closures: [], agentKey: () => "",
    observations: [{ id: "o", observer: "checker", result: "used", createdAt: "2026-12-20T01:00:00.000Z" } as never],
    uses: [{ id: "u", actorId: "person", result: "bad", where: "任务页", seen: "打开是一片空白。", createdAt: "2026-12-20T02:00:00.000Z" } as never] });
  const last = events.at(-1)!;
  assert.deepEqual([last.key, last.text], ["use:u", "在任务页真用记了“不好”：打开是一片空白"]);
});

test("a return is not called an acceptance return: real use sends work back too", () => {
  assert.equal(originLabels.returned, "被打回");
  assert.equal(dispatchLabel({ source: "rework", reworkObservationId: null } as never, "me"), "打回后返工", "a bad real use queued it");
});

test("milestones count neither as 已关闭 nor in the total what was cancelled", () => {
  const tasks = { inProgress: 1, blocked: 0, notStarted: 0, closed: 3, total: 4, cancelled: 2, usedForReal: 0 };
  const projection = { asOf: "2026-12-20T00:00:00.000Z", today: "2026-12-20", timeZone: "UTC", currentStageId: null, currentNote: null,
    tasksNoStage: { unowned: 0, declared: 0 }, stages: [{ id: "s", goalId: "g", shortName: "M1", dueOn: null, checkMethod: null, ladderKeys: [],
      state: "active" as const, status: "in_progress" as const, statusLabel: "进行中", latestReview: null, tasks, inMainTable: true }] };
  assert.equal(boardRows(projection).main[0]!.closed, 1);
  assert.deepEqual(journeyMilestones(projection, new Map())[0]!.tasks, { closed: 1, total: 2 });
});
