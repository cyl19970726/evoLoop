import assert from "node:assert/strict";
import { test } from "node:test";
import { groupCommand, GroupSendError, GroupUsageError, type GroupArgs, type GroupSendIO } from "../src/group-harness.ts";
import { runGroupSendCommand } from "../src/group-send.ts";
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

test("group send: the gate judges first; only a passed message runs the send command, and its result is recorded", async () => {
  const group = "50000000-0000-4000-8000-000000000001", outboundId = "70000000-0000-4000-8000-000000000001";
  const base = `/api/projects/${projectId}/group-harness`;
  const runs: Array<{ conversationId: string; text: string }> = [];
  const io = (exitCode: number | null, command: string | undefined = "wx-send \"$1\""): GroupSendIO => ({ body: async () => "  A-1 已出卡，尾号 4421\n", command,
    run: async (_command, target, text) => { runs.push({ conversationId: target.conversationId, text }); return { exitCode, detail: exitCode === 0 ? "sent" : "wx-cli: not logged in" }; } });
  const gate = (verdict: string, sendState: string | null = "pending") => {
    const calls: Array<[string, string, unknown?]> = [];
    return { calls, get: async () => ({}), post: async (path: string, body: unknown) => { calls.push(["POST", path, body]);
      return path.endsWith("/result") ? { sendState: (body as { sent: boolean }).sent ? "sent" : "failed" }
        : { outbound: { verdict, sendState: verdict === "blocked" ? null : sendState, sendDetail: sendState === "failed" ? "wx-cli: timeout" : null,
          findings: verdict === "pass" ? [] : [{ rule: "hollow", message: "只有在查" }] }, ...(verdict === "blocked" ? {} : { conversationId: "123@chatroom" }) }; } };
  };
  const passed = gate("pass");
  assert.deepEqual(await groupCommand(args(["send"], { group, operation: outboundId }), passed, projectId, io(0)), { sendState: "sent" });
  assert.deepEqual(passed.calls, [["POST", `${base}/outbound`, { outboundId, groupId: group, text: "A-1 已出卡，尾号 4421", kind: "message" }],
    ["POST", `${base}/outbound/${outboundId}/result`, { sent: true, detail: "sent" }]]);
  assert.deepEqual(runs, [{ conversationId: "123@chatroom", text: "A-1 已出卡，尾号 4421" }]);

  const blocked = gate("blocked");
  await assert.rejects(groupCommand(args(["send"], { group, "daily-todo": true }), blocked, projectId, io(0)), (e: GroupSendError) => e.code === "SEND_BLOCKED" && /\[hollow\] 只有在查/.test(e.message));
  assert.equal((blocked.calls[0]![2] as { kind: string }).kind, "daily_todo");
  assert.equal(runs.length, 1, "a blocked message is not sent");

  const failed = gate("pass");
  await assert.rejects(groupCommand(args(["send"], { group }), failed, projectId, io(1)), (e: GroupSendError) => e.code === "SEND_FAILED" && /not logged in/.test(e.message));
  assert.deepEqual(failed.calls[1]![2], { sent: false, detail: "wx-cli: not logged in" });

  const done = gate("pass", "sent");
  await groupCommand(args(["send"], { group, operation: outboundId }), done, projectId, io(0));
  assert.equal(runs.length, 2, "a send already recorded is not run again");
  assert.equal(done.calls.length, 1);

  // A failed send retried with the same operation is still a failure, not a quiet success (review G1).
  const retried = gate("pass", "failed");
  await assert.rejects(groupCommand(args(["send"], { group, operation: outboundId }), retried, projectId, io(0)), (e: GroupSendError) => e.code === "SEND_FAILED" && /换一个新的 --operation/.test(e.message));
  assert.equal(runs.length, 2);
  // While the gate only observes, a would_block message is sent and its result recorded (review G2).
  const watched = gate("would_block");
  assert.deepEqual(await groupCommand(args(["send"], { group }), watched, projectId, io(0)), { sendState: "sent" });
  assert.equal(runs.length, 3);

  const none = gate("pass");
  await assert.rejects(groupCommand(args(["send"], { group }), none, projectId, io(0, "")), GroupUsageError);
  assert.equal(none.calls.length, 0, "no send command: not even judged, so nothing waits for a send that cannot happen");
});

test("the send command gets the conversation as $1 and the text on standard input, never in its command text", async () => {
  const ok = await runGroupSendCommand(`printf '%s|' "$1" "$EVOLOOP_GROUP_CONVERSATION_ID"; cat`, { conversationId: "123@chatroom; rm -rf /", groupId: "g" }, "第一行\n第二行");
  assert.deepEqual(ok, { exitCode: 0, detail: "第二行" });
  assert.deepEqual(await runGroupSendCommand("echo nope >&2; exit 3", { conversationId: "c", groupId: "g" }, "x"), { exitCode: 3, detail: "nope" });
  const slow = await runGroupSendCommand("sleep 5", { conversationId: "c", groupId: "g" }, "x", 100);
  assert.equal(slow.exitCode, null);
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
