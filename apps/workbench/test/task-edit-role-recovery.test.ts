import assert from "node:assert/strict";
import { test } from "node:test";
import * as ReactModule from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { MutationContext } from "../src/shared/ActionForm.tsx";
import { TaskArrangementFacts } from "../src/features/workflow/TaskArrangement.tsx";
import { TaskNowLine } from "../src/features/workflow/TaskNow.tsx";
import { TaskTiming } from "../src/shared/taskTiming.tsx";
import { TaskActionsTab, ownerOptions } from "../src/features/workflow/TaskActionsTab.tsx";

// Shared parts written for the automatic JSX runtime expect React in scope under this test loader.
Object.assign(globalThis, { React: ReactModule });
// The task page's reads go through TanStack Query; rendered once on the server, nothing has been read yet.
const render = (element: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, element));
const actions = (props: Record<string, unknown>) => createElement(TaskActionsTab, { leader: null, leaderState: "ready", documents: {}, documentsPending: false,
  onRereadLeader: () => {}, ...props } as never);

const owner = "10000002-0000-4000-8000-000000000002";
const task = { projectId: "10000001-0000-4000-8000-000000000001", id: "10000003-0000-4000-8000-000000000003",
  version: 2, currentRevisionId: "10000004-0000-4000-8000-000000000004", title: "保留原任务编辑", kind: "implementation",
  content: "已写正文", acceptance: "独立验收", owner, state: "todo" };
const detail = { task, revision: { id: task.currentRevisionId }, basis: null, links: [], impacts: [], deliveries: [], observations: [], closures: [] } as unknown as TaskDetail;
const context = { token: "fixture", projectId: task.projectId,
  principal: { actorId: "editor", projectIds: [task.projectId], permissions: ["task", "document", "session"] }, blocked: false,
  onAttempt: () => true, onKnown: () => {}, onChanged: () => {}, draftScope: `task:${task.id}`, draftBaseline: task.currentRevisionId } as MutationContext;

test("Task edit remains available while the Role directory is loading or unavailable", () => {
  // Forms mount when their row opens; the update form is opened here, as a person would.
  const html = render(actions({ context, detail, open: "update" }));
  assert.match(html, /更新任务内容/);
  assert.match(html, /name="content"/);
  assert.match(html, /name="acceptance"/);
  assert.match(html, /当前负责者（职责目录待核对）/);
  assert.match(html, new RegExp(`value="${owner}"`));
  // The same holds when the directory could not be read; a read directory lists the roles after the kept owner.
  assert.deepEqual(ownerOptions(owner, { error: new Error("职责暂不可读") }), [{ value: owner, label: "当前负责者（职责目录待核对）" }]);
  const roles = [{ id: "other", state: "active", standing: "active", proposal: { title: "其他职责" } }] as never;
  assert.deepEqual(ownerOptions(owner, { data: roles }).map(item => item.label), ["当前负责者（未核为正式或试行的职责）", "其他职责 · 正式"]);
});

test("Task actions expose planning, dependency and exact-position Leader review", () => {
  const leader: LeaderWorkTask = {
    kind: "task", taskId: task.id, version: task.version, currentRevisionId: task.currentRevisionId,
    workChangeSequence: 17, title: task.title, taskKind: "implementation", taskState: "todo",
    phase: "ready", nextAction: "核对当前版本后安排执行", responsible: { kind: "role", id: owner, label: "实施负责人" },
    assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null,
    goal: null, stage: null,
    plan: { plannedStartAt: null, dueAt: null, priority: null, version: 0, actorId: null, updatedAt: null },
    dependencies: [], dependencyVersion: 0, review: null,
    dates: { createdAt: "2026-10-29T00:00:00Z", businessChangedAt: "2026-10-29T00:00:00Z",
      startedAt: null, completedAt: null, observedAt: "2026-10-29T00:00:00Z" },
    actionKey: "task:fixture",
  };
  const reviewContext = { ...context,
    principal: { ...context.principal, permissions: ["task", "document", "session", "management"], decisions: true } } as MutationContext;
  const html = render(actions({ context: reviewContext, detail, leader, open: "review" }));
  assert.match(html, /设置计划、截止与优先级/);
  assert.match(html, /设置前置任务依赖/);
  assert.match(html, /记录 Leader 处理决定/);
  assert.match(html, /已核对当前工作/);
});

test("Task timing names the actual waiting party and does not present the owner Role as Leader", () => {
  const timing = { current: { stage: "awaiting_acceptance", startedAt: "2026-11-04T13:00:00Z",
    endedAt: null, elapsedMs: 60_000, source: { kind: "observation", id: "used" },
    waitingFor: { kind: "role", id: owner } }, rounds: [], createdAt: null,
    publication: { at: null, source: "unknown" }, latestEffectiveProgress: null,
    executionActivity: null, observedAt: "2026-11-04T13:01:00Z" };
  const ownerHtml = renderToStaticMarkup(createElement(TaskTiming, { timing: timing as never }));
  assert.match(ownerHtml, /等待 任务负责职责/);
  assert.doesNotMatch(ownerHtml, /项目统筹|Leader|Role|Session/);
  assert.doesNotMatch(ownerHtml, new RegExp(owner), "the role's raw ID belongs to the full-identifier layer");
  const consumerHtml = renderToStaticMarkup(createElement(TaskTiming, { timing: {
    ...timing, current: { ...timing.current, waitingFor: { kind: "consumer", id: "qa-actor" } },
  } as never }));
  assert.match(consumerHtml, /等待 指定验收者 · 项目成员（未登记名字）/);
  for (const [kind, words] of [["session", "智能体"], ["leader", "Leader"], ["publisher", "发布维护者"], ["user", "指定的人"]] as const) {
    const html = renderToStaticMarkup(createElement(TaskTiming, { timing: { ...timing, current: { ...timing.current, waitingFor: { kind, id: null } } } as never }));
    assert.match(html, new RegExp(`等待 ${words}`), kind);
  }
});

test("Task detail exposes current plan, responsibility, consumer, source and next action", () => {
  const leader: LeaderWorkTask = {
    kind: "task", taskId: task.id, version: task.version, currentRevisionId: task.currentRevisionId,
    workChangeSequence: 21, title: task.title, taskKind: "implementation", taskState: "todo",
    phase: "blocked", nextAction: "等待前置结果验收",
    responsible: { kind: "role", id: owner, label: `负责 Role ${owner}` },
    assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: "dependency",
    goal: { goalId: "10000005-0000-4000-8000-000000000005", outcome: "交付可核对结果" },
    stage: { stageId: "10000006-0000-4000-8000-000000000006", deliverable: "最小切片" },
    plan: { plannedStartAt: "2026-10-29T01:00:00Z", dueAt: "2026-10-30T01:00:00Z",
      priority: 2, version: 3, actorId: "leader", updatedAt: "2026-10-29T00:00:00Z" },
    dependencies: [{ taskId: "10000007-0000-4000-8000-000000000007", title: "前置结果",
      state: "in_progress", currentRevisionId: "10000008-0000-4000-8000-000000000008",
      acceptanceSatisfied: false, reason: "需先验收" }],
    dependencyVersion: 2, review: null,
    dates: { createdAt: "2026-10-29T00:00:00Z", businessChangedAt: "2026-10-29T00:00:00Z",
      startedAt: null, completedAt: null, observedAt: "2026-10-29T00:00:00Z" },
    actionKey: "task:fixture",
  };
  const withAcceptance = { ...detail, proposal: {
    projectId: task.projectId, taskId: task.id, taskRevisionId: task.currentRevisionId, stageId: null,
    consumer: "acceptance-agent", useRequired: true, acceptanceMode: "independent_agent",
    evidence: "来自需求会话的固定依据", stopCondition: "前置结果变化时停止", createdAt: "2026-10-29T00:00:00Z",
  } } as TaskDetail;
  const html = render(createElement(TaskArrangementFacts, {
    leader, detail: withAcceptance, projectId: task.projectId, responsibleName: "验收与流程负责人",
  }));
  // The next step names what holds the task (the unaccepted prerequisite), in the workbench's words; the
  // projection's nextAction is text for agents and is not shown.
  // The next step moved to the "现在" line under the title; the fold no longer repeats it.
  assert.doesNotMatch(html, /下一步：/);
  const nowHtml = render(createElement(TaskNowLine, { detail: withAcceptance, leaderState: "ready", linkForTab: () => "#", openTab: () => {},
    leader: { ...leader, timing: { current: { stage: "unassigned", startedAt: "2026-10-29T00:00:00Z", endedAt: null, elapsedMs: 7200000,
      waitingFor: { kind: "leader", id: null }, source: null } } } as never }));
  assert.match(nowHtml, /现在：[^<]*等Leader[^<]*已 2\s小时[^<]*等待前置任务「前置结果」通过验收；处理后再安排承接/);
  assert.match(nowHtml, /最新验收：还没有验收结论/);
  assert.doesNotMatch(html, /等待前置结果验收/);
  assert.match(html, /P2 · 计划开始/);
  assert.match(html, /责任<\/p><div[^>]*>职责 · 验收与流程负责人/);
  assert.doesNotMatch(html, new RegExp(`负责 Role ${owner}`));
  assert.match(html, /项目成员（未登记名字）/);
  assert.match(html, /来自需求会话的固定依据/);
  assert.match(html, /仍在等待真实验收/);
});

// ---- Task 486acdf2: the delivery's precondition decides whether acceptance can be entered ----------------------------------------
const waitingLeader = (convention: Record<string, unknown>) => ({
  kind: "task", taskId: task.id, version: 3, currentRevisionId: task.currentRevisionId, workChangeSequence: 20, title: task.title, taskKind: "implementation",
  taskState: "in_progress", phase: "awaiting_acceptance", nextAction: "等待发布", responsible: { kind: "consumer", id: "agent", label: "验收者" },
  assignment: null, latestRun: null, delivery: null, pendingImpactCount: 0, queueHold: null, goal: null, stage: null,
  plan: { plannedStartAt: null, dueAt: null, priority: null, version: 0, actorId: null, updatedAt: null }, dependencies: [], dependencyVersion: 0, review: null,
  dates: { createdAt: "2026-10-29T00:00:00Z", businessChangedAt: "2026-10-29T00:00:00Z", startedAt: null, completedAt: null, observedAt: "2026-10-29T00:00:00Z" },
  actionKey: "task:fixture", acceptanceConvention: convention }) as unknown as LeaderWorkTask;
const deliveredDetail = { ...detail, task: { ...task, state: "in_progress", version: 3 }, proposal: { acceptanceMode: "independent_agent", consumer: "agent", useRequired: true },
  deliveries: [{ id: "10000005-0000-4000-8000-000000000005", taskId: task.id, taskRevisionId: task.currentRevisionId, artifactRef: "pr", artifactRevision: "r1", contentHash: "a".repeat(64),
    technicalResult: "passed", technicalEvidence: "ok", reason: "deliver", actorId: "author", createdAt: "2026-11-01T00:00:00Z" }] } as unknown as TaskDetail;

test("while the precondition is not marked the page says so and offers no use-observation or close entrance; once marked both return", () => {
  const writer = { ...context, principal: { ...context.principal, permissions: ["task", "document", "session", "management"], decisions: true } } as MutationContext;
  const waiting = waitingLeader({ acceptanceTarget: "named_agent", acceptancePrecondition: "release", readiness: "waiting_precondition", namedAgent: "agent", preconditionMark: null });
  const blocked = render(actions({ context: writer, detail: deliveredDetail, leader: waiting, open: "observation" }));
  assert.match(blocked, /前置：未满足（等待发布，尚未标记已满足）/);
  assert.match(blocked, /data-precondition="waiting"/);
  assert.doesNotMatch(blocked, /记录使用观察|记录本次交付的使用观察/, "no use-observation entrance while waiting");
  assert.doesNotMatch(render(actions({ context: writer, detail: deliveredDetail, leader: waiting, open: "close" })), /核对验收并关闭任务/, "nor a close entrance");
  const marked = waitingLeader({ acceptanceTarget: "named_agent", acceptancePrecondition: "release", readiness: "ready", namedAgent: "agent",
    preconditionMark: { actorId: "release-owner", evidence: "released in build 9a4020a5", markedAt: "2026-11-12T03:00:00.000Z" } });
  const open = render(actions({ context: writer, detail: deliveredDetail, leader: marked, open: "observation" }));
  assert.doesNotMatch(open, /data-precondition="waiting"/);
  assert.match(open, /记录使用观察/, "the entrance returns once the precondition is marked");
  // A Task that declares no precondition is not held back.
  const plain = waitingLeader({ acceptanceTarget: null, acceptancePrecondition: null, readiness: "ready", namedAgent: null, preconditionMark: null });
  assert.match(render(actions({ context: writer, detail: deliveredDetail, leader: plain, open: "observation" })), /记录使用观察/);
});
