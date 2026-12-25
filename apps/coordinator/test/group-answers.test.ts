import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecisionGroupAnswer } from "@evoloop/contracts/decision-requests";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";
import { groupAnswerNotice, groupAnswerNoticeIds, groupSpeakersOf, settleGroupAnswers } from "../src/group-harness/decision-answers.ts";
import { decisionMessageText } from "../src/decision-delivery/pump.ts";
import { isPlainReadCommand, isSinglePage, readConversation, readTarget, recognizeTurn, unwrapShell } from "../src/group-harness/recognize.ts";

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

const claim = (more: Partial<DecisionGroupAnswer>): DecisionGroupAnswer => ({ claimId: "80000000-0000-5000-8000-000000000001", groupId, evidence: { kind: "incoming", cursor: "7001" },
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
  unnoticed: async () => unnoticed.splice(0), markNotice: async (id: string, attempt: number, result: unknown) => { marked.push([id, attempt, result]); },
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
  assert.deepEqual(marked, [["80000000-0000-5000-8000-000000000001", 1, { messageId: ids.messageId, at: "2026-12-22T02:02:00.000Z" }]], "marked for its own attempt");
});

test("the answer delivered to the raising Session says it was given in a group and recorded by someone else", () => {
  const text = decisionMessageText({ projectId, requestId, kind: "answered", state: "pending", messageId: "m", operationId: "o", attempts: 0, targetSessionId: null, reachedOrigin: null,
    originSessionId: "s-0", subject: "是否发布这一版", question: "发不发？", options: ["同意发布", "先不发"], answer: "同意发布", answerReason: null, answeredBy: "owner",
    answeredAt: "2026-12-22T02:01:00.000Z", expiresAt: null, defaultAnswer: null, expiredAt: null, requestedBy: "group-assistant",
    answerRelay: { channel: "group", groupId, groupLabel: "内部群", messages: [{ kind: "incoming", cursor: "7001", senderLabel: "负责人" }], claimId: "c", recordedBy: "group-assistant",
      recordedAt: "2026-12-22T02:01:00.000Z" } }, true);
  assert.match(text, /答复人：owner/);
  assert.match(text, /答复方式：在群「内部群」里答复（来信游标 7001（负责人）），由 group-assistant 代录；不是答复人本人在工作台作答。/);
});

test("every read the broad default sees is a read and stores its messages; only a plain read whose whole output is one page is verified", () => {
  const page = JSON.stringify({ events: [{ cursor: 7, direction: "incoming", kind: "message", message: { sender: "wx-a", text: "可以", create_time: 1766368800 } }] });
  const facts = (command: string, output = page, conversation: string | null = "g") => recognizeTurn([{ type: "commandExecution", command, aggregatedOutput: output, exitCode: 0 }], [],
    groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!.wechat, conversation).incoming;
  const plain = facts("/bin/zsh -lc 'python3 ~/tools/wx/wechat.py read --id g --after 6'");
  assert.deepEqual(plain.map(e => [e.cursor, e.verified, e.sentAt]), [["7", true, "2025-12-22T02:00:00.000Z"]], "the message's own time is kept");
  assert.deepEqual(facts("cd ~/work && python3 wechat.py read --id g").map(e => [e.cursor, e.verified]), [["7", false]], "a read after cd is still a read, not verified");
  assert.deepEqual(facts("/bin/zsh -lc 'cd ~/work && python3 wechat.py read --id g > page.json; cat page.json'").map(e => [e.cursor, e.verified]), [["7", false]],
    "saved to a file and chained: still a read, its messages stored, not verified");
  assert.deepEqual(facts(`echo '${page}' # wechat.py read`), [], "a comment naming the read names no conversation: nothing kept for this group");
  assert.deepEqual(facts(`echo '${page}' # wechat.py read`, page, null).map(e => e.verified), [false], "without the group's conversation everything is kept, nothing verified");
  assert.deepEqual(facts("python3 wechat.py read --id g; cat fake.json").map(e => e.verified), [false], "a second command after the read");
  assert.deepEqual(facts("python3 wechat.py read --id g | tee out.json").map(e => e.verified), [false], "a pipe");
  assert.deepEqual(facts("python3 wechat.py read --id g > out.json && cat out.json").map(e => e.verified), [false], "a redirection and a list");
  assert.deepEqual(facts("python3 wechat.py read --id g --after $(cat c)").map(e => e.verified), [false], "a substitution");
  assert.deepEqual(facts("/bin/zsh -lc 'python3 ~/tools/wx/wechat.py read --id g --after 6'", page, null).map(e => e.verified), [false], "without the group's conversation nothing is verified");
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

test("the real read form Codex records is verified: python3 -B, stderr to /dev/null, shlex-quoted Chinese group names", () => {
  const page = JSON.stringify({ events: [{ cursor: 8, direction: "incoming", kind: "message", message: { sender: "wx-a", text: "可以", create_time: 1766368800 } }] });
  const verified = (command: string, conversation = "1234567890@chatroom") => recognizeTurn([{ type: "commandExecution", command, aggregatedOutput: page, exitCode: 0 }], [],
    groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!.wechat, conversation).incoming.map(e => e.verified);
  assert.deepEqual(verified("/bin/zsh -lc 'python3 -B tools/wx/wechat.py read --id 1234567890@chatroom --after 7000 --limit 50'"), [true]);
  assert.deepEqual(verified("/bin/zsh -lc 'python3 -B tools/wx/wechat.py read --id 1234567890@chatroom --after 7000 --limit 50 2>/dev/null'"), [true]);
  assert.deepEqual(verified(`/bin/zsh -lc 'python3 -B wechat.py read --id '"'"'内部 群@chatroom'"'"' --after 7000'`, "内部 群@chatroom"), [true], "shlex's '\"'\"' escape");
  assert.deepEqual(verified(`/bin/zsh -lc 'python3 -B wechat.py read --id '\\''内部 群@chatroom'\\'' --after 7000'`, "内部 群@chatroom"), [true], "the '\\'' escape");
  assert.deepEqual(verified(`/bin/zsh -lc 'python3 -B wechat.py read --chat '"'"'内部 群'"'"' --after 7000'`), [], "--chat alone is another conversation for this group: nothing kept");
  assert.deepEqual(verified("/bin/zsh -lc 'python3 -B wechat.py read --id 1234567890@chatroom 2>&1'"), [false], "stderr into stdout is not the allowed redirection");
  assert.deepEqual(verified(`/bin/zsh -lc 'python3 -B wechat.py read --id 1234567890@chatroom --after "$(cat c)"'`), [false], "a substitution inside double quotes");
  assert.deepEqual(verified("/bin/zsh -lc 'python3 -B wechat.py read --id 1234567890@chatroom; echo done'"), [false]);
  assert.equal(unwrapShell(`/bin/zsh -lc 'python3 wechat.py read --chat '"'"'内部 群'"'"''`), "python3 wechat.py read --chat '内部 群'");
});

test("a group whose configuration cannot be read is reported once a round, not once per waiting submission", async () => {
  const errors: string[] = [];
  const store = { waiting: async () => [], waitingAll: async () => [{ claimId: "c-1", groupId }, { claimId: "c-2", groupId }, { claimId: "c-3", groupId }], unnoticed: async () => [],
    markNotice: async () => {}, returnedToCaller: async () => false, submit: async () => { throw new Error("unused"); }, claim: async () => null, list: async () => [],
    settle: async () => { throw new Error("must not settle without its configuration"); } };
  await settleGroupAnswers({ store: () => store as never, speakers: async () => { throw new Error("configuration invalid"); }, subjectsFor: () => [], now: () => "n",
    session: async () => "s", post: async () => ({ ok: true }), onError: (_e: unknown, context: string) => { errors.push(context); } }, projectId, null);
  assert.deepEqual(errors, [`group answers of group ${groupId}`]);
});

test("route: a repeat by the one who reported it drops the notice still owed; someone else's repeat does not", async () => {
  const Fastify = (await import("fastify")).default;
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { registerDecisionAnswerRoutes } = await import("../src/group-harness/decision-answers.ts");
  const dropped: string[] = [];
  const settledLater = claim({ submittedBy: "group-assistant", notice: { needed: true, messageId: null, at: null, refusal: null } });
  const store = { submit: async () => ({ claim: settledLater, created: false }), returnedToCaller: async (id: string) => { dropped.push(id); return true; },
    settle: async () => { throw new Error("unused"); }, claim: async () => null, list: async () => [], waiting: async () => [], waitingAll: async () => [], unnoticed: async () => [], markNotice: async () => {} };
  const pool = { query: async () => ({ rows: [{ session_id: "s-1", state: "active", actor_id: "group-assistant" }] }) };
  const principals: Record<string, unknown> = {
    assistant: { actorId: "group-assistant", projectIds: [projectId], permissions: ["task"] },
    lead: { actorId: "leader", projectIds: [projectId], permissions: ["task", "management"], decisions: true } };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { (request as { principal: unknown }).principal = principals[String(request.headers["x-who"])] ?? null; });
  app.setErrorHandler((error, _request, reply) => reply.code(error instanceof DomainError ? 403 : 500).send({ code: (error as { code?: string }).code }));
  registerDecisionAnswerRoutes(app, { getProject: async () => ({}) as never }, pool as never, { store: () => store as never, speakers: async () => [], subjectsFor: () => [], now: () => "n" });
  const post = (who: string) => app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/decision-answers`, headers: { "x-who": who }, payload: { groupId, cursor: "7001" } });
  const byLeader = await post("lead");
  assert.equal(byLeader.statusCode, 200, byLeader.body);
  assert.deepEqual(dropped, [], "the Leader asking again does not cancel the assistant's notice");
  const byAssistant = await post("assistant");
  assert.equal(byAssistant.statusCode, 200, byAssistant.body);
  assert.deepEqual(dropped, [settledLater.claimId]);
  assert.equal(byAssistant.json().claim.notice.refusal, "RETURNED_TO_CALLER");
});

test("a read of another conversation in this group's Turn is not this group's: nothing stored, nothing verified, no row upgraded", () => {
  const event = (cursor: number, text: string) => ({ cursor, direction: "incoming", kind: "message", message: { sender: "wx-owner", text, create_time: 1766368800 } });
  const run = (command: string, events: unknown[]) => ({ type: "commandExecution", command, aggregatedOutput: JSON.stringify({ events }), exitCode: 0 });
  const wechat = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!.wechat;
  // (a) A plain read of a private chat during this group's Turn: the owner's "可以" there is never stored as this group's message.
  assert.deepEqual(recognizeTurn([run("/bin/zsh -lc 'python3 -B tools/wx/wechat.py read --id wx-private-1 --after 70'", [event(80, "可以")])], [], wechat, "group-1@chatroom").incoming, []);
  // (b) Cursors count per conversation: another conversation's cursor 80, read plainly, does not verify or replace this group's unverified 80.
  const facts = recognizeTurn([
    run("/bin/zsh -lc 'python3 -B tools/wx/wechat.py read --id group-1@chatroom --after 70 > page.json; cat page.json'", [event(80, "A")]),
    run("/bin/zsh -lc 'python3 -B tools/wx/wechat.py read --id group-2@chatroom --after 70'", [event(80, "B")]),
  ], [], wechat, "group-1@chatroom").incoming;
  assert.deepEqual(facts.map(e => [e.cursor, e.text, e.verified]), [["80", "A", false]]);
  assert.equal(readConversation("/bin/zsh -lc 'python3 -B w/wechat.py read --id=group-1@chatroom'"), "group-1@chatroom");
});

test("a read naming its conversation more than once, abbreviated or mixed with --chat, or --chat alone, is not this group's read: nothing kept", () => {
  const page = JSON.stringify({ events: [{ cursor: 9, direction: "incoming", kind: "message", message: { sender: "wx-a", text: "可以", create_time: 1766368800 } }] });
  const wechat = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!.wechat;
  const verified = (command: string) => recognizeTurn([{ type: "commandExecution", command, aggregatedOutput: page, exitCode: 0 }], [], wechat, "group-1@chatroom").incoming.map(e => e.verified);
  assert.deepEqual(verified("python3 -B w/wechat.py read --id group-1@chatroom --after 7000"), [true]);
  assert.deepEqual(verified("python3 -B w/wechat.py read --id group-1@chatroom --id group-2@chatroom"), [], "two --id");
  assert.deepEqual(verified("python3 -B w/wechat.py read --id=group-1@chatroom --id group-1@chatroom"), [], "the same id twice");
  assert.deepEqual(verified("python3 -B w/wechat.py read --i group-1@chatroom"), [], "an abbreviation argparse would take");
  assert.deepEqual(verified("python3 -B w/wechat.py read --id group-1@chatroom --chat 内部群"), [], "mixed with --chat");
  assert.deepEqual(verified("python3 -B w/wechat.py read --chat group-2"), [], "--chat alone");
  assert.deepEqual(readTarget("python3 -B w/wechat.py read --id group-1@chatroom --id group-2@chatroom"), { id: null, clear: false });
});

test("an unclear reply gets one hint for the group, sent through the gate with the submission as its operation", async () => {
  const hint = "这条没法记成答复：请回短号加选项字母，例如“a1b2c3d4 A”；也可以在 evoLoop 里答。";
  const refused = claim({ state: "refused", requestId: null, answer: null, question: hint, refusal: { code: "ANSWER_NOT_AN_OPTION", message: "x" } });
  const notice = groupAnswerNotice(projectId, refused);
  assert.ok(notice.includes(hint) && notice.includes(`--operation ${refused.claimId}`));
  assert.doesNotMatch(groupAnswerNotice(projectId, { ...refused, question: null, refusal: { code: "QUESTION_NOT_ANSWER", message: "这是一句问话" } }), /原样发到群里/,
    "a refusal with no hint asks nothing to be sent");
  const Fastify = (await import("fastify")).default;
  const { registerDecisionAnswerRoutes } = await import("../src/group-harness/decision-answers.ts");
  const store = { submit: async () => ({ claim: refused, created: false }), returnedToCaller: async () => false, settle: async () => { throw new Error("unused"); },
    claim: async () => null, list: async () => [], waiting: async () => [], waitingAll: async () => [], unnoticed: async () => [], markNotice: async () => {} };
  const pool = { query: async () => ({ rows: [{ session_id: "s-1", state: "active", actor_id: "group-assistant" }] }) };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { (request as { principal: unknown }).principal = { actorId: "group-assistant", projectIds: [projectId], permissions: ["task"] }; });
  registerDecisionAnswerRoutes(app, { getProject: async () => ({}) as never }, pool as never, { store: () => store as never, speakers: async () => [], subjectsFor: () => [], now: () => "n" });
  const reply = await app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/decision-answers`, payload: { groupId, cursor: "7001" } });
  assert.equal(reply.statusCode, 200, reply.body);
  assert.deepEqual(reply.json().send, { text: hint, operation: refused.claimId, command: `evoloop group send --project ${projectId} --group ${groupId} --operation ${refused.claimId} --stdin` });
});
