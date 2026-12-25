import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionGroupAnswer } from "@evoloop/contracts/decision-requests";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";
import { groupAnswerNotice, groupAnswerNoticeIds, groupSpeakersOf, settleGroupAnswers } from "../src/group-harness/decision-answers.ts";
import { decisionMessageText } from "../src/decision-delivery/pump.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const groupId = "50000000-0000-4000-8000-000000000001";
const requestId = "a1b2c3d4-0000-4000-8000-000000000001";
const entry = (owners: unknown[], enabled = true) => groupHarnessConfigurationSchema.parse([{ projectId, enabled, actorId: "ops-harness", defect: { owner: "dev" }, groups: [{ groupId, owners }] }]);

test("only a listed sender with an identity can answer, by its exact sender id; one sender id is one identity", () => {
  const entries = entry([{ senderId: "wx-a", label: "负责人", actorId: "owner" }, { senderId: "wx-b", label: "同事" }]);
  assert.deepEqual(groupSpeakersOf(entries, projectId, groupId), [{ senderId: "wx-a", actorId: "owner", label: "负责人" }]);
  assert.deepEqual(groupSpeakersOf(entry([{ senderId: "wx-a", label: "负责人", actorId: "owner" }], false), projectId, groupId), [], "a disabled entry stores no messages");
  assert.throws(() => entry([{ senderId: "wx-a", label: "负责人", actorId: "owner" }, { senderId: "wx-a", label: "别人", actorId: "leader" }]), /One sender id is bound to one identity/);
});

const claim = (more: Partial<DecisionGroupAnswer>): DecisionGroupAnswer => ({ claimId: "80000000-0000-5000-8000-000000000001", groupId, evidence: { kind: "incoming", cursor: "4101" },
  requestRef: null, submittedBy: "group-assistant", submittedAt: "2026-12-22T02:00:00.000Z", state: "answered", speaker: "owner", speakerLabel: "负责人", messageAt: null,
  requestId, answer: "同意发布", candidates: [], answerText: null, question: null, askedIn: null, resolvedBy: null, refusal: null, settledAt: "2026-12-22T02:01:00.000Z",
  notice: { needed: true, messageId: null, at: null, refusal: null }, version: 2, ...more });

test("the recorder is told the outcome: closed, the one question to send (once), already asked, or why not", () => {
  assert.match(groupAnswerNotice(projectId, claim({})), /已记为 负责人 对决定请求 a1b2c3d4 的答复：同意发布/);
  const asking = groupAnswerNotice(projectId, claim({ state: "clarify", requestId: null, answer: null, candidates: [requestId, "e5f60718-0000-4000-8000-000000000002"],
    answerText: "A", question: "是指哪一条？…", askedIn: "80000000-0000-5000-8000-000000000001" }));
  assert.match(asking, /是指哪一条？…/);
  assert.match(asking, /evoloop group send --project 10000000-0000-4000-8000-000000000401 --group 50000000-0000-4000-8000-000000000001 --operation 80000000-0000-5000-8000-000000000001 --stdin/);
  assert.match(groupAnswerNotice(projectId, claim({ state: "clarify", question: null, askedIn: "80000000-0000-5000-8000-0000000000aa", candidates: [requestId], answerText: "B" })), /已经问过/);
  assert.match(groupAnswerNotice(projectId, claim({ state: "refused", refusal: { code: "SPEAKER_NOT_REGISTERED", message: "发言人不是登记的人" } })), /SPEAKER_NOT_REGISTERED/);
});

test("waiting answers of a group are settled after its messages are stored, and each recorder is told once with fixed ids", async () => {
  const settled: string[] = [], marked: Array<[string, unknown]> = [], posts: Array<[string, string]> = [];
  const unnoticed = [claim({})];
  const store = { waiting: async () => ["c-1", "c-2"], settle: async (id: string, ctx: { speakers: unknown[] }, options?: { later?: boolean }) => {
    settled.push(`${id}:${options?.later}:${ctx.speakers.length}`); return { claim: claim({}), changed: true }; },
  unnoticed: async () => unnoticed.splice(0), markNotice: async (id: string, result: unknown) => { marked.push([id, result]); },
  submit: async () => { throw new Error("unused"); }, claim: async () => null, list: async () => [] };
  const told = await settleGroupAnswers({ store: () => store as never, speakers: async () => [{ senderId: "wx-a", actorId: "owner", label: "负责人" }], subjectsFor: () => [],
    now: () => "2026-12-22T02:02:00.000Z", session: async () => "s-1",
    post: async (sessionId, content, messageId) => { posts.push([sessionId, messageId]); assert.match(content, /群里作答/); return { ok: true }; } }, projectId, groupId);
  assert.equal(told, 1);
  assert.deepEqual(settled, ["c-1:true:1", "c-2:true:1"]);
  const ids = groupAnswerNoticeIds("80000000-0000-5000-8000-000000000001");
  assert.deepEqual(posts, [["s-1", ids.messageId]]);
  assert.deepEqual(marked, [["80000000-0000-5000-8000-000000000001", { messageId: ids.messageId, at: "2026-12-22T02:02:00.000Z" }]]);
});

test("the answer delivered to the raising Session says it was given in a group and recorded by someone else", () => {
  const text = decisionMessageText({ projectId, requestId, kind: "answered", state: "pending", messageId: "m", operationId: "o", attempts: 0, targetSessionId: null, reachedOrigin: null,
    originSessionId: "s-0", subject: "是否发布这一版", question: "发不发？", options: ["同意发布", "先不发"], answer: "同意发布", answerReason: null, answeredBy: "owner",
    answeredAt: "2026-12-22T02:01:00.000Z", expiresAt: null, defaultAnswer: null, expiredAt: null, requestedBy: "group-assistant",
    answerRelay: { channel: "group", groupId, groupLabel: "内部群", messages: [{ kind: "incoming", cursor: "4101", senderLabel: "负责人" }], claimId: "c", recordedBy: "group-assistant",
      recordedAt: "2026-12-22T02:01:00.000Z" } }, true);
  assert.match(text, /答复人：owner/);
  assert.match(text, /答复方式：在群「内部群」里答复（来信游标 4101（负责人）），由 group-assistant 代录；不是答复人本人在工作台作答。/);
});
