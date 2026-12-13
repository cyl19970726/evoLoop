import test from "node:test";
import assert from "node:assert/strict";
import type { ConsumerObservation, Delivery } from "@evoloop/contracts";
import { assignmentRecordMeaning, assignmentRounds, assignmentTime, runInAssignment, stoppedReason } from "../src/features/workflow/assignmentRecordPresentation.ts";
import type { RuntimeRecordEvent, RuntimeRunRecord } from "@evoloop/contracts/runtime";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import {
  acceptanceReports, assignmentAcceptance, clockText, currentRoundText, deliveryRounds, documentLabel, earlierRoundsText, reportDocument, usedDespiteFailedCheck, whoReason, whoReasonText, type WhoFacts,
} from "../src/features/workflow/taskSidePresentation.ts";

const project = "f7ebb738-2025-4609-b9a7-2b4120627c9f";
const doc = "8b249246-0992-414d-a141-b3ff4814dd67", rev = "2d02d7fa-dec5-4ebc-8ba3-268df5919c10";
const now = new Date(2026, 11, 8, 11, 0);
const at = (hour: number, minute = 0, day = 8) => new Date(2026, 11, day, hour, minute).toISOString();

const facts = (over: Partial<WhoFacts> = {}): WhoFacts => ({
  taskId: "t", closed: false, phase: "rework", assignment: { state: "assigned", current: true }, line: null,
  run: { state: "ready", value: { runId: "r", state: "failed" } },
  agent: { status: "held", busy: false, currentTask: null }, hold: null, ...over,
});

test("谁在做 names the first recorded reason it is not moving, and says so when nothing records one", () => {
  const held = facts({ hold: { provider: "codex", category: "quota_exhausted", openedAt: at(4, 27) } });
  assert.equal(whoReasonText(whoReason(held), now), "现在停着：模型服务的额度 04:27 用完了，模型服务没有给出恢复时间，要账号所有者去看额度。");
  assert.equal(whoReasonText(whoReason(facts({ hold: { provider: "claude", category: "authentication_failed", openedAt: at(9, 5, 7) } })), now),
    "现在停着：模型服务的登录授权 12-07 09:05 失效了，等你重新授权。");
  assert.equal(whoReasonText(whoReason(facts({ agent: { status: "working", busy: true, currentTask: { id: "other", title: "文档页" } } }))), "没在动：它正被另一项任务「文档页」占着。");
  const waiting = facts({ agent: { status: "idle", busy: false, currentTask: null } });
  assert.equal(whoReasonText(whoReason(waiting)), "没在动：派给它了，等它确认接手。");
  assert.equal(whoReasonText(whoReason(facts({ assignment: null, agent: null }))), "没在动：还没派人。");
  const accepted = facts({ assignment: { state: "accepted", current: true }, agent: { status: "idle", busy: false, currentTask: null } });
  assert.equal(whoReasonText(whoReason(accepted)), "没在运行，原因没有记录。");
  assert.equal(whoReasonText(whoReason(facts({ run: { state: "ready", value: { runId: "r", state: "running" } } }))), "正在做。");
  assert.equal(whoReason(facts({ agent: { status: "working", busy: true, currentTask: { id: "t", title: "本任务" } } })).kind, "moving");
  assert.equal(whoReason(facts({ phase: "awaiting_acceptance", assignment: null })).kind, "handed-over", "manual delivery can also be waiting for acceptance");
  assert.equal(whoReason(facts({ phase: "awaiting_acceptance", hold: { provider: "codex", category: "quota_exhausted", openedAt: null } })).kind, "handed-over",
    "a delivered round waits for its acceptor, not for the held agent");
  assert.equal(whoReasonText(whoReason(facts({ assignment: { state: "accepted", current: false } }))), "没在动：派给它时任务还是旧版，这一版还没重新派。");
  assert.equal(whoReasonText(whoReason(facts({ assignment: null, line: { state: "queued" } }))), "没在动：排在它的队里，等轮到。");
  assert.equal(whoReason(facts({ closed: true })).kind, "closed");
  assert.equal(whoReasonText(whoReason(facts({ assignment: { state: "unrecorded", current: true } }))), "没在运行，原因没有记录。");
});

test("same-revision confirmations survive duplicate assignments, but do not cross a release, revision or recipient", () => {
  const confirmed: TaskSessionAssignment = {
    projectId: project, taskId: "t", version: 2, taskRevisionId: rev,
    target: { kind: "owned", sessionId: "agent" }, recipientActorId: "executor",
    state: "accepted", ack: null, actorId: "leader", reason: "确认接手", updatedAt: at(8),
  };
  const duplicate = { ...confirmed, version: 3, state: "assigned" as const };
  const current = { ...duplicate, version: 4 };
  assert.equal(assignmentAcceptance(current, [confirmed, current, duplicate]), confirmed);
  assert.equal(assignmentAcceptance(current, [confirmed]), undefined, "a missing version could have released the assignment");
  assert.equal(assignmentAcceptance(current, [{ ...duplicate, state: "released" }, confirmed]), null);
  assert.equal(assignmentAcceptance(current, [duplicate, { ...confirmed, taskRevisionId: "old" }]), null);
  assert.equal(assignmentAcceptance(current, [duplicate, { ...confirmed, recipientActorId: "another" }]), null);
  assert.equal(assignmentAcceptance(current, [duplicate, { ...confirmed, target: { kind: "owned", sessionId: "another" } }]), null);

  const entry = "70000001-0000-4000-8000-000000000001";
  const requested = { ...duplicate, version: 1, reason: `Session line: execution confirmation requested (entry ${entry})` };
  const started = { ...duplicate, taskRevisionId: "started", reason: `Session line: assigned on the started revision (entry ${entry})` };
  const reserved = { ...current, taskRevisionId: "reserved", reason: "Runtime dispatch reserved with unchanged Task input" };
  const previous = { ...requested, version: 1, reason: "先派给别人", recipientActorId: "someone-else" };
  const old = [previous, ...[requested, confirmed, started, reserved].map(row => ({ ...row, version: row.version + 1 }))];
  assert.deepEqual(assignmentRounds(old).map(round => round.rows.map(row => row.version)), [[2, 3, 4, 5], [1]]);
  assert.match(assignmentRecordMeaning(reserved), /同|内容和执行者没有变/);
  assert.equal(assignmentTime("2026-12-07T20:28:20.661Z"), "12-08 04:28");
  assert.equal(stoppedReason("quota_exhausted"), "模型服务的额度或余额用完了");
  assert.equal(stoppedReason(null, "failed; completedAtUtc=2026-12-07T20:27:24.000Z"), "没有记下原因");
  assert.equal(stoppedReason(null, "failed; completedAtUtc=2026-12-07T20:27:24.000Z: explanation"), "具体原因见排查信息");
  assert.equal(assignmentAcceptance(reserved, [started, confirmed, requested]), confirmed);
  assert.equal(assignmentAcceptance(reserved, [started, confirmed]), undefined, "the earlier queue item is missing");
  assert.equal(assignmentAcceptance(reserved, [started, confirmed, { ...requested, reason: "另一轮" }]), null);
  assert.equal(assignmentAcceptance(reserved, [{ ...started, recipientActorId: "replacement" }, confirmed, requested]), null);
  assert.equal(assignmentAcceptance({ ...reserved, reason: "重新派给它" }, [started, confirmed, requested]), null);
});

test("assignment runs follow the same Session between confirmation and the next dispatch", () => {
  const row = {
    projectId: project, taskId: "t", version: 1, taskRevisionId: "accepted-revision",
    target: { kind: "owned", sessionId: "agent" }, recipientActorId: "executor",
    state: "assigned", ack: null, actorId: "leader", reason: "派出", updatedAt: at(2, 50),
  } satisfies TaskSessionAssignment;
  const receipt = { ...row, version: 2, state: "accepted", updatedAt: at(2, 52) } satisfies TaskSessionAssignment;
  const next = { ...row, version: 3, updatedAt: at(3, 30) };
  const before = { rows: [row, receipt], dispatch: row, receipt }, after = { rows: [next], dispatch: next };
  const run = { projectId: project, taskId: "t", id: "r", taskRevisionId: "new-revision", sessionId: "agent",
    nativeTurnId: "turn", createdAt: at(2, 52), updatedAt: at(3, 9) } as RuntimeRunRecord;
  const start = { projectId: project, runId: run.id, sessionId: run.sessionId, nativeTurnId: "turn", kind: "run.bound", createdAt: at(2, 53) } as RuntimeRecordEvent;
  const end = { ...start, kind: "run.status", detail: "completed", createdAt: run.updatedAt } satisfies RuntimeRecordEvent;
  assert.deepEqual(runInAssignment(before, after, run, [start, end]), { run, start, end });
  assert.equal(runInAssignment(before, after, run, [{ ...start, createdAt: at(2, 51) }]), null);
  assert.equal(runInAssignment(before, after, run, [{ ...start, createdAt: next.updatedAt }]), null);
  assert.equal(runInAssignment(before, after, { ...run, sessionId: "other" }, [start]), null);
  assert.equal(runInAssignment(before, after, run, [{ ...start, nativeTurnId: "other" }]), null);
  assert.equal(runInAssignment({ rows: [row], dispatch: row }, after, run, [start]), null);
});

const delivery = (id: string, hour: number): Delivery => ({ id, createdAt: at(hour), technicalResult: "passed" }) as Delivery;
const answer = (deliveryId: string, result: ConsumerObservation["result"], hour: number, evidence = ""): ConsumerObservation =>
  ({ id: `o-${deliveryId}`, deliveryId, result, createdAt: at(hour, 30), evidence }) as ConsumerObservation;

test("交付 says whether this round delivered, how many times before, and each result", () => {
  const deliveries = [delivery("b", 3), delivery("a", 2), delivery("c", 4)];
  const answers = [answer("a", "failed", 2), answer("b", "used", 3), answer("c", "failed", 4)];
  const none = deliveryRounds(deliveries, answers, null);
  assert.equal(currentRoundText(none.current, { closed: false, rework: true }), "这一轮返工还没有交付。");
  assert.equal(earlierRoundsText(none.earlier), "之前交过三次：第一次没通过，第二次通过，第三次没通过。");
  const waiting = deliveryRounds(deliveries, answers.slice(0, 2), "c");
  assert.equal(currentRoundText(waiting.current, { closed: false, rework: false }, now), "这一轮已交付（第三次，04:00），还在等验收。");
  const failedCheck = { ...delivery("b", 3), technicalResult: "failed" as const };
  const used = usedDespiteFailedCheck(failedCheck, answers);
  assert.equal(used, true);
  assert.match(currentRoundText(deliveryRounds([failedCheck], answers, "b").current,
    { closed: false, rework: true, usedDespiteFailedCheck: used }, now), /成果已使用，交付检查没通过。$/);
  assert.equal(earlierRoundsText(deliveryRounds(deliveries, [answers[0]!, answer("b", "failed", 3)], "c").earlier), "之前交过两次，验收都没通过。");
  assert.equal(earlierRoundsText([]), "以前没有交过。");
  assert.equal(currentRoundText(null, { closed: false, rework: false }), "这一轮还没有交付。");
});

test("文档 rows say what each document is; reports carry the round and the result of the answer that names them", () => {
  assert.deepEqual(reportDocument(project, `报告文档 ${doc}@${rev} http://127.0.0.1:4318/p/${project}/documents/${doc}?revision=${rev}`), { documentId: doc, revisionId: rev });
  assert.deepEqual(reportDocument(project, `报告文档 ${doc}@${rev}`), { documentId: doc, revisionId: rev });
  assert.equal(reportDocument("another-project", `/p/${project}/documents/${doc}?revision=${rev}`), null);
  const reports = acceptanceReports(project, [delivery("a", 2), delivery("b", 3)], [answer("b", "failed", 3, `报告文档 ${doc}@${rev}`), answer("a", "used", 2)]);
  assert.deepEqual(reports.map(item => item.label), ["第二次验收报告：没通过"]);
  assert.equal(documentLabel({ relation: "content" }, { kind: "task", title: "某任务" }), "任务正文");
  assert.equal(documentLabel({ relation: "visual" }, null), "当前图和目标图");
  assert.equal(documentLabel({ relation: "link" }, { kind: "spec", title: "今天页 · 当前图和目标图（第一轮）" }), "当前图和目标图");
  assert.equal(documentLabel({ relation: "link" }, { kind: "spec", title: "对账规则" }), "对账规则", "any other document by its own title, never 规范");
  assert.equal(documentLabel({ relation: "report", report: "第一次验收报告：通过" }, { kind: "report", title: "#621 验收" }), "第一次验收报告：通过");
  assert.equal(documentLabel({ relation: "link" }, null), null);
  assert.equal(clockText(at(4, 27), now), "04:27");
});
