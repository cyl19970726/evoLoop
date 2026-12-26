import { installNameFixture } from "./helpers/member-names.ts";
// One fact, one rule: 今天, the task list, the task page and the goal page read each of these facts through the same function, so they never
// say different things about the same Task or milestone. Each test feeds the same input to what every page uses and pins the answer.
import assert from "node:assert/strict";
import { dutyName, plainNames } from "../src/shared/actorNames.ts";
import { todayActor, todayText } from "../src/shared/readerText.ts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stageAwaitsReview, type StageProjection, type StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { DailyWork } from "../src/features/overview/dailyReport.ts";
import {
  completedInLastDay as todayCompleted, milestonesForGoal, originKind as todayOriginKind, todayFactsKey, todayFactsOptions, todayMilestones, todayWorkGroups,
} from "../src/features/overview/todayWork.ts";
import { journeyMilestones } from "../src/features/stages/journeyMilestones.ts";
import { shortTime } from "../src/features/workflow/taskReadingPresentation.ts";
import { latestChangePresentation } from "../src/features/workflow/taskWorkspacePresentation.ts";
import { dayKeyOf, shortWhen } from "../src/shared/dayTime.ts";
import { projectQueryOptions } from "../src/shared/query.ts";
import { firstReportSentence, returnReason, returnReasonSentence } from "../src/shared/readerText.ts";
import { firstRevisionAuthor } from "../src/shared/taskFacts.ts";
import { completedInLastDay, laterWait } from "../src/shared/taskGroups.ts";
import { humanCheck, originKind, type HumanCheck } from "../src/shared/taskSource.ts";

const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
const stage = (id: string, extra: Partial<StageProjectionStage> = {}) =>
  ({ id, goalId: "goal", shortName: id, dueOn: null, checkMethod: null, inMainTable: true, state: "active", latestReview: null, statusLabel: "进行中", tasks: zero, ...extra }) as unknown as StageProjectionStage;
const projection = (stages: StageProjectionStage[]) => ({ stages, currentStageId: null, today: "2026-12-08", timeZone: "Asia/Shanghai" }) as unknown as StageProjection;

test("A: 今天 and the goal page put a milestone in the same group with the same words", () => {
  const stages = [
    stage("working-empty", { status: "in_progress" }),
    stage("reviewed-closed", { status: "in_progress", tasks: { ...zero, closed: 3, total: 3 }, latestReview: { id: "r" } as never }),
    stage("overdue-empty", { status: "overdue_awaiting_review", dueOn: "2026-12-01", statusLabel: "已到期待回看" }),
    stage("closed-unreviewed", { status: "in_progress", tasks: { ...zero, closed: 2, total: 2 } }),
    stage("achieved", { status: "achieved", state: "reviewed", statusLabel: "达成" }),
    stage("accepted", { status: "accepted_no_tasks", statusLabel: "已接受还没有任务" }),
  ];
  const goalPage = new Map(journeyMilestones(projection(stages), new Map()).map(row => [row.stage.id, row]));
  const today = todayMilestones(projection(stages), []);
  assert.deepEqual(today.map(row => row.stage.id), stages.map(row => row.id), "今天 keeps the projection's order");
  for (const row of today) {
    const other = goalPage.get(row.stage.id)!;
    assert.deepEqual([row.group, row.shortStatus, row.gap], [other.group, other.shortStatus, other.gap], row.stage.id);
    assert.equal(row.awaitingReview, other.group === "review");
  }
  // The client is told by the service (the goal map's `reviewForYou`), which goes by this one.
  const some = [...stages, stage("all-cancelled", { status: "in_progress", tasks: { ...zero, closed: 2, total: 2, cancelled: 2 } }),
    stage("closed-and-cancelled", { status: "in_progress", tasks: { ...zero, closed: 3, total: 3, cancelled: 1 } }), stage("one-open", { status: "in_progress", tasks: { ...zero, inProgress: 1, closed: 2, total: 3, cancelled: 1 } })];
  for (const row of journeyMilestones(projection(some), new Map())) assert.equal(stageAwaitsReview(some.find(item => item.id === row.stage.id)!), row.group === "review", row.stage.id);
  // The counterexamples the review found: 今天 said 没人接, 做完，等回看 and 没人接 where the goal page said 在做, 在做 and 等你回看.
  assert.deepEqual(today.slice(0, 4).map(row => row.shortStatus), ["在做", "在做", "等你回看", "等你回看"]);
});

test("F: the opening tile and 里程碑走到哪 count only the current goal's milestones", () => {
  const rows = [{ stage: { goalId: "a" } }, { stage: { goalId: "b" } }, { stage: { goalId: "a" } }];
  assert.deepEqual(milestonesForGoal(rows, "a"), [rows[0], rows[2]]);
  assert.deepEqual(milestonesForGoal(rows, undefined), []);
});

test("B: 不用今天管的 on 今天 and 约好以后再看 on the list are one rule", () => {
  const now = new Date(2026, 11, 8, 12, 0).getTime(), today = dayKeyOf(new Date(now));
  const laterToday = new Date(2026, 11, 8, 18, 0).toISOString(), tomorrow = new Date(2026, 11, 9, 9, 0).toISOString();
  const item = (taskId: string, more: object = {}) => ({ taskId, phase: "awaiting_acceptance", taskState: "in_progress", ...more }) as unknown as LeaderWorkTask;
  const cases: { row: DailyWork; check: string | null; later: boolean }[] = [
    { row: { item: item("later-today"), wait: { kind: "time", at: laterToday }, verified: true }, check: laterToday, later: false },
    { row: { item: item("tomorrow"), wait: { kind: "time", at: tomorrow }, verified: true }, check: tomorrow, later: true },
    { row: { item: item("handed-off", { reader: { kind: "followed", nextTask: { id: "n", state: "open" }, nextCheckAt: null } }),
      wait: { kind: "task", id: "n", nextCheckAt: null }, verified: true }, check: null, later: true },
    { row: { item: item("handed-off-closed", { reader: { kind: "followed", nextTask: { id: "n", state: "done" }, nextCheckAt: null } }), wait: null, verified: true },
      check: null, later: true },
    { row: { item: item("returned", { phase: "rework" }), wait: { kind: "time", at: tomorrow }, verified: true }, check: tomorrow, later: false },
  ];
  const groups = todayWorkGroups(cases.map(entry => entry.row), today, now);
  for (const { row, check, later } of cases) {
    const id = row.item.taskId;
    assert.equal(!!laterWait(row.item, { nextCheckAt: check }, now), later, `list: ${id}`);
    assert.equal(groups.later.some(entry => entry.item.taskId === id), later, `今天 later: ${id}`);
    assert.equal(groups.advance.some(entry => entry.item.taskId === id), !later, `今天 advance (never dropped): ${id}`);
  }
  assert.equal(laterWait(item("start", { taskState: "todo" }), { executeAt: laterToday }, now), null, "a start later today is today's");
  assert.equal(laterWait(item("start", { taskState: "todo" }), { executeAt: tomorrow }, now)?.reason, "start");
});

test("C: 你提的 / 会话发现 / 来源未读回 is one rule on the three pages, whoever reads it", () => {
  const members = humanCheck({ projectId: "p", status: "available", source: "identity_file", identityFile: "unchanged", items: [
    { actorId: "lead", identityKind: "human" }, { actorId: "zhang", identityKind: "human" }, { actorId: "requirements", identityKind: "agent" },
  ] } as never);
  const detail = (evidence: string) => ({ proposal: { evidence } });
  const cases: [string, Parameters<typeof originKind>[0], HumanCheck, string][] = [
    ["emphasised 使用者", { detail: detail("*使用者*要求当晚改掉。"), author: "requirements" }, members, "owner"],
    ["a hash before 使用者", { detail: detail("3fa9c1e2b 使用者要求当晚改掉。"), author: "requirements" }, members, "owner"],
    ["registered by a person", { detail: detail("值守时发布失败。"), author: "zhang" }, members, "owner"],
    ["registered by a session", { detail: detail("值守时发布失败。"), author: "requirements" }, members, "session"],
    ["no registrant on record", { detail: detail("值守时发布失败。"), author: null }, members, "session"],
    ["registrant not read (or the read failed)", { detail: detail("值守时发布失败。"), author: undefined }, members, "unread"],
    ["member list not read", { detail: detail("值守时发布失败。"), author: "zhang" }, humanCheck(undefined), "unread"],
    ["record not read", undefined, members, "unread"],
    ["a schedule", { detail: detail("使用者要求。"), origin: { scheduleId: "s" } }, members, "schedule"],
  ];
  for (const [name, facts, isHuman, kind] of cases) {
    assert.equal(originKind(facts, isHuman), kind, name);
    assert.equal(todayOriginKind(facts, isHuman), kind, `今天: ${name}`);
  }
  // The first sentence the rule reads is the one 今天 shows.
  assert.equal(firstReportSentence("*使用者*要求当晚改掉。后一句。"), "使用者要求当晚改掉。");
  // Who registered it: the read 今天 and the list make, and the one the task page makes from its revisions, through one function.
  const v2 = { task: { id: "t" }, revision: { version: 2, actorId: "lead" } };
  assert.equal(firstRevisionAuthor(v2, undefined), undefined, "revisions not read: unknown, not 会话发现");
  assert.equal(firstRevisionAuthor(v2, [{ revision: { version: 1, taskId: "t", actorId: "zhang" } }]), "zhang");
  assert.equal(firstRevisionAuthor(v2, []), null);
  assert.equal(firstRevisionAuthor({ task: { id: "t" }, revision: { version: 1, actorId: "lead" } }, undefined), "lead");
});

test("D: 今天's facts read keeps what is on screen across a reread and a changed set", () => {
  const key = todayFactsKey(["a", "b"]);
  assert.deepEqual(key, ["today", "work-facts", ["a", "b"]], "only the Tasks it reads: no observation time");
  const options = projectQueryOptions("p", key, async () => 1, { enabled: true, ...todayFactsOptions });
  assert.equal(typeof options.placeholderData, "function");
  assert.equal((options.placeholderData as (previous: number, query: { queryKey: unknown[] }) => number | undefined)(7, { queryKey: ["project", "p", "today"] }), 7);
});

test("E: 今天 and the task list show the first sentence of the matched return", t => {
  installNameFixture(t);
  const inputs: [string, string][] = [
    ["dev-check 复核 commit 3fa9c1e2b 未包含迁移。", "功能开发 · 验收复核 commit 未包含迁移"],
    ["打回原因：第2条没满足\n截图缺失…", "第2条没满足"],
    ["今天页任务清单里有一项写的负责人和任务页上不一样。队列回执须单独核。", "今天页任务清单里有一项写的负责人和任务页上不一样"],
    ["退回原因：\n任务列表有一行打开了别的任务\r\n技术细节：对照第一次回执。", "任务列表有一行打开了别的任务"],
  ];
  for (const [text, said] of inputs) {
    assert.equal(returnReasonSentence(text), said);
    assert.equal(returnReason([{ id: "o", result: "failed", reason: text, evidence: "" }], "o"), said, "今天 and the list");
  }
  assert.equal(returnReason([{ id: "o", result: "used", reason: "x", evidence: "" }], "o"), "退回原因暂未读回");
  assert.equal(returnReason([{ id: "o", result: "notUsed", evidence: "任务打不开。\n随后查日志。" }], "o"), "任务打不开");
});

test("F: 过去 24 小时完成 counts the same Tasks on 今天 and the list", () => {
  const now = Date.parse("2026-12-08T12:00:00Z"), hourAgo = "2026-12-08T11:00:00Z";
  const done = { taskState: "done", dates: { completedAt: hourAgo }, timing: null } as unknown as LeaderWorkTask;
  const cancelled = { ...done, taskState: "cancelled" } as LeaderWorkTask;
  assert.equal(todayCompleted, completedInLastDay);
  assert.deepEqual(completedInLastDay(done, now), { at: hourAgo, label: "关闭" });
  assert.equal(completedInLastDay(cancelled, now), null, "a cancelled Task is not 完成");
});

test("G: one short time for every page", () => {
  const now = new Date(2026, 11, 8, 12, 0);
  for (const at of [new Date(2026, 11, 8, 4, 28), new Date(2026, 11, 7, 23, 10), new Date(2026, 10, 30, 9, 30), new Date(2025, 0, 2, 8, 0)].map(day => day.toISOString())) {
    const said = shortWhen(at, dayKeyOf(now));
    assert.equal(shortTime(at, now), said, "the task page");
    const item = { taskState: "todo", latestProgress: null, timing: { current: { stage: "unassigned", startedAt: at } } } as unknown as LeaderWorkTask;
    assert.equal(latestChangePresentation(item, now.getTime()).time, said, "the list's 最近一次变化");
  }
  assert.equal(shortWhen(new Date(2026, 11, 8, 4, 28).toISOString(), "2026-12-08"), "今天 04:28");
});

test("G: the shared pieces have no copies left in the pages", () => {
  const root = resolve(import.meta.dirname, "../src/features");
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
  for (const path of files(root)) {
    const text = readFileSync(path, "utf8");
    for (const copy of [/function OriginChip\b/, /const originTones\b/, /function useMinuteNow\b/, /function useReportNow\b/, /function previousResultText\b/,
      /new Intl\.DateTimeFormat\("zh-CN", \{ month: "2-digit", day: "2-digit", hour: "2-digit"/, /function returnReason\(facts[^)]*\): string \{\n\s*const record/])
      assert.doesNotMatch(text, copy, `${path.slice(root.length)} keeps its own ${copy.source}`);
  }
});

test("身份名随当前项目成员登记，标题、正文和责任人读同一份数据", t => {
  installNameFixture(t);
  // 标题里的英文身份名说成人话，今天页（todayText）与任务列表、任务页、里程碑、文档（plainNames）是同一条规则。
  for (const [written, said] of [
    // Leader 是产品自己的词，也是那个智能体和职责的名字：标题里照原样，各页一致，搜页面上看到的字也搜得到。账号 leader 说成统筹。
    ["Leader 每日排程对账", "Leader 每日排程对账"], ["每日复盘：让 User 实际用一遍当天的成果", "每日复盘：让独立体验实际用一遍当天的成果"],
    ["回看 Leader 两项前端技能的试行效果", "回看 Leader 两项前端技能的试行效果"], ["leader 登记", "统筹登记"], ["dev-impl-hard 接手", "功能开发 · 疑难接手"],
    ["leadership 与 misleader 不动", "leadership 与 misleader 不动"],
    ["需求身份用 user 的账号再走一轮", "需求用独立体验的账号再走一轮"],
  ] as const) {
    assert.equal(plainNames(written), said);
    assert.equal(todayText(written), said);
  }
  // 责任人：任务页的 TaskActor 用的也是这张表，不再有“Leader / 需求身份”另一套叫法。
  assert.equal(dutyName("leader"), "统筹");
  assert.equal(dutyName("requirements"), "需求");
  assert.equal(dutyName("dev-check-claude"), "项目成员（未登记名字）");
  assert.equal(dutyName("leader", "leader"), "你");
  assert.equal("需求", todayActor("requirements"));
  assert.equal(todayActor("leader"), dutyName("leader"));
});
