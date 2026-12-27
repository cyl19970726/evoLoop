// 群名册 words and sentences (features/groups/groupModel.ts): what a group is set to and what its reported health says, read together.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageGroup, MessageGroupHealth } from "@evoloop/contracts/message-groups";
import { byAttention, countGroups, filterGroups, handBackState, readGroup, rosterSentence } from "../src/features/groups/groupModel.ts";

const now = Date.parse("2026-11-10T03:00:00.000Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const reader = "zhang-reviewer";
const day = (() => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
const health = (over: Partial<MessageGroupHealth> = {}): MessageGroupHealth => ({ day, customerMessages: 6, replied: 6, unanswered: 0, unansweredSince: null,
  slowestReplyMinutes: 4, lastCustomerAt: ago(30), lastReplyAt: ago(28), problem: null, ...over });
let n = 0;
const group = (over: Partial<MessageGroup> = {}): MessageGroup => {
  n += 1;
  return { projectId: "p", id: `g${n}`, provider: "wechat", connectionId: "wx", conversationId: `c${n}@chatroom`, label: `客户群 0${n}`, conversationKind: "group",
    audience: "customer", ownerActorId: reader, sessionId: `s${n}`, wake: "doorbell", reporterActorId: "doorbell", replyLimitMinutes: 10, connectionLabel: null,
    state: "active", heldFrom: null, trialUntil: null, stateNote: null, changedBy: "leader", health: health(), healthReportedAt: ago(1), healthReportedBy: "doorbell",
    registeredBy: "leader", version: 1, createdAt: ago(600), updatedAt: ago(600), ...over };
};

test("the word follows what a person set first, then the health the reporter sent", () => {
  assert.equal(readGroup(group(), now).word, "on");
  assert.equal(readGroup(group({ state: "human" }), now).word, "take", "taken over wins over an unanswered customer");
  assert.equal(readGroup(group({ state: "paused", health: health({ problem: "发送端暂停" }) }), now).word, "pause");
  const waiting = readGroup(group({ health: health({ unanswered: 1, unansweredSince: ago(26) }) }), now);
  assert.equal(waiting.word, "you");
  assert.equal(waiting.waitedMs, 26 * 60_000);
  assert.equal(readGroup(group({ health: health({ unanswered: 1, unansweredSince: ago(6) }) }), now).word, "on", "within its reply limit it is still on duty");
  const stopped = readGroup(group({ health: health({ unanswered: 2, unansweredSince: ago(40), problem: "微信发送端暂停了" }) }), now);
  assert.equal(stopped.word, "stop", "a group that cannot send has stopped, however long the customer waited");
  assert.equal(stopped.stopped, "微信发送端暂停了");
  assert.match(readGroup(group({ healthReportedAt: ago(40) }), now).stopped ?? "", /^门铃 40 分钟/, "a reporter quiet for more than 15 minutes stops the group");
  assert.match(readGroup(group({ health: null, healthReportedAt: null }), now).stopped ?? "", /还没报过/);
  assert.equal(readGroup(group({ state: "trial", health: null, healthReportedAt: null }), now).word, "trial", "a trial group that never reported is still on trial");
});

test("flagged groups come first and the roster sentence names them", () => {
  const readings = [
    group({ label: "JUN 群", audience: "agency" }),
    group({ label: "客户群 04", health: health({ unanswered: 1, unansweredSince: ago(26) }) }),
    group({ label: "代理机构群 11", audience: "agency", state: "human", changedBy: reader }),
    group({ label: "代理机构群 17", audience: "agency", health: health({ problem: "微信发送端暂停了" }) }),
    group({ label: "客户群 10", state: "trial" }),
  ].map(item => readGroup(item, now));
  assert.deepEqual(byAttention(readings).slice(0, 3).map(reading => reading.word).sort(), ["stop", "take", "you"]);
  const counts = countGroups(readings);
  assert.equal(counts.flagged.length, 3);
  const sentence = rosterSentence(counts, reader);
  assert.match(sentence, /^5 个群里 1 个在岗，今天回了 30 条客户消息。/);
  assert.match(sentence, /客户群 04 有一条 26 分钟没回，已经提醒你/, "a name that ends in a digit keeps a space before the Chinese");
  assert.match(sentence, /代理机构群 11 在你手里/);
  assert.match(sentence, /1 个在试运行。$/);
  assert.equal(rosterSentence(countGroups([]), reader).startsWith("群名册里还没有群"), true);
  const filtered = filterGroups(readings, { channel: "all", audience: "agency", state: "flagged", query: "" }, () => null);
  assert.deepEqual(filtered.map(reading => reading.group.label).sort(), ["代理机构群 11", "代理机构群 17"]);
});

test("handing back returns the group to where it was taken from, and to trial when that is not on record, whatever its dates say", () => {
  assert.equal(handBackState(group({ state: "human", heldFrom: "active" })), "active");
  assert.equal(handBackState(group({ state: "paused", heldFrom: "trial" })), "trial");
  assert.equal(handBackState(group({ state: "human", heldFrom: null })), "trial", "a group added without a trial date");
  assert.equal(handBackState(group({ state: "human", heldFrom: null, trialUntil: "2026-01-01" })), "trial", "a trial date that has passed");
});
