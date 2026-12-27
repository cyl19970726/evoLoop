import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answeredBy, DEFAULT_GATE_TUNING, errorCodes, identifiers, isHollow, isQuestion, judge, sameQuestion, similarity, type GateInput } from "../src/group-harness/gate.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";
import { loadIntegrations } from "../src/configuration.ts";

const input = (text: string, more: Partial<GateInput> = {}): GateInput => ({ text, kind: "message", dailyTodoAllowed: false, recent: [], questions: [], practices: [], ...more });
const rules = (text: string, more: Partial<GateInput> = {}) => judge(input(text, more)).findings.map(f => f.rule);

test("more than 5 lines is stopped; a daily list from the harness may use 10", () => {
  const six = ["A-1 已出卡", "A-2 等 KYC", "A-3 换号中", "A-4 已退款", "A-5 已出卡", "A-6 等对方付款"].join("\n");
  assert.deepEqual(rules(six), ["too_long"]);
  assert.deepEqual(rules(six + "\n\n"), ["too_long"], "blank lines do not count");
  assert.deepEqual(rules(six.split("\n").slice(0, 5).join("\n\n")), [], "five lines with blank ones between pass");
  assert.deepEqual(rules(six, { kind: "daily_todo", dailyTodoAllowed: true }), []);
  assert.deepEqual(rules(six, { kind: "daily_todo", dailyTodoAllowed: false }), ["too_long"], "a list the harness did not give today keeps the 5-line rule");
});

test("English error codes are stopped; order numbers and plain English are not", () => {
  assert.deepEqual(errorCodes("报错 FORBIDDEN_ORDER_MARK，还有 TASK_ALREADY_DELIVERED"), ["FORBIDDEN_ORDER_MARK", "TASK_ALREADY_DELIVERED"]);
  assert.deepEqual(errorCodes("平台返回TypeError和 HTTP 403"), ["TypeError", "HTTP 403"]);
  assert.deepEqual(errorCodes("FORBIDDEN_X"), ["FORBIDDEN_X"]);
  assert.deepEqual(errorCodes("单号 TT_20261221_001，账号 acc_7，Please resend the code, OK?"), []);
  assert.deepEqual(rules("这个号平台拒了（FORBIDDEN_X），请换一个号"), ["error_code"]);
});

test("a message like one of the last 3 passed is stopped", () => {
  const recent = ["A-1 还在等 KYC 审核，预计今晚出结果", "x", "y", "A-9 已出卡"];
  assert.deepEqual(rules("A-1 还在等KYC审核, 预计今晚出结果!", { recent }), ["repeat"], "the same once spacing and punctuation are gone");
  assert.ok(similarity("A-1 还在等 KYC 审核，预计今晚出结果", "A-1 还在等 KYC 审核，预计今晚 8 点出结果") >= 0.8);
  assert.deepEqual(rules("A-1 还在等 KYC 审核，预计今晚 8 点出结果", { recent }), ["repeat"]);
  // Close words about other orders or numbers are another message: only the same words, or close words about the same orders, repeat.
  const asked = ["H-8001 要换号吗？我们这边等你确认"];
  assert.ok(similarity(asked[0]!, "H-8002 要换号吗？我们这边等你确认") >= 0.8, "the two differ only in the order number");
  assert.deepEqual(rules("H-8002 要换号吗？我们这边等你确认", { recent: asked }), [], "another order: not a repeat");
  assert.deepEqual(rules("H-8001 要换号吗？我们这边等你确认", { recent: asked }), ["repeat"], "the same words");
  assert.deepEqual(rules("H-8001 要换号吗? 我们这边等您确认", { recent: asked }), ["repeat"], "close words about the same order");
  assert.deepEqual(rules("尾号 4421 的卡已退款", { recent: ["尾号 4422 的卡已退款"] }), [], "another tail number");
  assert.deepEqual(rules("A-9 已出卡", { recent }), [], "only the last 3");
  assert.deepEqual(rules("A-1 KYC 已过，卡号已发你邮箱", { recent }), []);
});

test("a question already answered in the group, or settled by a practice, is stopped", () => {
  assert.ok(isQuestion("这单扣款了吗") && isQuestion("扣款没有？") && !isQuestion("已扣款。"));
  const questions = [{ text: "A-1 这个号扣款了吗？", replies: [{ cursor: "11", sender: "wxid_agent", text: "A-1 扣了 30" }] }, { text: "A-2 要不要换号？", replies: [] }];
  const owners = [{ senderId: "wxid_lead_a", label: "负责人甲" }];
  const found = judge(input("A-1 这个号扣款了没有？", { questions, owners })).findings;
  assert.deepEqual(found.map(f => f.rule), ["answered_question"]);
  assert.match(found[0]!.message, /来信游标 11/);
  assert.doesNotMatch(found[0]!.message, /扣了 30/, "the finding names the reply by its cursor, never by its words");
  assert.deepEqual(rules("A-2 要不要换号呢？", { questions, owners }), [], "not answered yet: asking again is allowed");
  assert.deepEqual(rules("A-1 这个号扣款了没有？", { questions }), [], "a group without owners: nobody is known to be the asked side, so no question is answered");
  const practices = [{ text: "KYC 失败不问扣款：原单标失败，同代理同规格补单", keywords: ["KYC", "扣款"] }, { text: "没有关键词的做法", keywords: [] }];
  assert.deepEqual(rules("A-3 KYC 失败了，扣款了吗？", { practices }), ["answered_question"]);
  assert.deepEqual(rules("A-3 KYC 失败了，原单已标失败，已补单", { practices }), [], "a statement is not a question");
});

test("a question counts as answered only when the asked side wrote back about it (acceptance L3)", () => {
  const owners = [{ senderId: "wxid_lead_a", label: "负责人甲" }];
  assert.deepEqual([...identifiers("A-1 和 a1、T_12 尾号 4421，邮箱 x@y.com，第 2 次")].sort(), ["4421", "a1", "t12", "x@y.com"].sort(), "a-1 and A1 are one order; 2 is no identifier");
  assert.ok(!sameQuestion("A-1 这个号扣款了吗？", "A-2 这个号扣款了吗？"), "one order apart: two questions, however close the words");
  assert.deepEqual([...identifiers("TTE-20261223-001 和 tte_20261223_002")], ["tte20261223001", "tte20261223002"], "several parts joined by - or _ are one reference, whole");
  assert.ok(!sameQuestion("TTE-20261223-001 出票了吗？", "TTE-20261223-002 出票了吗？"), "two orders of one day are two questions");
  assert.deepEqual([...identifiers("会话 0b5e1f2a-9c3d-4e5f-8a7b-6c5d4e3f2a1b 卡住了")], ["0b5e1f2a9c3d4e5f8a7b6c5d4e3f2a1b"], "a UUID is one reference");
  assert.deepEqual([...identifiers("第 2 次，KYC 审核，A1 和 a-1")], ["a1"], "a word without a digit, or 2, is no reference");
  assert.ok(sameQuestion("A-1 这个号扣款了吗？", "A-1 这个号扣款了没有？"));
  assert.ok(!sameQuestion("A-1 这个号扣款了吗？", "A-1 这个号扣款了没有？", { ...DEFAULT_GATE_TUNING, questionSimilarity: 0.95 }), "the threshold is tunable");
  const asked = "A-1 这个号扣款了吗？";
  let n = 0;
  const r = (sender: string | null, text: string) => ({ cursor: String(++n), sender, text });
  const on = (replies: ReturnType<typeof r>[], ask = asked) => answeredBy(ask, replies, owners);
  assert.equal(on([r("wxid_lead_a", "A-1 我来看")]), null, "an owner is our side: not the asked side");
  assert.equal(on([r("wxid_agent", "好的收到")]), null, "the asked side wrote, but not about A-1");
  assert.equal(on([r(null, "A-1 扣了")]), null, "a sender the read did not show is nobody");
  assert.deepEqual(on([r("wxid_agent", "好的"), r("wxid_agent", "a1 扣了 30")]), { sender: "wxid_agent", cursor: String(n) });
  assert.equal(on([r("wxid_agent", "A-1 是哪个订单？"), r("wxid_agent", "A-1 是哪个号吗")]), null, "a reply that only asks back answers nothing");
  assert.deepEqual(on([r("wxid_lead_a", "A-1 没扣")], "@负责人甲 A-1 这个号扣款了吗？"), { sender: "wxid_lead_a", cursor: String(n) }, "a question to an owner by @label");
  assert.equal(on([r("wxid_agent", "A-1 没扣")], "@负责人甲 A-1 这个号扣款了吗？"), null, "then only that owner answers it");
  assert.equal(answeredBy(asked, [r("wxid_agent", "A-1 扣了")], []), null, "no owners configured: no conclusion, whoever wrote");
  assert.ok(answeredBy("还要补资料吗？", [r("wxid_agent", "不用补资料了")], owners), "no identifiers: close enough wording answers");
  assert.equal(answeredBy("还要补资料吗？", [r("wxid_agent", "不用了")], owners), null);
  assert.ok(answeredBy("还要补资料吗？", [r("wxid_agent", "不用了")], owners, { ...DEFAULT_GATE_TUNING, answerSimilarity: 0.05 }) === null, "no shared pair at all");
  const questions = [{ text: asked, replies: [r("wxid_lead_a", "A-1 我来")] }];
  assert.deepEqual(rules("A-1 这个号扣款了没有？", { questions, owners }), [], "only an owner spoke since: the other side did not answer");
  assert.deepEqual(rules("A-1 这个号扣款了没有？", { questions: [{ text: asked, replies: [r("wxid_agent", "A-1 扣了")] }], owners }), ["answered_question"]);
  assert.deepEqual(rules("A-2 这个号扣款了吗？", { questions: [{ text: asked, replies: [r("wxid_agent", "A-1 扣了")] }], owners }), [], "another order is another question");
  assert.deepEqual(rules("A-1 还在等 KYC 审核，预计今晚 8 点出结果", { recent: ["A-1 还在等 KYC 审核，预计今晚出结果"], tuning: { ...DEFAULT_GATE_TUNING, repeatSimilarity: 0.95 } }), [],
    "the repeat threshold is tunable too");
});

test("only 在查 or 请等 is stopped; a number, an order or a time makes it a result", () => {
  for (const text of ["在查", "收到，在查，请稍等～", "好的马上，我看下", "正在处理中…", "稍等一下哈"]) assert.ok(isHollow(text), text);
  for (const text of ["在查 A-1，10 分钟内给结果", "收到，已发 a@b.com", "在查，卡在 KYC，等对方补照片"]) assert.ok(!isHollow(text), text);
  assert.deepEqual(rules("收到，在查，请稍等"), ["hollow"]);
  const verdict = judge(input("A-1 已出卡，卡号尾号 4421"));
  assert.deepEqual([verdict.verdict, verdict.withResult], ["pass", true]);
  assert.equal(judge(input("这单在等对方补照片，补了我马上提交")).withResult, false, "no number or address: passed, but not a result");
  assert.equal(judge(input("在查")).withResult, false);
  assert.deepEqual([judge(input("A-1 已出卡 FORBIDDEN_X")).verdict, judge(input("A-1 已出卡 FORBIDDEN_X")).withResult], ["blocked", true], "the result is judged apart from the rules");
});

test("the observer remembers the newest group message each group assistant read", async () => {
  const projectId = "10000000-0000-4000-8000-000000000401", groupId = "50000000-0000-4000-8000-000000000001";
  const parse = (more: Record<string, unknown>) => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" }, ...more }])[0]!;
  const entry = parse({});
  const seen: unknown[] = [];
  let observed = false;
  const turn = { groupId, sessionId: "s-1", turnId: "t-1", messageId: "m", startedAt: "a", settledAt: "2026-12-21T01:00:00.000Z" };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry], now: () => "n", onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => observed ? [] : [turn], recordObservation: async () => { observed = true; return true; }, cardsAwaitingTask: async () => [],
      markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [{ type: "commandExecution", command: "python3 wechat.py read --id g", exitCode: 0, startedAtMs: Date.parse("2026-12-21T00:59:00.000Z"),
      aggregatedOutput: JSON.stringify({ events: [{ cursor: 9, direction: "incoming", message: { sender: "a", text: "hi" } }, { cursor: 10, direction: "incoming", message: { sender: "b", text: "ok" } }] }) }],
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    incoming: () => ({ recordIncoming: async (g, messages, at, options) => { seen.push([g, messages, at, options]); } }),
  };
  await new GroupHarnessPump(deps).observe(entry);
  const read = "2026-12-21T00:59:00.000Z";
  assert.deepEqual(seen, [[groupId, [{ cursor: "9", sender: "a", text: "hi", sentAt: null, readAt: read, verified: false }, { cursor: "10", sender: "b", text: "ok", sentAt: null, readAt: read, verified: false }], "2026-12-21T01:00:00.000Z", { keepText: false }]],
    "a group the configuration does not list: only its cursor moves, its messages are not stored");
  observed = false;
  const listed = parse({ groups: [{ groupId, owners: [{ senderId: "wxid_lead_a", label: "负责人甲" }] }] });
  await new GroupHarnessPump(deps).observe(listed);
  assert.deepEqual((seen[1] as unknown[])[3], { keepText: true });
  // Listed without owners: the gate cannot tell the asked side from ours there, so its text is never needed and never stored.
  observed = false;
  await new GroupHarnessPump(deps).observe(parse({ groups: [{ groupId }] }));
  assert.deepEqual((seen[2] as unknown[])[3], { keepText: false }, "a listed group without owners: only its cursor moves");

  // Stored messages are deleted after incomingRetentionDays, checked at most hourly.
  const pruned: string[] = [];
  let now = "2026-12-22T02:00:00.000Z";
  const pump = new GroupHarnessPump({ ...deps, now: () => now, incoming: () => ({ recordIncoming: async () => {}, pruneIncoming: async before => { pruned.push(before); return 0; } }) });
  await pump.pruneIncoming(listed);
  await pump.pruneIncoming(listed);
  now = "2026-12-22T03:00:00.000Z";
  await pump.pruneIncoming(parse({ incomingRetentionDays: 7 }));
  assert.deepEqual(pruned, ["2026-12-08T02:00:00.000Z", "2026-12-15T03:00:00.000Z"]);
  assert.throws(() => parse({ incomingRetentionDays: 3 }), "the gate reads 7 days: never kept shorter");
});

test("enforce: a submitted message is judged with the group's own sent history, recorded once, and only one to send gets its conversation", async () => {
  const { submitOutbound, OutboundRefusal } = await import("../src/group-harness/outbound.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  type Saved = Awaited<ReturnType<Parameters<typeof submitOutbound>[0]["save"]>>;
  const groupId = "50000000-0000-4000-8000-000000000001";
  const saved: Saved[] = [];
  let lastIncoming: string | null = "100";
  let incoming: Array<{ cursor: string; sender: string | null; text: string; seenAt: string; readAt: string | null }> = [];
  const store = {
    target: async (g: string) => g === groupId ? { groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "1 号群", state: "active" } : null,
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async (_g: string, filter: { questions?: boolean; limit?: number } = {}) => saved.filter(o => o.verdict !== "blocked" && o.sendState === "sent" && (!filter.questions || o.isQuestion)).reverse().slice(0, filter.limit ?? 3),
    lastIncoming: async () => lastIncoming,
    incomingSince: async () => incoming,
    hadDailyTodo: async () => false,
    save: async (o: Parameters<Parameters<typeof submitOutbound>[0]["save"]>[0]) => {
      // The fake sends at once: a message let through is "sent" unless its text asks to fail.
      const row: Saved = { ...o, textHash: outboundTextHash(o.text), sendState: o.verdict === "blocked" ? null : o.text.includes("发不出") ? "failed" : "sent", sendDetail: null, sentAt: null, version: 1 };
      saved.push(row); return row;
    },
  };
  const practices = async () => [];
  const assistant = { actorId: "assistant", mayWrite: (actor: string) => actor === "assistant" };
  let at = Date.parse("2026-12-21T02:00:00.000Z");
  const settings = { tuning: DEFAULT_GATE_TUNING, owners: [{ senderId: "wxid_lead_a", label: "负责人甲" }] };
  const send = (outboundId: string, text: string, who = assistant, mode: "observe" | "enforce" = "enforce") =>
    submitOutbound(store, practices, who, { outboundId, groupId, text, kind: "message" }, new Date(at += 60_000).toISOString(), mode, settings);

  const asked = await send("o-1", "A-1 这个号扣款了吗？");
  assert.deepEqual([asked.outbound.verdict, asked.outbound.seenCursor, asked.conversationId], ["pass", "100", "123@chatroom"]);
  assert.equal((await send("o-1", "A-1 这个号扣款了吗？")).outbound, asked.outbound, "the same id and text: the first verdict, nothing new");
  await assert.rejects(send("o-1", "别的话"), (e: InstanceType<typeof OutboundRefusal>) => e.code === "OUTBOUND_ID_CONFLICT");
  assert.equal((await send("o-2", "A-1 这个号扣款了没有？")).outbound.verdict, "blocked", "a near copy of the last message");
  await send("o-3", "A-2 已出卡，尾号 4421");
  await send("o-4", "A-3 已退款 30 元");
  await send("o-5", "A-4 已补单，新单号 B-7");
  assert.equal((await send("o-6", "A-1 那个号扣款了没有？")).outbound.verdict, "pass", "not answered yet and no longer among the last 3");
  lastIncoming = "101";
  // Read before the question was asked, though stored (and given a newer cursor) only when that Turn ended: not a reply.
  incoming = [{ cursor: "101", sender: "wxid_agent", text: "A-1 扣了", seenAt: "2026-12-21T02:30:00.000Z", readAt: "2026-12-21T02:00:30.000Z" }];
  assert.ok(!(await send("o-6b", "A-1 这个号到底扣款了没？")).outbound.rules.includes("answered_question"), "read before the question: no reply");
  saved.splice(saved.findIndex(o => o.outboundId === "o-6b"), 1);
  incoming = [{ cursor: "101", sender: "wxid_agent", text: "A-1 扣了", seenAt: "2026-12-21T02:30:00.000Z", readAt: null }];
  assert.ok(!(await send("o-6c", "A-1 这个号到底扣款了没？")).outbound.rules.includes("answered_question"), "read at an unknown time: no reply");
  saved.splice(saved.findIndex(o => o.outboundId === "o-6c"), 1);
  incoming = [{ cursor: "101", sender: "wxid_agent", text: "A-1 扣了", seenAt: "2026-12-21T02:30:00.000Z", readAt: "2026-12-21T02:29:00.000Z" }];
  const again = await send("o-7", "A-1 这个号到底扣款了没？");
  assert.deepEqual([again.outbound.verdict, again.outbound.rules, again.conversationId], ["blocked", ["answered_question"], undefined]);
  assert.match(again.outbound.findings[0]!.message, /来信游标 101/);
  await assert.rejects(send("o-8", "A-5 已出卡", { actorId: "other", mayWrite: () => false }), (e: InstanceType<typeof OutboundRefusal>) => e.code === "FORBIDDEN");
  await assert.rejects(submitOutbound(store, practices, assistant, { outboundId: "o-9", groupId: "50000000-0000-4000-8000-000000000009", text: "x", kind: "message" }, "2026-12-21T03:00:00.000Z"),
    (e: InstanceType<typeof OutboundRefusal>) => e.code === "NOT_FOUND");

  // A send that failed is not history: the same words with a new id are not a repeat (review G1).
  await send("o-10", "A-6 已出卡 发不出");
  assert.equal((await send("o-11", "A-6 已出卡 发不出")).outbound.verdict, "pass");
  // observe: the rule is recorded as would_block and the message still goes out (review G2).
  const watched = await send("o-12", "A-6 已出卡 发不出", assistant, "observe");
  assert.deepEqual([watched.outbound.verdict, watched.outbound.rules, watched.conversationId], ["pass", [], "123@chatroom"], "failed sends are no history in observe either");
  await send("o-13", "收到，在查", assistant, "observe").then(r => assert.deepEqual([r.outbound.verdict, r.outbound.rules, r.conversationId], ["would_block", ["hollow"], "123@chatroom"]));
  assert.equal((await send("o-14", "收到，在查")).outbound.verdict, "blocked", "the same rule under enforce stops it");
  assert.equal((await submitOutbound(store, practices, assistant, { outboundId: "o-15", groupId, text: "在查", kind: "message" }, "2026-12-21T05:00:00.000Z")).outbound.verdict,
    "would_block", "observe is the default");

  // A question asked before the assistant had read the group: only messages first seen after it was asked answer it, never older ones.
  saved.length = 0;
  lastIncoming = null;
  const blind = await send("o-20", "B-1 这个号扣款了吗？");
  assert.equal(blind.outbound.seenCursor, null);
  incoming = [{ cursor: "50", sender: "wxid_agent", text: "B-1 扣了", seenAt: "2026-12-20T00:00:00.000Z", readAt: "2026-12-20T00:00:00.000Z" }];
  assert.ok(!(await send("o-21", "B-1 这个号扣款了没有？")).outbound.rules.includes("answered_question"), "the reply was there before the question");
  incoming = [{ cursor: "51", sender: "wxid_agent", text: "B-1 扣了", seenAt: new Date(at + 1).toISOString(), readAt: new Date(at + 1).toISOString() }, ...incoming];
  assert.ok((await send("o-22", "B-1 这个号扣款了没有呢？")).outbound.rules.includes("answered_question"), "a reply seen after it answers");
});

test("the gate tells the CLI its mode and whether it judged the operation before; a send made without it is recorded afterwards", async () => {
  const { recordLateOutbound, submitOutbound, LATE_DETAIL_PREFIX } = await import("../src/group-harness/outbound.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  type Saved = Awaited<ReturnType<Parameters<typeof submitOutbound>[0]["save"]>>;
  const groupId = "50000000-0000-4000-8000-000000000001";
  const saved: Saved[] = [];
  const store = {
    target: async () => ({ groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "1 号群", state: "active" }),
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async () => saved.filter(o => o.sendState === "sent").reverse(),
    lastIncoming: async () => null, hadDailyTodo: async () => false, incomingSince: async () => [],
    save: async (o: Parameters<Parameters<typeof submitOutbound>[0]["save"]>[0]) => {
      const row: Saved = { ...o, textHash: outboundTextHash(o.text), sendState: o.verdict === "blocked" ? null : "pending", sendDetail: null, sentAt: null, version: 1 };
      saved.push(row); return row;
    },
    markSent: async (id: string, r: { sent: boolean; detail: string | null; at: string }) => {
      const row = saved.find(o => o.outboundId === id)!;
      if (row.sendState === "pending") Object.assign(row, { sendState: r.sent ? "sent" : "failed", sendDetail: r.detail, sentAt: r.at });
      return row;
    },
  };
  const who = { actorId: "assistant", mayWrite: () => true };
  const now = "2026-12-22T03:00:00.000Z";
  const first = await submitOutbound(store, async () => [], who, { outboundId: "o-1", groupId, text: "A-1 已出卡，尾号 4421", kind: "message" }, now, "enforce");
  assert.deepEqual([first.mode, first.repeated], ["enforce", false]);
  const again = await submitOutbound(store, async () => [], who, { outboundId: "o-1", groupId, text: "A-1 已出卡，尾号 4421", kind: "message" }, now, "observe");
  assert.deepEqual([again.mode, again.repeated], ["observe", true], "the mode is the project's now; the verdict is the first one");

  // Sent while the gate was away: judged as observing (it is already in the group), dated when it was sent, its result written with a mark.
  const late = await recordLateOutbound(store, async () => [], who, { outboundId: "o-2", groupId, text: "收到，在查", kind: "message", sent: true, detail: "ok",
    sentAt: "2026-12-22T02:30:00.000Z" }, now);
  assert.deepEqual([late.verdict, late.rules, late.sendState, late.sendDetail, late.createdAt], ["would_block", ["hollow"], "sent", `${LATE_DETAIL_PREFIX}：ok`, "2026-12-22T02:30:00.000Z"]);
  // The same again changes nothing; a time in the future or more than a week back is read as now.
  assert.equal((await recordLateOutbound(store, async () => [], who, { outboundId: "o-2", groupId, text: "收到，在查", kind: "message", sent: false, detail: null, sentAt: now }, now)).sendState, "sent");
  const odd = await recordLateOutbound(store, async () => [], who, { outboundId: "o-3", groupId, text: "A-3 已退款", kind: "message", sent: false, detail: null, sentAt: "2027-01-01T00:00:00.000Z" }, now);
  assert.deepEqual([odd.createdAt, odd.sendState, odd.sendDetail], [now, "failed", LATE_DETAIL_PREFIX]);
  // The gate did judge it (the CLI only lost the answer) and stopped it: the record stays blocked, no result is written over it.
  saved.push({ ...saved[0]!, outboundId: "o-4", text: "A-9 在查", textHash: outboundTextHash("A-9 在查"), verdict: "blocked", sendState: null });
  assert.deepEqual((await recordLateOutbound(store, async () => [], who, { outboundId: "o-4", groupId, text: "A-9 在查", kind: "message", sent: true, detail: null, sentAt: now }, now)).verdict, "blocked");
});

test("without an enabled groupHarness entry that says enforce, the gate only observes: a message that breaks a rule is sent and recorded as would_block", async () => {
  const { sendGateModeOf, submitOutbound } = await import("../src/group-harness/outbound.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  const projectId = "10000000-0000-4000-8000-000000000401", other = "10000000-0000-4000-8000-000000000402";
  const entry = (more: Record<string, unknown>) => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "h", defect: { owner: "dev" }, ...more }])[0]!;
  assert.equal(entry({}).sendGate, "observe", "the default");
  assert.equal(sendGateModeOf([], projectId), "observe", "no groupHarness entry");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce" })], other), "observe", "another project's entry");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce", enabled: false })], projectId), "observe", "a disabled entry");
  assert.equal(sendGateModeOf([entry({})], projectId), "observe");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce" })], projectId), "enforce");

  const groupId = "50000000-0000-4000-8000-000000000001";
  const store = {
    target: async () => ({ groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "1 号群", state: "active" }),
    outbound: async () => null, passed: async () => [], lastIncoming: async () => null, incomingSince: async () => [], hadDailyTodo: async () => false,
    save: async (o: Parameters<Parameters<typeof submitOutbound>[0]["save"]>[0]) => ({ ...o, textHash: outboundTextHash(o.text), sendState: o.verdict === "blocked" ? null : "pending" as const,
      sendDetail: null, sentAt: null, version: 1 }),
  };
  const reply = await submitOutbound(store, async () => [], { actorId: "assistant", mayWrite: () => true }, { outboundId: "o-1", groupId, text: "收到，在查", kind: "message" },
    "2026-12-22T02:00:00.000Z", sendGateModeOf([], projectId));
  assert.deepEqual([reply.outbound.verdict, reply.outbound.rules, reply.outbound.sendState, reply.conversationId], ["would_block", ["hollow"], "pending", "123@chatroom"],
    "recorded with its rule, waiting for the send, and given the conversation to send to");
});

test("the gate's thresholds and owners come from the project's enabled entry; otherwise the defaults", async () => {
  const { gateSettingsOf, DEFAULT_GATE_SETTINGS } = await import("../src/group-harness/outbound.ts");
  const projectId = "10000000-0000-4000-8000-000000000401", groupId = "50000000-0000-4000-8000-000000000001";
  const parsed = (more: Record<string, unknown>) => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" },
    groups: [{ groupId, owners: [{ senderId: "wxid_lead_a", label: "负责人甲" }] }], ...more }]);
  assert.deepEqual(parsed({})[0]!.gateRules, DEFAULT_GATE_TUNING);
  assert.deepEqual(gateSettingsOf(parsed({ gateRules: { questionSimilarity: 0.8 } }), projectId, groupId),
    { tuning: { ...DEFAULT_GATE_TUNING, questionSimilarity: 0.8 }, owners: [{ senderId: "wxid_lead_a", label: "负责人甲" }] });
  assert.deepEqual(gateSettingsOf(parsed({}), projectId, "50000000-0000-4000-8000-000000000009").owners, []);
  assert.equal(gateSettingsOf(parsed({ enabled: false }), projectId, groupId), DEFAULT_GATE_SETTINGS);
  assert.equal(gateSettingsOf([], projectId, groupId), DEFAULT_GATE_SETTINGS);
  assert.throws(() => parsed({ gateRules: { answerSimilarity: 2 } }));
});

test("a groupHarness section that does not parse turns the harness off and says where, while the rest of the file loads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "harness-config-"));
  try {
    const file = join(dir, "integrations.json");
    const projectId = "10000000-0000-4000-8000-000000000401";
    const harness = (gateRules: Record<string, number>) => [{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" }, gateRules }];
    await writeFile(file, JSON.stringify({ sessionStallMinutes: 33, groupHarness: harness({ answerSimilarity: 0.0123 }) }));
    const bad = await loadIntegrations(file, { allowedRoots: null });
    assert.deepEqual([bad.sessionStallMinutes, bad.groupHarness], [33, undefined]);
    assert.match(bad.groupHarnessError!, /0\.gateRules\.answerSimilarity/);
    assert.doesNotMatch(bad.groupHarnessError!, /0\.0123/, "the path and the rule, never the value");
    await writeFile(file, JSON.stringify({ sessionStallMinutes: 33, groupHarness: harness({ answerSimilarity: 0.3 }) }));
    const good = await loadIntegrations(file, { allowedRoots: null });
    assert.deepEqual([good.groupHarnessError, good.groupHarness?.length], [null, 1]);
    assert.equal((await loadIntegrations(undefined, { allowedRoots: null })).groupHarnessError, null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a send gate whose configuration cannot be read stops the message and says why, never judging it as observing", async () => {
  const { readSendGate, SendGateUnavailable } = await import("../src/group-harness/outbound.ts");
  const warned: string[] = [];
  assert.equal(await readSendGate(async () => "enforce", w => warned.push(w)), "enforce");
  await assert.rejects(readSendGate(async () => { throw new Error("groupHarness configuration is invalid: 0.gateRules.answerSimilarity: Too small"); }, w => warned.push(w)),
    (e: Error) => e instanceof SendGateUnavailable && /answerSimilarity/.test(e.message));
  assert.deepEqual(warned, ["groupHarness configuration is invalid: 0.gateRules.answerSimilarity: Too small"]);
});

test("POST …/outbound answers 503 SEND_GATE_UNAVAILABLE when the gate's configuration is invalid, before judging or recording anything", async () => {
  const Fastify = (await import("fastify")).default;
  const { registerGroupHarnessRoutes } = await import("../src/group-harness/routes.ts");
  const { harnessWiring } = await import("../src/group-harness/wiring.ts");
  const projectId = "10000000-0000-4000-8000-000000000401";
  const broken = harnessWiring(async () => ({ groupHarnessError: "Invalid groupHarness configuration, the harness is off: 0.gateRules.answerSimilarity: Too small" }));
  const queries: unknown[] = [];
  const app = Fastify({ logger: false });
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = { actorId: "assistant-a", projectIds: [projectId], permissions: ["task"] }; });
  // No query may reach the database: the pool records any.
  registerGroupHarnessRoutes(app, { getProject: async () => ({}) } as never, { query: async (...a: unknown[]) => { queries.push(a); throw new Error("no database here"); }, connect: async () => { throw new Error("no database here"); } } as never,
    { now: () => "2026-12-22T03:00:00.000Z" }, broken.sendGate, broken.gateSettings);
  const response = await app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/outbound`,
    payload: { outboundId: "70000000-0000-4000-8000-000000000001", groupId: "50000000-0000-4000-8000-000000000001", text: "A-1 已出卡" } });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().code, "SEND_GATE_UNAVAILABLE");
  assert.match(response.json().message, /answerSimilarity/);
  assert.deepEqual(queries, [], "nothing judged or recorded");
  await app.close();
});

test("POST …/outbound/<id>/late: only the group's own assistant or a manager records a send made without the gate, and an existing record only by its sender", async () => {
  const Fastify = (await import("fastify")).default;
  const { ZodError } = await import("zod");
  const { DomainError } = await import("@evoloop/contracts/ports");
  const { registerLateOutboundRoute } = await import("../src/group-harness/routes.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  type Saved = Awaited<ReturnType<Parameters<typeof submitOutboundType>[0]["save"]>>;
  const { submitOutbound: submitOutboundType } = await import("../src/group-harness/outbound.ts");
  const projectId = "10000000-0000-4000-8000-000000000401", groupId = "50000000-0000-4000-8000-000000000001";
  const saved: Saved[] = [];
  const store = {
    target: async (g: string) => g === groupId ? { groupId, sessionId: "s-1", sessionActorId: "assistant-a", conversationId: "123@chatroom", provider: "wechat", label: "1 号群", state: "active" } : null,
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async () => [], lastIncoming: async () => null, hadDailyTodo: async () => false, incomingSince: async () => [],
    save: async (o: Parameters<Parameters<typeof submitOutboundType>[0]["save"]>[0]) => {
      const row: Saved = { ...o, textHash: outboundTextHash(o.text), sendState: o.verdict === "blocked" ? null : "pending", sendDetail: null, sentAt: null, version: 1 };
      saved.push(row); return row;
    },
    markSent: async (id: string, r: { sent: boolean; detail: string | null; at: string }) => {
      const row = saved.find(o => o.outboundId === id)!;
      if (row.sendState === "pending") Object.assign(row, { sendState: r.sent ? "sent" : "failed", sendDetail: r.detail, sentAt: r.at });
      return row;
    },
  };
  const principals: Record<string, { actorId: string; projectIds: string[]; permissions: Array<"task" | "management"> }> = {
    a: { actorId: "assistant-a", projectIds: [projectId], permissions: ["task"] },
    b: { actorId: "assistant-b", projectIds: [projectId], permissions: ["task"] },
    lead: { actorId: "lead", projectIds: [projectId], permissions: ["task", "management"] },
    outsider: { actorId: "assistant-a", projectIds: ["10000000-0000-4000-8000-000000000402"], permissions: ["task"] },
  };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principals[String(request.headers["x-who"])] ?? null; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID_INPUT" });
    return reply.code(500).send({ code: "INTERNAL" });
  });
  const relays: string[] = [];
  registerLateOutboundRoute(app, { service: { getProject: async () => ({}) as never }, outbound: () => store, practices: async () => [], now: () => "2026-12-22T03:00:00.000Z",
    relay: async (_p, noticeId, _g, outboundId) => { relays.push(`${noticeId} ${outboundId}`); return noticeId === "60000000-0000-4000-8000-000000000001"; } });
  const late = (who: string, id: string, body: Record<string, unknown> = {}) => app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/outbound/${id}/late`,
    headers: { "x-who": who }, payload: { groupId, text: "A-1 已出卡，尾号 4421", sent: true, detail: "ok", sentAt: "2026-12-22T02:30:00.000Z", ...body } });
  const id = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;

  const ok = await late("a", id(1), { noticeId: "60000000-0000-4000-8000-000000000001" });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(relays, [`60000000-0000-4000-8000-000000000001 ${id(1)}`], "a late send that relayed a notice is recorded against it");
  assert.deepEqual([ok.json().sendState, ok.json().sendDetail, ok.json().actorId], ["sent", "闸门不可用时发出：ok", "assistant-a"]);
  assert.equal((await late("b", id(2))).statusCode, 403, "another group's assistant cannot record for this group");
  assert.equal((await late("outsider", id(2))).statusCode, 403, "not a member of the project");
  assert.equal((await late("nobody", id(2))).statusCode, 403);
  assert.equal(saved.length, 1, "nothing was recorded by a refused call");
  assert.equal((await late("a", id(3), { groupId: "50000000-0000-4000-8000-000000000009" })).statusCode, 404, "a group that is not registered");
  assert.equal((await late("a", id(3), { sentAt: "yesterday" })).statusCode, 400);
  assert.equal((await late("a", id(3), { detail: "x".repeat(451) })).statusCode, 400);
  assert.equal((await late("a", id(3), { extra: true })).statusCode, 400, "unknown fields are refused");
  // A manager's message on record: its result comes from its sender or a manager, as through /result.
  assert.equal((await late("lead", id(4), { sent: false, detail: null })).statusCode, 200);
  assert.equal((await late("a", id(4), { sent: false, detail: null })).statusCode, 403);
  assert.equal((await late("a", id(1), { text: "别的话" })).statusCode, 409, "the same id with other words");
  assert.equal((await late("a", id(1))).json().sendState, "sent", "the same call again changes nothing");
  // A send whose end was never seen (sent: null): recorded as let through with no result, so it counts as possibly in the group.
  const unseen = await late("a", id(5), { sent: null, detail: "120 秒没有结束" });
  assert.deepEqual([unseen.statusCode, unseen.json().sendState, unseen.json().sentAt], [200, "pending", null]);
  await app.close();
});
