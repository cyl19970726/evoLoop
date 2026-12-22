import assert from "node:assert/strict";
import { test } from "node:test";
import { errorCodes, isHollow, isQuestion, judge, similarity, type GateInput } from "../src/group-harness/gate.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";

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
  assert.deepEqual(rules("A-9 已出卡", { recent }), [], "only the last 3");
  assert.deepEqual(rules("A-1 KYC 已过，卡号已发你邮箱", { recent }), []);
});

test("a question already answered in the group, or settled by a practice, is stopped", () => {
  assert.ok(isQuestion("这单扣款了吗") && isQuestion("扣款没有？") && !isQuestion("已扣款。"));
  const questions = [{ text: "A-1 这个号扣款了吗？", answeredSince: true }, { text: "A-2 要不要换号？", answeredSince: false }];
  assert.deepEqual(rules("A-1 这个号扣款了没有？", { questions }), ["answered_question"]);
  assert.deepEqual(rules("A-2 要不要换号呢？", { questions }), [], "not answered yet: asking again is allowed");
  const practices = [{ text: "KYC 失败不问扣款：原单标失败，同代理同规格补单", keywords: ["KYC", "扣款"] }, { text: "没有关键词的做法", keywords: [] }];
  assert.deepEqual(rules("A-3 KYC 失败了，扣款了吗？", { practices }), ["answered_question"]);
  assert.deepEqual(rules("A-3 KYC 失败了，原单已标失败，已补单", { practices }), [], "a statement is not a question");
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
  const entry = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" } }])[0]!;
  const seen: unknown[] = [];
  let observed = false;
  const turn = { groupId, sessionId: "s-1", turnId: "t-1", messageId: "m", startedAt: "a", settledAt: "2026-12-21T01:00:00.000Z" };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry], now: () => "n", onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => observed ? [] : [turn], recordObservation: async () => { observed = true; return true; }, cardsAwaitingTask: async () => [],
      markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [{ type: "commandExecution", command: "python3 wechat.py read --id g", exitCode: 0,
      aggregatedOutput: JSON.stringify({ events: [{ cursor: 9, direction: "incoming", message: { sender: "a", text: "hi" } }, { cursor: 10, direction: "incoming", message: { sender: "b", text: "ok" } }] }) }],
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    incoming: () => ({ recordIncoming: async (g, cursors, at) => { seen.push([g, cursors, at]); } }),
  };
  await new GroupHarnessPump(deps).observe(entry);
  assert.deepEqual(seen, [[groupId, ["9", "10"], "2026-12-21T01:00:00.000Z"]]);
});

test("enforce: a submitted message is judged with the group's own sent history, recorded once, and only one to send gets its conversation", async () => {
  const { submitOutbound, OutboundRefusal } = await import("../src/group-harness/outbound.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  type Saved = Awaited<ReturnType<Parameters<typeof submitOutbound>[0]["save"]>>;
  const groupId = "50000000-0000-4000-8000-000000000001";
  const saved: Saved[] = [];
  let lastIncoming: string | null = "100";
  const store = {
    target: async (g: string) => g === groupId ? { groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "JUN 群", state: "active" } : null,
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async (_g: string, filter: { questions?: boolean; limit?: number } = {}) => saved.filter(o => o.verdict !== "blocked" && o.sendState === "sent" && (!filter.questions || o.isQuestion)).reverse().slice(0, filter.limit ?? 3),
    lastIncoming: async () => lastIncoming,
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
  const send = (outboundId: string, text: string, who = assistant, mode: "observe" | "enforce" = "enforce") =>
    submitOutbound(store, practices, who, { outboundId, groupId, text, kind: "message" }, new Date(at += 60_000).toISOString(), mode);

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
  const again = await send("o-7", "A-1 这个号到底扣款了没？");
  assert.deepEqual([again.outbound.verdict, again.outbound.rules, again.conversationId], ["blocked", ["answered_question"], undefined]);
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
});

test("the gate tells the CLI its mode and whether it judged the operation before; a send made without it is recorded afterwards", async () => {
  const { recordLateOutbound, submitOutbound, LATE_DETAIL_PREFIX } = await import("../src/group-harness/outbound.ts");
  const { outboundTextHash } = await import("@evoloop/adapter-postgres/group-harness");
  type Saved = Awaited<ReturnType<Parameters<typeof submitOutbound>[0]["save"]>>;
  const groupId = "50000000-0000-4000-8000-000000000001";
  const saved: Saved[] = [];
  const store = {
    target: async () => ({ groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "JUN 群", state: "active" }),
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async () => saved.filter(o => o.sendState === "sent").reverse(),
    lastIncoming: async () => null, hadDailyTodo: async () => false,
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
  const entry = (more: Record<string, unknown>) => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" }, ...more }])[0]!;
  assert.equal(entry({}).sendGate, "observe", "the default");
  assert.equal(sendGateModeOf([], projectId), "observe", "no groupHarness entry");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce" })], other), "observe", "another project's entry");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce", enabled: false })], projectId), "observe", "a disabled entry");
  assert.equal(sendGateModeOf([entry({})], projectId), "observe");
  assert.equal(sendGateModeOf([entry({ sendGate: "enforce" })], projectId), "enforce");

  const groupId = "50000000-0000-4000-8000-000000000001";
  const store = {
    target: async () => ({ groupId, sessionId: "s-1", sessionActorId: "assistant", conversationId: "123@chatroom", provider: "wechat", label: "JUN 群", state: "active" }),
    outbound: async () => null, passed: async () => [], lastIncoming: async () => null, hadDailyTodo: async () => false,
    save: async (o: Parameters<Parameters<typeof submitOutbound>[0]["save"]>[0]) => ({ ...o, textHash: outboundTextHash(o.text), sendState: o.verdict === "blocked" ? null : "pending" as const,
      sendDetail: null, sentAt: null, version: 1 }),
  };
  const reply = await submitOutbound(store, async () => [], { actorId: "assistant", mayWrite: () => true }, { outboundId: "o-1", groupId, text: "收到，在查", kind: "message" },
    "2026-12-22T02:00:00.000Z", sendGateModeOf([], projectId));
  assert.deepEqual([reply.outbound.verdict, reply.outbound.rules, reply.outbound.sendState, reply.conversationId], ["would_block", ["hollow"], "pending", "123@chatroom"],
    "recorded with its rule, waiting for the send, and given the conversation to send to");
});

test("a send gate mode that cannot be read only observes, and says so", async () => {
  const { sendGateModeOrObserve } = await import("../src/group-harness/outbound.ts");
  const warned: string[] = [];
  assert.equal(await sendGateModeOrObserve(async () => "enforce", w => warned.push(w)), "enforce");
  assert.equal(await sendGateModeOrObserve(async () => { throw new Error("integrations.json: Unexpected token"); }, w => warned.push(w)), "observe");
  assert.deepEqual(warned, ["integrations.json: Unexpected token"]);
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
    target: async (g: string) => g === groupId ? { groupId, sessionId: "s-1", sessionActorId: "assistant-a", conversationId: "123@chatroom", provider: "wechat", label: "JUN 群", state: "active" } : null,
    outbound: async (id: string) => saved.find(o => o.outboundId === id) ?? null,
    passed: async () => [], lastIncoming: async () => null, hadDailyTodo: async () => false,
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
  registerLateOutboundRoute(app, { service: { getProject: async () => ({}) as never }, outbound: () => store, practices: async () => [], now: () => "2026-12-22T03:00:00.000Z" });
  const late = (who: string, id: string, body: Record<string, unknown> = {}) => app.inject({ method: "POST", url: `/api/projects/${projectId}/group-harness/outbound/${id}/late`,
    headers: { "x-who": who }, payload: { groupId, text: "A-1 已出卡，尾号 4421", sent: true, detail: "ok", sentAt: "2026-12-22T02:30:00.000Z", ...body } });
  const id = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;

  const ok = await late("a", id(1));
  assert.equal(ok.statusCode, 200);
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
  await app.close();
});
