import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionGroupAnswer } from "@evoloop/contracts/decision-requests";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";
import { groupAnswerNotice, groupAnswerNoticeIds, groupSpeakersOf, settleGroupAnswers } from "../src/group-harness/decision-answers.ts";
import { decisionMessageText } from "../src/decision-delivery/pump.ts";
import { isPlainReadCommand, isSinglePage, recognizeTurn } from "../src/group-harness/recognize.ts";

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
  notice: { needed: true, messageId: null, at: null, refusal: null }, attempt: 1, version: 2, ...more });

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
  waitingAll: async () => [], returnedToCaller: async () => false,
  submit: async () => { throw new Error("unused"); }, claim: async () => null, list: async () => [] };
  const told = await settleGroupAnswers({ store: () => store as never, speakers: async () => [{ senderId: "wx-a", actorId: "owner", label: "负责人" }], subjectsFor: () => [],
    now: () => "2026-12-22T02:02:00.000Z", session: async () => "s-1",
    post: async (sessionId, content, messageId) => { posts.push([sessionId, messageId]); assert.match(content, /群里作答/); return { ok: true }; } }, projectId, groupId);
  assert.equal(told, 1);
  assert.deepEqual(settled, ["c-1:true:1", "c-2:true:1"]);
  const ids = groupAnswerNoticeIds("80000000-0000-5000-8000-000000000001", 1);
  assert.notEqual(groupAnswerNoticeIds("80000000-0000-5000-8000-000000000001", 2).messageId, ids.messageId, "a second attempt is told in a new message");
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

test("every read the broad default sees is a read and stores its messages; only a plain read whose whole output is one page is verified", () => {
  const page = JSON.stringify({ events: [{ cursor: 7, direction: "incoming", kind: "message", message: { sender: "wx-a", text: "可以", create_time: 1766368800 } }] });
  const facts = (command: string, output = page) => recognizeTurn([{ type: "commandExecution", command, aggregatedOutput: output, exitCode: 0 }], [], groupHarnessConfigurationSchema.parse([{
    projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!.wechat).incoming;
  const plain = facts("/bin/zsh -lc 'python3 ~/.claude/skills/wechat-group-agent/scripts/wechat.py read --id g --after 6'");
  assert.deepEqual(plain.map(e => [e.cursor, e.verified, e.sentAt]), [["7", true, "2025-12-22T02:00:00.000Z"]], "the message's own time is kept");
  assert.deepEqual(facts("cd ~/work && python3 wechat.py read --id g").map(e => [e.cursor, e.verified]), [["7", false]], "a read after cd is still a read, not verified");
  assert.deepEqual(facts("/bin/zsh -lc 'cd ~/work && python3 wechat.py read --id g > page.json; cat page.json'").map(e => [e.cursor, e.verified]), [["7", false]],
    "saved to a file and chained: still a read, its messages stored, not verified");
  assert.deepEqual(facts(`echo '${page}' # wechat.py read`).map(e => e.verified), [false], "a comment naming the read: never verified");
  assert.deepEqual(facts("python3 wechat.py read --id g; cat fake.json").map(e => e.verified), [false], "a second command after the read");
  assert.deepEqual(facts("python3 wechat.py read --id g | tee out.json").map(e => e.verified), [false], "a pipe");
  assert.deepEqual(facts("python3 wechat.py read --id g > out.json && cat out.json").map(e => e.verified), [false], "a redirection and a list");
  assert.deepEqual(facts("python3 wechat.py read --id $(cat id)").map(e => e.verified), [false], "a substitution");
  assert.deepEqual(facts("python3 wechat.py read --id g", `warning: slow\n${page}`).map(e => e.verified), [false], "output that is more than one page");
  assert.ok(isPlainReadCommand("python3 wechat.py read --id g") && !isPlainReadCommand("python3 wechat.py read --id `x`"));
  assert.ok(isSinglePage(page) && !isSinglePage(`${page}\n${page}`));
});

test("one submission that fails to settle does not stop the others; each round settles the whole project's", async () => {
  const settled: string[] = [], errors: string[] = [];
  const store = { waiting: async () => ["c-1", "c-2"], waitingAll: async () => [{ claimId: "c-3", groupId }], unnoticed: async () => [], markNotice: async () => {},
    returnedToCaller: async () => false, submit: async () => { throw new Error("unused"); }, claim: async () => null, list: async () => [],
    settle: async (id: string) => { if (id === "c-1") throw new Error("boom"); settled.push(id); return { claim: claim({}), changed: true }; } };
  const deps = { store: () => store as never, speakers: async () => [], subjectsFor: () => [], now: () => "2026-12-22T02:02:00.000Z", session: async () => "s-1",
    post: async () => ({ ok: true }), onError: (_error: unknown, context: string) => { errors.push(context); } };
  await settleGroupAnswers(deps, projectId, groupId);
  assert.deepEqual([settled, errors], [["c-2"], ["group answer c-1"]]);
  settled.length = 0;
  await settleGroupAnswers(deps, projectId, null);
  assert.deepEqual(settled, ["c-3"], "a quiet group's waiting submission is settled (and runs out) on the round");
});
