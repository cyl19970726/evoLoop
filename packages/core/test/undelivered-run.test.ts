import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuntimeRunRecord, Task } from "@evoloop/contracts";
import type { RunDeliveryFacts, Transaction } from "@evoloop/contracts/ports";
import { assertTaskDispatchAvailable } from "../src/task-dispatch-guard.ts";

const task = { projectId: "p", id: "t", version: 4, currentRevisionId: "rev-4", state: "in_progress" } as Task;
const baseRun = { projectId: "p", id: "run-1", taskId: "t", taskRevisionId: "rev-4", sessionId: "s-1", state: "completed", version: 3 } as RuntimeRunRecord;
const facts: RunDeliveryFacts = { fixedRecipient: "worker", submissionState: null, managed: false, deliveryId: null, endedAt: null };
// The dispatch guard as line.append, task.assignment.set and runtime.run.reserve call it, over one completed Run and no Delivery.
const refusal = async (run: RuntimeRunRecord) => {
  const tx = { getTaskProposal: async () => null, listDeliveries: async () => [], listRuntimeRuns: async () => [run],
    getRunDeliveryFacts: async () => facts } as unknown as Transaction;
  return assertTaskDispatchAvailable(tx, task, "op").then(() => assert.fail("refused"), (error: Error & { code?: string }) => {
    assert.equal(error.code, "RUN_COMPLETED_UNDELIVERED");
    assert.match(error.message, /Run run-1 已完成、还没有交付记录/);
    return error.message;
  });
};

test("an ordinary completed Run without a Delivery points to its recipient's delivery.record", async () => {
  assert.match(await refusal(baseRun), /由原承担者 worker 用 delivery\.record 补记：带 runId run-1/);
});

test("a stopped Run that still completed is not pointed to delivery.record, which would be refused: it says how to redo", async () => {
  const message = await refusal({ ...baseRun, stopRequestedAt: "2030-01-01T00:00:00.000Z", stopReason: "stop", stopRequestedBy: "lead" });
  assert.match(message, /按请求停下的.*RUN_STOPPED.*不能补记/);
  assert.match(message, /task\.reopen 再 task\.start.*ordinary\.submit/);
  assert.doesNotMatch(message, /由原承担者/);
});

test("an evaluation attempt's Run is not pointed to delivery.record either: it names the next attempt or a redo", async () => {
  const message = await refusal({ ...baseRun, evaluationBinding: { evaluationId: "e", revisionId: "r", caseId: "c", conditionId: "k",
    sourceTaskRevisionId: "rev-1", actualTaskRevisionId: "rev-4", attemptId: "a" } });
  assert.match(message, /评价尝试的 Run.*不能补记/);
  assert.match(message, /下一次评价尝试/);
  assert.doesNotMatch(message, /由原承担者/);
});
