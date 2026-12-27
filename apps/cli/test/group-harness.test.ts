import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliApiError } from "../src/client.ts";
import { groupCommand, GroupSendError, GroupUsageError, type GroupArgs, type GroupSendIO } from "../src/group-harness.ts";
import { FileGroupSendJournal, runGroupSendCommand, type GroupSendRecord, type GroupSendRun } from "../src/group-send.ts";
import { runCli } from "../src/application.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const takeover = "60000000-0000-4000-8000-000000000001";
const args = (words: string[], options: Record<string, string | true> = {}): GroupArgs =>
  ({ words: ["group", ...words], option: key => typeof options[key] === "string" ? options[key] as string : undefined, has: key => key in options });
function client() {
  const calls: Array<[string, string, unknown?]> = [];
  return { calls, get: async (path: string) => { calls.push(["GET", path]); return {}; }, post: async (path: string, body: unknown) => { calls.push(["POST", path, body]); return {}; } };
}

test("group find looks for one word as it is written, over every group unless one is named", async () => {
  const c = client(), group = "50000000-0000-4000-8000-000000000001", base = `/api/projects/${projectId}/group-harness/find`;
  await groupCommand(args(["find"], { has: " 50% & a_b " }), c, projectId);
  await groupCommand(args(["find"], { has: "A-1", group, since: "2026-12-20T00:00:00+08:00", until: "2026-12-21T00:00:00+08:00", limit: "5" }), c, projectId);
  assert.deepEqual(c.calls.map(([method, path]) => [method, new URL(path, "http://local").pathname, Object.fromEntries(new URL(path, "http://local").searchParams)]), [["GET", base, { has: "50% & a_b" }],
    ["GET", base, { has: "A-1", groupId: group, since: "2026-12-20T00:00:00+08:00", until: "2026-12-21T00:00:00+08:00", limit: "5" }]]);
  await assert.rejects(groupCommand(args(["find"]), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["find"], { has: "x", group: "群一" }), c, projectId), GroupUsageError);
  const asked: string[] = [], said = { items: [], notes: ["n"] };
  const { mock } = await import("node:test");
  const intercepted = mock.method(globalThis, "fetch", async (url: string | URL | Request) => { asked.push(String(url)); return new Response(JSON.stringify(said), { status: 200 }); });
  let stdout = "";
  try { assert.equal(await runCli(["group", "find", "--has", "A-1"], { EVOLOOP_TOKEN: "t", EVOLOOP_PROJECT: projectId, EVOLOOP_API_URL: "http://127.0.0.1:4318" }, { stdout: s => { stdout += s; }, stderr: () => {} }), 0); }
  finally { intercepted.mock.restore(); }
  assert.deepEqual([asked.map(url => url.endsWith(`${base}?has=A-1`)), JSON.parse(stdout)], [[true], said]);
});

test("group commands read and write the harness routes of one project", async () => {
  const c = client();
  await groupCommand(args(["cards"], { all: true }), c, projectId);
  await groupCommand(args(["takeovers"], { state: "open" }), c, projectId);
  await groupCommand(args(["takeover", "answer", takeover], { cause: "做法本没有这条", practice: "KYC 失败直接换号", keywords: "KYC, 扣款" }), c, projectId);
  await groupCommand(args(["takeover", "answer", takeover], { cause: "只是追问进度", "no-practice": "规则已覆盖" }), c, projectId);
  await groupCommand(args(["practice", "add"], { "every-group": true, text: "代理群用英文", source: "leader" }), c, projectId);
  const base = `/api/projects/${projectId}/group-harness`;
  assert.deepEqual(c.calls.map(([method, path]) => [method, path]), [["GET", `${base}/problem-cards?includeSuperseded=true`], ["GET", `${base}/takeovers?state=open`],
    ["POST", `${base}/takeovers/${takeover}/answer`], ["POST", `${base}/takeovers/${takeover}/answer`], ["POST", `${base}/practices`]]);
  assert.deepEqual(c.calls[2]![2], { cause: "做法本没有这条", practice: { text: "KYC 失败直接换号", keywords: ["KYC", "扣款"], scope: "group" } });
  assert.deepEqual(c.calls[3]![2], { cause: "只是追问进度", noPracticeReason: "规则已覆盖" });
  assert.deepEqual({ ...(c.calls[4]![2] as Record<string, unknown>), practiceId: "x" }, { practiceId: "x", groupId: null, text: "代理群用英文", keywords: [], sourceKind: "leader", sourceRef: null });
});

test("an answer without exactly one change, or a practice without its scope, is refused before any request", async () => {
  const c = client();
  await assert.rejects(groupCommand(args(["takeover", "answer", takeover], { cause: "x" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["takeover", "answer", takeover], { cause: "x", practice: "a", "no-practice": "b" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["practice", "add"], { text: "a" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["takeover", "answer", "not-a-uuid"], { cause: "x", practice: "a" }), c, projectId), GroupUsageError);
  assert.equal(c.calls.length, 0);
  const err: string[] = [];
  const code = await runCli(["group", "takeover", "answer", takeover, "--project", projectId, "--cause", "x"],
    { EVOLOOP_API_URL: "http://127.0.0.1:9", EVOLOOP_TOKEN: "t" }, { stdout: () => {}, stderr: text => { err.push(text); } });
  assert.equal(code, 2);
  assert.match(err.join(""), /INVALID_INPUT/);
});

test("order commands: none clears a field, and a change needs something to change", async () => {
  const c = client();
  const group = "50000000-0000-4000-8000-000000000001";
  await groupCommand(args(["orders"], { group, "stuck-hours": "24" }), c, projectId);
  await groupCommand(args(["orders"], { state: "all" }), c, projectId);
  await groupCommand(args(["order", "set", "A-1"], { group, "waiting-on": "them", "remind-at": "2026-12-22T15:00:00+08:00", "remind-note": "催 KYC" }), c, projectId);
  await groupCommand(args(["order", "set", "A-1"], { group, "remind-at": "none", step: "等出卡" }), c, projectId);
  await groupCommand(args(["order", "done", "A-1"], { group }), c, projectId);
  const base = `/api/projects/${projectId}/group-harness`;
  assert.deepEqual(c.calls.map(([method, path, body]) => [method, path, body]), [
    ["GET", `${base}/orders?groupId=${group}&state=open&stuckHours=24`, undefined], ["GET", `${base}/orders`, undefined],
    ["POST", `${base}/orders`, { groupId: group, orderRef: "A-1", waitingOn: "them", remindAt: "2026-12-22T15:00:00+08:00", remindNote: "催 KYC" }],
    ["POST", `${base}/orders`, { groupId: group, orderRef: "A-1", step: "等出卡", remindAt: null }],
    ["POST", `${base}/orders/done`, { groupId: group, orderRef: "A-1" }]]);
  await assert.rejects(groupCommand(args(["order", "set", "A-1"], { group }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["order", "set", "A-1"], { group, "waiting-on": "me" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["order", "set", "A-1"], { group, "remind-at": "tomorrow" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["order", "done", "A-1"], {}), c, projectId), GroupUsageError);
  assert.equal(c.calls.length, 5);
});

/** A coordinator for group send: it keeps each operation's verdict and result as the routes do; `fail` makes a route throw. */
function coordinator(options: { verdict?: string; mode?: "observe" | "enforce" } = {}) {
  const records = new Map<string, { verdict: string; sendState: string | null; sendDetail: string | null; text: string; late?: boolean }>();
  const calls: Array<[string, unknown]> = [];
  const fail: { judge?: Error; result?: Error; late?: Error } = {};
  const state = { verdict: options.verdict ?? "pass", mode: options.mode ?? "observe" as "observe" | "enforce" };
  const reply = (id: string, repeated: boolean) => { const r = records.get(id)!; return { outbound: { verdict: r.verdict, sendState: r.sendState, sendDetail: r.sendDetail,
    findings: r.verdict === "pass" ? [] : [{ rule: "hollow", message: "只有在查" }] }, mode: state.mode, repeated, ...(r.verdict === "blocked" ? {} : { conversationId: "123@chatroom" }) }; };
  return { records, calls, fail, state, get: async () => ({}), post: async (path: string, body: unknown) => {
    const tail = path.split("/group-harness/")[1]!;
    calls.push([tail, body]);
    const id = tail.split("/")[1]!;
    if (tail === "outbound") {
      if (fail.judge) throw fail.judge;
      const b = body as { outboundId: string; text: string };
      if (records.has(b.outboundId)) return reply(b.outboundId, true);
      records.set(b.outboundId, { verdict: state.verdict, sendState: state.verdict === "blocked" ? null : "pending", sendDetail: null, text: b.text });
      return reply(b.outboundId, false);
    }
    if (tail.endsWith("/result")) {
      if (fail.result) throw fail.result;
      const r = records.get(id);
      if (!r) throw new CliApiError(404, "NOT_FOUND", null, false);
      if (r.sendState === "pending") Object.assign(r, { sendState: (body as { sent: boolean }).sent ? "sent" : "failed", sendDetail: (body as { detail: string | null }).detail });
      return r;
    }
    if (tail.endsWith("/late")) {
      if (fail.late) throw fail.late;
      const b = body as { text: string; sent: boolean; detail: string | null };
      if (!records.has(id)) records.set(id, { verdict: "pass", sendState: "pending", sendDetail: null, text: b.text });
      const r = records.get(id)!;
      if (r.sendState === "pending") Object.assign(r, { sendState: b.sent ? "sent" : "failed", sendDetail: `闸门不可用时发出：${b.detail}`, late: true });
      return r;
    }
    throw new Error(`unexpected ${path}`);
  } };
}

test("group send: the gate judges first; a message it lets through runs the send command once, and its result is recorded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-send-"));
  try {
    const group = "50000000-0000-4000-8000-000000000001";
    const op = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;
    const runs: Array<{ conversationId: string; text: string }> = [];
    const journal = new FileGroupSendJournal(directory);
    let clock = "2026-12-22T02:00:00.000Z";
    const io = (run: Partial<GroupSendRun> = { exitCode: 0 }, more: Partial<GroupSendIO> = {}): GroupSendIO => ({ body: async () => "  A-1 已出卡，尾号 4421\n", command: "wx-send \"$1\"",
      run: async (_command, target, text) => { runs.push({ conversationId: target.conversationId, text }); return { exitCode: null, detail: run.exitCode === 0 ? "sent" : "wx-cli: not logged in", ...run }; },
      journal, now: () => clock, ...more });
    const send = (c: ReturnType<typeof coordinator>, options: Record<string, string | true>, more?: Parameters<typeof io>) => groupCommand(args(["send"], { group, ...options }), c, projectId, io(...(more ?? [])));

    const c = coordinator();
    const sent = await send(c, { operation: op(1) }) as Record<string, unknown>;
    assert.deepEqual([sent.sendState, sent.gate, sent.resultRecorded, sent.mode], ["sent", "judged", true, "observe"]);
    assert.deepEqual(c.calls, [["outbound", { outboundId: op(1), groupId: group, text: "A-1 已出卡，尾号 4421", kind: "message" }], [`outbound/${op(1)}/result`, { sent: true, detail: "sent" }]]);
    assert.deepEqual(runs, [{ conversationId: "123@chatroom", text: "A-1 已出卡，尾号 4421" }]);
    assert.deepEqual(await journal.target(group), { conversationId: "123@chatroom", mode: "observe", at: clock }, "the gate's last word is kept for a send while it is away");
    // --for-notice: the message relays a group notice; the gate is told which, so the notice's copy for this group records the send.
    const noticed = coordinator();
    await send(noticed, { operation: "70000000-0000-4000-8000-0000000000f9", "for-notice": "60000000-0000-4000-8000-000000000001" });
    assert.deepEqual(noticed.calls[0], ["outbound", { outboundId: "70000000-0000-4000-8000-0000000000f9", groupId: group, text: "A-1 已出卡，尾号 4421", kind: "message", noticeId: "60000000-0000-4000-8000-000000000001" }]);
    runs.pop();
    await assert.rejects(send(coordinator(), { operation: "70000000-0000-4000-8000-0000000000fa", "for-notice": "not-a-notice" }), GroupUsageError);
    c.calls.length = 0;
    assert.equal((await send(c, { operation: op(1) }) as { sendState: string }).sendState, "sent");
    assert.deepEqual([runs.length, c.calls.length], [1, 0], "the same operation after a recorded send: nothing is sent or asked again");

    // --operation is required; a key that is not a UUID names the same operation each time.
    await assert.rejects(send(c, {}), (e: GroupUsageError) => e instanceof GroupUsageError && /--operation/.test(e.message));
    await assert.rejects(send(c, { operation: "带 空格" }), GroupUsageError);
    const keyed = await send(c, { operation: "todo-1222" }) as { outboundId: string };
    assert.equal((await send(c, { operation: "todo-1222" }) as { outboundId: string }).outboundId, keyed.outboundId);
    assert.equal(runs.length, 2);

    // Sent, but the result did not reach the coordinator: a success, and the same operation again writes the result without sending (L1).
    c.fail.result = new CliApiError(0, "TRANSPORT_UNKNOWN", null, true);
    const unrecorded = await send(c, { operation: op(2) }) as Record<string, unknown>;
    assert.deepEqual([unrecorded.sendState, unrecorded.resultRecorded, runs.length], ["sent", false, 3]);
    delete c.fail.result;
    c.calls.length = 0;
    const retried = await send(c, { operation: op(2) }) as Record<string, unknown>;
    assert.deepEqual([retried.sendState, retried.resultRecorded, runs.length], ["sent", true, 3], "not sent a second time");
    assert.deepEqual(c.calls, [[`outbound/${op(2)}/result`, { sent: true, detail: "sent" }]]);

    // A send stopped at its deadline may have sent: the same operation never runs the command again, and the coordinator keeps it pending, not failed.
    await assert.rejects(send(c, { operation: op(3) }, [{ exitCode: null, detail: "120 秒没有结束", timedOut: true }]), (e: GroupSendError) => e.code === "SEND_UNCERTAIN");
    await assert.rejects(send(c, { operation: op(3) }), (e: GroupSendError) => e.code === "SEND_UNCERTAIN" && /可能已经发出/.test(e.message));
    assert.deepEqual([runs.length, c.records.get(op(3))!.sendState], [4, "pending"]);
    await assert.rejects(send(c, { operation: op(2) }, [{ exitCode: 0 }, { body: async () => "别的话" }]), (e: GroupSendError) => e.code === "OPERATION_REUSE");

    await assert.rejects(send(c, { operation: op(4) }, [{ exitCode: 1 }]), (e: GroupSendError) => e.code === "SEND_FAILED" && /not logged in/.test(e.message));
    assert.deepEqual(c.records.get(op(4))!.sendState, "failed");
    await assert.rejects(send(c, { operation: op(4) }), (e: GroupSendError) => e.code === "SEND_FAILED" && /换一个新的 --operation/.test(e.message));
    assert.equal(runs.length, 5);

    const blocking = coordinator({ verdict: "blocked", mode: "enforce" });
    await assert.rejects(send(blocking, { operation: "todo-a", "daily-todo": true }), (e: GroupSendError) => e.code === "SEND_BLOCKED" && /\[hollow\] 只有在查/.test(e.message));
    assert.equal((blocking.calls[0]![1] as { kind: string }).kind, "daily_todo");
    // While the gate only observes, a would_block message is sent, its findings in the result (review G2).
    const watched = await send(coordinator({ verdict: "would_block" }), { operation: "w-1" }) as Record<string, unknown>;
    assert.deepEqual([watched.sendState, watched.verdict, (watched.findings as unknown[]).length, runs.length], ["sent", "would_block", 1, 6]);

    // The coordinator has the operation and this machine has no journal of it (sent from elsewhere, or the journal was cleared): its result is
    // followed, and a pending one is never sent here.
    const elsewhere = coordinator();
    elsewhere.records.set(op(5), { verdict: "pass", sendState: "sent", sendDetail: null, text: "A-1 已出卡，尾号 4421" });
    elsewhere.records.set(op(6), { verdict: "pass", sendState: "failed", sendDetail: "x", text: "A-1 已出卡，尾号 4421" });
    elsewhere.records.set(op(7), { verdict: "pass", sendState: "pending", sendDetail: null, text: "A-1 已出卡，尾号 4421" });
    await send(elsewhere, { operation: op(5) });
    await assert.rejects(send(elsewhere, { operation: op(6) }), (e: GroupSendError) => e.code === "SEND_FAILED");
    await assert.rejects(send(elsewhere, { operation: op(7) }), (e: GroupSendError) => e.code === "SEND_UNCERTAIN" && /日志里却没有它/.test(e.message));
    assert.equal(runs.length, 6);
    // A timed-out judgement is never sent through, even while observing: the gate may have judged it. The same operation then gets that verdict and sends once.
    c.fail.judge = new CliApiError(0, "TIMEOUT", null, true);
    await assert.rejects(send(c, { operation: op(8) }), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /同一个 --operation/.test(e.message));
    delete c.fail.judge;
    c.records.set(op(8), { verdict: "pass", sendState: "pending", sendDetail: null, text: "A-1 已出卡，尾号 4421" });
    assert.equal((await send(c, { operation: op(8) }) as { sendState: string }).sendState, "sent");
    assert.equal(runs.length, 7);

    // The gate cannot be reached (no connection, a server error): sent only where the gate's last word here, within a day, was observe.
    const away = coordinator();
    away.fail.judge = away.fail.late = new CliApiError(503, "HTTP_503", null, true);
    // Sent relaying a group notice while the gate is away: the journal keeps the notice, so the late record names it.
    const open = await send(away, { operation: op(9), "for-notice": "60000000-0000-4000-8000-000000000002" }) as Record<string, unknown>;
    assert.deepEqual([open.sendState, open.gate, open.resultRecorded, runs.at(-1)!.conversationId], ["sent", "unavailable", false, "123@chatroom"]);
    assert.equal(runs.length, 8);
    await assert.rejects(send(away, { operation: "closed-1" }, [{ exitCode: 0 }, { onGateError: "closed" }]), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /closed/.test(e.message));
    await assert.rejects(groupCommand(args(["send"], { group: "50000000-0000-4000-8000-000000000002", operation: "other-1" }), away, projectId, io()),
      (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /没有这个群/.test(e.message));
    await journal.rememberTarget(group, { conversationId: "123@chatroom", mode: "enforce", at: clock });
    await assert.rejects(send(away, { operation: "enforce-1" }), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /enforce/.test(e.message));
    await journal.rememberTarget(group, { conversationId: "123@chatroom", mode: "observe", at: "2026-12-20T02:00:00.000Z" });
    await assert.rejects(send(away, { operation: "stale-1" }), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /24 小时/.test(e.message));
    // A refusal is an answer, not an outage: never sent around it.
    await assert.rejects(send({ ...coordinator(), post: async () => { throw new CliApiError(403, "FORBIDDEN", null, false); } }, { operation: "forbidden-1" }), CliApiError);
    assert.equal(runs.length, 8);

    // Once the gate answers again, the next send of the project records the one sent without it (L2): judged as observing, its result written.
    delete away.fail.judge; delete away.fail.late;
    const next = await send(away, { operation: "after-1" }, [{ exitCode: 0 }, { body: async () => "A-2 进度：等出卡" }]) as Record<string, unknown>;
    assert.equal(next.lateRecorded, 1);
    assert.deepEqual([away.records.get(op(9))!.sendState, away.records.get(op(9))!.late], ["sent", true]);
    const late = away.calls.find(([tail]) => tail === `outbound/${op(9)}/late`)![1] as { noticeId?: string };
    assert.equal(late.noticeId, "60000000-0000-4000-8000-000000000002", "recorded late, still counted as that notice possibly in the group");
    assert.equal((await journal.get(op(9)))!.resultRecorded, true);

    await assert.rejects(send(c, { operation: "x-1" }, [{ exitCode: 0 }, { onGateError: "maybe" }]), GroupUsageError);
    const none = coordinator();
    await assert.rejects(send(none, { operation: "x-2" }, [{ exitCode: 0 }, { command: "" }]), GroupUsageError);
    assert.equal(none.calls.length, 0, "no send command: not even judged, so nothing waits for a send that cannot happen");

    // A damaged journal file is reported, never read as "not sent".
    await writeFile(join(journal.directory, `${op(1)}.json`), "{ broken");
    await assert.rejects(send(c, { operation: op(1) }), (e: GroupSendError) => e.code === "JOURNAL_UNREADABLE");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("the file send journal claims each operation once, remembers a group's last verdict, and keeps only what a run still needs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-send-"));
  try {
    const journal = new FileGroupSendJournal(directory);
    const id = (n: number) => `70000000-0000-4000-8000-00000000000${n}`, group = "50000000-0000-4000-8000-000000000001";
    const entry = (n: number, more: Partial<GroupSendRecord> = {}): GroupSendRecord => ({ outboundId: id(n), projectId, groupId: group, conversationId: "c", kind: "message", text: "t",
      textHash: "h", state: "asked", detail: null, gate: "judged", resultRecorded: false, startedAt: "2026-12-01T02:00:00.000Z", endedAt: null, ...more });
    assert.equal(await journal.get(id(1)), null);
    assert.equal((await journal.ask(entry(1))).textHash, "h");
    assert.equal((await journal.ask(entry(1, { textHash: "other" }))).textHash, "h", "asking again keeps the first record");
    assert.equal(await journal.start(id(1)), true);
    assert.equal(await journal.start(id(1)), false, "the second claim of an operation is refused");
    await journal.update(id(1), { state: "sent", detail: "ok", endedAt: "2026-12-01T02:00:01.000Z", resultRecorded: true });
    assert.deepEqual([(await journal.get(id(1)))!.state, (await journal.get(id(1)))!.textHash], ["sent", "h"]);
    assert.equal(await journal.target(group), null);
    await journal.rememberTarget(group, { conversationId: "123@chatroom", mode: "observe", at: "2026-12-22T02:00:00.000Z" });
    assert.deepEqual(await journal.target(group), { conversationId: "123@chatroom", mode: "observe", at: "2026-12-22T02:00:00.000Z" });
    // A target written before the mode was kept has no mode: never trusted for a send without the gate.
    await writeFile(join(journal.directory, "targets", `${group}.json`), JSON.stringify({ groupId: group, conversationId: "123@chatroom" }));
    assert.equal((await journal.target(group))!.mode, null);

    await journal.ask(entry(2, { state: "uncertain" }));
    await journal.ask(entry(3, { state: "sent", gate: "unavailable" }));
    await journal.ask(entry(4, { state: "sent", gate: "unavailable", projectId: "10000000-0000-4000-8000-000000000402" }));
    await journal.ask(entry(5));
    await journal.ask(entry(6, { state: "sent", resultRecorded: true, startedAt: "2026-12-21T02:00:00.000Z" }));
    assert.deepEqual((await journal.unrecorded(projectId, group, 20)).map(r => r.outboundId), [id(3)]);
    assert.deepEqual(await journal.unrecorded(projectId, "50000000-0000-4000-8000-000000000002", 20), [], "another group's entries are not offered");
    await journal.update(id(3), { gaveUp: "FORBIDDEN (HTTP 403)" });
    assert.deepEqual(await journal.unrecorded(projectId, group, 20), [], "a result the coordinator refused for good is not offered again");
    assert.equal(await journal.prune("2026-12-08T02:00:00.000Z"), 3, "a recorded send, one the coordinator refused for good, and an operation only asked about, older than 14 days");
    assert.deepEqual([await journal.get(id(1)), await journal.get(id(5))], [null, null]);
    assert.equal(await journal.start(id(1)), true, "its claim went with it");
    assert.equal(await journal.get(id(3)), null);
    for (const n of [2, 4, 6]) assert.notEqual(await journal.get(id(n)), null, "uncertain, unrecorded and recent sends stay");
    assert.equal(journal.directory, join(directory, "group-send"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("the send command gets the conversation as $1 and the text on standard input, never in its command text", async () => {
  const ok = await runGroupSendCommand(`printf '%s|' "$1" "$EVOLOOP_GROUP_CONVERSATION_ID"; cat`, { conversationId: "123@chatroom; rm -rf /", groupId: "g" }, "第一行\n第二行");
  assert.deepEqual(ok, { exitCode: 0, detail: "第二行" });
  assert.deepEqual(await runGroupSendCommand("echo nope >&2; exit 3", { conversationId: "c", groupId: "g" }, "x"), { exitCode: 3, detail: "nope" });
  const slow = await runGroupSendCommand("sleep 5", { conversationId: "c", groupId: "g" }, "x", 100);
  assert.deepEqual([slow.exitCode, slow.timedOut], [null, true]);
  assert.match(slow.detail!, /没有结束/);
});

test("group ledger reads days by default and Turns on request", async () => {
  const c = client();
  const group = "50000000-0000-4000-8000-000000000001", session = "40000000-0000-4000-8000-000000000001";
  await groupCommand(args(["ledger"], { group, since: "2026-12-14T00:00:00+08:00", "time-zone": "Asia/Shanghai" }), c, projectId);
  await groupCommand(args(["ledger"], { session, by: "turn" }), c, projectId);
  const base = `/api/projects/${projectId}/group-harness`;
  assert.deepEqual(c.calls.map(([, path]) => path), [`${base}/ledger?groupId=${group}&since=2026-12-14T00%3A00%3A00%2B08%3A00&timeZone=Asia%2FShanghai`,
    `${base}/ledger?sessionId=${session}&by=turn`]);
  await assert.rejects(groupCommand(args(["ledger"], { by: "week" }), c, projectId), GroupUsageError);
  await assert.rejects(groupCommand(args(["ledger"], { session }), c, projectId), GroupUsageError);
  assert.equal(c.calls.length, 2);
});

test("group send: assistants of two groups sharing one journal (one HOME) may use the same key; each records only its own group's late sends", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-send-"));
  try {
    const groupA = "50000000-0000-4000-8000-000000000001", groupB = "50000000-0000-4000-8000-000000000002";
    const journal = new FileGroupSendJournal(directory);
    const runs: Array<{ conversationId: string; groupId: string; text: string }> = [];
    let failJournal: "before" | "after" | null = null, ran = false;
    // The journal's writes fail from the start ("before") or once the command has run ("after"), as on a full disk.
    const full = Object.assign(Object.create(journal) as FileGroupSendJournal, {
      update: (...a: Parameters<FileGroupSendJournal["update"]>) => failJournal === "before" || (failJournal === "after" && ran)
        ? Promise.reject(new Error("ENOSPC: no space left on device")) : journal.update(...a) });
    const io = (text: string, run: Partial<GroupSendRun> = {}): GroupSendIO => ({ body: async () => text, command: "wx-send \"$1\"", now: () => "2026-12-22T02:00:00.000Z",
      run: async (_c, target, t) => { runs.push({ ...target, text: t }); ran = true; return { exitCode: 0, detail: "sent", ...run }; }, journal: full });
    // A coordinator that knows both groups: conversation by group; the record keeps its group, as group_outbound does.
    const records = new Map<string, { groupId: string; text: string; sendState: string }>();
    const calls: string[] = [];
    const fail: { judge?: Error; late?: (body: { groupId: string }) => Error | null } = {};
    const coordinator = { get: async () => ({}), post: async (path: string, body: unknown) => {
      const tail = path.split("/group-harness/")[1]!, id = tail.split("/")[1]!; calls.push(tail);
      const b = body as { outboundId: string; groupId: string; text: string; sent: boolean };
      if (tail === "outbound") {
        if (fail.judge) throw fail.judge;
        const existing = records.get(b.outboundId);
        if (existing && (existing.groupId !== b.groupId || existing.text !== b.text)) throw new CliApiError(409, "OUTBOUND_ID_CONFLICT", null, false);
        if (!existing) records.set(b.outboundId, { groupId: b.groupId, text: b.text, sendState: "pending" });
        return { outbound: { verdict: "pass", sendState: records.get(b.outboundId)!.sendState, findings: [] }, mode: "observe", repeated: !!existing, conversationId: `${b.groupId.slice(-1)}@chatroom` };
      }
      if (tail.endsWith("/result")) { records.get(id)!.sendState = b.sent ? "sent" : "failed"; return {}; }
      const refused = fail.late?.(b); if (refused) throw refused;
      records.set(id, { groupId: b.groupId, text: b.text, sendState: b.sent ? "sent" : "failed" }); return {};
    } };
    const send = (group: string, operation: string, text: string, run?: Partial<GroupSendRun>) => groupCommand(args(["send"], { group, operation }), coordinator, projectId, io(text, run)) as Promise<Record<string, unknown>>;

    // The same key in two groups: two operations, two sends, each to its own group.
    const a = await send(groupA, "todo-1222", "今天待办：A-1 等出卡");
    const b = await send(groupB, "todo-1222", "今天待办：A-1 等出卡");
    assert.notEqual(a.outboundId, b.outboundId);
    assert.deepEqual([a.sendState, b.sendState], ["sent", "sent"]);
    assert.deepEqual(runs.map(r => [r.groupId, r.conversationId]), [[groupA, "1@chatroom"], [groupB, "2@chatroom"]], "group B's message really went out, to group B");
    const c = await send(groupB, "todo-1222", "今天待办：A-1 等出卡");
    assert.deepEqual([c.outboundId, runs.length], [b.outboundId, 2], "a retry in group B is still group B's operation, settled without sending");
    // A UUID key names one operation in the whole project: used again for another group, it is refused rather than reported as sent.
    const uuidKey = "70000000-0000-4000-8000-000000000009";
    await send(groupA, uuidKey, "A-2 已退款");
    await assert.rejects(send(groupB, uuidKey, "A-2 已退款"), (e: GroupSendError) => e.code === "OPERATION_REUSE" && /别的群/.test(e.message));
    assert.equal(runs.length, 3);

    // Both groups send while the gate is away; group B's assistant then sends through the gate: it records its own late send, never group A's.
    fail.judge = new CliApiError(503, "HTTP_503", null, true);
    fail.late = () => new CliApiError(503, "HTTP_503", null, true);
    const lateA = await send(groupA, "late-a", "A-3 已出卡"), lateB = await send(groupB, "late-b", "A-4 已出卡");
    assert.deepEqual([lateA.gate, lateB.gate, runs.length], ["unavailable", "unavailable", 5]);
    delete fail.judge;
    fail.late = body => body.groupId === groupB ? null : new CliApiError(403, "FORBIDDEN", null, false);
    calls.length = 0;
    const next = await send(groupB, "b-next", "A-5 进度：等出卡");
    assert.equal(next.lateRecorded, 1);
    assert.deepEqual(calls.filter(c => c.endsWith("/late")), [`outbound/${lateB.outboundId}/late`], "only group B's own late send");
    assert.equal((await journal.get(lateA.outboundId as string))!.resultRecorded, false, "group A's entry is left for group A");
    // group late records a group's late sends without sending anything; a refusal for good is kept and not offered again.
    assert.deepEqual(await groupCommand(args(["late"], { group: groupA }), coordinator, projectId, io("")), { groupId: groupA, recorded: 0, gaveUp: 1, left: 0 });
    assert.equal((await journal.get(lateA.outboundId as string))!.gaveUp, "FORBIDDEN (HTTP 403)");
    calls.length = 0;
    assert.deepEqual(await groupCommand(args(["late"], { group: groupA }), coordinator, projectId, io("")), { groupId: groupA, recorded: 0, gaveUp: 0, left: 0 });
    assert.deepEqual(calls, []);
    fail.late = () => null;
    assert.equal(runs.length, 6);

    // The journal cannot be written: before the command, nothing is sent; after it, the send is reported as possibly sent, never as a plain error.
    ran = false; failJournal = "before";
    await assert.rejects(send(groupA, "disk-1", "A-6 已出卡"), (e: GroupSendError) => e.code === "JOURNAL_UNWRITABLE" && /没有发出/.test(e.message));
    assert.equal(runs.length, 6);
    ran = false; failJournal = "after";
    await assert.rejects(send(groupA, "disk-2", "A-7 已出卡"), (e: GroupSendError) => e.code === "SEND_UNCERTAIN" && /不要换新的 --operation/.test(e.message));
    assert.equal(runs.length, 7);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a send command that ended when it was told to is not killed afterwards: its number may be somebody else's by then", async t => {
  const sent: Array<[number, unknown]> = [], kill = process.kill.bind(process);
  t.mock.method(process, "kill", (pid: number, signal?: string | number) => { if (signal !== 0) sent.push([pid, signal]); return kill(pid, signal); });
  const since = Date.now(), run = await runGroupSendCommand("sleep 30 & wait", { conversationId: "c", groupId: "g" }, "x", 200, 3_000);
  assert.equal(run.timedOut, true); assert.ok(Date.now() - since < 2_000, "nobody is left to wait for"); await new Promise(done => setTimeout(done, 3_200));
  assert.deepEqual(sent.map(([, signal]) => signal), ["SIGTERM"]);
  // Everybody in it ended long before the deadline; one that went off on its own still holds the output, so the end is not told.
  sent.length = 0;
  const away = `require("node:child_process").spawn("sleep", ["2"], { detached: true, stdio: "inherit" }).unref()`;
  assert.equal((await runGroupSendCommand(`"${process.execPath}" -e '${away}'`, { conversationId: "c", groupId: "g" }, "x", 1_200, 200)).timedOut, true);
  assert.deepEqual(sent, []);
});

test("at the deadline the whole send command stops, not only /bin/sh: a program it started is stopped too, and one that ignores SIGTERM is killed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-send-"));
  try {
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const { readFile } = await import("node:fs/promises");
    const settled = (ms: number) => new Promise(r => setTimeout(r, ms));
    // The program sh starts (as wechat.py would be) writes its pid, then keeps running past the deadline.
    const run = await runGroupSendCommand(`sleep 30 & echo $! > "${directory}/child"; wait`, { conversationId: "c", groupId: "g" }, "x", 300, 200);
    assert.equal(run.timedOut, true);
    const child = Number(await readFile(join(directory, "child"), "utf8"));
    await settled(100);
    assert.equal(alive(child), false, "the started program is stopped with sh");
    // One that ignores SIGTERM and has sent its output elsewhere (so sh ends at once): the run ends only after it was killed, so a CLI that
    // exits right after can never leave it running.
    const stubborn = await runGroupSendCommand(`sh -c 'trap "" TERM; echo $$ > "$0"; sleep 30' "${directory}/stubborn" >/dev/null 2>&1 & wait`,
      { conversationId: "c", groupId: "g" }, "x", 300, 200);
    assert.equal(stubborn.timedOut, true);
    const pid = Number((await readFile(join(directory, "stubborn"), "utf8")).trim());
    assert.ok(pid > 0);
    await settled(50);
    assert.equal(alive(pid), false, "a program that ignores SIGTERM is killed before the run ends");
    // This CLI stopped (SIGHUP here; SIGTERM and SIGINT alike) while the command runs: the group is stopped with it, and the run is uncertain.
    const running = runGroupSendCommand(`sleep 30 & echo $! > "${directory}/hup"; wait`, { conversationId: "c", groupId: "g" }, "x", 60_000, 200);
    await settled(200);
    process.emit("SIGHUP", "SIGHUP");
    const hup = await running;
    assert.deepEqual([hup.timedOut, hup.interrupted], [true, "SIGHUP"]);
    assert.match(hup.detail!, /收到 SIGHUP/);
    await settled(50);
    assert.equal(alive(Number(await readFile(join(directory, "hup"), "utf8"))), false, "the send program is stopped with the CLI");
    assert.equal(process.listenerCount("SIGHUP"), 0, "its signal handlers are gone once the run ended");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("group plan sends what was filled in, owner labels only: the sender ids stay in the lines printed here; plan, plans and apply read and apply", async () => {
  const like = "20000000-0000-4000-8000-000000000001", plan = "50000000-0000-4000-8000-000000000001";
  const placeholder = { steps: [{ key: "harness", lines: [`groupHarness.groups 加一项：{"owners":[{"senderId":"<王经理的发言人标识>","label":"王经理"}]}`] }] };
  const calls: Array<[string, string, unknown?]> = [];
  const c = { calls, get: async (path: string) => { calls.push(["GET", path]); return {}; }, post: async (path: string, body: unknown) => { calls.push(["POST", path, body]); return placeholder; } };
  const options = { like, short: "b", conversation: "b@chatroom", label: "乙群", operation: "add-b", owners: "王经理=wxid_abc,李四", audience: "agency", "reply-minutes": "15", superior: "lead", private: true as const };
  const shown = await groupCommand(args(["plan"], options), c, projectId) as typeof placeholder;
  const [method, path, body] = calls[0]!;
  assert.deepEqual([method, path], ["POST", `/api/projects/${projectId}/group-plans`]);
  assert.deepEqual((body as { input: unknown }).input, { like, shortName: "b", conversationId: "b@chatroom", label: "乙群", conversationKind: "private", ownerLabels: ["王经理", "李四"],
    audience: "agency", superior: "lead", replyLimitMinutes: 15 });
  assert.ok(!JSON.stringify(body).includes("wxid_abc"), "a sender id never goes to evoLoop");
  assert.match(shown.steps[0]!.lines[0]!, /"senderId":"wxid_abc"/, "it is put into the printed line");
  await groupCommand(args(["plan"], options), c, projectId);
  assert.equal((calls[1]![2] as { operationId: string }).operationId, (body as { operationId: string }).operationId, "the same KEY is the same plan");
  const session = "30000000-0000-4000-8000-0000000000bb", existing = client();
  await groupCommand(args(["plan"], { session, conversation: "c@chatroom", label: "丙群", operation: "add-c", reporter: "doorbell-c", provider: "wechat", connection: "wx", wake: "doorbell" }), existing, projectId);
  assert.deepEqual((existing.calls[0]![2] as { input: unknown }).input, { session, conversationId: "c@chatroom", label: "丙群", conversationKind: "group", ownerLabels: [],
    reporter: "doorbell-c", provider: "wechat", connectionId: "wx", wake: "doorbell" });
  const { like: _like, ...noTemplate } = options;
  for (const bad of [{ ...options, like: "not-a-uuid" }, { ...options, owners: "王经理=has space" }, { ...options, audience: "vip" }, { like, short: "b", label: "乙群", operation: "k" },
    noTemplate, { ...options, wake: "bell" }, { ...options, "like-session": "nope" }])
    await assert.rejects(groupCommand(args(["plan"], bad), client(), projectId), GroupUsageError);
  const reads = client();
  await groupCommand(args(["plan", plan]), reads, projectId);
  await groupCommand(args(["plans"], { limit: "5" }), reads, projectId);
  await groupCommand(args(["apply", plan]), reads, projectId);
  assert.deepEqual(reads.calls, [["GET", `/api/projects/${projectId}/group-plans/${plan}`], ["GET", `/api/projects/${projectId}/group-plans?limit=5`],
    ["POST", `/api/projects/${projectId}/group-plans/${plan}/apply`, {}]]);
});

test("group notice writes one notice to several groups under a fixed operation; notices, notice NOTICE and notice-retry read and deliver again", async () => {
  const c = client();
  const groupA = "50000000-0000-4000-8000-00000000000a", groupB = "50000000-0000-4000-8000-00000000000b", notice = "60000000-0000-4000-8000-000000000001";
  const io = { body: async () => "  明天 10 点停机维护半小时  ", command: undefined, run: async () => ({ exitCode: 0, detail: null }), journal: undefined as never };
  await groupCommand(args(["notice"], { groups: `${groupA}, ${groupB}`, operation: "maintenance-1225" }), c, projectId, io);
  await groupCommand(args(["notice"], { groups: `${groupA},${groupB}`, operation: "maintenance-1225" }), c, projectId, io);
  const [first, second] = c.calls;
  assert.deepEqual([first![0], first![1]], ["POST", `/api/projects/${projectId}/group-notices`]);
  assert.deepEqual((first![2] as { groupIds: string[]; text: string }).groupIds, [groupA, groupB]);
  assert.equal((first![2] as { text: string }).text, "明天 10 点停机维护半小时");
  assert.equal((first![2] as { operationId: string }).operationId, (second![2] as { operationId: string }).operationId, "the same KEY is the same operation");
  for (const options of [{ operation: "k" }, { groups: groupA }, { groups: "not-a-group", operation: "k" }]) {
    const refused = client();
    await assert.rejects(groupCommand(args(["notice"], options), refused, projectId, io), GroupUsageError);
    assert.deepEqual(refused.calls, [], "refused before any request");
  }
  const reads = client();
  await groupCommand(args(["notices"], { limit: "5" }), reads, projectId, io);
  await groupCommand(args(["notice", notice]), reads, projectId, io);
  await groupCommand(args(["notice-retry", notice], { group: groupB }), reads, projectId, io);
  await groupCommand(args(["notice-retry", notice], { group: groupB, again: true }), reads, projectId, io);
  assert.deepEqual(reads.calls, [["GET", `/api/projects/${projectId}/group-notices?limit=5`], ["GET", `/api/projects/${projectId}/group-notices/${notice}`],
    ["POST", `/api/projects/${projectId}/group-notices/${notice}/retry`, { groupId: groupB, again: false }],
    ["POST", `/api/projects/${projectId}/group-notices/${notice}/retry`, { groupId: groupB, again: true }]]);
});

test("group send relaying a notice: a send whose end was never seen while the gate was away is recorded later as possibly sent; this machine never relays the same notice twice without --again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-relay-"));
  try {
    const group = "50000000-0000-4000-8000-000000000001", notice = "60000000-0000-4000-8000-0000000000a1";
    const op = (n: number) => `70000000-0000-4000-8000-0000000001a${n}`;
    const journal = new FileGroupSendJournal(directory);
    const clock = "2026-12-22T02:00:00.000Z";
    await journal.rememberTarget(group, { conversationId: "123@chatroom", mode: "observe", at: clock });
    const runs: string[] = [];
    const io = (run: Partial<GroupSendRun> = { exitCode: 0 }): GroupSendIO => ({ body: async () => "明天 10 点停机", command: "wx-send \"$1\"",
      run: async (_command, _target, text) => { runs.push(text); return { exitCode: null, detail: "x", ...run }; }, journal, now: () => clock });
    const away = coordinator();
    away.fail.judge = away.fail.late = new CliApiError(503, "HTTP_503", null, true);
    const relay = (c: ReturnType<typeof coordinator>, operation: string, more: Record<string, string | true> = {}, run?: Partial<GroupSendRun>) =>
      groupCommand(args(["send"], { group, operation, "for-notice": notice, ...more }), c, projectId, io(run));

    // The gate is away and the send's end is never seen: it may have reached the group.
    await assert.rejects(relay(away, op(1), {}, { exitCode: null, detail: "120 秒没有结束", timedOut: true }), (e: GroupSendError) => e.code === "SEND_UNCERTAIN");
    assert.equal(runs.length, 1);
    // Relaying the same notice again from this machine is stopped, before the gate is asked or anything is sent.
    away.calls.length = 0;
    await assert.rejects(relay(away, op(2)), (e: GroupSendError) => e.code === "NOTICE_ALREADY_RELAYED" && /可能已经发出，还没补记到协调者/.test(e.message) && /--again/.test(e.message));
    assert.deepEqual([away.calls.length, runs.length], [0, 1]);
    // --again: the group is to get it once more.
    assert.equal((await relay(away, op(2), { again: true }) as { sendState: string }).sendState, "sent");
    assert.equal(runs.length, 2);
    // The gate answers again: both are recorded late against the notice, the one never seen to end with no result (possibly in the group).
    delete away.fail.judge; delete away.fail.late;
    away.calls.length = 0;   // the tries made while it was away do not count
    await groupCommand(args(["send"], { group, operation: "after-relay" }), away, projectId, io());
    const late = away.calls.filter(([tail]) => tail.endsWith("/late")).map(([tail, body]) => [tail.split("/")[1], (body as { sent: boolean | null }).sent, (body as { noticeId?: string }).noticeId]);
    assert.deepEqual(late, [[op(1), null, notice], [op(2), true, notice]]);
    // Recorded now, and still remembered here: the same notice is still not relayed a third time without --again; split sends are told what to do.
    await assert.rejects(relay(away, op(3)), (e: GroupSendError) => e.code === "NOTICE_ALREADY_RELAYED" && /分几段发的，第二段起每段都要加 --again/.test(e.message));
    // An operation's own retry is never stopped by itself: the one sent with --again settles as sent.
    assert.equal((await relay(away, op(2)) as { sendState: string }).sendState, "sent");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("group send relaying a notice: an old operation only asked about (the gate stopped it) is checked too when it is tried again after another relayed the notice", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-relay-old-"));
  try {
    const group = "50000000-0000-4000-8000-000000000001", notice = "60000000-0000-4000-8000-0000000000b1";
    const journal = new FileGroupSendJournal(directory);
    const io = (): GroupSendIO => ({ body: async () => "周六停机", command: "wx-send \"$1\"", run: async () => ({ exitCode: 0, detail: "sent" }), journal, now: () => "2026-12-22T02:00:00.000Z" });
    const relay = (c: ReturnType<typeof coordinator>, operation: string) => groupCommand(args(["send"], { group, operation, "for-notice": notice }), c, projectId, io());
    const stopped = coordinator({ verdict: "blocked" });
    await assert.rejects(relay(stopped, "old-op"), (e: GroupSendError) => e.code === "SEND_BLOCKED");   // asked only, nothing sent
    assert.equal(((await relay(coordinator(), "new-op")) as { sendState: string }).sendState, "sent");
    await assert.rejects(relay(stopped, "old-op"), (e: GroupSendError) => e.code === "NOTICE_ALREADY_RELAYED", "the old operation, tried again, meets the relay made since");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("group answer points at one message; a 是指哪一条 question comes back and is sent once through the gate, with the submission as its operation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-answer-"));
  try {
    const group = "50000000-0000-4000-8000-000000000001", claimId = "80000000-0000-5000-8000-000000000001";
    const question = "是指哪一条？请回短号，可以连答案一起回：\ne5f60718 核定新的一版\na1b2c3d4 是否发布这一版";
    const gate = coordinator();
    const answered: Array<[string, unknown]> = [];
    const c = { get: async (path: string) => { answered.push(["GET", path]); return { items: [] }; }, post: async (path: string, body: unknown) => {
      if (!path.endsWith("/decision-answers")) return gate.post(path, body);
      answered.push([path, body]);
      return { claim: { claimId, state: "clarify", question }, created: true, send: { text: question, operation: claimId } };
    } };
    const runs: string[] = [];
    const io: GroupSendIO = { body: async () => { throw new Error("the question is not read from the command line"); }, command: "wx-send \"$1\"",
      run: async (_command, _target, text) => { runs.push(text); return { exitCode: 0, detail: "sent" }; }, journal: new FileGroupSendJournal(directory), now: () => "2026-12-22T02:00:00.000Z" };
    const out = await groupCommand(args(["answer"], { group, cursor: "7001", request: "a1b2c3d4" }), c, projectId, io) as Record<string, any>;
    assert.deepEqual(answered, [[`/api/projects/${projectId}/group-harness/decision-answers`, { groupId: group, cursor: "7001", requestRef: "a1b2c3d4" }]]);
    assert.deepEqual(runs, [question]);
    assert.equal(gate.calls[0]![0], "outbound");
    assert.equal((gate.calls[0]![1] as { outboundId: string }).outboundId, claimId);
    assert.equal(out.sent.sendState, "sent");
    // Pointed at again (or run again): the journal has the operation, nothing is sent twice.
    await groupCommand(args(["answer"], { group, cursor: "7001" }), c, projectId, io);
    assert.deepEqual(runs, [question]);
    // --no-send leaves the sending to the caller.
    const quiet = await groupCommand(args(["answer"], { group, cursor: "7002", "no-send": true }), c, projectId, io) as Record<string, any>;
    assert.equal(quiet.sent, undefined);
    await assert.rejects(groupCommand(args(["answer"], { group }), c, projectId, io), GroupUsageError);
    await assert.rejects(groupCommand(args(["answer"], { group, cursor: "1", outbound: claimId }), c, projectId, io), GroupUsageError);
    await assert.rejects(groupCommand(args(["answer"], { group, cursor: "1", request: "A" }), c, projectId, io), GroupUsageError);
    await assert.rejects(groupCommand(args(["answer"], { group, cursor: "1", request: "--------" }), c, projectId, io), GroupUsageError, "an id of dashes only");
    await groupCommand(args(["answers"], { group, state: "clarify" }), c, projectId, io);
    assert.deepEqual(answered.at(-1), ["GET", `/api/projects/${projectId}/group-harness/decision-answers?groupId=${group}&state=clarify`]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("group answer sends the hint for an unclear reply once through the gate; a blocked hint is reported as such, nothing sent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-hint-"));
  try {
    const group = "50000000-0000-4000-8000-000000000001", claimId = "80000000-0000-5000-8000-000000000002";
    const hint = "这条没法记成答复：请直接回“可以”或“不行”，有几条待答时带上短号；也可以在 evoLoop 里答。";
    const runs: string[] = [];
    const io = (gate: ReturnType<typeof coordinator>) => ({
      client: { get: async () => ({}), post: async (path: string, body: unknown) => path.endsWith("/decision-answers")
        ? { claim: { claimId, state: "refused", question: hint, refusal: { code: "NOT_AN_ANSWER" } }, created: true, send: { text: hint, operation: claimId } }
        : gate.post(path, body) },
      send: { body: async () => { throw new Error("the hint is not read from the command line"); }, command: "wx-send \"$1\"",
        run: async (_command: string, _target: unknown, text: string) => { runs.push(text); return { exitCode: 0, detail: "sent" }; },
        journal: new FileGroupSendJournal(directory), now: () => "2026-12-22T02:00:00.000Z" } as GroupSendIO });
    const passing = io(coordinator());
    const out = await groupCommand(args(["answer"], { group, cursor: "7101" }), passing.client, projectId, passing.send) as Record<string, any>;
    assert.equal(out.sent.sendState, "sent");
    await groupCommand(args(["answer"], { group, cursor: "7101" }), passing.client, projectId, passing.send);
    assert.deepEqual(runs, [hint], "once per message");
    const blockedDirectory = await mkdtemp(join(tmpdir(), "evoloop-group-hint-blocked-"));
    try {
      const blocked = io(coordinator({ verdict: "blocked" }));
      blocked.send.journal = new FileGroupSendJournal(blockedDirectory);
      await assert.rejects(groupCommand(args(["answer"], { group, cursor: "7102" }), blocked.client, projectId, blocked.send),
        (error: unknown) => error instanceof GroupSendError && error.code === "SEND_BLOCKED" && /答复提示/.test(error.message));
      assert.deepEqual(runs, [hint], "the gate stopped it: the send command never ran");
    } finally { await rm(blockedDirectory, { recursive: true, force: true }); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
