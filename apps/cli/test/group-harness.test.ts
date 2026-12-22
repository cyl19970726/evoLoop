import assert from "node:assert/strict";
import { test } from "node:test";
import { groupCommand, GroupUsageError, type GroupArgs } from "../src/group-harness.ts";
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
