import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { AcceptanceRelayService } from "../src/acceptance-relay/service.ts";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.ts";
import { taskMethodSource } from "../src/task-methods/index.ts";

test("Leader scheduling guidance says where the handoff detail goes and what happens to a message sent with the reserved IDs", async () => {
  const text = await readFile(fileURLToPath(new URL("../../../.agents/skills/evoloop-workflow/references/leader-scheduling.md", import.meta.url)), "utf8");
  for (const needle of ["scopeDescription", "messageOperationId", "MESSAGE_BINDING_CHANGED", "work acceptance observe", "never rewritten"])
    assert.ok(text.includes(needle), `guidance names ${needle}`);
  assert.match(text, /Do not post a separate message with the `messageId`/);
});

test("an acceptance message waits while the configuration that says where the page is kept is wrong, and goes out whole once it is corrected", async () => {
  const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
  const item = { projectId: id(1), taskId: id(2), taskRevisionId: id(3), deliveryId: id(4), roleId: id(5), sessionId: id(6), senderActorId: "sender", recipientActorId: "checker", messageId: id(7), messageOperationId: id(8),
    relayId: id(9), mode: "session", stage: "candidate", state: "pending", reason: "验一下", scopeDescription: "照做一遍", entrypoint: null, publicationRef: null };
  let wrong: Error | null = null, posted: { content: string } | null = null;
  const notes: string[] = [], states: string[] = [];
  const source = taskMethodSource(fileURLToPath(new URL("../../..", import.meta.url)), { of: async () => { if (wrong) throw wrong; return []; }, read: async () => { throw new Error("no rule here"); }, version: async () => null });
  const relay = new AcceptanceRelayService({ canWrite: () => true, qualify: async () => null,
    pool: { query: async () => ({ rows: [{ method: "method-change-software", visual_evidence: null, wanted: null, given: null }] }) },
    principals: async () => [{ actorId: "sender", projectIds: [id(1)], permissions: ["session"], decisions: true }],
    workflow: { getRuntimeSession: async () => ({ id: id(6) }), getOperation: async () => posted && { result: { status: "applied", entityId: id(7) } }, execute: async (_by: unknown, command: { content: string }) => { posted = command; } },
    messages: { get: async () => ({ state: "queued", operationId: id(8), senderActorId: "sender", target: { kind: "owned", sessionId: id(6) }, context: { taskId: id(2), taskRevisionId: id(3) } }) },
    taskMethodForHandoff: source.forHandoff } as never);
  Object.assign(relay, { current: async () => true, publicationReady: async () => true, piecesInWords: async () => "", recordedAfterRun: async () => false,
    note: async (_item: unknown, reason: string) => { notes.push(reason); }, setState: async (_item: unknown, state: string) => { states.push(state); } });
  const dispatch = () => (relay as unknown as { dispatch(of: unknown): Promise<void> }).dispatch(item);
  wrong = new ConfigurationSectionClosed("workRules"); await dispatch();
  wrong = new ConfigurationRefused(); await dispatch();
  assert.deepEqual([posted, notes, states], [null, ["CONFIGURATION_SECTION_CLOSED", "CONFIGURATION_REFUSED"], []]);
  wrong = null; await dispatch();
  assert.match(posted!.content, /这一类事的方法：方法「/); assert.deepEqual(states, ["linked"]);
  // It is out already: a mistake made later keeps nobody from seeing that.
  wrong = new ConfigurationSectionClosed("workRules"); await dispatch(); assert.deepEqual(states, ["linked", "linked"]);
});
