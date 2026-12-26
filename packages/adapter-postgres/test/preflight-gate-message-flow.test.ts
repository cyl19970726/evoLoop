// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";
import { CodexAppServerAdapter } from "@evoloop/adapter-codex-app-server";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { SessionObservationService } from "@evoloop/core/session-observation";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { NativeResumeRejection } from "@evoloop/contracts/runtime";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { SessionMessagePump } from "../../../apps/coordinator/src/session-messages/pump.ts";
import { RuntimeRunner } from "../../../apps/coordinator/src/runtime/runner.ts";
import { listSessionAttention, openOwnerSessionAttention, pgSessionAttentionStore, postAttentionMessage, SessionAttentionPump } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { refreshSessionStalls } from "../src/session-attention.ts";
import { buildServer } from "../../../apps/coordinator/src/server.ts";
import { SchedEventHub } from "../../../apps/coordinator/src/work-board/hub.ts";
import { headSeq, readSchedEvents, readWorkBoard, readWorkBoardRecovery, readWorkBoardRecoveryDecision } from "../src/work-board.ts";
import type { WorkBoardSnapshot } from "@evoloop/contracts/work-board";

/**
 * Task 94a753a6 (11-12 rework): the queued-message flow after a failed Run, end to end through the real message pump.
 * A preflight failure (requested -> failed, no native Turn, the model never started) leaves an open recovery gate open, so the
 * Session's queued message starts and the next Run reserves without `runtime.session.recovery.resume`. A real failure
 * (native rejection after dispatch, unknown outcome, a Run that had a native Turn) still blocks both until an explicit resume.
 * Only the native runtime is scripted; the services, the message pump, the triggers and PostgreSQL are real.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_pfgate_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID();
const runProcess = promisify(execFile);
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };
const human: Principal = { actorId: "human-actor", projectIds: [p], permissions: ["task", "document", "session"] };
const clock = { now: () => new Date().toISOString() };
const deps = { uow, clock, ids: { next: randomUUID }, hasher: { hash } };
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Preflight gate flow" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, role, roleRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, role, roleRev]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

async function apply(command: Record<string, unknown>, who: Principal = lead) {
  const result = await workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
}
const rejection = async (command: Record<string, unknown>, who: Principal = lead) =>
  workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never).catch(error => ({ status: "rejected" as const, code: (error as { code: string }).code }));

/** A ready, bound Session of the Role, with its (open) recovery gate. */
async function newSession(adapter?: CodexAppServerAdapter): Promise<string> {
  const sessionId = randomUUID();
  const cwd = adapter ? "/tmp/evoloop-fixture" : "/tmp/pfgate";
  await apply({ type: "runtime.session.reserve", sessionId, roleId: role, cwd, authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never",
    ...(adapter ? { model: "gpt-6-sol" } : {}) });
  await runtime.beginSessionCreate(p, sessionId);
  const saved = (await uow.read(p, r => r.getRuntimeSession(sessionId)))!;
  const model = adapter ? "gpt-6-sol" : saved.model;
  const revisionId = saved.executionProfile!.revision.revisionId;
  const spec = { projectId: p, sessionId, roleId: role, cwd, authorizationScope: "project", actorId: saved.actorId,
    model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId };
  const binding = adapter ? await adapter.create(spec) : { owner: "evoloop-codex-app-server", ...spec,
    nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: revisionId } };
  await runtime.bindSession(p, sessionId, binding);
  return sessionId;
}
const startedTask = async (title: string) => {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title, content: `# ${title}`, acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  return taskId;
};
const reserveRun = async (sessionId: string, taskId: string) => {
  const runId = randomUUID();
  const task = (await uow.read(p, r => r.getTask(taskId)))!;
  const result = await workflow.execute(lead, { type: "runtime.run.reserve", projectId: p, operationId: randomUUID(), runId, taskId, sessionId, expectedVersion: task.version, input: "fixed input" });
  return { runId, result, operationId: (await uow.read(p, r => r.getRuntimeRun(runId)))?.operationId ?? null };
};
const gate = async (sessionId: string) => (await pool.query("SELECT phase,version,cause_id,resume_message_id FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2", [p, sessionId])).rows[0];
const run = (runId: string) => uow.read(p, r => r.getRuntimeRun(runId)).then(x => x!);

// ---- the real session message pump over the real message service, with a scripted native runtime ----
const messageService = new SessionMessageService({ uow, clock, ids: { next: randomUUID },
  grantFor: async (message, session) => ({ enabled: true, projectId: p, sessionId: session.id, senderActorId: message.senderActorId, receiverActorId: "receiver",
    receiverRoleId: session.roleId, cwd: session.cwd, maxTurns: 1000 }) as never });
const turns = new Map<string, { id: string; status: string; completedAtUtc: string | null }>();
const started: string[] = [];
const fakeRuntime = {
  isReady: () => true, registerBinding: async () => undefined, markReadOnlyThread: () => undefined,
  qualifyConversationThread: async () => ({ available: true, reason: "ok", fingerprint: "a".repeat(64) }),
  startConversationTurn: async (_binding: unknown, input: string) => { const id = `turn-${turns.size + 1}`; turns.set(id, { id, status: "inProgress", completedAtUtc: null }); started.push(input); return turns.get(id)!; },
  listTurns: async () => ({ data: [...turns.values()].reverse(), nextCursor: null }),
  listItems: async (_binding: unknown, turnId: string) => ({ data: turns.get(turnId)?.completedAtUtc ? [{ id: `a-${turnId}`, type: "agentMessage", phase: "final_answer", text: "done" }] : [], nextCursor: null }),
};
const finishTurns = () => { for (const t of turns.values()) if (!t.completedAtUtc) { t.status = "completed"; t.completedAtUtc = new Date().toISOString(); } };
const errors: unknown[] = [];
const messagePump = new SessionMessagePump({ service: messageService, runtime: () => fakeRuntime as never, projects: async () => [p], canStart: async () => true, canWrite: () => true, pollIntervalMs: 1000, onError: error => errors.push(error) });
const pumpTicks = async (n = 4) => { for (let i = 0; i < n; i++) await messagePump.tick(); };
const queueMessage = async (sessionId: string, text: string) => {
  const messageId = randomUUID();
  await apply({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content: text }, human);
  return messageId;
};
const messageState = async (id: string) => (await pool.query("SELECT state,blocked_reason FROM session_message WHERE message_id=$1", [id])).rows[0] as { state: string; blocked_reason: string | null };
/** The pump tried and was refused by the recovery gate itself: each message stays queued and saves that, without a pump error. */
const assertHeldByGate = async (...messageIds: string[]) => {
  assert.deepEqual(errors, [], "a held message is a saved reason, not a pump error");
  for (const id of messageIds) {
    const message = await messageState(id);
    assert.equal(message.state, "queued");
    assert.match(String(message.blocked_reason), /^RECOVERY_BLOCKED\b/, "held by the gate");
  }
};
/** The explicit decision a real failure needs: the Session's gate is resumed with the cause it names. */
const resume = async (sessionId: string, reason: string) => {
  const g = await gate(sessionId);
  return workflow.execute(lead, { type: "runtime.session.recovery.resume", projectId: p, operationId: randomUUID(), sessionId, expectedVersion: g.version,
    expectedCauseId: g.cause_id, resumeMessageId: g.resume_message_id, evidenceRef: "test:explicit-resume", reason } as never);
};
const proof = (operationId: string): NativeResumeRejection => ({ kind: "native_resume_rejected", operationId, code: -32603, category: "thread_unavailable" });

let lossRequirementsSession: string | undefined;
for (const [signal, description] of [["SIGTERM", "child termination"], ["SIGUSR2", "execution connection closure"]] as const) {
  test(`${description} alerts the workboard and requirements, with the original pending and unreplayed`, { timeout: 60_000 }, async t => {
    const fixture = resolve("packages/adapter-codex-app-server/test/fixture.mjs");
    const fixtureThread = randomUUID();
    const children: CodexAppServerAdapter[] = [];
    const runner = new RuntimeRunner({
      runtimeFactory: () => {
        const adapter = new CodexAppServerAdapter({
          executable: process.execPath, spawnArgs: [fixture, "execution-loss", fixtureThread], expectedVersion: "codex-cli 0.170.0",
          verifyBinding: async binding => {
            await runtime.verifyBinding(binding.projectId, binding);
            return true;
          },
        });
        children.push(adapter);
        return adapter;
      },
      workflow, trusted: runtime, principals: [lead], canWrite: () => true, allowedCwd: async () => true,
      hasGrant: () => true, autoRecover: { enabled: true },
    });
    t.after(() => runner.stop());
    await runner.start();
    const sessionId = await newSession(children[0]);
    const requirements = lossRequirementsSession ??= await newSession();
    const requirementReader: Principal = { ...lead, actorId: "fixture-requirements", sessionIds: [requirements], senderClass: "requirements" };
    const token = randomUUID() + randomUUID();
    const reads = {
      board: (id: string) => readWorkBoard(pool, id), events: (id: string, query: Parameters<typeof readSchedEvents>[2]) => readSchedEvents(pool, id, query),
      recovery: (id: string, from: string, to: string) => readWorkBoardRecovery(pool, id, from, to),
      recoveryDecision: (id: string, decisionId: string) => readWorkBoardRecoveryDecision(pool, id, decisionId),
    };
    const hub = new SchedEventHub({ head: id => headSeq(pool, id), read: (id, after, limit) => readSchedEvents(pool, id, { after, limit }) }, 500);
    const playwrightModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
    const webRoot = playwrightModule ? resolve("apps/workbench/dist") : undefined;
    const app = await buildServer({ ...(webRoot ? { webRoot } : {}), service: workflow, credentials: [{ token, ...requirementReader }], sessionMessages: messageService,
      sessionWork: new SessionObservationService({ uow }), workBoard: { reads, hub } });
    let closeBrowser: (() => Promise<void>) | undefined;
    t.after(async () => { await closeBrowser?.(); await app.close(); });
    const get = (path: string) => app.inject({ url: `/api/projects/${p}/${path}`, headers: { authorization: `Bearer ${token}` } });
    let startCalls = 0;
    const pumpErrors: unknown[] = [];
    const messagePump = new SessionMessagePump({ service: messageService,
      runtime: () => {
        const adapter = children.at(-1)!;
        return {
          isReady: () => runner.status().available && adapter.isReady(),
          registerBinding: binding => adapter.registerBinding(binding),
          listTurns: binding => adapter.listTurns(binding),
          listItems: (binding, turnId) => adapter.listItems(binding, turnId),
          qualifyConversationThread: binding => adapter.qualifyConversationThread(binding),
          startConversationTurn: (binding, input, operationId) => {
            startCalls++;
            return adapter.startConversationTurn(binding, input, operationId);
          },
        };
      },
      projects: async () => [p], canStart: async message => message.target.kind === "owned" && message.target.sessionId === sessionId,
      canWrite: () => true, pollIntervalMs: 1000, onError: error => pumpErrors.push(error),
      // Two minutes on: a Turn just sent is only read again until then, and this is about one that is still missing after it.
      now: () => Date.now() + 120_000,
    });
    const original = await queueMessage(sessionId, "original private input");
    await messagePump.tick();
    const dispatched = await messageService.detail(p, original);
    assert.equal(dispatched.processing?.state, "running", dispatched.processing?.failure ?? pumpErrors.map(String).join("\n"));
    await apply({ type: "session.message.receipt", messageId: original, stage: "read", evidence: "read before interruption" }, { ...lead, actorId: "receiver" });
    const saved = await messageService.detail(p, original);
    const queued = await queueMessage(sessionId, "successor");
    const since = (await readWorkBoard(pool, p)).eventSeq;
    const page = await (async () => {
      if (!playwrightModule) return null;
      const { chromium } = (await import(pathToFileURL(playwrightModule).href)).default;
      const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH;
      const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      closeBrowser = () => browser.close();
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${address}/p/${p}/overview`);
      await page.getByLabel("访问令牌").fill(token);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      try {
        await page.locator('[data-overview-block="organisation"] summary').click({ timeout: 8_000 });
        await page.getByRole("region", { name: "调度动态" }).getByText("此刻卡住的地方", { exact: false }).waitFor({ timeout: 8_000 });
      } catch (error) {
        throw new Error(`${String(error)}\n${page.url()}\n${(await page.locator("body").innerText()).slice(0, 1800)}`);
      }
      return page;
    })();
    const attempts: Array<{ messageId: string; operationId: string }> = [];
    const createAttention = () => new SessionAttentionPump({
      store: pgSessionAttentionStore(pool), canWrite: () => true,
      requirementsSessions: async () => [{ sessionId: requirements, actorId: requirementReader.actorId }],
      post: async (projectId, target, content, messageId, operationId) => {
        const forOriginal = content.includes(original);
        if (forOriginal) attempts.push({ messageId, operationId });
        const result = await postAttentionMessage(workflow, lead, projectId, target.sessionId, content, messageId, operationId);
        if (forOriginal && attempts.length === 1 && result.ok) throw new Error("fixture lost acknowledgement");
        return result;
      },
      onError: error => pumpErrors.push(error),
    });
    const attention = createAttention();
    t.after(() => attention.stop());
    attention.start();
    await attention.tick();
    const child = children[0] as unknown as { ownedProcess: { pid: number } };
    const began = Date.now();
    process.kill(child.ownedProcess.pid, signal);
    while (!children[0]!.listChildDiagnostics().length && Date.now() - began < 5_000) await delay(10);
    await children[0]!.flushChildDiagnostics();
    const response = await get("work-board");
    assert.equal(response.statusCode, 200, response.body);
    const board = response.json<WorkBoardSnapshot>();
    const item = board.awaitingLeader.find(row => row.id === sessionId && row.kind === "recovery_gate" && row.executionLoss);
    assert.match(item?.title ?? "", /Codex 执行连接中断/);
    assert.ok(!board.awaitingLeader.some(row => row.id === requirements && row.executionLoss), "idle requirements Session was unaffected");
    assert.ok((await readSchedEvents(pool, p, { after: since, limit: 30 })).items.some(event => event.kind === "runtime.execution_lost" && event.sessionId === sessionId));

    const boardMs = Date.now() - began;
    if (page) {
      await page.getByRole("region", { name: "调度动态" }).getByText(item!.title!).first().waitFor({ timeout: 40_000 });
      t.diagnostic(`live workbench showed the alert after ${Date.now() - began} ms`);
    }
    while (!attempts.length && Date.now() - began < 20_000) {
      if (children.length > 1 && runner.status().available) await messagePump.tick();
      await delay(25);
    }
    attention.stop();
    await attention.tick();
    await createAttention().tick();
    assert.equal(attempts.length, 1, "the lost acknowledgement is reconciled before any new attempt");
    const { rows: [delivery] } = await pool.query(`SELECT d.state,d.message_id,d.operation_id FROM session_attention_delivery d
      JOIN session_attention a USING(project_id,attention_id) WHERE d.project_id=$1 AND a.event_id=$2
        AND d.recipient_session_id=$3`, [p, original, requirements]);
    assert.deepEqual(delivery, { state: "posted", message_id: attempts[0]!.messageId, operation_id: attempts[0]!.operationId });
    const history = (await listSessionAttention(pool, p)).items.find(row => row.originalId === original);
    assert.equal(history?.deliveries.find(item => item.recipientSessionId === requirements)?.messageId, attempts[0]!.messageId);
    const notices = (await pool.query("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 AND strpos(content,$3)>0", [p, requirements, original])).rows;
    assert.equal(notices.length, 1);
    assert.match(notices[0].content, /Codex 执行连接中断/);
    assert.ok(notices[0].content.includes(original));
    assert.ok(!notices[0].content.includes("original private input"));
    const received = await get(`session-messages/${attempts[0]!.messageId}`);
    assert.equal(received.statusCode, 200, received.body);
    assert.match(received.body, /Codex 执行连接中断/);
    t.diagnostic(`workboard and named requirements inbox observed after ${boardMs} ms and ${Date.now() - began} ms`);
    assert.ok(Date.now() - began < 60_000);

    while (children.length < 2 || !runner.status().available) {
      assert.ok(Date.now() - began < 10_000, "execution child reconnects");
      await delay(20);
    }
    await messagePump.tick();
    const after = await messageService.detail(p, original);
    assert.equal(after.message.state, "unknown", pumpErrors.map(String).join("\n"));
    assert.equal((await gate(sessionId)).phase, "blocked");
    assert.equal((await messageState(queued)).state, "queued");
    assert.equal(startCalls, 1);
    assert.deepEqual(after.message.readReceipt, saved.message.readReceipt);
    for (const key of ["id", "operationId", "nativeTurnId", "readOnlyPolicyFingerprint", "receiverActorId"] as const)
      assert.equal(after.processing?.[key], saved.processing?.[key], key);
    assert.equal((await readWorkBoard(pool, p)).awaitingLeader.filter(row => row.id === sessionId && row.executionLoss).length, 1);

    const { rows: [blocked] } = await pool.query(`SELECT COALESCE(g.blocked_since,g.updated_at) AS gate_started_at,
      LEAST(COALESCE(g.blocked_since,g.updated_at), COALESCE(o.unknown_since,o.updated_at), q.created_at) AS first_signal_at
      FROM session_recovery_gate g
      JOIN session_message o ON o.project_id=g.project_id AND o.message_id=$3
      JOIN session_message q ON q.project_id=g.project_id AND q.message_id=$4
      WHERE g.project_id=$1 AND g.session_id=$2`, [p, sessionId, original, queued]);
    const thresholdMs = 17 * 60_000;
    await refreshSessionStalls(pool, 17, null, new Date(blocked.first_signal_at.getTime() + thresholdMs - 1));
    assert.ok(!(await openOwnerSessionAttention(pool, p)).some(row => row.sessionId === sessionId));
    await refreshSessionStalls(pool, 17, null, new Date(blocked.gate_started_at.getTime() + thresholdMs + 1000));
    const reminder = (await openOwnerSessionAttention(pool, p)).find(row => row.sessionId === sessionId);
    assert.equal(reminder?.causeMessageId, original, "the long threshold still makes this cause visible to the owner");
    await createAttention().tick();
    assert.equal(attempts.length, 1, "the existing execution-loss notice covers the same original");
    const store = pgSessionAttentionStore(pool);
    const reminderId = reminder!.id;
    assert.ok((await store.open(0)).some(row => row.attentionId === reminderId && row.active));
    await store.ensure(p, reminderId, { sessionId: requirements, actorId: requirementReader.actorId });
    assert.deepEqual(await store.deliveries(p, reminderId), [],
      "a posted notice still covers the recipient after the immediate delivery window");
  });
}

test("an exit confirmation by itself alerts the gate that settled the original as interrupted", async () => {
  const sessionId = await newSession();
  const messageId = await queueMessage(sessionId, "original interrupted turn");
  await messagePump.tick();
  const original = await messageService.detail(p, messageId);
  assert.equal(original.processing?.state, "running");
  const firstLossAtUtc = clock.now();
  const terminal = { id: original.processing!.nativeTurnId!, status: "interrupted" as const, completedAtUtc: clock.now() };
  await messageService.settle(p, messageId, terminal, null);
  assert.equal((await gate(sessionId)).cause_id, messageId);

  const exit = { startId: randomUUID(), pid: 12345, startedAtUtc: original.processing!.startedAt,
    observedAtUtc: clock.now(), firstLossAtUtc, firstLossReason: "protocol_error" as const,
    stopReason: "process_exited" as const, exitObserved: true, exitedAtUtc: clock.now(),
    exitCode: 0, exitSignal: null, nativeTurnOutcome: "unknown" as const };
  await runtime.recordNativeChildDiagnostic(p, exit);
  await runtime.recordNativeChildDiagnostic(p, exit);

  const item = (await readWorkBoard(pool, p)).awaitingLeader.find(row => row.id === sessionId && row.executionLoss);
  assert.equal(item?.since, firstLossAtUtc);
  assert.equal(item?.state, "blocked");
  const pending = (await pgSessionAttentionStore(pool).open(7)).filter(row => row.originalId === messageId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.sessionId, sessionId);
  const settled = await messageService.detail(p, messageId);
  assert.equal(settled.processing?.nativeTurnId, terminal.id);
  assert.match(settled.processing?.failure ?? "", /Native Turn interrupted/);
});

async function interruptedNoticeFixture(existing?: { sessionId: string; recipient: string }) {
  const sessionId = existing?.sessionId ?? await newSession();
  const recipient = existing?.recipient ?? await newSession();
  const original = await queueMessage(sessionId, "original execution loss");
  await messagePump.tick();
  const { processing } = await messageService.detail(p, original);
  assert.equal(processing?.state, "running");
  const firstLossAtUtc = clock.now();
  await messageService.settle(p, original, {
    id: processing!.nativeTurnId!, status: "interrupted", completedAtUtc: clock.now(),
  }, null);
  assert.equal((await gate(sessionId)).cause_id, original);

  const exit = { startId: randomUUID(), pid: 12345, startedAtUtc: processing!.startedAt,
    observedAtUtc: clock.now(), firstLossAtUtc, firstLossReason: "protocol_error" as const,
    stopReason: "process_exited" as const, exitObserved: true, exitedAtUtc: clock.now(),
    exitCode: 0, exitSignal: null, nativeTurnOutcome: "unknown" as const };
  const confirmExit = () => runtime.recordNativeChildDiagnostic(p, exit);
  const longThreshold = () => refreshSessionStalls(pool, 1, null, new Date(Date.now() + 61_000));
  const recover = async () => {
    const result = await resume(sessionId, "reviewed the original interrupted Turn");
    assert.equal(result.status, "applied", JSON.stringify(result));
    assert.equal((await gate(sessionId)).phase, "open");
  };
  const post = (content: string, messageId: string, operationId: string, guard?: Parameters<WorkflowService["execute"]>[4]) =>
    postAttentionMessage(workflow, lead, p, recipient, content, messageId, operationId, guard);
  const store = pgSessionAttentionStore(pool);
  const pump = (send = post, refreshStalls?: () => Promise<void>) => new SessionAttentionPump({
    store: { ...store, open: async days => (await store.open(days)).filter(item => item.sessionId === sessionId) },
    canWrite: () => true,
    ...(refreshStalls ? { refreshStalls } : {}),
    requirementsSessions: async () => [{ sessionId: recipient, actorId: "named-requirements" }],
    post: (_project, _recipient, content, messageId, operationId) => send(content, messageId, operationId),
    onError: error => { throw error; },
  });
  const notices = async () => (await pool.query(
    "SELECT message_id,operation_id,content FROM session_message WHERE project_id=$1 AND session_id=$2 AND strpos(content,$3)>0",
    [p, recipient, original])).rows;
  const immediateDelivery = async () => (await pool.query(`SELECT d.state,d.reason,d.message_id,d.operation_id,d.attempted_at::text
    FROM session_attention_delivery d JOIN session_attention a USING(project_id,attention_id)
    WHERE d.project_id=$1 AND a.event_id=$2 AND d.recipient_session_id=$3`, [p, original, recipient])).rows[0];
  const restart = async () => {
    const script = fileURLToPath(new URL("./session-attention-restart-fixture.ts", import.meta.url));
    const { stdout } = await runProcess(process.execPath, ["--import", "tsx", script, schema, p, sessionId, recipient], { timeout: 20_000 });
    assert.deepEqual(JSON.parse(stdout), { postAttempts: 0 }, "a fresh process only reads the original receipt");
  };
  return { original, sessionId, recipient, confirmExit, longThreshold, recover, post, pump, restart, notices, immediateDelivery };
}

for (const first of ["long threshold", "execution loss"] as const) {
  test(`paired notices keep one original receipt when the ${first} arrives first`, async () => {
    const f = await interruptedNoticeFixture();
    if (first === "long threshold") await f.longThreshold();
    else await f.confirmExit();
    await f.pump(async (...args) => {
      assert.deepEqual(await f.post(...args), { ok: true });
      throw new Error("lost first acknowledgement");
    }).tick();
    const initial = await f.notices();
    assert.equal(initial.length, 1);
    if (first === "long threshold") await f.confirmExit();
    else await f.longThreshold();
    await f.restart();
    await f.restart();
    assert.deepEqual(await f.notices(), initial);
    const { rows: receipts } = await pool.query(`SELECT state,message_id FROM session_attention_delivery
      WHERE project_id=$1 AND operation_id=$2 AND recipient_session_id=$3`, [p, initial[0].operation_id, f.recipient]);
    assert.deepEqual(receipts, [{ state: "posted", message_id: initial[0].message_id }]);
    assert.ok((await readWorkBoard(pool, p)).awaitingLeader.some(item => item.id === f.sessionId && item.executionLoss));
    await f.recover();
    await refreshSessionStalls(pool, 1, null, new Date());
  });
}

test("concurrent paired notice claims are exclusive for each named recipient", async () => {
  const f = await interruptedNoticeFixture();
  await f.confirmExit();
  await f.longThreshold();
  const store = pgSessionAttentionStore(pool);
  const items = (await store.open(7)).filter(item => item.sessionId === f.sessionId);
  assert.equal(items.length, 2);
  for (const item of items) await store.ensure(p, item.attentionId, { sessionId: f.recipient, actorId: "named-requirements" });
  const deliveries = await Promise.all(items.map(async item => {
    const [delivery] = await store.deliveries(p, item.attentionId);
    return { projectId: p, attentionId: item.attentionId, recipientSessionId: f.recipient,
      messageId: delivery!.messageId!, operationId: delivery!.operationId! };
  }));
  assert.deepEqual((await Promise.all(deliveries.map(item => store.claim(item)))).sort(), [false, true]);

  const second = await newSession(), attentionId = items[0]!.attentionId;
  await store.ensure(p, attentionId, { sessionId: second, actorId: "another-requirements" });
  const other = (await store.deliveries(p, attentionId)).find(row => row.recipientSessionId === second)!;
  assert.ok(await store.claim({ projectId: p, attentionId, recipientSessionId: second,
    messageId: other.messageId!, operationId: other.operationId! }));
  await f.recover();
});

test("an immediate notice cannot create a message after its claimed source has recovered", async () => {
  const f = await interruptedNoticeFixture();
  await f.confirmExit();
  await f.pump(async (...args) => {
    assert.ok((await f.immediateDelivery()).attempted_at, "the notice was claimed before recovery");
    await f.recover();
    const result = await f.post(...args);
    assert.equal(result.ok, false);
    return result;
  }).tick();
  await f.pump().tick();
  assert.deepEqual(await f.notices(), []);
  assert.ok(!(await readWorkBoard(pool, p)).awaitingLeader.some(item => item.id === f.sessionId && item.executionLoss));
});

for (const refreshAfterRecovery of [false, true]) {
  test(`same scan skips both recovered notices ${refreshAfterRecovery ? "with" : "without"} a refresh`, async () => {
    const f = await interruptedNoticeFixture();
    await f.longThreshold();
    await f.confirmExit();
    const active = (await pgSessionAttentionStore(pool).open(7)).filter(row => row.sessionId === f.sessionId);
    assert.deepEqual(active.map(row => [row.originalId ?? row.causeMessageId, row.active]),
      [[f.original, true], [f.original, true]]);
    const attempted: string[] = [];
    let recovered = false;
    let refreshCount = 0;
    await f.pump(async (content, messageId, operationId) => {
      attempted.push(operationId);
      if (content.startsWith("【Codex 执行连接中断】")) {
        if (!(await f.immediateDelivery()).attempted_at) throw new Error("immediate notice was not claimed");
        await f.recover();
        if (refreshAfterRecovery) await refreshSessionStalls(pool, 1, null, new Date());
        recovered = true;
      }
      return f.post(content, messageId, operationId);
    }, async () => {
      refreshCount++;
      await f.longThreshold();
    }).tick();
    assert.equal(recovered, true);
    assert.equal(refreshCount, 1, "the pump only refreshed at the start of this scan");
    assert.deepEqual(await f.notices(), [], "the same snapshot cannot send a second notice after recovery");
    const immediate = await f.immediateDelivery();
    assert.deepEqual(attempted, [immediate.operation_id]);
    const receipt = await uow.read(p, reader => reader.getOperation(immediate.operation_id));
    assert.equal(receipt?.result.status, "rejected");
    if (receipt?.result.status === "rejected") assert.equal(receipt.result.code, "STORAGE_REJECTED");
    const { rows: [long] } = await pool.query(`SELECT resolved_at FROM session_stall_incident
      WHERE project_id=$1 AND session_id=$2 AND source_id=$3`, [p, f.sessionId, f.original]);
    assert.equal(long.resolved_at !== null, refreshAfterRecovery);
    assert.ok(!(await readWorkBoard(pool, p)).awaitingLeader.some(row => row.id === f.sessionId && row.executionLoss));
    assert.ok(!(await openOwnerSessionAttention(pool, p)).some(row => row.sessionId === f.sessionId));

    const later = await interruptedNoticeFixture(f);
    await later.longThreshold();
    await later.pump().tick();
    const laterNotices = await later.notices();
    assert.equal(laterNotices.length, 1, "the same recipient can receive a later independent fault");
    assert.notEqual(laterNotices[0].operation_id, immediate.operation_id);
  });
}

test("a claimed long-threshold notice rechecks the original gate at the actual write", async () => {
  const f = await interruptedNoticeFixture();
  await f.longThreshold();
  let attempted: string | undefined;
  await f.pump(async (content, messageId, operationId) => {
    attempted = operationId;
    await f.recover();
    return f.post(content, messageId, operationId);
  }).tick();
  assert.ok(attempted);
  const receipt = await uow.read(p, reader => reader.getOperation(attempted!));
  assert.equal(receipt?.result.status, "rejected");
  if (receipt?.result.status === "rejected") assert.equal(receipt.result.code, "STORAGE_REJECTED");
  assert.deepEqual(await f.notices(), []);
});

for (const outcome of ["applied", "rejected"] as const) {
  test(`a recovered immediate notice keeps the original ${outcome} receipt after a lost acknowledgement`, async () => {
    const f = await interruptedNoticeFixture();
    await f.confirmExit();
    await f.pump(async (content, messageId, operationId) => {
      const sent = await f.post(content, messageId, operationId, outcome === "applied" ? undefined : async () => {
        throw new DomainError("ATTENTION_RECIPIENT_UNAVAILABLE", "fixture lost recipient qualification");
      });
      assert.equal(sent.ok, outcome === "applied");
      throw new Error("lost original reply");
    }).tick();
    const original = await f.immediateDelivery();
    assert.ok(original.attempted_at);
    await f.recover();
    await f.restart();
    await f.restart();
    const settled = await f.immediateDelivery();
    assert.equal(settled.operation_id, original.operation_id);
    assert.equal(settled.attempted_at, original.attempted_at);
    assert.equal(settled.state, outcome === "applied" ? "posted" : "blocked");
    const receipt = await uow.read(p, reader => reader.getOperation(original.operation_id));
    assert.equal(receipt?.result.status, outcome);
    if (receipt?.result.status === "rejected") assert.equal(receipt.result.code, "ATTENTION_RECIPIENT_UNAVAILABLE");
    assert.deepEqual((await f.notices()).map(row => row.message_id), outcome === "applied" ? [original.message_id] : []);
  });
}

test("a preflight failure leaves the gate open: the queued message starts through the real pump and the next Run reserves, with no recovery.resume", async () => {
  const sessionId = await newSession();
  assert.equal((await gate(sessionId)).phase, "open");
  const messageId = await queueMessage(sessionId, "queued before the failure");
  const task = await startedTask("Preflight fails");
  // The first reserve is refused later by the preflight: the Run goes requested -> failed with no native Turn (the model never started).
  const first = await reserveRun(sessionId, task);
  assert.equal(first.result.status, "applied");
  const before = await gate(sessionId);
  const failed = await runtime.rejectDispatch(p, first.runId, "Preflight failed: fixed source unavailable");
  assert.equal(failed.state, "failed"); assert.equal(failed.nativeTurnId ?? null, null, "no native Turn");
  const after = await gate(sessionId);
  assert.deepEqual([after.phase, after.cause_id], ["open", null], "the gate stays open");
  assert.equal(after.version, before.version, "the gate record was not even touched");
  // The queued message was waiting; the real pump now starts it.
  const count = started.length;
  await pumpTicks();
  assert.ok(started.length > count && started.some(text => text.includes("queued before the failure")), "the queued message started without any resume");
  assert.notEqual((await messageState(messageId)).state, "queued");
  assert.deepEqual(errors, []);
  finishTurns(); await pumpTicks();
  // And a new Run reserves at once (no gate refusal).
  const second = await reserveRun(sessionId, await startedTask("Next Run"));
  assert.equal(second.result.status, "applied", JSON.stringify(second.result));
  assert.equal((await gate(sessionId)).phase, "open");
});

test("a real failure still blocks the queued message and the next Run: native rejection after dispatch", async () => {
  const sessionId = await newSession();
  const messageId = await queueMessage(sessionId, "must wait for an explicit resume (rejection)");
  const first = await reserveRun(sessionId, await startedTask("Native rejection"));
  await runtime.beginDispatch(p, first.runId);
  await runtime.rejectDispatch(p, first.runId, "x", proof(first.operationId!));
  assert.equal((await run(first.runId)).state, "failed");
  assert.deepEqual([(await gate(sessionId)).phase, (await gate(sessionId)).cause_id], ["blocked", first.runId]);
  const count = started.length;
  await pumpTicks();
  assert.equal(started.length, count, "the queued message did not start");
  assert.equal((await messageState(messageId)).state, "queued");
  await assertHeldByGate(messageId);
  const refused = await rejection({ type: "runtime.run.reserve", runId: randomUUID(), taskId: await startedTask("Blocked next"), sessionId,
    expectedVersion: 2, input: "fixed input" });
  assert.equal(refused.status, "rejected");
  // Only the explicit resume lets it go: the same pump then starts the message.
  const resumed = await resume(sessionId, "operator decision after a real failure");
  assert.equal(resumed.status, "applied", JSON.stringify(resumed));
  await pumpTicks();
  assert.ok(started.length > count, "after the explicit resume the message starts");
  assert.deepEqual(errors, [], "no more refusals once resumed");
});

test("a real failure still blocks: an unknown outcome and a failed Run that had a native Turn", async () => {
  const unknownSession = await newSession();
  const unknownMessage = await queueMessage(unknownSession, "must wait (unknown)");
  const unknown = await reserveRun(unknownSession, await startedTask("Unknown outcome"));
  await runtime.beginDispatch(p, unknown.runId);
  await runtime.markRunUnknown(p, unknown.runId, "Lost start reply");
  assert.deepEqual([(await gate(unknownSession)).phase, (await gate(unknownSession)).cause_id], ["blocked", unknown.runId]);
  const turnSession = await newSession();
  const turnMessage = await queueMessage(turnSession, "must wait (failed with a native Turn)");
  const withTurn = await reserveRun(turnSession, await startedTask("Failed after a Turn"));
  await runtime.beginDispatch(p, withTurn.runId);
  await runtime.bindTurn(p, withTurn.runId, { id: `turn-${withTurn.runId}`, status: "running" }, { kind: "startReply", operationId: withTurn.operationId! });
  await uow.transaction(p, async tx => { const current = (await tx.getRuntimeRun(withTurn.runId))!;
    await tx.updateRuntimeRun({ ...current, state: "failed", version: current.version + 1, updatedAt: new Date().toISOString() }, current.version); });
  assert.deepEqual([(await gate(turnSession)).phase, (await gate(turnSession)).cause_id], ["blocked", withTurn.runId]);
  const count = started.length;
  await pumpTicks();
  assert.equal(started.length, count, "neither queued message started");
  assert.equal((await messageState(unknownMessage)).state, "queued"); assert.equal((await messageState(turnMessage)).state, "queued");
  await assertHeldByGate(turnMessage);
  // The unknown Run still occupies its Session, so that message is refused before the gate is asked.
  assert.match(String((await messageState(unknownMessage)).blocked_reason), /^SESSION_BUSY\b/);
});

test("a requested Run without requester authority is rejected once and releases its queued message to the real pump", async () => {
  finishTurns(); await pumpTicks(); errors.length = 0;
  const sessionId = await newSession();
  const messageId = await queueMessage(sessionId, "delivered after the unauthorized Run is rejected");
  const requested = await reserveRun(sessionId, await startedTask("No requester runtime authority"));
  assert.equal(requested.result.status, "applied");
  assert.equal((await run(requested.runId)).state, "requested");
  assert.equal((await messageState(messageId)).state, "queued");

  const runner = new RuntimeRunner({
    runtimeFactory: () => fakeRuntime as never, workflow, trusted: runtime, principals: [lead],
    canWrite: () => true, allowedCwd: async () => true, hasGrant: () => true,
    mayDispatchRun: async () => false,
    requesterAuthorityMissing: async (_run, session) => session.id === sessionId,
  });
  (runner as unknown as { available: boolean }).available = true;
  await runner.pump();

  assert.equal((await run(requested.runId)).state, "failed");
  assert.equal((await run(requested.runId)).nativeTurnId, null);
  assert.equal((await gate(sessionId)).phase, "open");
  errors.length = 0;
  const count = started.length;
  await pumpTicks();
  assert.ok(started.slice(count).some(text => text.includes("delivered after the unauthorized Run is rejected")),
    "the queued message starts after the rejected Run releases the Session");
  assert.notEqual((await messageState(messageId)).state, "queued");
  assert.ok(errors.every(error => (error as { code?: string }).code === "RECOVERY_BLOCKED"),
    "only older Sessions deliberately left blocked by earlier cases are reported");
  finishTurns(); await pumpTicks();
});
