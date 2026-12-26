import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DomainError } from "@evoloop/contracts/ports";
import { ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { ResidentQueuePump } from "../src/resident-queue/pump.js";
import { SessionLinePump } from "../src/session-line/pump.js";

/** The identity file names a project the database does not have, and it comes first: the state found on 2026-12-23. */
const missing = randomUUID(), present = randomUUID(), sessionId = randomUUID();
const lead = { actorId: "lead", projectIds: [missing, present], permissions: ["task", "document", "session", "management"] as ("task" | "document" | "session" | "management")[], decisions: true };
const notFound = (projectId: string) => { if (projectId === missing) throw new DomainError("NOT_FOUND", "Project does not exist"); };

test("Session lines: a project that cannot be read is reported by its ID and the projects after it are still handled", async () => {
  const handled: string[] = [], errors: Array<[string, string | undefined]> = [];
  const workflow = {
    listSessionLines: async (_: unknown, projectId: string) => { notFound(projectId); return [{ sessionId, controllerActorId: "lead" }]; },
    listUnfinishedSessionLineEntries: async (_: unknown, projectId: string) => { handled.push(projectId); return []; },
  };
  const pump = new SessionLinePump({ workflow: workflow as never, credentials: async () => [lead], enabled: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, recipientActorId: async () => null, onError: (error, projectId) => errors.push([(error as { code: string }).code, projectId]) });
  await pump.tick(); await pump.tick();
  assert.deepEqual(handled, [present, present], "every round reaches the project that is there");
  assert.deepEqual(errors, [["NOT_FOUND", missing], ["NOT_FOUND", missing]]);
});

test("Session lines: a line that fails names its project, and a refused begin carries its code", async () => {
  const errors: Array<[string, string | undefined]> = [];
  const entry = { id: randomUUID(), state: "queued", version: 1, attempt: 0, appendedAt: "2026-12-23T00:00:00.000Z", taskId: randomUUID() };
  const broken = randomUUID();
  const workflow = {
    listSessionLines: async () => [{ sessionId: broken, controllerActorId: "lead" }, { sessionId, controllerActorId: "lead" }],
    listUnfinishedSessionLineEntries: async (_: unknown, __: string, id: string) => { if (id === broken) throw Object.assign(new Error("deadlock detected"), { code: "40P01" }); return [entry]; },
    sessionHasLiveRun: async () => false, hasOlderQueuedMessage: async () => false,
    execute: async () => ({ status: "rejected", code: "FORBIDDEN", message: "no" }),
  };
  const pump = new SessionLinePump({ workflow: workflow as never, credentials: async () => [{ ...lead, projectIds: [present] }], enabled: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, recipientActorId: async () => null, onError: (error, projectId) => errors.push([(error as { code: string }).code, projectId]) });
  await pump.tick();
  assert.deepEqual(errors, [["40P01", present], ["FORBIDDEN", present]]);
});

test("Session lines: a step that nobody can say may be done waits, and is the same step once the configuration is corrected", async () => {
  const taskId = randomUUID(), sent: Array<{ type: string; operationId: string }> = [], errors: unknown[] = [];
  let closed: string | null = "leaderResultNotices";
  const entry = { id: randomUUID(), state: "starting", step: "assign", stepTry: 0, version: 2, attempt: 1, sessionId, taskId, assignOperationId: randomUUID(), messageId: randomUUID(), updatedAt: "2026-12-23T00:00:00.000Z" };
  const workflow = {
    listSessionLines: async () => [{ sessionId, controllerActorId: "lead" }], listUnfinishedSessionLineEntries: async () => [entry],
    getTask: async () => ({ task: { id: taskId, version: 1, title: "t", currentRevisionId: randomUUID(), state: "ready" } }),
    listRuntimeRuns: async () => [], getTaskAssignment: async () => null, getSessionMessageRecord: async () => ({ id: entry.messageId }),
    execute: async (_: unknown, command: { type: string; operationId: string }) => {
      sent.push({ type: command.type, operationId: command.operationId });
      if (closed && command.type === "task.assignment.set") throw new ConfigurationSectionClosed(closed);
      return { status: "applied" };
    },
  };
  const pump = new SessionLinePump({ workflow: workflow as never, credentials: async () => [{ ...lead, projectIds: [present] }], enabled: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, recipientActorId: async () => "worker", onError: error => errors.push(error) });
  await pump.tick(); await pump.tick();
  const step = { type: "task.assignment.set", operationId: entry.assignOperationId };
  assert.deepEqual(sent, [step, step], "neither suspended nor counted as a try");
  assert.ok(errors.length === 2 && errors.every(error => error instanceof ConfigurationSectionClosed));
  closed = null; await pump.tick();
  assert.deepEqual(sent.slice(2).map(command => command.type), ["task.assignment.set", "line.advance"]); assert.deepEqual(sent[2], step);
});

const queue = (projectId: string, id: string) => ({ projectId, id, version: 3, adoptedVersion: 3, actorId: "lead", entries: [{
  id: randomUUID(), state: "queued", position: 0, sessionId, taskId: randomUUID(), dependsOn: [], version: 5, claimId: null, holdCode: null, useRequired: false }] });

test("resident queues: a project that cannot be read, or one queue that fails, does not stop the others", async () => {
  const claimed: string[] = [], errors: Array<[string, string | undefined]> = [];
  const broken = randomUUID(), good = randomUUID();
  const workflow = {
    listResidentQueues: async (_: unknown, projectId: string) => { notFound(projectId); return [queue(projectId, broken), queue(projectId, good)]; },
    execute: async (_: unknown, command: { queueId: string }) => {
      if (command.queueId === broken) throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
      claimed.push(command.queueId);
      return { status: "applied" };
    },
  };
  const pump = new ResidentQueuePump({ workflow: workflow as never, credentials: async () => [lead], enabled: async () => true, canWrite: () => true,
    pollIntervalMs: 1000, onError: (error, projectId) => errors.push([(error as { code: string }).code, projectId]) });
  await pump.tick();
  assert.deepEqual(claimed, [good]);
  assert.deepEqual(errors, [["NOT_FOUND", missing], ["40P01", present]]);
});

test("a round stops at the next project once this service may no longer write", async () => {
  let writer = true;
  const read: string[] = [];
  const list = async (_: unknown, projectId: string) => { read.push(projectId); writer = false; return []; };
  const deps = { credentials: async () => [lead], enabled: async () => true, canWrite: () => writer, pollIntervalMs: 1000, onError: () => assert.fail("nothing failed") };
  await new SessionLinePump({ ...deps, workflow: { listSessionLines: list } as never, recipientActorId: async () => null }).tick();
  writer = true;
  await new ResidentQueuePump({ ...deps, workflow: { listResidentQueues: list } as never }).tick();
  assert.deepEqual(read, [missing, missing]);
});
