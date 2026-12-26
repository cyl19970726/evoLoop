// A check that read the service and found no record of an operation says one sentence, the same wherever it is checked, and only there: where the
// page can send the very command again it offers that, where the read itself failed nothing was found out, and in no case is a write released.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import type { MutationContext } from "../src/shared/command/index.ts";
import { operationNotFoundText } from "../src/shared/submissionOutcome.ts";
import { OperationCheck } from "../src/app/entry/OperationCheck.tsx";
import { rememberRecoveryIntent } from "../src/app/recoveryIntent.ts";
import { ConnectorPage } from "../src/features/connectors/ConnectorPage.tsx";
import { checkReceipt, offersSettle, type Receipt } from "../src/features/collaboration/collaborationPresentation.ts";
import { reconcileOutcome } from "../src/features/knowledge/knowledgePresentation.ts";
import { ApiError } from "../src/shared/api.ts";
import { elements, hookRunner, until, words } from "./hook-runner.ts";

// The suite runs from the repository root, where JSX compiles to React.createElement; some of the pages drawn here do not import React.
(globalThis as { React?: unknown }).React = React;

const projectId = "10000001-0000-4000-8000-000000000001";
const taskId = "10000002-0000-4000-8000-000000000002";
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const button = (tree: unknown, label: string) => [...elements(tree)].find(element => element.props.children === label);

test("the sentence is the one that was agreed", () => {
  assert.equal(operationNotFoundText, "没查到这次操作的记录。可能没送到，也可能还在路上。先看那件事做成没有；没做成，关掉这个标签页再做一次。");
});

test("a saved receipt: said only when nothing was found and the page cannot send the command again", async t => {
  let answer = { status: 404, body: { code: "OPERATION_NOT_FOUND", message: "尚无已确认记录" } as object };
  t.mock.method(globalThis, "fetch", async () => reply(answer.body, answer.status));
  let released = 0;
  const check = async (operationId: string) => {
    const receipt = { actorId: "reader", projectId, taskId, operationId, commandType: "task.cancel" as const, createdAt: "2026-11-10T00:00:00.000Z" };
    const render = hookRunner(() => OperationCheck({ receipt, token: "t", onConfirmed: () => { released += 1; } }));
    (button(render(undefined), "按操作 ID 核对")!.props.onClick as () => void)();
    // The button reads 处理中… until the check is over.
    return until(() => { const tree = render(undefined); return button(tree, "按操作 ID 核对") && tree; });
  };
  const gone = await check("10000011-0000-4000-8000-000000000011");
  assert.ok(words(gone).includes(operationNotFoundText));
  assert.equal(button(gone, "按原 ID 和原内容重试"), undefined);

  const kept = "10000012-0000-4000-8000-000000000012";
  assert.ok(await rememberRecoveryIntent("reader", { type: "task.cancel", projectId, operationId: kept, taskId, expectedVersion: 1, reason: "r" }));
  const resendable = await check(kept);
  assert.ok(!words(resendable).includes(operationNotFoundText));
  assert.ok(button(resendable, "按原 ID 和原内容重试"));

  answer = { status: 500, body: { message: "读不出来" } };
  const unread = await check("10000011-0000-4000-8000-000000000011");
  assert.ok(!words(unread).includes(operationNotFoundText));
  assert.match(words(unread), /暂未核清/);
  assert.equal(released, 0, "nothing releases the receipt, so writes stay held");
});

test("a message route: said when the service has no record, and the route buttons stay grey", async t => {
  const stored = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "sessionStorage", before); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage; });
  const route = { projectId, bindingId: "10000005-0000-4000-8000-000000000005", source: { provider: "wechat", connectionId: "c", conversationId: "v" }, conversationLabel: "示例群",
    conversationKind: "group", targetSessionId: taskId, targetThreadId: "t", targetActorId: "a", senderActorId: "s", owner: "o", epoch: 1, sessionRef: "r", mode: "standard",
    readScope: "project", sendTargets: ["v"], senderIds: ["u"], internalTargets: [], state: "disabled", capabilities: {}, policyHash: "a".repeat(64), version: 1,
    createdAt: "2026-11-10T00:00:00.000Z", updatedAt: "2026-11-10T00:00:00.000Z" };
  let answer = { status: 409, body: { code: "CONNECTOR_OPERATION_UNCONFIRMED", message: "No committed connector operation is visible yet." } as object };
  t.mock.method(globalThis, "fetch", async (url: string) => url.includes("/operations/") ? reply(answer.body, answer.status) : reply({ items: [route], nextCursor: null }));
  const context: MutationContext = { token: "", projectId, principal: { actorId: "reader", projectIds: [projectId], permissions: ["management"], decisions: true }, blocked: false,
    onAttempt: () => true, onKnown: () => {}, onChanged: () => {} };
  const check = async () => {
    stored.clear(); stored.set(`connector-operation:${projectId}:reader`, "10000013-0000-4000-8000-000000000013");
    const render = hookRunner(() => ConnectorPage({ context }));
    await until(() => button(render(undefined), "启用路由"));
    (button(render(undefined), "按原 ID 查回")!.props.onClick as () => void)();
    return until(() => { const tree = render(undefined); return /原操作仍未确认|没查到这次操作的记录/.test(words(tree)) && tree; });
  };
  const gone = await check();
  assert.ok(words(gone).includes(operationNotFoundText));
  assert.equal(button(gone, "启用路由")!.props.disabled, true);
  assert.equal(stored.size, 1);
  answer = { status: 500, body: { message: "读不出来" } };
  const unread = await check();
  assert.ok(!words(unread).includes(operationNotFoundText));
  assert.match(words(unread), /原操作仍未确认/);
});

test("a knowledge write: said when the outside record does not list it", () => {
  assert.equal(reconcileOutcome(null).detail, operationNotFoundText);
  assert.equal(reconcileOutcome(null, "retract").detail, operationNotFoundText);
  assert.notEqual(reconcileOutcome({ status: "unknown", operationId: "op", reason: "x" }).detail, operationNotFoundText);
});

test("a collaboration write: said when the object shows nothing of it and it cannot be sent again", async () => {
  const receipt = (kind: Receipt["kind"], operationId?: string): Receipt => ({ projectId, actorId: "reader", kind, id: "e1", ...(operationId ? { operationId } : {}), createdAt: "2026-11-10T00:00:00.000Z" });
  const gone = new ApiError(404, "尚无已确认记录", { code: "OPERATION_NOT_FOUND" }), broken = new ApiError(500, "读不出来", {});
  const reads = (operationError: ApiError = gone, state = "pending") => ({
    incoming: async () => ({ id: "e1", state }) as never,
    operation: async () => { throw operationError; },
    verifiedAt: async () => "2026-11-09T00:00:00.000Z",
    delivery: async () => ({ state: "failed" }) as never,
  });
  // The edit just read back is unknown: 按原任务操作结案 is the way to close the case and it needs this receipt, so nothing says to close the tab.
  // What was just read decides, not the list on the page, which may be older or not reach this edit.
  const unknown = await checkReceipt(receipt("review", "op"), reads(gone, "unknown"));
  assert.notEqual(unknown.text, operationNotFoundText);
  assert.equal(unknown.unknown, true);

  for (const item of [receipt("poll"), receipt("retry"), receipt("review", "op")])
    assert.deepEqual(await checkReceipt(item, reads()), { settled: false, text: operationNotFoundText, unknown: false }, item.kind);
  assert.equal((await checkReceipt(receipt("review", "op"), reads(broken))).text, "原任务操作还没核实；保留回执，不要重发。");
  await assert.rejects(checkReceipt(receipt("retry"), { ...reads(), delivery: async () => { throw broken; } }), "a read that failed found nothing out");

  const listed = (state: string) => [{ id: "e1", state }] as never;
  assert.equal(offersSettle(receipt("review", "op"), listed("pending"), new Set()), false);
  assert.equal(offersSettle(receipt("review", "op"), listed("pending"), new Set(["e1"])), true);
  assert.equal(offersSettle(receipt("review", "op"), [], new Set(["e1"])), true);
  assert.equal(offersSettle(receipt("review", "op"), listed("unknown"), new Set()), true);
  assert.equal(offersSettle(receipt("retry"), listed("unknown"), new Set(["e1"])), false);
});
