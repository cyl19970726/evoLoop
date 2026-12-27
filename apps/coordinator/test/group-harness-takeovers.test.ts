import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectedTakeover, Practice, SessionGroup, Takeover, UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { incomingEvents, recognizeTurn } from "../src/group-harness/recognize.ts";
import { answerProblem, detectTakeovers, groupContext, takeoverNotice } from "../src/group-harness/takeovers.ts";
import { TURN_CONTEXT_LIMIT, withHarnessContext } from "../src/group-harness/context.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const groupId = "50000000-0000-4000-8000-000000000001";
const entry = (): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "ops-harness", defect: { owner: "dev" },
  groups: [{ groupId, owners: [{ senderId: "wxid_owner_hhh", label: "负责人" }, { senderId: "wxid_alan", label: "Alan" }] }] }])[0]!;
const turn: UnobservedGroupTurn = { groupId, sessionId: "s-1", turnId: "turn-9", messageId: "m", startedAt: "a", settledAt: "b" };
const page = (events: unknown[]) => JSON.stringify({ events, has_more: false, next_cursor: 99 });
const readCommand = (output: string) => ({ type: "commandExecution", command: "/bin/zsh -lc 'python3 ~/.claude/skills/wechat-group-agent/scripts/wechat.py read --id g --after 10'",
  aggregatedOutput: output, exitCode: 0 });
const event = (cursor: number, sender: string, text: string, more: Record<string, unknown> = {}) => ({ cursor, direction: "incoming", kind: "message", message: { sender, text }, ...more });

test("owner messages with a signal are takeovers; other senders, edits and outgoing messages are not", () => {
  const items = [
    readCommand(page([event(11, "wxid_owner_hhh", "重新标记下订单失败后给新的订单"), event(12, "wxid_agent", "为什么还没好"), event(13, "wxid_alan", "好的")])),
    readCommand(page([event(11, "wxid_owner_hhh", "重新标记下订单失败后给新的订单"), event(14, "wxid_alan", "kyc 不可能扣钱，选项有问题，检查下", { kind: "message_updated" }),
      { cursor: 15, direction: "outgoing", message: { sender: "wxid_owner_hhh", text: "我来" } }, event(16, "wxid_alan", "这个我来做")])),
    { type: "commandExecution", command: "python3 wechat.py send --id g", aggregatedOutput: "{\"status\":\"ui_observed\"}", exitCode: 0 },
  ];
  const facts = recognizeTurn(items, [], entry().wechat);
  assert.deepEqual(facts.incoming.map(e => e.cursor), ["11", "12", "13", "16"], "each cursor once, edits and outgoing left out");
  assert.equal(facts.directSends, 1);
  const found = detectTakeovers(entry(), turn, facts, "2026-12-22T03:11:00.000Z");
  assert.deepEqual(found.map(t => [t.eventCursor, t.senderLabel, t.signal, t.category]), [["11", "负责人", "重新", "correct"], ["16", "Alan", "我来", "do"]]);
  assert.ok(found.every(t => !JSON.stringify(t).includes("wxid_")), "the WeChat identifier is never kept");
  assert.deepEqual(detectTakeovers({ ...entry(), groups: [] }, turn, facts, "x"), [], "a group without listed owners has no takeovers");
  assert.deepEqual(incomingEvents("not json\n" + JSON.stringify({ result: { events: [event(3, "a", "hi")] } })).map(e => e.text), ["hi"]);
});

test("an answer needs a concrete cause and exactly one change; hollow words without a practice are refused", () => {
  assert.equal(answerProblem({ cause: "规则没写", practice: { text: "KYC 失败直接换号" } })?.code, "TAKEOVER_CAUSE_TOO_SHORT");
  assert.equal(answerProblem({ cause: "做法本里没有 KYC 失败换号这一条" })?.code, "TAKEOVER_CHANGE_REQUIRED");
  assert.equal(answerProblem({ cause: "做法本里没有 KYC 失败换号这一条", practice: { text: "x" }, noPracticeReason: "y" })?.code, "TAKEOVER_CHANGE_REQUIRED");
  assert.equal(answerProblem({ cause: "以后要加强核对，及时回复负责人", noPracticeReason: "已经知道了" })?.code, "TAKEOVER_HOLLOW_CAUSE");
  assert.equal(answerProblem({ cause: "提问模板先问扣款，要加强核对", practice: { text: "KYC 失败不问扣款，直接标失败并补单" } }), null);
  assert.equal(answerProblem({ cause: "负责人只是确认进度，规则已覆盖", noPracticeReason: "不是错误，只是追问进度" }), null);
});

const practice = (i: number, text: string, group: string | null = groupId): Practice => ({ practiceId: `p-${i}`, groupId: group, text, keywords: [], sourceKind: "takeover",
  sourceRef: null, writtenBy: "a", writtenAt: "t", retiredAt: null, retiredBy: null, retireReason: null, version: 1 });
const open = (id: string): Takeover => ({ takeoverId: id, groupId, groupLabel: "JUN 群", sessionId: "s-1", turnId: "t", eventCursor: "1", senderLabel: "负责人", signal: "重新",
  category: "correct", excerpt: "重新标记下订单失败后给新的订单", observedAt: "2026-12-22T03:11:00.000Z", state: "open", cause: null, practiceId: null, noPracticeReason: null,
  answeredBy: null, answeredAt: null, noticeMessageId: null, noticedAt: null, noticeRefusal: null, version: 1 });

test("the Turn context lists open takeovers first, then the practice book, within the stored limit", () => {
  const text = groupContext({ groupLabel: "JUN 群", practices: [practice(1, "KYC 失败直接换号，不再问扣款"), practice(2, "代理群用英文", null)], openTakeovers: [open("t-1")], budget: 2000 })!;
  assert.match(text, /待回应的补位（1）[\s\S]*evoloop group takeover answer t-1[\s\S]*本群做法本（2 条[\s\S]*1\. KYC 失败直接换号[\s\S]*2\. 代理群用英文（全部群）/);
  const many = Array.from({ length: 80 }, (_, i) => practice(i, `第 ${i} 条做法：${"很长的说明".repeat(10)}`));
  const tight = groupContext({ groupLabel: "JUN 群", practices: many, openTakeovers: [], budget: 900 })!;
  assert.ok(tight.length <= 900, `${tight.length}`);
  assert.match(tight, /另有 \d+ 条：evoloop group practices/);
  // The assistant reads its own group's alone, so the command names it; however the room falls, that line is there and the count is right.
  for (let budget = 400; budget < 700; budget++) {
    const crowded = groupContext({ groupLabel: "1 号群", groupId, practices: [], openTakeovers: Array.from({ length: 9 }, (_, i) => open(`t-${i}`)), budget })!;
    assert.ok(crowded.length <= budget); assert.equal(crowded.split("本轮回应").length - 1 + Number(new RegExp(`另有 (\\d+) 条：evoloop group takeovers --group ${groupId} --state open$`).exec(crowded)?.[1]), 9, String(budget));
  }
  assert.equal(groupContext({ groupLabel: "x", practices: [], openTakeovers: [], budget: 2000 }), null);
  assert.equal(groupContext({ groupLabel: "x", practices: [practice(1, "a")], openTakeovers: [], budget: 100 }), null, "no room: nothing rather than a broken list");
});

test("the harness context is added after the Role context only for a group assistant on duty, and the whole stays within the limit", async () => {
  const store = (state: string | null) => ({
    sessionGroup: async (): Promise<SessionGroup | null> => state ? { groupId, label: "JUN 群", state, sessionActorId: "assistant" } : null,
    practices: async () => [practice(1, "KYC 失败直接换号")], takeovers: async () => [open("t-1")],
  });
  const base = "Role context ".repeat(150);
  const combined = (await withHarnessContext(base, { projectId, sessionId: "s-1" }, [entry()], store("active")))!;
  assert.ok(combined.startsWith(base) && combined.includes("KYC 失败直接换号") && combined.length <= TURN_CONTEXT_LIMIT);
  assert.equal(await withHarnessContext(base, { projectId, sessionId: "s-1" }, [entry()], store("human")), base, "a group under human takeover is left alone");
  assert.equal(await withHarnessContext(null, { projectId, sessionId: "s-1" }, [entry()], store(null)), null);
  assert.equal(await withHarnessContext(base, { projectId, sessionId: "s-1" }, [{ ...entry(), enabled: false }], store("active")), base);
  assert.match((await withHarnessContext(null, { projectId, sessionId: "s-1" }, [entry()], store("trial")))!, /^【群助手 harness · JUN 群 · 群 ID 50000000-0000-4000-8000-000000000001】/);
});

test("a saved takeover is noticed to the group assistant once, with fixed ids, until it is posted", async () => {
  const saved: Takeover[] = [];
  const posts: Array<{ sessionId: string; content: string; messageId: string }> = [];
  let answer: { ok: boolean; definitelyRejected?: boolean; reason?: string } = { ok: false };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry()],
    store: () => ({ unobservedTurns: async () => [turn], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {},
      markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [readCommand(page([event(21, "wxid_owner_hhh", "为什么又问扣款？检查下")]))],
    takeovers: () => ({
      recordTakeovers: async (detected: readonly DetectedTakeover[]) => { const out = detected.filter(d => !saved.some(t => t.eventCursor === d.eventCursor)).map(d => ({ ...open(`id-${d.eventCursor}`), ...d })); saved.push(...out); return out; },
      takeoversAwaitingNotice: async () => saved.filter(t => !t.noticeMessageId && !t.noticeRefusal),
      markNotice: async (id, result) => { const t = saved.find(x => x.takeoverId === id)!; if ("messageId" in result) t.noticeMessageId = result.messageId; else t.noticeRefusal = result.refusal; },
    }),
    post: async (_entry, sessionId, content, messageId) => { posts.push({ sessionId, content, messageId }); return answer; },
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    now: () => "2026-12-22T03:20:00.000Z", onError: () => {},
  };
  const pump = new GroupHarnessPump(deps);
  await pump.tick();
  assert.deepEqual(saved.map(t => [t.eventCursor, t.signal, t.category]), [["21", "检查下", "ask"]]);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.content, /【补位】负责人 在「JUN 群」追问：「为什么又问扣款？检查下」[\s\S]*takeover answer id-21/);
  answer = { ok: true };
  await pump.tick();
  assert.equal(posts.length, 2, "not posted yet: tried again");
  assert.equal(posts[1]!.messageId, posts[0]!.messageId, "the same message id every time");
  await pump.tick();
  assert.equal(posts.length, 2, "posted: not again");
  assert.match(takeoverNotice(open("x")), /--no-practice/);
});

test("only the group's own assistant or a project manager writes for a group", async () => {
  const { mayWriteForGroup } = await import("../src/group-harness/routes.ts");
  const member = (actorId: string, permissions: string[]) => ({ actorId, projectIds: [projectId], permissions }) as never;
  assert.equal(mayWriteForGroup(member("assistant", ["task"]), projectId, "assistant"), true);
  assert.equal(mayWriteForGroup(member("other-group", ["task", "session"]), projectId, "assistant"), false, "another group's assistant");
  assert.equal(mayWriteForGroup(member("leader", ["task", "management"]), projectId, "assistant"), true);
  assert.equal(mayWriteForGroup(member("assistant", []), projectId, "assistant"), false, "no Task write permission");
});
