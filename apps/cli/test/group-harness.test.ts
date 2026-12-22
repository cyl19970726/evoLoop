import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliApiError } from "../src/client.ts";
import { groupCommand, GroupSendError, GroupUsageError, type GroupArgs, type GroupSendIO } from "../src/group-harness.ts";
import { FileGroupSendJournal, groupSendTextHash, runGroupSendCommand, type GroupSendJournal, type GroupSendRecord, type GroupSendRun } from "../src/group-send.ts";
import { runCli } from "../src/application.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const takeover = "60000000-0000-4000-8000-000000000001";
const args = (words: string[], options: Record<string, string | true> = {}): GroupArgs =>
  ({ words: ["group", ...words], option: key => typeof options[key] === "string" ? options[key] as string : undefined, has: key => key in options });
function client() {
  const calls: Array<[string, string, unknown?]> = [];
  return { calls, get: async (path: string) => { calls.push(["GET", path]); return {}; }, post: async (path: string, body: unknown) => { calls.push(["POST", path, body]); return {}; } };
}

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

/** The send journal in memory, as the file journal behaves: begin is exclusive, update replaces. */
function memoryJournal(): GroupSendJournal & { entries: Map<string, GroupSendRecord>; targets: Map<string, string> } {
  const entries = new Map<string, GroupSendRecord>(), targets = new Map<string, string>();
  return { entries, targets,
    get: async id => entries.get(id) ?? null,
    begin: async record => { if (entries.has(record.outboundId)) return false; entries.set(record.outboundId, { ...record }); return true; },
    update: async (id, change) => { const next = { ...entries.get(id)!, ...change }; entries.set(id, next); return next; },
    target: async group => targets.get(group) ?? null,
    rememberTarget: async (group, conversation) => { targets.set(group, conversation); } };
}

test("group send: the gate judges first; a message it lets through runs the send command once, and its result is recorded", async () => {
  const group = "50000000-0000-4000-8000-000000000001";
  const op = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;
  const base = `/api/projects/${projectId}/group-harness`;
  const runs: Array<{ conversationId: string; text: string }> = [];
  const journal = memoryJournal();
  const io = (run: Partial<GroupSendRun> = { exitCode: 0 }, more: Partial<GroupSendIO> = {}): GroupSendIO => ({ body: async () => "  A-1 已出卡，尾号 4421\n", command: "wx-send \"$1\"",
    run: async (_command, target, text) => { runs.push({ conversationId: target.conversationId, text }); return { exitCode: null, detail: run.exitCode === 0 ? "sent" : "wx-cli: not logged in", ...run }; },
    journal, now: () => "2026-12-22T02:00:00.000Z", ...more });
  /** A coordinator: `judge` answers the gate, `result` answers the write-back (an Error thrown as is). */
  const gate = (verdict: string, sendState: string | null = "pending", fail: { judge?: Error; result?: Error } = {}) => {
    const calls: Array<[string, string, unknown?]> = [];
    return { calls, get: async () => ({}), post: async (path: string, body: unknown) => { calls.push(["POST", path, body]);
      if (path.endsWith("/result")) { if (fail.result) throw fail.result; return { sendState: (body as { sent: boolean }).sent ? "sent" : "failed" }; }
      if (fail.judge) throw fail.judge;
      return { outbound: { verdict, sendState: verdict === "blocked" ? null : sendState, sendDetail: sendState === "failed" ? "wx-cli: timeout" : null,
        findings: verdict === "pass" ? [] : [{ rule: "hollow", message: "只有在查" }] }, ...(verdict === "blocked" ? {} : { conversationId: "123@chatroom" }) }; } };
  };

  const passed = gate("pass");
  const sent = await groupCommand(args(["send"], { group, operation: op(1) }), passed, projectId, io()) as Record<string, unknown>;
  assert.deepEqual([sent.sendState, sent.gate, sent.resultRecorded], ["sent", "judged", true]);
  assert.deepEqual(passed.calls, [["POST", `${base}/outbound`, { outboundId: op(1), groupId: group, text: "A-1 已出卡，尾号 4421", kind: "message" }],
    ["POST", `${base}/outbound/${op(1)}/result`, { sent: true, detail: "sent" }]]);
  assert.deepEqual(runs, [{ conversationId: "123@chatroom", text: "A-1 已出卡，尾号 4421" }]);
  assert.equal(journal.targets.get(group), "123@chatroom", "the conversation is kept for a send while the gate is away");
  const again = gate("pass");
  assert.equal((await groupCommand(args(["send"], { group, operation: op(1) }), again, projectId, io()) as { sendState: string }).sendState, "sent");
  assert.deepEqual([runs.length, again.calls.length], [1, 0], "the same operation after a recorded send: nothing is sent or asked again");

  // Sent, but the result did not reach the coordinator: a success, and the same operation again writes the result without sending (L1).
  const lost = gate("pass", "pending", { result: new CliApiError(0, "TRANSPORT_UNKNOWN", null, true) });
  const unrecorded = await groupCommand(args(["send"], { group, operation: op(2) }), lost, projectId, io()) as Record<string, unknown>;
  assert.deepEqual([unrecorded.sendState, unrecorded.resultRecorded, runs.length], ["sent", false, 2]);
  const back = gate("pass");
  const retried = await groupCommand(args(["send"], { group, operation: op(2) }), back, projectId, io()) as Record<string, unknown>;
  assert.deepEqual([retried.sendState, retried.resultRecorded, runs.length], ["sent", true, 2], "not sent a second time");
  assert.deepEqual(back.calls, [["POST", `${base}/outbound/${op(2)}/result`, { sent: true, detail: "sent" }]]);

  // A run stopped half-way, and a send stopped at its deadline: either may have sent, so the same operation never runs the command again.
  journal.entries.set(op(3), { outboundId: op(3), groupId: group, conversationId: "123@chatroom", textHash: groupSendTextHash("A-1 已出卡，尾号 4421"), state: "sending", detail: null,
    gate: "judged", resultRecorded: false, startedAt: "2026-12-22T01:00:00.000Z", endedAt: null });
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(3) }), gate("pass"), projectId, io()), (e: GroupSendError) => e.code === "SEND_UNCERTAIN" && /可能已经发出/.test(e.message));
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(4) }), gate("pass"), projectId, io({ exitCode: null, detail: "120 秒没有结束", timedOut: true })),
    (e: GroupSendError) => e.code === "SEND_UNCERTAIN");
  const late = gate("pass");
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(4) }), late, projectId, io()), (e: GroupSendError) => e.code === "SEND_UNCERTAIN");
  assert.equal(runs.length, 3, "only the first run of the timed-out operation ran the command");
  assert.deepEqual(late.calls, [], "its result was already recorded as not sent");
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(2), text: "别的话" }), gate("pass"), projectId, { ...io(), body: async () => "别的话" }),
    (e: GroupSendError) => e.code === "OPERATION_REUSE");

  const failed = gate("pass");
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(5) }), failed, projectId, io({ exitCode: 1 })), (e: GroupSendError) => e.code === "SEND_FAILED" && /not logged in/.test(e.message));
  assert.deepEqual(failed.calls[1]![2], { sent: false, detail: "wx-cli: not logged in" });
  await assert.rejects(groupCommand(args(["send"], { group, operation: op(5) }), gate("pass"), projectId, io()), (e: GroupSendError) => e.code === "SEND_FAILED" && /换一个新的 --operation/.test(e.message));
  assert.equal(runs.length, 4);

  const blocked = gate("blocked");
  await assert.rejects(groupCommand(args(["send"], { group, "daily-todo": true }), blocked, projectId, io()), (e: GroupSendError) => e.code === "SEND_BLOCKED" && /\[hollow\] 只有在查/.test(e.message));
  assert.equal((blocked.calls[0]![2] as { kind: string }).kind, "daily_todo");
  // While the gate only observes, a would_block message is sent, its findings in the result (review G2).
  const watched = await groupCommand(args(["send"], { group }), gate("would_block"), projectId, io()) as Record<string, unknown>;
  assert.deepEqual([watched.sendState, watched.verdict, (watched.findings as unknown[]).length, runs.length], ["sent", "would_block", 1, 5]);
  // The coordinator already has a result from elsewhere: followed, never sent here.
  await groupCommand(args(["send"], { group }), gate("pass", "sent"), projectId, io());
  await assert.rejects(groupCommand(args(["send"], { group }), gate("pass", "failed"), projectId, io()), (e: GroupSendError) => e.code === "SEND_FAILED");
  assert.equal(runs.length, 5);

  // The gate cannot be reached (L1 fail-open): by default the message goes to the conversation last used for the group, and the journal keeps it.
  const away = gate("pass", "pending", { judge: new CliApiError(503, "HTTP_503", null, true), result: new CliApiError(503, "HTTP_503", null, true) });
  const open = await groupCommand(args(["send"], { group, operation: op(6) }), away, projectId, io()) as Record<string, unknown>;
  assert.deepEqual([open.sendState, open.gate, open.resultRecorded, runs.at(-1)!.conversationId], ["sent", "unavailable", false, "123@chatroom"]);
  assert.equal(journal.entries.get(op(6))!.gate, "unavailable");
  const other = "50000000-0000-4000-8000-000000000002";
  const timeout = () => gate("pass", "pending", { judge: new CliApiError(0, "TIMEOUT", null, true) });
  await assert.rejects(groupCommand(args(["send"], { group: other }), timeout(), projectId, io()), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /--conversation/.test(e.message));
  await groupCommand(args(["send"], { group: other, conversation: "456@chatroom" }), timeout(), projectId, io());
  assert.equal(runs.at(-1)!.conversationId, "456@chatroom");
  await assert.rejects(groupCommand(args(["send"], { group }), timeout(), projectId, io({ exitCode: 0 }, { onGateError: "closed" })), (e: GroupSendError) => e.code === "GATE_UNAVAILABLE" && /closed/.test(e.message));
  // A refusal is an answer, not an outage: never sent around it.
  await assert.rejects(groupCommand(args(["send"], { group }), gate("pass", "pending", { judge: new CliApiError(403, "FORBIDDEN", null, false) }), projectId, io()), CliApiError);
  assert.equal(runs.length, 7);
  await assert.rejects(groupCommand(args(["send"], { group }), gate("pass"), projectId, io({ exitCode: 0 }, { onGateError: "maybe" })), GroupUsageError);

  const none = gate("pass");
  await assert.rejects(groupCommand(args(["send"], { group }), none, projectId, io({ exitCode: 0 }, { command: "" })), GroupUsageError);
  assert.equal(none.calls.length, 0, "no send command: not even judged, so nothing waits for a send that cannot happen");
});

test("the file send journal starts each operation once, keeps its end, and remembers a group's conversation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-group-send-"));
  try {
    const journal = new FileGroupSendJournal(directory);
    const id = "70000000-0000-4000-8000-000000000001", group = "50000000-0000-4000-8000-000000000001";
    const entry: GroupSendRecord = { outboundId: id, groupId: group, conversationId: "c", textHash: "h", state: "sending", detail: null, gate: "judged", resultRecorded: false,
      startedAt: "2026-12-22T02:00:00.000Z", endedAt: null };
    assert.equal(await journal.get(id), null);
    assert.equal(await journal.begin(entry), true);
    assert.equal(await journal.begin({ ...entry, textHash: "other" }), false, "the second start of an operation is refused");
    await journal.update(id, { state: "sent", detail: "ok", endedAt: "2026-12-22T02:00:01.000Z" });
    assert.deepEqual([(await journal.get(id))!.state, (await journal.get(id))!.textHash], ["sent", "h"]);
    assert.equal(await journal.target(group), null);
    await journal.rememberTarget(group, "123@chatroom");
    assert.equal(await journal.target(group), "123@chatroom");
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
