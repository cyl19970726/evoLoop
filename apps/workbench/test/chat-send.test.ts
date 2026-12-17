// What happens to the words a person writes to an agent (canvas ChatFlow / ChatSend): the draft kept on the device, the reasons a send was refused,
// which local copies the timeline still has to draw, and how long pastes are kept apart instead of cut.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { chatDraftKey, clearChatDrafts, dropChatDraft, isEmptyDraft, readChatDraft, writeChatDraft } from "../src/features/sessions/chatDraft";
import { directFailure, failureOf } from "../src/features/sessions/sendFailure";
import { reachedOf, reachedText, sendStateText, visibleSends, settledAfterMs, type LocalSend } from "../src/features/sessions/localSends";
import { overLimit, pasteKeptApart, pasteLabel, reachState, withPastes, messageMaxLength } from "../src/features/sessions/composerPresentation";

function fakeStorage() {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, key: (index: number) => [...data.keys()][index] ?? null, getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
}
const withStorage = (run: () => void) => { const before = (globalThis as { window?: unknown }).window; (globalThis as { window?: unknown }).window = { localStorage: fakeStorage() }; try { run(); } finally { (globalThis as { window?: unknown }).window = before; } };

test("a draft is kept per person, project and agent, comes back whole, and an empty one is not kept", () => withStorage(() => {
  const key = chatDraftKey("actor-1", "project-1", "owned:s1");
  assert.equal(readChatDraft(key), null);
  const saved = writeChatDraft(key, { text: "先看日志", skill: { id: "skill:a", name: "复盘", slug: "/复盘" }, picked: [{ id: "agent-2", name: "测试" }], taskAttached: false }, 1000);
  assert.deepEqual(readChatDraft(key), saved);
  assert.equal(readChatDraft(chatDraftKey("actor-1", "project-1", "owned:s2")), null, "another agent has its own draft");
  assert.equal(readChatDraft(chatDraftKey("actor-2", "project-1", "owned:s1")), null, "another person has their own draft");
  assert.equal(writeChatDraft(key, { text: "  ", skill: null, picked: [], taskAttached: true }), null);
  assert.equal(readChatDraft(key), null, "writing an empty box removes the draft");
  assert.equal(isEmptyDraft({ text: "", skill: null, picked: [] }), true);
}));

test("signing out removes every chat draft and nothing else", () => withStorage(() => {
  const a = chatDraftKey("a", "p", "owned:1"), b = chatDraftKey("a", "p", "owned:2");
  writeChatDraft(a, { text: "一", skill: null, picked: [], taskAttached: true }); writeChatDraft(b, { text: "二", skill: null, picked: [], taskAttached: true });
  (window as unknown as { localStorage: Storage }).localStorage.setItem("other", "keep");
  clearChatDrafts();
  assert.deepEqual([readChatDraft(a), readChatDraft(b)], [null, null]);
  assert.equal((window as unknown as { localStorage: Storage }).localStorage.getItem("other"), "keep");
  dropChatDraft(a);
}));

test("a refusal is said in the reader's words, with the service's own text kept for the diagnostics", () => {
  const grant = failureOf({ message: "x", detail: "MESSAGE_GRANT_MISSING at policy", code: "MESSAGE_GRANT_MISSING" }, "queue");
  assert.match(grant.reason, /授权/); assert.equal(grant.exit, null); assert.equal(grant.detail, "MESSAGE_GRANT_MISSING at policy");
  assert.equal(failureOf({ message: "服务拒绝了这次请求。草稿还在。", detail: null, code: null }, "queue").reason, "服务拒绝了这次请求", "only the first sentence, no raw code");
  assert.equal(failureOf({ message: "x", detail: null, code: "SESSION_BUSY" }, "steer").exit, "requeue", "a refused insert can be sent as a queued message instead");
  const direct = directFailure("SESSION_INPUT_BUSY: busy", "steer");
  assert.match(direct.reason, /另一条输入/); assert.equal(direct.exit, "requeue");
  assert.match(directFailure(null, "start").reason, /不能开始新的一轮/);
});

const me = "actor-1";
const input = (id: string, body: string, origin?: string, at = "2026-12-15T02:00:10.000Z"): WorkspaceEntry => ({
  id, kind: "message", role: "input", state: "pending", body, author: { kind: "actor", id: me, label: "我" }, occurredAt: at, turnId: null, nativeItemId: null,
  ...(origin ? { origin: { kind: "message", id: origin, taskId: null } } : {}) } as unknown as WorkspaceEntry);
const local = (patch: Partial<LocalSend>): LocalSend => ({ id: "send:1", text: "你好", content: "你好", way: "queue", state: "delivered", at: Date.parse("2026-12-15T02:00:00.000Z"), ...patch });

test("a local copy gives way to the saved record, but a message that did not go out never disappears", () => {
  const now = Date.parse("2026-12-15T02:00:20.000Z");
  assert.equal(visibleSends([local({ state: "failed" })], [], [], me, now).length, 1);
  assert.equal(visibleSends([local({ state: "unknown" })], [], [], me, now).length, 1);
  assert.equal(visibleSends([local({ state: "delivered", messageId: "m1" })], [input("e1", "你好", "m1")], [], me, now).length, 0, "matched by message id");
  assert.equal(visibleSends([local({ state: "delivered" })], [], [input("e2", "你好")], me, now).length, 0, "matched by the same words from the reader after it was sent");
  assert.equal(visibleSends([local({ state: "delivered" })], [], [], me, now).length, 1, "delivered but not in the timeline yet: still drawn");
  assert.equal(visibleSends([local({ state: "delivered" })], [], [], me, now + settledAfterMs).length, 0, "a delivered copy never matched stops being drawn after a while");
});

test("the state under a bubble and the receipt under a saved message say how far it has got", () => {
  assert.equal(sendStateText(local({ state: "sending" })), "发送中…");
  assert.match(sendStateText(local({ state: "delivered", way: "steer" })), /插进这一轮/);
  assert.match(sendStateText(local({ state: "unknown" })), /正在确认/);
  assert.match(sendStateText(local({ state: "unknown", notFound: true })), /没查到/);
  assert.match(sendStateText(local({ state: "failed", failure: { reason: "它已经关闭，不再收消息", exit: null, detail: null } })), /没发出去：它已经关闭/);
  const entry = (state: string) => ({ state }) as never;
  assert.equal(reachedText[reachedOf(entry("pending"), { readReceipt: false, replied: null, turnRunning: false })], "已送达");
  assert.equal(reachedText[reachedOf(entry("pending"), { readReceipt: true, replied: null, turnRunning: false })], "它已读到");
  assert.equal(reachedText[reachedOf(entry("running"), null)], "它开始做了");
  assert.equal(reachedText[reachedOf(entry("completed"), { readReceipt: true, replied: true, turnRunning: false })], "已回复");
  assert.equal(reachedText[reachedOf(entry("completed"), { readReceipt: true, replied: false, turnRunning: false })], "做完了，没有回话");
  assert.equal(reachedText[reachedOf(entry("failed"), null)], "这一轮没做成");
});

test("before sending, the box says whether the agent can take the message now", () => {
  const base = { kind: "owned" as const, disabledReason: null, held: null, running: false, runtimeState: "ready", enter: "post" as const };
  assert.equal(reachState(base)?.key, "ready");
  assert.equal(reachState({ ...base, running: true })?.key, "busy");
  assert.equal(reachState({ ...base, runtimeState: "unknown" })?.key, "asleep");
  assert.equal(reachState({ ...base, held: "额度用完" })?.key, "held");
  assert.equal(reachState({ ...base, runtimeState: "closed" })?.key, "unreachable");
  assert.equal(reachState({ ...base, disabledReason: "没有权限" })?.tone, "off");
  assert.equal(reachState({ ...base, kind: "external" })?.key, "asleep");
});

test("a long paste is kept apart and never cut; a message over the limit is refused with how far over it is", () => {
  const forty = Array.from({ length: 41 }, (_, index) => `行 ${index}`).join("\n");
  assert.equal(pasteKeptApart("一行", ""), false);
  assert.equal(pasteKeptApart(forty, ""), true, "more than 40 lines");
  assert.equal(pasteKeptApart("x".repeat(100), "y".repeat(messageMaxLength - 50)), true, "does not fit beside what is typed");
  assert.equal(pasteLabel("a\nb\nc"), "粘贴的文本 · 3 行");
  assert.equal(withPastes(" 先看这个 ", [{ text: "第一段\n" }, { text: "第二段" }]), "先看这个\n\n第一段\n\n第二段");
  assert.equal(overLimit("x".repeat(messageMaxLength + 25)), 25);
  assert.equal(overLimit("x".repeat(10)), 0);
});
