// 一项职责: who confirmed the text, whether it took effect, whether it stays in effect, and the Role YAML file read and
// written the way `evoloop role plan|apply` reads and writes it. Pure; the page draws these sentences and figures.
import assert from "node:assert/strict";
import test from "node:test";
import type { RoleRecord, RoleRevision, RoleTrialReview, StoredRoleProposal } from "@evoloop/contracts/roles";
import type { RoleDescriptionDelivery, RoleStanding } from "@evoloop/contracts/role-skills";
import {
  ago, confirmation, decisionNote, reviewDatePassed, evidenceFigures, headSentence, headTiles, inForce, previousInForce, revisionKinds, sameText, sessionLines, stripDuties, textChanges,
  versionTrack, workText,
} from "../src/features/roles/roleStanding.ts";
import { parseRoleYaml, roleYaml, scalar } from "../src/features/roles/roleYaml.ts";

const projectId = "10000000-0000-4000-8000-000000000001";
const roleId = "20000000-0000-4000-8000-000000000002";
const taskId = "30000000-0000-4000-8000-000000000003";
const manager = "40000000-0000-4000-8000-000000000004";
const leader = "50000000-0000-4000-8000-000000000005";
const now = Date.parse("2026-12-12T12:00:00Z");
const at = (days: number, hour = 9) => new Date(now + days * 86_400_000 - (12 - hour) * 3_600_000).toISOString();
const name = (actorId: string) => actorId === manager ? "经理" : actorId === leader ? "统筹" : "某人";

const proposal: StoredRoleProposal = {
  title: "独立验收", roleClass: "business", goal: "交付在合并前被独立核对", independentResponsibility: "实现者不能自己验收",
  ownerScope: "验收结论与返工单", inputs: ["任务的验收标准", "交付物"], writableAssets: [], deliverables: ["验收结论"],
  triggers: ["任务交付后"], workflow: "读标准，逐条核对，写结论", handoffBoundary: "不改实现",
  evidence: [
    { kind: "rework", observation: "上周三项返工", sourceRef: `task:${taskId}`, observedAtUtc: at(-10) },
    { kind: "effect", observation: "返工少了", sourceRef: `task:${taskId}`, observedAtUtc: at(-9) },
    { kind: "cost", observation: "每次十分钟", sourceRef: `task:${taskId}`, observedAtUtc: at(-9) },
  ],
  alternatives: [
    { kind: "method", assessment: "清单不够", estimatedCost: "低" }, { kind: "knowledge", assessment: "文档没人读", estimatedCost: "低" },
    { kind: "another-instance", assessment: "同一视角", estimatedCost: "中" }, { kind: "temporary-assignment", assessment: "不持续", estimatedCost: "中" },
  ],
  baseline: "三项返工", expectedEffect: "一项以内", costLimit: "每天一小时", trialDays: 14, reviewAtUtc: at(4), exitCriteria: "连续两次漏检",
  firstTaskId: taskId,
};
const revised: StoredRoleProposal = { ...proposal, workflow: "读标准，逐条核对，附证据写结论", triggers: ["任务交付后", "有人要求复核时"] };
const revision = (version: number, state: RoleRevision["state"], text: StoredRoleProposal, reason: string, actorId = manager, day = -10 + version): RoleRevision =>
  ({ projectId, roleId, id: `rev-${version}`, version, state, proposal: text, actorId, reason, createdAtUtc: at(day) });
const role = (overrides: Partial<RoleRecord> = {}): RoleRecord => ({
  projectId, id: roleId, version: 4, currentRevisionId: "rev-4", state: "trial", proposal, proposedBy: leader, createdAtUtc: at(-9),
  trialStartedAtUtc: at(-8), reviewAtUtc: at(4), mergeTargetRoleId: null, ...overrides,
});
// 1 proposed by 统筹, 2 accepted by 经理, 3 an agent bound (same text), 4 a revision waiting.
const history = [
  revision(1, "candidate", proposal, "proposed", leader), revision(2, "trial", proposal, "先试两周"),
  revision(3, "trial", proposal, "runtime session binding"), revision(4, "candidate", revised, "多一个触发时机", leader),
];
const session = (overrides: Partial<RoleDescriptionDelivery>): RoleDescriptionDelivery => ({
  sessionId: "s1", name: "验收一号", currentVersion: 3, deliveredVersion: 3, deliveredAt: at(-7), lastWorkedAt: at(0, 11), lastWorkedKind: "message",
  lastWorkedVersion: 3, sameTextAsRole: true, ...overrides,
});
const standing = (overrides: Partial<RoleStanding> = {}): RoleStanding => ({
  projectId, roleId, windowDays: 7, sinceUtc: at(-7),
  effective: { revisionId: "rev-3", version: 3, state: "trial", decision: "accept-trial", actorId: manager, reason: "先试两周", atUtc: at(-8) },
  pending: { revisionId: "rev-4", version: 4, state: "candidate", proposedBy: leader, proposedAtUtc: at(0, 9), reason: "多一个触发时机", deferred: null },
  sessions: [session({})],
  evidence: { firstTask: { id: taskId, title: "验收登录改版", state: "done" }, tasks: { in_progress: 1, todo: 2, done: 3 }, runs: { completed: 4, failed: 1, interrupted: 1 },
    deliveries: { count: 5, tasks: 4, reworkedTasks: 1, used: 3 } },
  ...overrides,
});

test("each version says what it was: a binding or a handoff repeats the text, a decision moves the state", () => {
  assert.deepEqual(revisionKinds(history, []), ["proposed", "accepted", "bound", "revised"]);
  const rejected = [...history, revision(5, "trial", proposal, "reject: 不需要")];
  assert.deepEqual(revisionKinds(rejected, []).at(-1), "restored", "a rejected revision returns to the text in force: the version says so");
  const reviewed: RoleTrialReview = { projectId, id: "review", roleId, revisionId: "rev-5", decision: "activate", effectEvidence: "", effectEvidenceRefs: [], costEvidence: "",
    costEvidenceRefs: [], baselineComparison: "", actorId: manager, reason: "", createdAtUtc: at(0) };
  assert.equal(revisionKinds([...history.slice(0, 3), revision(5, "active", proposal, "review")], [reviewed]).at(-1), "activated");
  assert.ok(sameText({ ...proposal, roleClass: "system" }, proposal), "the class is not part of what an agent is told");
  assert.ok(!sameText(revised, proposal));
});

const live = (value: RoleStanding = standing(), r = role({ state: "candidate" }), revisions = history) => inForce(r, revisions, revisionKinds(revisions, []), [], value);

test("what is in force: read live, or worked out from the versions and reviews when the live read is missing", () => {
  assert.deepEqual(live(), { revisionId: "rev-3", version: 3, live: true, pending: standing().pending,
    decision: { actorId: manager, atUtc: at(-8), reason: "先试两周", version: 3, decision: "accept-trial" } });
  const worked = inForce(role({ state: "candidate" }), history, revisionKinds(history, []), [], null);
  assert.deepEqual([worked.revisionId, worked.version, worked.live], ["rev-3", 3, false], "the binding repeats the accepted text: it is the version agents are told");
  assert.deepEqual(worked.decision && [worked.decision.actorId, worked.decision.version, worked.decision.decision], [manager, 2, "accept-trial"]);
  assert.deepEqual(worked.pending && [worked.pending.revisionId, worked.pending.version, worked.pending.proposedBy, worked.pending.reason], ["rev-4", 4, leader, "多一个触发时机"]);
  const activated = [...history.slice(0, 3), revision(4, "active", proposal, "review")];
  const review: RoleTrialReview = { projectId, id: "review", roleId, revisionId: "rev-4", decision: "activate", effectEvidence: "", effectEvidenceRefs: [], costEvidence: "",
    costEvidenceRefs: [], baselineComparison: "", actorId: leader, reason: "效果达到", createdAtUtc: at(-1) };
  const kept = inForce(role({ state: "active" }), activated, revisionKinds(activated, [review]), [review], null);
  assert.deepEqual(kept.decision && [kept.decision.actorId, kept.decision.reason, kept.decision.decision, kept.revisionId], [leader, "效果达到", "activate", "rev-4"]);
  const restored = [...history.slice(0, 3), revision(4, "candidate", revised, "改", leader), revision(5, "trial", proposal, "reject: 不要")];
  assert.equal(inForce(role(), restored, revisionKinds(restored, []), [], null).revisionId, "rev-3", "a version restored after a rejection is not an acceptance");
  assert.equal(inForce(role({ state: "candidate" }), history.slice(0, 1), ["proposed"], [], null).revisionId, null);
});

test("谁确认的: the relay of steps that put the text in force", () => {
  const kinds = revisionKinds(history, []);
  const flow = confirmation(role({ state: "candidate" }), history, kinds, live(), name, now);
  assert.deepEqual(flow.steps.map(step => step.label), ["提出", "接受试行", "试行", "回看", "转正或撤回"]);
  assert.equal(flow.steps[0]!.note, `统筹 · ${at(-9).slice(5, 10)}`);
  assert.match(flow.steps[1]!.note, /^经理 · /);
  assert.equal(flow.current, 2, "on trial: the step under way is 试行");
  assert.equal(flow.steps[2]!.note, "第 9 天 / 共 14 天");
  assert.equal(flow.outline, "4 版：提出、接受试行、绑定、提修订");
  const first = history.slice(0, 1);
  const unaccepted = confirmation(role({ state: "candidate", trialStartedAtUtc: null }), first, ["proposed"], live(standing({ effective: null }), role({ state: "candidate" }), first), name, now);
  assert.equal(unaccepted.current, 1);
  assert.equal(unaccepted.steps[1]!.note, "等人定");
});

test("有没有生效: the version track marks the text in force, the pending one, and bindings as small records", () => {
  const track = versionTrack(history, revisionKinds(history, []), live());
  assert.deepEqual(track.points.map(point => [point.version, point.tone, point.filled, point.minor]),
    [[1, "blue", true, false], [2, "blue", true, false], [3, "green", true, false], [4, "waiting", false, false]]);
  assert.equal(track.points[2]!.note, "绑定 · 生效");
  assert.equal(track.points[3]!.note, "提修订 · 待定");
  const long = Array.from({ length: 15 }, (_, index) => revision(index + 1, "trial", proposal, index ? "runtime session binding" : "accept-trial"));
  const cut = versionTrack(long, revisionKinds(long, []), live(standing({ effective: null, pending: null }), role(), long));
  assert.equal(cut.points.length, 12);
  assert.equal(cut.hidden, 3);
  assert.ok(cut.points.every(point => point.minor && point.tone === "idle"));
});

test("each agent's line: behind first, then not yet delivered, then the ones that have the text in force", () => {
  const lines = sessionLines([
    session({ sessionId: "a", name: "乙" }), session({ sessionId: "b", name: "甲", deliveredVersion: null, deliveredAt: null }),
    session({ sessionId: "c", name: "丙", currentVersion: 2, deliveredVersion: 2, sameTextAsRole: false }),
    session({ sessionId: "d", name: "丁", currentVersion: 2, deliveredVersion: 2, sameTextAsRole: true }),
  ], 3);
  // Behind first, then not yet delivered, then the rest by name (丁 before 乙 in pinyin order).
  assert.deepEqual(lines.map(line => [line.sessionId, line.standing]), [["c", "behind"], ["b", "undelivered"], ["d", "current"], ["a", "current"]]);
  assert.equal(lines[0]!.standingText, "停在第 2 版 · 就绪时补发");
  assert.equal(lines[1]!.standingText, "第 3 版还没送到 · 就绪时补发");
  assert.equal(lines.find(line => line.sessionId === "d")!.standingText, "跟上了 · 内容和生效版一样", "a lower number with the same text is not behind");
  assert.equal(workText(session({}), now), "今天 " + new Date(at(0, 11)).toTimeString().slice(0, 5) + " · 一轮对话（第 3 版）");
  assert.equal(workText(session({ lastWorkedAt: null }), now), "还没有带着它干过活");
});

test("the head: one sentence and four tiles answer the three questions in order", () => {
  const value = standing();
  const lines = sessionLines(value.sessions, 3);
  const tiles = headTiles(role(), live(value, role()), value, lines, name, now);
  assert.deepEqual(tiles.map(tile => tile.label), ["谁确认的", "有没有生效", "一直生效吗", "回看"]);
  assert.deepEqual([tiles[0]!.figure, tiles[0]!.unit], ["经理", "接受试行"]);
  assert.deepEqual([tiles[1]!.figure, tiles[1]!.unit], ["1 / 1", "个按第 3 版在做"]);
  assert.equal(tiles[2]!.figure, "1 小时前");
  assert.deepEqual([tiles[3]!.figure, tiles[3]!.unit], ["4", "天后"]);
  const sentence = headSentence(role(), live(value, role()), value, lines, name, now);
  assert.match(sentence, /^独立验收有一版修订等人定：统筹 3 小时前提的，接受之前智能体仍按第 3 版做。/);
  assert.match(sentence, /1 个智能体都收到了第 3 版，最近一次带着它干活是 1 小时前。近 7 天交付 5 份，1 项交了不止一次。/);
  const overdue = headTiles(role({ reviewAtUtc: at(-2) }), live(value, role()), value, lines, name, now)[3]!;
  assert.deepEqual([overdue.figure, overdue.tone], ["过了 2", "blocked"]);
  assert.match(headSentence(role({ reviewAtUtc: at(-2) }), live(standing({ pending: null }), role()), standing({ pending: null }), lines, name, now), /^独立验收在试行：.*由经理接受（“先试两周”）。.*回看日已过 2 天，还没有回看记录。$/);
  const none = standing({ effective: null, sessions: [] });
  const nobody = headTiles(role({ state: "candidate" }), live(none, role({ state: "candidate" }), history.slice(0, 1)), none, [], name, now);
  assert.deepEqual([nobody[0]!.figure, nobody[0]!.note, nobody[1]!.note], ["还没有", "提出了，等人定", "接受之后才会发给智能体"]);
  assert.equal(headSentence(role({ state: "candidate" }), live(none, role({ state: "candidate" }), history.slice(0, 1)), none, [], name, now),
    "独立验收是统筹 3 小时前提出的新职责，等人定；接受之前，职责书不会发给任何智能体。", "a first proposal has no version in force to fall back on");
  // Without the live read: who confirmed it is still said, from the versions; what only the live read knows is said as not read.
  const unread = inForce(role(), history.slice(0, 3), revisionKinds(history.slice(0, 3), []), [], null);
  const blind = headTiles(role(), unread, null, [], name, now);
  assert.deepEqual([blind[0]!.figure, blind[0]!.unit, blind[1]!.note, blind[2]!.note], ["经理", "接受试行", "各智能体收到哪一版，这次没读到", "最近一次带着它干活，这次没读到"]);
  assert.match(headSentence(role(), unread, null, [], name, now), /^独立验收在试行：.*由经理接受（“先试两周”）。各智能体收到哪一版、最近一次带着它干活，这次没读到。12-16 回看，还有 4 天。$/);
  assert.equal(ago(new Date(now - 30_000).toISOString(), now), "刚才");
});

test("the head distinguishes a restricted empty view from a project with no current sessions", () => {
  const project = standing({ sessions: [], closedSessions: [session({})], sessionScope: "project", pending: null });
  const restricted = standing({ ...project, closedSessions: [], sessionScope: "restricted" });
  const duty = role();
  const force = live(project, duty);
  const tiles = headTiles(duty, force, restricted, [], name, now);
  assert.match(tiles[1]!.note, /当前权限范围内没有可见的承担会话/);
  assert.equal(tiles[1]!.figure, "—");
  assert.match(tiles[2]!.note, /当前权限范围内没有可见的工作记录/);
  assert.doesNotMatch(headSentence(duty, force, restricted, [], name, now), /还没有智能体担|没发给任何人/);
  assert.equal(headTiles(duty, force, project, [], name, now)[1]!.figure, "0");
  assert.match(headSentence(duty, force, project, [], name, now), /当前还没有智能体担这项职责。近 7 天交付 5 份/);
});

test("效果: tasks, runs and deliveries of the window as figures", () => {
  const figures = evidenceFigures(standing());
  assert.deepEqual(figures.firstTask, { title: "验收登录改版", id: taskId, done: true, stateText: "做完了" });
  assert.deepEqual(figures.tasks, { total: 6, doing: 1, todo: 2, done: 3 });
  assert.deepEqual(figures.runs, { total: 6, completed: 4, interrupted: 1, failed: 1, running: 0, queued: 0, other: 0 });
  // A Run only reserved has not started; one dispatching or running has not ended. Each is said for what it is, not as "other".
  const live = evidenceFigures({ ...standing(), evidence: { ...standing().evidence, runs: { completed: 1, running: 1, dispatching: 1, requested: 2, unknown: 1 } } });
  assert.deepEqual(live.runs, { total: 6, completed: 1, interrupted: 0, failed: 0, running: 2, queued: 2, other: 1 });
  assert.deepEqual(figures.deliveries, { count: 5, tasks: 4, reworked: 1, used: 3 });
});

test("原文: what changed between two texts, and the last text in force before this one", () => {
  assert.deepEqual(textChanges(proposal, revised).map(change => [change.label, change.before, change.after]),
    [["什么时候做", "任务交付后", "任务交付后；有人要求复核时"], ["做法", "读标准，逐条核对，写结论", "读标准，逐条核对，附证据写结论"]]);
  const accepted = [...history, revision(5, "trial", revised, "accept-trial: 好")];
  const kinds = revisionKinds(accepted, []);
  assert.equal(previousInForce(accepted, kinds, "rev-5")?.id, "rev-2", "the binding repeats rev-2's text, so the comparison is with rev-2's");
  assert.equal(previousInForce(history, revisionKinds(history, []), "rev-3"), null);
});

test("the duty strip keeps every duty up to eight, then only the chosen one and those to look at", () => {
  const items = Array.from({ length: 10 }, (_, index) => ({ id: `r${index}`, due: index === 7 }));
  assert.deepEqual(stripDuties(items.slice(0, 8), item => item.due, "r0"), { shown: items.slice(0, 8), more: 0 });
  const { shown, more } = stripDuties(items, item => item.due, "r2");
  assert.deepEqual(shown.map(item => item.id), ["r2", "r7"]);
  assert.equal(more, 8);
});

test("Role YAML: a plain file that reads back as the same text", async () => {
  const yaml = roleYaml(role(), { version: 3, proposal }, "独立验收 · 第 3 版");
  assert.match(yaml, /^# 独立验收 · 第 3 版\napiVersion: evoloop\/v1\nkind: Role\n/);
  assert.match(yaml, /\nexpectedVersion: 4  #/);
  assert.match(yaml, /\n  writableAssets:\n    \[\]\n/);
  assert.equal(scalar("yes"), "\"yes\"");
  assert.equal(scalar("12:30"), "\"12:30\"");
  assert.equal(scalar("a: b"), "\"a: b\"");
  assert.equal(scalar("读标准"), "读标准");
  const { parse } = await import("yaml");
  const file = parse(yaml) as { spec: StoredRoleProposal; projectId: string; roleId: string; expectedVersion: number };
  assert.deepEqual(file.spec, proposal);
  assert.deepEqual([file.projectId, file.roleId, file.expectedVersion], [projectId, roleId, 4]);
});

test("Role YAML: checked the way role plan checks it, then sent as role.revise", async () => {
  const facts = (open: boolean | null) => ({ nowUtc: new Date(now).toISOString(), firstTaskOpen: async () => open });
  const base = roleYaml(role(), { version: 3, proposal: revised }, "改");
  const withReason = base.replace('reason: ""', 'reason: "多一个触发时机"');
  const ready = await parseRoleYaml(withReason, role(), facts(true));
  assert.ok(ready.ready);
  assert.deepEqual({ ...ready.command, proposal: undefined }, { type: "role.revise", roleId, expectedVersion: 4, proposal: undefined, reason: "多一个触发时机" });
  assert.deepEqual(ready.command.proposal, revised);
  const unready = await parseRoleYaml(base, role({ version: 5 }), facts(false));
  assert.equal(unready.ready, false);
  assert.deepEqual(unready.checks.filter(check => check.ok === false).map(check => check.text.slice(0, 8)), ["文件照抄的是第 ", "还没写修订理由（", "首项任务已经做完"]);
  const unknownTask = await parseRoleYaml(withReason, role(), facts(null));
  assert.ok(unknownTask.ready, "a task that cannot be read is checked by the service");
  const past = await parseRoleYaml(withReason.replace(proposal.reviewAtUtc, at(-1)), role(), facts(true));
  assert.match(past.checks.at(-1)!.text, /回看日已经过了/);
  await assert.rejects(parseRoleYaml(withReason.replace("kind: Role", "kind: Role\nextra: &a 1"), role(), facts(true)), /锚点|字段/);
  await assert.rejects(parseRoleYaml(`${withReason}\nspec: {}`, role(), facts(true)), /普通 YAML/);
  await assert.rejects(parseRoleYaml(withReason.replace(roleId, taskId), role(), facts(true)), /另一项职责/);
  await assert.rejects(parseRoleYaml(withReason.replace(/  alternatives:\n(    .*\n)+?(?=  baseline)/, "  alternatives: []\n"), role(), facts(true)), /备选办法/);
});

test("Role YAML: what role.yml set besides the text comes along and is read back", async () => {
  const facts = { nowUtc: new Date(now).toISOString(), firstTaskOpen: async () => true };
  const settings = { version: 2, spec: { skills: ["evoloop-workflow"], can: ["git.commit" as const], runtime: { provider: "codex" as const, models: ["gpt-6.1-sol"] }, needs: ["see-images" as const] } };
  const yaml = roleYaml(role(), { version: 3, proposal: revised }, "改", settings).replace('reason: ""', 'reason: "多一个触发时机"');
  const { parse } = await import("yaml");
  const file = parse(yaml) as Record<string, unknown>;
  assert.deepEqual([file.skills, file.can, file.runtime, file.needs, file.settingsVersion], [settings.spec.skills, settings.spec.can, settings.spec.runtime, settings.spec.needs, 2]);
  const same = await parseRoleYaml(yaml, role(), { ...facts, settings });
  assert.ok(same.ready);
  assert.equal(same.checks.some(check => check.ok === "warn"), false);
  const changed = await parseRoleYaml(yaml.replace("gpt-6.1-sol", "gpt-6-luna"), role(), { ...facts, settings });
  assert.ok(changed.ready, "the text can still be revised");
  assert.match(changed.checks.find(check => check.ok === "warn")!.text, /evoloop project apply/);
  const none = { version: 3, spec: { can: [] } };
  const empty = roleYaml(role(), { version: 3, proposal: revised }, "改", none);
  assert.deepEqual((parse(empty) as { can: unknown }).can, [], "granting no engine action is not the same as leaving it unset");
  assert.equal((await parseRoleYaml(empty.replace('reason: ""', 'reason: "改"'), role(), { ...facts, settings: none })).checks.some(check => check.ok === "warn"), false);
  // A repository role file carries them although this page never read any.
  assert.ok((await parseRoleYaml(yaml, role(), facts)).ready);
});

test("a pending revision says what the choice will do before it is made, and an accept the service would refuse is said instead", () => {
  const revised = { revised: true, deferred: false, reviewAtUtc: at(8) };
  assert.equal(decisionNote("accept-trial", revised, now), "接受以后从今天重新试行，到 12-20 回看；每个担这项职责的智能体会收到新的职责说明。");
  assert.equal(decisionNote("accept-trial", { ...revised, revised: false }, now), "接受后它成为生效版，每个担这项职责的智能体会收到新的职责说明。");
  assert.equal(decisionNote("defer", revised, now), "暂缓后这一版继续待定；智能体仍按现在的生效版做。");
  assert.equal(reviewDatePassed(at(8), now), false);
  assert.equal(reviewDatePassed(at(-1), now), true);
  // Past the date nothing is chosen for the person: putting it off would end the way to send it again with a new date.
  assert.equal(decisionNote(null, { ...revised, reviewAtUtc: at(-1) }, now), "回看日 12-11 已过，接受不了：改过回看日再提一版。");
  assert.equal(decisionNote("defer", { ...revised, reviewAtUtc: at(-1) }, now), "回看日 12-11 已过，接受不了：改过回看日再提一版。暂缓以后就不能再提修订，只剩不采纳。");
  assert.equal(decisionNote("reject", { revised: false, deferred: true, reviewAtUtc: at(-1) }, now), "回看日 12-11 已过，接受不了：先不采纳，改过回看日再提。不采纳后这项职责结束，只保留历史。");
});
