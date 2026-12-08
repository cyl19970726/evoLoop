import test from "node:test";
import assert from "node:assert/strict";
import type { ConsumerObservation, Delivery } from "@evoloop/contracts";
import {
  acceptanceReports, clockText, currentRoundText, deliveryRounds, documentLabel, earlierRoundsText, reportDocument, whoNote, whoReason, whoReasonText, type WhoFacts,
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
  assert.equal(whoReasonText(whoReason(held), now), "现在停着：模型服务 Codex 的额度 04:27 用完了。模型服务没有给出恢复时间，要账号所有者去看额度。");
  assert.equal(whoNote(whoReason(held), held, null, now), "这一轮返工派给它了，它还没确认接手。");
  assert.equal(whoReasonText(whoReason(facts({ hold: { provider: "claude", category: "authentication_failed", openedAt: at(9, 5, 7) } })), now),
    "现在停着：模型服务 Claude 的登录授权 12-07 09:05 失效了，等你重新授权。");
  assert.equal(whoReasonText(whoReason(facts({ agent: { status: "working", busy: true, currentTask: { id: "other", title: "文档页" } } }))), "没在动：它正被另一项任务「文档页」占着。");
  const waiting = facts({ agent: { status: "idle", busy: false, currentTask: null } });
  assert.equal(whoReasonText(whoReason(waiting)), "没在动：派给它了，它还没确认接手。");
  assert.equal(whoNote(whoReason(waiting), waiting, null), null, "the reason is not said twice");
  assert.equal(whoReasonText(whoReason(facts({ assignment: null, agent: null }))), "没在动：还没派人。");
  const accepted = facts({ assignment: { state: "accepted", current: true }, agent: { status: "idle", busy: false, currentTask: null } });
  assert.equal(whoReasonText(whoReason(accepted)), "没在运行，原因没有记录。");
  assert.equal(whoNote(whoReason(accepted), accepted, { method: "direct", at: at(4, 9) }, now), "它 04:09 确认接手了。");
  assert.equal(whoReasonText(whoReason(facts({ run: { state: "ready", value: { runId: "r", state: "running" } } }))), "正在做。");
  assert.equal(whoReason(facts({ agent: { status: "working", busy: true, currentTask: { id: "t", title: "本任务" } } })).kind, "moving");
  assert.equal(whoReason(facts({ phase: "awaiting_acceptance", hold: { provider: "codex", category: "quota_exhausted", openedAt: null } })).kind, "handed-over",
    "a delivered round waits for its acceptor, not for the held agent");
  assert.equal(whoReasonText(whoReason(facts({ assignment: { state: "accepted", current: false } }))), "没在动：派给它时任务还是旧版，这一版还没重新派。");
  assert.equal(whoReasonText(whoReason(facts({ assignment: null, line: { state: "queued" } }))), "没在动：排在它的队里，等轮到。");
  assert.equal(whoReason(facts({ closed: true })).kind, "closed");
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
  assert.equal(documentLabel({ relation: "link" }, { kind: "spec", title: "今天页 · 当前图和目标图（第一轮）" }), "当前图和目标图");
  assert.equal(documentLabel({ relation: "link" }, { kind: "spec", title: "对账规则" }), "对账规则", "any other document by its own title, never 规范");
  assert.equal(documentLabel({ relation: "report", report: "第一次验收报告：通过" }, { kind: "report", title: "#621 验收" }), "第一次验收报告：通过");
  assert.equal(documentLabel({ relation: "link" }, null), null);
  assert.equal(clockText(at(4, 27), now), "04:27");
});
