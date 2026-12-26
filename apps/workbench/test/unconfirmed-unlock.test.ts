// One dropped request must not leave a page locked, and an answer that never came is not a refusal: reading an unknown command back releases its
// receipt (shared/command), a failed run check can be tried again (features/runtime, features/workflow), and a server error on a message route is
// unconfirmed (features/connectors).
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { useCommand, type MutationContext } from "../src/shared/command/index.ts";
import { ConnectorPage } from "../src/features/connectors/ConnectorPage.tsx";
import { Reconcile } from "../src/features/runtime/RunList.tsx";
import { ReconcileRun } from "../src/features/workflow/TaskRuntimeTab.tsx";
import { elements, hookRunner, until, words } from "./hook-runner.ts";

// The suite runs from the repository root, where JSX compiles to React.createElement; some of the pages drawn here do not import React.
(globalThis as { React?: unknown }).React = React;

const projectId = "10000001-0000-4000-8000-000000000001";
const taskId = "10000002-0000-4000-8000-000000000002";
const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const contextWith = (patch: Partial<MutationContext> = {}): MutationContext => ({ token: "", projectId,
  principal: { actorId: "reader", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }, blocked: false,
  onAttempt: () => true, onKnown: () => {}, onChanged: () => {}, ...patch });

test("reading an unknown result back releases its receipt, so what follows it is sent", async t => {
  const sent: Array<{ operationId: string; type: string }> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return reply({ projectId, id: sent[0]!.operationId, actorId: "reader", commandHash: "a".repeat(64), commandType: "task.cancel",
      createdAt: "2026-11-10T00:00:00.000Z", result: { status: "applied", operationId: sent[0]!.operationId, entityId: taskId } });
    const body = JSON.parse(String(init.body)) as { operationId: string; type: string };
    sent.push(body);
    return sent.length === 1 ? reply({ message: "网关超时" }, 504) : reply({ status: "applied", operationId: body.operationId, entityId: taskId });
  });
  // The page keeps one receipt per project: nothing else is sent while it stands (app/App.tsx beginAttempt, finishKnown).
  let receipt: string | null = null;
  let sameCommand = false;
  const context = () => contextWith({ blocked: receipt !== null,
    onAttempt: command => { if (receipt) return false; receipt = command.operationId; return true; },
    onKnown: operationId => { if (receipt === operationId) receipt = null; },
    // As the page does it: released only when the record read back is the command the receipt was kept for.
    onReadBack: async operation => { if (sameCommand && receipt === operation.id) receipt = null; return sameCommand; } });
  const render = hookRunner(() => ({ change: useCommand(context()), then: useCommand(context()) }));
  const first = render(undefined);
  await first.change.submit(() => ({ type: "task.cancel", taskId, expectedVersion: 1, reason: "先改" }),
    () => void first.then.submit(() => ({ type: "task.cancel", taskId, expectedVersion: 2, reason: "跟着发" })));
  assert.equal(sent.length, 1);
  // 核对原操作, pressed in place: a record that does not match the command keeps the receipt and sends nothing.
  await render(undefined).change.readBack();
  await settle();
  assert.equal(sent.length, 1);
  assert.notEqual(receipt, null);
  assert.match(render(undefined).change.outcome!.message, /结果仍未核清/);
  sameCommand = true;
  await render(undefined).change.readBack();
  await settle();
  assert.equal(sent.length, 2, "the command that follows was sent");
  assert.equal(receipt, null);
});

const run = { projectId, id: "10000003-0000-4000-8000-000000000003", sessionId: "10000004-0000-4000-8000-000000000004", taskId, version: 1, nativeTurnId: "turn-1" };

for (const [name, form] of [["the run list", Reconcile], ["a task's run records", ReconcileRun]] as const) {
  test(`a run check that failed can be tried again from ${name}`, async t => {
    let asked = 0, reread = 0;
    t.mock.method(globalThis, "fetch", async () => { asked += 1; return reply({ message: "网关超时" }, 504); });
    const render = hookRunner(() => (form as (props: object) => unknown)({ context: contextWith({ onChanged: () => { reread += 1; } }), run }));
    const find = (tree: unknown, has: (props: Record<string, unknown>) => boolean) => [...elements(tree)].find(element => has(element.props))!;
    const reason = (tree: unknown) => find(tree, props => typeof props.onChange === "function");
    const button = (tree: unknown) => find(tree, props => props.type === "submit");
    const send = async (tree: unknown) => {
      await (find(tree, props => typeof props.onSubmit === "function").props.onSubmit as (event: object) => Promise<void>)({ preventDefault() {} });
      await settle();
    };
    (reason(render(undefined)).props.onChange as (event: object) => void)({ target: { value: "对一下" } });
    await send(render(undefined));
    const after = render(undefined);
    assert.equal(asked, 1);
    assert.match(words(after), /网关超时/);
    assert.equal(reread, 1, "the run is read again: the write may have landed and only its answer was lost");
    assert.equal(button(after).props.disabled, false, "the button can be pressed again");
    assert.equal(reason(after).props.readOnly, false);
    await send(after);
    assert.equal(asked, 2);
  });
}

// The service records a review and hands the run back unchanged when what it reads is what is already recorded (core runtime service).
for (const [name, form] of [["the run list", Reconcile], ["a task's run records", ReconcileRun]] as const) {
  test(`a check that finds the record already right is done, from ${name}`, async t => {
    let version = run.version, asked = 0, reread = 0;
    t.mock.method(globalThis, "fetch", async () => { asked += 1; return reply({ ...run, version }); });
    const check = async () => {
      const render = hookRunner(() => (form as (props: object) => unknown)({ context: contextWith({ onChanged: () => { reread += 1; } }), run }));
      const find = (tree: unknown, has: (props: Record<string, unknown>) => boolean) => [...elements(tree)].find(element => has(element.props))!;
      (find(render(undefined), props => typeof props.onChange === "function").props.onChange as (event: object) => void)({ target: { value: "对一下" } });
      await (find(render(undefined), props => typeof props.onSubmit === "function").props.onSubmit as (event: object) => Promise<void>)({ preventDefault() {} });
      await settle();
      const after = render(undefined);
      return { said: words(after), disabled: find(after, props => props.type === "submit").props.disabled };
    };
    const same = await check();
    assert.match(same.said, /核对过了，和记下的一样/);
    assert.equal(same.disabled, true, "another press would only add another review record");
    assert.equal(reread, 1);
    version = run.version - 1;
    assert.match((await check()).said, /核对响应与当前运行不符/);
    assert.equal(asked, 2);
  });
}

test("a server error on a route change is unconfirmed, not a refusal, and the operation is kept", async t => {
  const stored = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) } });
  t.after(() => { if (before) Object.defineProperty(globalThis, "sessionStorage", before); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage; });
  const route = { projectId, bindingId: "10000005-0000-4000-8000-000000000005", source: { provider: "wechat", connectionId: "c", conversationId: "v" }, conversationLabel: "示例群",
    conversationKind: "group", targetSessionId: run.sessionId, targetThreadId: "t", targetActorId: "a", senderActorId: "s", owner: "o", epoch: 1, sessionRef: "r", mode: "standard",
    readScope: "project", sendTargets: ["v"], senderIds: ["u"], internalTargets: [], state: "disabled", capabilities: {}, policyHash: "a".repeat(64), version: 1,
    createdAt: "2026-11-10T00:00:00.000Z", updatedAt: "2026-11-10T00:00:00.000Z" };
  let status = 502;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (init?.method) return reply({ code: "UPSTREAM", message: "上游出错" }, status);
    return url.includes("/routes?") ? reply({ items: [route], nextCursor: null }) : reply(route);
  });
  const page = async (answer: number) => {
    status = answer; stored.clear();
    const render = hookRunner(() => ConnectorPage({ context: contextWith() }));
    const enable = await until(() => [...elements(render(undefined))].find(element => element.props.children === "启用路由"));
    (enable.props.onClick as () => void)();
    return until(() => { const said = words(render(undefined)); return /状态变更(结果未确认|未提交)/.test(said) && said; });
  };
  const unknown = await page(502);
  assert.match(unknown, /状态变更结果未确认/);
  assert.doesNotMatch(unknown, /状态变更未提交/);
  assert.equal(stored.size, 1, "the operation ID stays, to be checked");
  const refused = await page(409);
  assert.match(refused, /状态变更未提交/);
  assert.equal(stored.size, 0);
});
