import assert from "node:assert/strict";
import { test } from "node:test";
import { messageFailureNotice, nativeFailureLine, nativeFailureWording } from "../src/features/sessions/nativeFailurePresentation.ts";
import { recoveryReasonSummary } from "../src/features/sessions/recoveryPresentation.ts";
import { nativeFailureClass } from "@evoloop/contracts/runtime";

test("a quota or authentication failure says work is blocked and who must act", () => {
  for (const category of ["quota_exhausted", "authentication_failed"]) {
    const line = nativeFailureLine(category)!;
    assert.match(line, /运行受阻/);
    assert.match(line, /账户使用者/);
    assert.match(line, /充值或重新授权/);
  }
});

test("the other classes say what happened without calling the work blocked on the account", () => {
  assert.match(nativeFailureLine("context_window_exceeded")!, /上下文超长.*压缩/);
  assert.match(nativeFailureLine("connection_lost")!, /连接中断/);
  assert.match(nativeFailureLine("provider_unavailable")!, /连接中断/);
  assert.match(nativeFailureLine("native_failure")!, /原生运行失败/);
  assert.doesNotMatch(nativeFailureLine("native_failure")!, /运行受阻/);
});

test("an unclassified failure adds nothing", () => {
  assert.equal(nativeFailureLine(null), null);
  assert.equal(nativeFailureLine(undefined), null);
  assert.equal(nativeFailureWording(""), null);
});

test("the recovery gate summary names the class of the failed message, and stays plain without one", () => {
  const gate = (failureCategory: string | null) => ({ projectId: "p", sessionId: "s", version: 1, phase: "blocked" as const, causeKind: "message" as const,
    causeId: "m", causeState: "failed", reason: "x", queueId: null, claimId: null, retryRunId: null, resumeMessageId: null,
    decisionOperationId: null, updatedAt: "2026-11-11T00:00:00.000Z", failureCategory });
  assert.match(recoveryReasonSummary(gate("quota_exhausted")), /运行受阻.*账户使用者.*原消息处理已记录为失败/);
  assert.equal(recoveryReasonSummary(gate(null)), "原消息处理已记录为失败");
});

test("a message native history proved never started reads as such, never as a native error, in message detail and recovery", () => {
  const line = nativeFailureLine("never_started")!;
  assert.match(line, /^历史已证实未启动。/);
  assert.match(line, /没有做任何工作/);
  assert.doesNotMatch(line, /原生运行失败|原因未归入已知类别|运行受阻/);
  assert.equal(nativeFailureClass("never_started"), null, "not one of the native failure classes");
  const failure = "Bound native Turn t never appeared in native history: the newest native Turn n ended at x, before this dispatch began at y. Treated as never started; not resent.";
  assert.deepEqual(messageFailureNotice("failed", "never_started", failure), { tone: "error", text: `${line}处理失败：${failure}` });
  assert.deepEqual(messageFailureNotice("failed", "native_failure", "boom"),
    { tone: "error", text: "原生运行失败。原因未归入已知类别，请核对原始记录。处理失败：boom" });
  // Turned away before it began: not a native error either, and its code is not shown; the saved words say what happened.
  assert.equal(nativeFailureClass("refused_at_start"), null); assert.equal(nativeFailureLine("refused_at_start"), null);
  assert.deepEqual(messageFailureNotice("failed", "refused_at_start", "no such model"), { tone: "error", text: "处理失败：no such model" });
  assert.deepEqual(messageFailureNotice("failed", null, "Native Turn failed"), { tone: "error", text: "处理失败：Native Turn failed" });
  const gate = (causeState: string, failureCategory: string | null) => ({ projectId: "p", sessionId: "s", version: 1, phase: "blocked" as const,
    causeKind: "message" as const, causeId: "m", causeState, reason: "x", queueId: null, claimId: null, retryRunId: null, resumeMessageId: null,
    decisionOperationId: null, updatedAt: "2026-12-14T00:00:00.000Z", failureCategory });
  // Proved never started, a real native failure, and a result still unconfirmed each read differently.
  assert.equal(recoveryReasonSummary(gate("failed", "never_started")), `${line}原消息处理已记录为失败`);
  assert.equal(recoveryReasonSummary(gate("failed", "native_failure")), "原生运行失败。原因未归入已知类别，请核对原始记录。原消息处理已记录为失败");
  assert.equal(recoveryReasonSummary(gate("unknown", null)), "原消息处理结果尚未确认");
});

test("message detail shows a result still being checked as pending, never as a failure", () => {
  // The two reasons markUnknown saves: the start acknowledgement was lost, or the bound Turn is not readable yet.
  for (const reason of ["Native start acknowledgement unavailable; reconcile original marker before any resend", "Bound native Turn is not currently readable"]) {
    const notice = messageFailureNotice("unknown", null, reason);
    assert.deepEqual(notice, { tone: "waiting", text: `处理结果尚未确认，待核原因：${reason}` });
    assert.doesNotMatch(notice.text, /处理失败|原生运行失败/);
  }
  assert.deepEqual(messageFailureNotice("running", null, "Bound native Turn is not currently readable"),
    { tone: "waiting", text: "此前记录的待核原因：Bound native Turn is not currently readable" });
});
