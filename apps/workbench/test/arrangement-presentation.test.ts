import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { TaskLine } from "../src/features/sessions/ArrangementParts.tsx";
import { workNextStep } from "../src/shared/workPresentation.ts";
import type { RoleRecord } from "@evoloop/contracts/roles";
import {
  capacityUnknownReason, directoryWorkCaption, leaderSeat, noConflictText, noFreeAgentText, readStateOf,
} from "../src/features/sessions/arrangementPresentation.ts";

// The next step per phase moved to shared/workPresentation.ts; its tests are in work-presentation.test.ts.

test("the directory's current work says where it comes from and that its phase is unread", () => {
  assert.equal(directoryWorkCaption("accepted"), "智能体目录记录：已接手 · 阶段未读取");
  assert.equal(directoryWorkCaption("claimed"), "智能体目录记录：已从排队中领取 · 阶段未读取");
  assert.doesNotMatch(directoryWorkCaption("assigned"), /回报/, "the agent did not report it");
});

test("read states separate no answer, a failed read and a previous answer kept after a failed reread", () => {
  assert.equal(readStateOf({}), "loading");
  assert.equal(readStateOf({ error: new Error("x") }), "failed");
  assert.equal(readStateOf({ data: [], error: new Error("x") }), "stale");
  assert.equal(readStateOf({ data: [], error: null }), "ready");
});

test("a vacant Leader seat requires an established duty and a complete current directory", () => {
  const lead = { proposal: { templateKey: "lead" }, state: "trial" } as RoleRecord;
  const duties = { roles: [lead], failed: false, stale: false };
  const page = { nextCursor: null, metadata: { partial: false, limitations: [], generatedAt: "", sourceObservedAt: "" } };
  assert.equal(leaderSeat(duties, "ready", page).label, "还没有智能体");
  assert.equal(leaderSeat(duties, "ready", { ...page, nextCursor: "next" }).label, "待核对");
  assert.equal(leaderSeat(duties, "ready", { ...page, metadata: { ...page.metadata, partial: true } }).label, "待核对");
  assert.equal(leaderSeat(duties, "loading", null).label, "待核对");
  assert.equal(leaderSeat(duties, "stale", page).note, "上次读回，当前待核对");
  assert.equal(leaderSeat(duties, "failed", null).label, "读取失败");
  assert.equal(leaderSeat({ ...duties, roles: null }, "ready", page).label, "待核对");
  assert.equal(leaderSeat({ ...duties, roles: null, failed: true }, "ready", page).label, "读取失败");
  assert.equal(leaderSeat({ ...duties, stale: true }, "ready", page).label, "待核对");
  assert.equal(leaderSeat({ ...duties, roles: [] }, "ready", page).label, "未配置");
  // A revision waiting over approved text leaves the duty standing; a duty never approved is not established.
  const waiting = (trialStartedAtUtc: string | null) => ({ ...duties, roles: [{ ...lead, state: "candidate", trialStartedAtUtc } as RoleRecord] });
  assert.equal(leaderSeat(waiting("2026-11-01T00:00:00Z"), "ready", page).label, "还没有智能体");
  assert.equal(leaderSeat(waiting(null), "ready", page).label, "未配置");
});

test("free capacity is only judged with every open Task and the queues", () => {
  assert.match(capacityUnknownReason("loading", false, "ready")!, /正在读取任务/);
  assert.match(capacityUnknownReason("failed", false, "ready")!, /无法判断谁手上没有任务/);
  // 空闲 is the agent's state; whether it could take new work is worded apart, so the page never answers "谁空闲" twice.
  for (const state of [["loading", false, "ready"], ["failed", false, "ready"], ["ready", false, "ready"], ["ready", true, "failed"], ["ready", true, "loading"]] as const)
    assert.doesNotMatch(capacityUnknownReason(...state)!, /空闲/);
  assert.match(capacityUnknownReason("ready", false, "ready")!, /没有读全/);
  assert.match(capacityUnknownReason("ready", true, "failed")!, /队列暂不可读取/);
  assert.match(capacityUnknownReason("ready", true, "loading")!, /正在读取队列/);
  assert.equal(capacityUnknownReason("ready", true, "ready"), null);
  assert.equal(capacityUnknownReason("stale", true, "stale"), null, "a kept answer is shown, labelled by the page");
});

test("nobody free is only 'everyone has work' when every other agent's work is on record", () => {
  assert.equal(noFreeAgentText({ judged: true, free: [], others: 0, unknown: 0 }), "Leader 以外还没有其他智能体。");
  assert.doesNotMatch(noFreeAgentText({ judged: true, free: [], others: 0, unknown: 0 }), /都有|每个/);
  assert.match(noFreeAgentText({ judged: true, free: [], others: 3, unknown: 0 }), /都有在做、已分派或排队的工作/);
  assert.match(noFreeAgentText({ judged: true, free: [], others: 1, unknown: 0 }), /唯一的智能体有在做/);
  assert.equal(noFreeAgentText({ judged: true, free: [], others: 3, unknown: 1 }), "没有可确认手上没有任务的智能体。");
  assert.match(noFreeAgentText({ judged: true, free: [], others: 2, unknown: 2 }), /都待核对/);
});

test("an agent directory that was not read to its end never says everyone has work (#295 item 1)", () => {
  assert.match(noFreeAgentText({ judged: true, free: [], others: 3, unknown: 0 }, false), /智能体目录没有读全，无法确认谁手上没有任务/);
  assert.doesNotMatch(noFreeAgentText({ judged: true, free: [], others: 3, unknown: 0 }, false), /没有手上空着的智能体：/);
  assert.match(noFreeAgentText({ judged: true, free: [], others: 3, unknown: 0 }, true), /没有手上空着的智能体：/);
});

test("rows listed above the task risks do not make the box say that nothing is wrong", () => {
  assert.equal(noConflictText("ready", true, "", true), "任务之间没有看出冲突（重复承接、依赖、截止、验收责任）。");
  assert.match(noConflictText("ready", true, ""), /记录里没有看出冲突/);
  assert.match(noConflictText("failed", true, "超时", true), /无法判断冲突：超时/, "an unread list is said first, whatever is listed above");
});

test("a personal Task line links back to the board and never exposes an actor key as a name", () => {
  Object.assign(globalThis, { React });
  const task = { taskId: "00000000-0000-4000-8000-000000000001", phase: "unassigned", title: "核对交接" } as LeaderWorkTask;
  const from = { actorId: "reader", href: "/p/project/arrangement" };
  const line = (actorId: string) => renderToStaticMarkup(React.createElement(TaskLine, { projectId: "project", task, from,
    personal: { task, state: "submitted", actorId }, stale: new Map() }));
  assert.match(line("reader"), /已提交证据，待派单人核对 · 你/);
  const html = line("private-actor");
  assert.match(html, /return=.*arrangement/);
  assert.match(html, /已提交证据，待派单人核对 · 项目成员/);
  assert.doesNotMatch(html, /未分派|等 Leader 指定|private-actor/);
});

test("a suspended line in the due list is never called unassigned or running", () => {
  Object.assign(globalThis, { React });
  const task = { taskId: "00000000-0000-4000-8000-000000000002", phase: "unassigned", title: "核对记录" } as LeaderWorkTask;
  const html = renderToStaticMarkup(React.createElement(TaskLine, { projectId: "project", task,
    from: { actorId: "reader", href: "/p/project/arrangement" }, stale: new Map(),
    waiting: { taskId: task.taskId, title: task.title, line: "suspended", position: null, held: true, holdCode: null } }));
  assert.match(html, /队伍已暂停，等恢复后接手/);
  assert.doesNotMatch(html, /未分派|等 Leader 指定|运行中|第 .* 位/);
});

test("the main list and deadline both replace unsafe ready or unassigned advice with a queue check", () => {
  Object.assign(globalThis, { React });
  for (const phase of ["ready", "unassigned"] as const) {
    const task = { taskId: "00000000-0000-4000-8000-000000000003", phase, title: "核对队列" } as LeaderWorkTask;
    for (const extra of [undefined, workNextStep(phase)]) {
      const html = renderToStaticMarkup(React.createElement(TaskLine, { projectId: "project", task, extra, checkQueue: true,
        from: { actorId: "reader", href: "/p/project/arrangement" }, stale: new Map() }));
      assert.match(html, /先核对排队记录和任务版本/);
      assert.doesNotMatch(html, /可开始|可以开始|等 Leader 指定/);
    }
  }
});
