// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { refreshSessionStalls } from "@evoloop/adapter-postgres/session-attention";
import { loadIntegrations } from "../../apps/coordinator/src/configuration.js";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { headSeq, readSchedEvents, readWorkBoard } from "@evoloop/adapter-postgres/work-board";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import { noticeLevelOf, type LeaderNoticeKind } from "@evoloop/contracts/leader-notices";
import type { Principal } from "@evoloop/contracts";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { SchedEventHub } from "../../apps/coordinator/src/work-board/hub.js";
import { createReserveRecipientCheck } from "../../apps/coordinator/src/runtime/recipient-preflight.js";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { createSessionUsability } from "../../apps/coordinator/src/runtime/session-usability.js";
import { type AttentionRecipient, SessionAttentionPump, attentionText, pgSessionAttentionStore, postAttentionMessage, listSessionAttention, openOwnerSessionAttention } from "../../apps/coordinator/src/session-attention/pump.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { acceptanceCapabilityProblemsFor } from "../../apps/coordinator/src/acceptance-relay/capability.js";
import { PreflightError, safePreflightReport } from "../../apps/coordinator/src/runtime/preflight-report.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(url).pathname)) throw new Error("A dedicated evoloop_*_test database is required");

/**
 * Task 6612e287: a Session that cannot start work (no business identity, no native thread) used to show "ready", and every Run sent to it failed
 * before the model started. Real database, real WorkflowService / RuntimeWorkflowService, the real HTTP routes; only the private configuration is a value.
 */
test("a Session without a business identity or native thread is unusable and says why, a Run cannot be reserved on it, a fixed condition makes it usable, and the same cause three times raises one notice", async t => {
  const schema = `unusable_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await migrate(url!, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: url }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const uow = new PostgresUnitOfWork(pool);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash } };
  const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  const projectId = randomUUID(), token = randomUUID() + randomUUID();
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const apply = async (command: Record<string, unknown>) => { const r = await workflow.execute(lead, { projectId, operationId: randomUUID(), ...command } as never); assert.equal(r.status, "applied", JSON.stringify(r)); return r; };
  await apply({ type: "project.create", title: "Unusable sessions" });
  const roleId = randomUUID(), revId = randomUUID();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc) VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, roleId, revId]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc) VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, roleId, revId]);
    await c.query("COMMIT");
  } finally { c.release(); }
  const makeSession = async (sessionId = randomUUID()) => {
    await apply({ type: "runtime.session.reserve", sessionId, roleId, cwd: "/tmp/unusable", authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
    await runtime.beginSessionCreate(projectId, sessionId);
    const saved = (await uow.read(projectId, r => r.getRuntimeSession(sessionId)))!;
    await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId, cwd: "/tmp/unusable", authorizationScope: "project", nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
    return sessionId;
  };
  // Two live Sessions of one Role: a Role's actor can no longer stand for either of them, each needs its own materialCli entry.
  const bound = await makeSession(), unbound = await makeSession();
  const callerActor = (await uow.read(projectId, r => r.getRuntimeSession(bound)))!.actorId;
  type Cfg = { materialCli: Array<{ projectId: string; sessionId?: string; roleId?: string; sessionActorId: string; cliActorId: string }>; roleActors: Array<{ projectId: string; roleId: string; actorId: string }> };
  let config: Cfg = { materialCli: [{ projectId, sessionId: bound, sessionActorId: callerActor, cliActorId: "worker" }], roleActors: [{ projectId, roleId, actorId: "worker" }] };
  let writers = ["worker", "late-worker"];
  const usability = createSessionUsability({ query: (sql, params) => pool.query(sql, params as never[]) as never, config: async () => config, projectWriter: async (_p, a) => writers.includes(a) });
  // The judgement the coordinator uses everywhere; the test can make it fail or say nothing to see that every reader fails closed.
  let judgeMode: "real" | "throws" | "empty" = "real";
  const judge: typeof usability = async (projectId, ids) => { if (judgeMode === "throws") throw new Error("integrations file unreadable"); return judgeMode === "empty" ? new Map() : usability(projectId, ids); };
  const reads = { board: (id: string) => readWorkBoard(pool, id), events: (id: string, q: Parameters<typeof readSchedEvents>[2]) => readSchedEvents(pool, id, q) };
  const hub = new SchedEventHub({ head: id => headSeq(pool, id), read: (id, after, limit) => readSchedEvents(pool, id, { after, limit }) }, 500);
  // Opt-in (EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE + the built workbench): the same real server also serves the workbench, and step 13 reads the page back.
  const playwrightModule = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
  const webRoot = playwrightModule ? (process.env.EVOLOOP_BROWSER_TEST_DIST ?? resolve(import.meta.dirname, "../../apps/workbench/dist")) : undefined;
  const ownerToken = randomUUID() + randomUUID(), operatorToken = randomUUID() + randomUUID();
  const requirementsC = randomUUID(), requirementsToken = randomUUID() + randomUUID();
  const app = await buildServer({ ...(webRoot ? { webRoot } : {}), service: workflow, credentials: [
      { token, actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true },
      { token: ownerToken, actorId: "owner", projectIds: [projectId], identityKind: "human", permissions: ["session","task"] },
      { token: operatorToken, actorId: "operator", projectIds: [projectId], identityKind: "human", permissions: ["session","management","task"] },
      { token: requirementsToken, actorId: "requirements", projectIds: [projectId], sessionIds: [requirementsC], permissions: ["session"] }],
    sessionMessages: new SessionMessageService({ ...deps, grantFor: async () => null }),
    decisionsForMe: async () => ({ items: [], observedAt: new Date().toISOString() }),
    isSessionAttentionOwner: async (project: string, actor: string) => project === projectId && actor === "owner",
    ownerSessionAttention: (project: string, sessionIds?: readonly string[]) => openOwnerSessionAttention(pool, project, sessionIds),
    runtime: { status: () => ({ available: true, error: null, faults: [] }) } as never, listRuntimeModels: async () => ({ status: "available", models: [], error: null, observedAtUtc: new Date().toISOString() }),
    hasRuntimeGrant: () => true, workBoard: { reads, hub, usability: judge }, sessionWork: new SessionObservationService({ uow }), sessionUsability: judge, sessionAttention: (project: string, visibility?: Parameters<typeof listSessionAttention>[2]) => listSessionAttention(pool, project, visibility),
    requireRunRecipient: createReserveRecipientCheck({ uow, loadIntegrations: async () => ({ runtime: { enabled: true, materialCli: config.materialCli as never } }), usability: judge,
      recordRefusal: async (project, session, task, cause) => { await pool.query("SELECT record_session_start_refusal($1,$2,$3,$4)", [project, session, task, cause]); } }) } as never);
  t.after(() => app.close());
  const headers = { authorization: `Bearer ${token}` };
  const board = async (brief = false) => (await app.inject({ url: `/api/projects/${projectId}/work-board${brief ? "?brief=true" : ""}`, headers })).json() as { sessions: Array<any>; graph?: { counts: Record<string, number> } } & { counts?: Record<string, number> };
  const newTask = async (acceptance: boolean) => {
    const taskId = randomUUID();
    await apply({ type: "task.create", taskId, title: acceptance ? "Needs a signer" : "Plain", content: "# T", acceptance: "Done", owner: roleId,
      ...(acceptance ? { consumer: "named-human", acceptanceTarget: "human" } : {}) });
    await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
    return taskId;
  };
  const reserve = async (taskId: string, sessionId: string) => {
    const task = (await uow.read(projectId, r => r.getTask(taskId)))!;
    const response = await app.inject({ method: "POST", url: "/api/commands", headers, payload: { type: "runtime.run.reserve", projectId, operationId: randomUUID(), runId: randomUUID(), taskId, sessionId, expectedVersion: task.version, input: "go" } });
    return { status: response.statusCode, body: response.body };
  };
  const worker: Principal = { actorId: "worker", projectIds: [projectId], permissions: ["task", "document", "session"] };
  /** The normal dispatch path: the Task is assigned to the Session with the signer named, and the Session confirms; only the reservation is left. */
  const assign = async (taskId: string, sessionId: string) => {
    const task = (await uow.read(projectId, r => r.getTask(taskId)))!;
    await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: task.version, target: { kind: "owned", sessionId }, recipientActorId: "worker", expectedVersion: 0, reason: "dispatch" });
    const assignment = (await workflow.getTaskAssignment(lead, projectId, taskId))!;
    const r = await workflow.execute(worker, { projectId, operationId: randomUUID(), type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: task.version,
      evidence: "read", verdict: "confirm", plan: "do it", expectedRevisionId: task.currentRevisionId } as never);
    assert.equal(r.status, "applied", JSON.stringify(r));
  };
  const runs = async () => Number((await pool.query("SELECT count(*)::int n FROM runtime_run WHERE project_id=$1", [projectId])).rows[0].n);

  // 1. The unusable Session says so on the board (full and brief) and is not in the usable set; the bound one is untouched.
  const full = await board();
  const byId = (b: typeof full, id: string) => b.sessions.find(s => s.sessionId === id)!;
  assert.equal(byId(full, bound).usable, true, "a bound Session is usable"); assert.equal(byId(full, bound).unusable, undefined);
  assert.equal(byId(full, unbound).usable, false); assert.equal(byId(full, unbound).state, "ready", "the stored state is unchanged; the board adds the judgement");
  assert.equal(byId(full, unbound).unusable[0].code, "BUSINESS_IDENTITY_UNBOUND"); assert.match(byId(full, unbound).unusable[0].reason, /没有绑定业务身份/);
  assert.equal(full.graph!.counts.unusableSessions, 1);
  const brief = await board(true);
  assert.equal(brief.sessions.find(s => s.id === unbound)!.unusable[0].code, "BUSINESS_IDENTITY_UNBOUND", "the Leader's brief carries the reason");
  assert.equal(brief.sessions.find(s => s.id === bound)!.unusable, undefined);

  // 2. A Run cannot be reserved on it, for any Task: refused at the reservation, no Run row. 
  const needsSigner = await newTask(true), plain = await newTask(false);
  await assign(needsSigner, unbound);
  const before = await runs();
  const refused = await reserve(needsSigner, unbound);
  assert.notEqual(refused.status, 200, refused.body); assert.match(refused.body, /SESSION_UNUSABLE/); assert.match(refused.body, /未创建 Run/); assert.match(refused.body, /没有绑定业务身份/);
  assert.equal(await runs(), before, "no Run was created by the refused reservation");

  // 3. A Session that is not ready (reserved, its native thread never bound) is unusable for every Task. A missing thread record is covered by the unit test:
  // once bound, the thread ID is immutable in the database, so it cannot be removed from a ready Session here.
  const notReady = randomUUID();
  await apply({ type: "runtime.session.reserve", sessionId: notReady, roleId, cwd: "/tmp/unusable", authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  config = { ...config, materialCli: [...config.materialCli, { projectId, sessionId: notReady, sessionActorId: callerActor, cliActorId: "worker" }] };
  const notReadyBoard = byId(await board(), notReady);
  assert.notEqual(notReadyBoard.state, "ready"); assert.equal(notReadyBoard.usable, false); assert.equal(notReadyBoard.unusable[0].code, "SESSION_NOT_READY");
  const beforeNotReady = await runs();
  const notReadyRefusal = await reserve(plain, notReady);
  assert.notEqual(notReadyRefusal.status, 200, notReadyRefusal.body); assert.equal(await runs(), beforeNotReady, "no Run was created");

  // 4. An identity that is not a project writer is not usable either; once it is, the Session is.
  config = { ...config, materialCli: [...config.materialCli, { projectId, sessionId: unbound, sessionActorId: callerActor, cliActorId: "late-worker" }] };
  writers = ["worker"];
  assert.equal(byId(await board(), unbound).unusable[0].code, "BUSINESS_IDENTITY_NOT_WRITER");
  // The identity is fixed to a project writer (the one the Task was dispatched to).
  config = { ...config, materialCli: config.materialCli.map(e => e.sessionId === unbound ? { ...e, cliActorId: "worker" } : e) };

  // 5. Recovery: with the identity bound (and a writer), the same Session is usable and the reservation is no longer refused for it.
  assert.equal(byId(await board(), unbound).usable, true);
  const afterBoard = await board();
  assert.deepEqual(afterBoard.sessions.filter(x => x.usable === false).map(x => x.sessionId), [notReady], "only the Session that is still not ready is unusable"); assert.equal(afterBoard.graph!.counts.unusableSessions, 1);
  const runsBefore = await runs();
  const afterFix = await reserve(needsSigner, unbound);
  assert.equal(afterFix.status, 200, afterFix.body); assert.equal(await runs(), runsBefore + 1, "the Run was reserved normally once the Session could start it");

  // 6. The same cause in a row: one notice at the third, none at the fourth and fifth, a new streak after a completed Run; one failure is not a streak.
  const failInPreflight = async (sessionId: string, code: "RECIPIENT_UNBOUND" | "CLI_ENTRY_UNAVAILABLE") => {
    const taskId = await newTask(false), runId = randomUUID();
    await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: (await uow.read(projectId, r => r.getTask(taskId)))!.version, input: "go" });
    await runtime.rejectDispatch(projectId, runId, safePreflightReport(new PreflightError(code, { kind: "task", id: taskId, revisionId: randomUUID() })).summary);
    await new Promise(done => setTimeout(done, 15)); // terminal Runs are ordered by time
  };
  const notices = async (sessionId: string) => (await pool.query(`SELECT kind, level, source_ref FROM leader_result_notice WHERE project_id=$1 AND source_session_id=$2 AND kind='session_repeated_failure' ORDER BY occurred_at`, [projectId, sessionId])).rows;
  const flaky = await makeSession();
  config = { ...config, materialCli: [...config.materialCli, { projectId, sessionId: flaky, sessionActorId: callerActor, cliActorId: "worker" }] };
  await failInPreflight(flaky, "RECIPIENT_UNBOUND");
  assert.equal(byId(await board(), flaky).usable, true, "one failed start does not make a bound Session unusable: usability is the Session's facts, not its failure history");
  await failInPreflight(flaky, "RECIPIENT_UNBOUND");
  assert.deepEqual(await notices(flaky), [], "two in a row raise nothing");
  await failInPreflight(flaky, "RECIPIENT_UNBOUND");
  const third = await notices(flaky);
  assert.equal(third.length, 1, "the third in a row raises exactly one notice"); assert.equal(third[0].level, noticeLevelOf("session_repeated_failure" as LeaderNoticeKind));
  assert.equal(noticeLevelOf("session_repeated_failure" as LeaderNoticeKind), "immediate");
  await failInPreflight(flaky, "RECIPIENT_UNBOUND"); await failInPreflight(flaky, "RECIPIENT_UNBOUND");
  assert.equal((await notices(flaky)).length, 1, "a longer streak does not repeat the notice");
  // Another cause breaks the streak; a completed Run does too.
  const mixed = await makeSession();
  await failInPreflight(mixed, "RECIPIENT_UNBOUND"); await failInPreflight(mixed, "CLI_ENTRY_UNAVAILABLE"); await failInPreflight(mixed, "RECIPIENT_UNBOUND");
  assert.deepEqual(await notices(mixed), [], "different causes are not the same cause three times");
  const reset = await makeSession();
  await failInPreflight(reset, "RECIPIENT_UNBOUND"); await failInPreflight(reset, "RECIPIENT_UNBOUND");
  const okTask = await newTask(false), okRun = randomUUID();
  await apply({ type: "runtime.run.reserve", runId: okRun, taskId: okTask, sessionId: reset, expectedVersion: (await uow.read(projectId, r => r.getTask(okTask)))!.version, input: "go" });
  await runtime.beginDispatch(projectId, okRun);
  const stored = (await uow.read(projectId, r => r.getRuntimeRun(okRun)))!;
  await runtime.bindTurn(projectId, okRun, { id: `turn-${okRun}` }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, okRun, `turn-${okRun}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
  await new Promise(done => setTimeout(done, 15));
  await failInPreflight(reset, "RECIPIENT_UNBOUND");
  assert.deepEqual(await notices(reset), [], "a completed Run in between starts the count again");

  // ---- Rework (Task 6612e287, acceptance 0eba1d14) ----
  // 7. Every reader says the same: `list sessions`, the Session directory and snapshot, the work board. Bound and usable stay usable.
  const stuck = await makeSession();   // two live Sessions of the Role already: this one has no entry of its own (config has no entry for it)
  const get = async (path: string) => (await app.inject({ url: `/api/projects/${projectId}${path}`, headers })).json() as any;
  const listed = (await get("/runtime/sessions")) as Array<{ id: string; state: string; usable?: boolean; unusable?: Array<{ code: string }> }>;
  const of = (id: string) => listed.find(x => x.id === id)!;
  assert.equal(of(stuck).state, "ready", "the stored lifecycle is unchanged"); assert.equal(of(stuck).usable, false, "list sessions: unusable"); assert.equal(of(stuck).unusable![0]!.code, "BUSINESS_IDENTITY_UNBOUND");
  assert.equal(of(flaky).usable, true, "list sessions: a bound Session is usable");
  const directory = (await get("/session-work?membership=all&limit=50")) as { items: Array<{ key: string; dispatch?: { usable: boolean; reasons: Array<{ code: string }> } }> };
  const dir = (id: string) => directory.items.find(x => x.key === `owned:${id}`)!;
  assert.deepEqual([dir(stuck).dispatch?.usable, dir(stuck).dispatch?.reasons[0]?.code], [false, "BUSINESS_IDENTITY_UNBOUND"], "the Session directory carries the judgement");
  assert.equal(dir(flaky).dispatch?.usable, true);
  const snapshot = await get(`/session-work/${encodeURIComponent(`owned:${stuck}`)}`);
  assert.deepEqual([snapshot.session.dispatch.usable, snapshot.session.dispatch.reasons[0].code], [false, "BUSINESS_IDENTITY_UNBOUND"], "the Session snapshot carries it too");
  assert.equal(byId(await board(), stuck).usable, false, "the work board agrees");

  // 8. FAIL CLOSED: a judgement that throws, or says nothing, makes every reader and the reservation say so instead of letting the Session through.
  for (const mode of ["throws", "empty"] as const) {
    judgeMode = mode;
    const unknown = (await board()).sessions.every(x => x.usable === false && x.unusable[0].code === "USABILITY_UNKNOWN");
    assert.ok(unknown, `${mode}: the board marks every Session unusable (USABILITY_UNKNOWN), not as before`);
    assert.ok(((await get("/runtime/sessions")) as Array<{ usable?: boolean; unusable?: Array<{ code: string }> }>).every(x => x.usable === false && x.unusable![0]!.code === "USABILITY_UNKNOWN"), `${mode}: list sessions`);
    assert.ok((await get("/session-work?membership=all&limit=50")).items.every((x: any) => x.dispatch.usable === false && x.dispatch.reasons[0].code === "USABILITY_UNKNOWN"), `${mode}: directory`);
    const before = await runs(), task = await newTask(true);
    const refusal = await reserve(task, flaky);
    assert.notEqual(refusal.status, 200, refusal.body); assert.match(refusal.body, /SESSION_USABILITY_UNKNOWN/); assert.match(refusal.body, /未创建 Run/);
    assert.equal(await runs(), before, `${mode}: no Run was created`);
  }
  judgeMode = "real";
  assert.equal(byId(await board(), flaky).usable, true, "the judgement is back: the bound Session is usable again");

  // 9. Refusals count like failed starts: three in a row with one cause raise ONE attention item and ONE Leader notice, none more at the fourth and fifth;
  //    a failed start and refusals of the same cause are one streak; another cause starts again.
  const attention = async (sessionId: string) => (await pool.query("SELECT attention_id, cause FROM session_attention WHERE project_id=$1 AND session_id=$2 ORDER BY created_at", [projectId, sessionId])).rows;
  const events = async (sessionId: string) => (await pool.query("SELECT cause, source FROM session_start_event WHERE project_id=$1 AND session_id=$2 ORDER BY seq", [projectId, sessionId])).rows.map(r => `${r.source}:${r.cause}`);
  for (let i = 0; i < 2; i++) assert.equal((await reserve(await newTask(false), stuck)).status !== 200, true);
  assert.deepEqual(await attention(stuck), [], "two refusals are not yet an item");
  assert.equal((await reserve(await newTask(true), stuck)).status !== 200, true);
  const item = await attention(stuck);
  assert.equal(item.length, 1, "the third refusal in a row raises exactly one item"); assert.equal(item[0].cause, "BUSINESS_IDENTITY_UNBOUND");
  assert.equal((await notices(stuck)).length, 1, "and one Leader notice");
  for (let i = 0; i < 2; i++) await reserve(await newTask(false), stuck);
  assert.equal((await attention(stuck)).length, 1); assert.equal((await notices(stuck)).length, 1, "the fourth and fifth refusals add nothing");
  assert.deepEqual((await events(stuck)).slice(0, 3), Array(3).fill("refusal:BUSINESS_IDENTITY_UNBOUND"));
  // A failed start (the preflight said RECIPIENT_UNBOUND) and refusals are the same cause: one failed start + two refusals make the third.
  const mixedCause = await makeSession();
  await failInPreflight(mixedCause, "RECIPIENT_UNBOUND");
  for (let i = 0; i < 2; i++) await reserve(await newTask(false), mixedCause);
  assert.equal((await attention(mixedCause)).length, 1, `a failed start and two refusals of the same cause: ${(await events(mixedCause)).join(",")}`);
  // Another cause in between: not the same cause three times.
  const otherCause = await makeSession();
  await reserve(await newTask(false), otherCause); await reserve(await newTask(false), otherCause);
  config = { ...config, materialCli: [...config.materialCli, { projectId, sessionId: otherCause, sessionActorId: callerActor, cliActorId: "late-worker" }] }; writers = ["worker"];
  await reserve(await newTask(false), otherCause);   // now NOT_WRITER
  assert.deepEqual(await attention(otherCause), [], "UNBOUND, UNBOUND, NOT_WRITER is not one cause three times");
  writers = ["worker", "late-worker"];

  // 10. The item reaches the requirements Session(s): one message each, once; a failing post is kept and retried; nothing to tell is not a crash.
  const requirementsA = await makeSession(), requirementsB = await makeSession();
  const requirement = (sessionId: string): AttentionRecipient => ({ sessionId, actorId: "requirements" });
  const posts: Array<{ to: string; content: string; messageId: string }> = []; let failB = true;
  const pump = new SessionAttentionPump({ store: pgSessionAttentionStore(pool as never), canWrite: () => true, requirementsSessions: async () => [requirementsA, requirementsB].map(requirement),
    post: async (_p, { sessionId: to }, content, messageId) => { if (to === requirementsB && failB) return { ok: false, reason: "MESSAGE_POST_REJECTED:FORBIDDEN" }; posts.push({ to, content, messageId }); return { ok: true }; } });
  await pump.tick();
  const mine = posts.filter(x => x.content.includes(item[0].attention_id));
  assert.deepEqual(mine.map(x => x.to), [requirementsA], "A got it; B's post failed");
  assert.match(mine[0]!.content, /BUSINESS_IDENTITY_UNBOUND/); assert.match(mine[0]!.content, new RegExp(stuck));
  const delivery = (to: string, id = item[0].attention_id) => pool.query("SELECT state, reason FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3", [projectId, id, to]).then(r => r.rows[0]);
  assert.deepEqual([(await delivery(requirementsA)).state, (await delivery(requirementsB)).state], ["posted", "blocked"]); assert.match((await delivery(requirementsB)).reason, /FORBIDDEN/, "the reason is kept");
  failB = false; await pump.tick(); await pump.tick();
  const all = posts.filter(x => x.content.includes(item[0].attention_id));
  assert.deepEqual(all.map(x => x.to).sort(), [requirementsA, requirementsB].sort(), "each requirements Session got exactly one message; the retry reached B, A was not told again");
  assert.equal(new Set(all.map(x => x.messageId)).size, 2);
  const none = new SessionAttentionPump({ store: pgSessionAttentionStore(pool as never), canWrite: () => true, requirementsSessions: async () => [], post: async () => { throw new Error("must not post"); } });
  await assert.doesNotReject(none.tick(), "no requirements Session to tell: nothing posted, no crash");

  // ---- Rework 2 (Task 6612e287, acceptance 3196b5d9) ----
  // 11. No requirements Session: the item is not dropped. A skip row says why (and is readable over HTTP), the Leader's notice is there, and when a
  //     requirements Session appears the item is delivered through the REAL session.message.post command, once.
  const worker2: Principal = { actorId: "worker", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const realPost = (_project: string, { sessionId: to }: AttentionRecipient, content: string, messageId: string, operationId: string) => postAttentionMessage(workflow, worker2, projectId, to, content, messageId, operationId);
  let requirements: string[] = [];
  const skipped: string[] = [];
  const realPump = new SessionAttentionPump({ store: pgSessionAttentionStore(pool as never), canWrite: () => true, requirementsSessions: async () => requirements.map(requirement), post: realPost, onSkipped: (_i, reason) => skipped.push(reason) });
  const mine2 = item[0].attention_id as string;
  await realPump.tick(); const toldOnce = skipped.length; await realPump.tick();
  const skipRow = (await pool.query("SELECT reason FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2", [projectId, mine2])).rows[0];
  assert.match(skipRow.reason, /NO_REQUIREMENTS_SESSION/, "a skip record with its reason is kept, not nothing");
  assert.ok(toldOnce >= 1 && skipped.length === toldOnce, "each item is told to the log once, not every round");
  const readBack = (await get("/session-attention")).items.find((x: any) => x.attentionId === mine2);
  assert.match(readBack.skipped, /NO_REQUIREMENTS_SESSION/, "readable over HTTP"); assert.deepEqual(readBack.deliveries.filter((d: any) => d.recipientSessionId === requirementsA || d.recipientSessionId === requirementsB).map((d: any) => d.state).sort(), ["posted", "posted"], "earlier deliveries are listed too");
  assert.equal((await notices(stuck)).length, 1, "the Leader still has its notice");
  const messagesOf = async (sessionId: string) => (await pool.query("SELECT message_id, content FROM session_message WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows;
  await makeSession(requirementsC);
  // A second item for a Session with no requirements Session at all: use a fresh streak.
  const lonely = await makeSession();
  for (let i = 0; i < 3; i++) await reserve(await newTask(false), lonely);
  const lonelyItem = (await attention(lonely))[0];
  await realPump.tick();
  assert.match((await pool.query("SELECT reason FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2", [projectId, lonelyItem.attention_id])).rows[0].reason, /NO_REQUIREMENTS_SESSION/);
  assert.equal((await messagesOf(requirementsC)).length, 0, "nothing was posted anywhere");
  assert.equal((await notices(lonely)).length, 1, "and the Leader still got its notice");
  requirements = [requirementsC];
  await realPump.tick(); await realPump.tick();
  const delivered = (await messagesOf(requirementsC)).filter(m => m.content.includes(lonelyItem.attention_id));
  assert.equal(delivered.length, 1, `now delivered through the real session.message.post, once: ${JSON.stringify((await pool.query("SELECT recipient_session_id,state,reason FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2", [projectId, lonelyItem.attention_id])).rows)}`);
  assert.match(delivered[0]!.content, new RegExp(lonely));
  assert.equal((await pool.query("SELECT count(*)::int n FROM session_attention_skip WHERE project_id=$1 AND attention_id=$2", [projectId, lonelyItem.attention_id])).rows[0].n, 0, "the skip note is cleared once it is delivered");
  assert.equal((await pool.query("SELECT state FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2 AND recipient_session_id=$3", [projectId, lonelyItem.attention_id, requirementsC])).rows[0].state, "posted");
  // A real post that is refused is kept with its reason (a Session that does not exist for the sender: no write permission).
  const refusedPump = new SessionAttentionPump({ store: pgSessionAttentionStore(pool as never), canWrite: () => true, requirementsSessions: async () => [requirement(requirementsC)],
    post: (_project, { sessionId: to }, content, messageId, operationId) => postAttentionMessage(workflow, { ...worker2, permissions: [] }, projectId, to, content, messageId, operationId) });
  const fourth = await makeSession();
  for (let i = 0; i < 3; i++) await reserve(await newTask(false), fourth);
  await refusedPump.tick();
  const refusedRows = (await pool.query("SELECT state, reason FROM session_attention_delivery WHERE project_id=$1 AND recipient_session_id=$2 AND state<>'posted'", [projectId, requirementsC])).rows;
  assert.equal(refusedRows.length, 1); assert.equal(refusedRows[0].state, "blocked"); assert.match(refusedRows[0].reason, /MESSAGE_POST_REJECTED|POST_FAILED.*session is required/);

  let browserAlertSession: string;
  await t.test("03:52Z lost start receipt, overdue queue, unknown message and disconnected native Session", async () => {
    const threshold = (await loadIntegrations(undefined, { allowedRoots: null })).sessionStallMinutes;
    assert.equal(threshold, 10);
    const blocked = await makeSession(), unknown = await makeSession(), queued = await makeSession(), offline = await makeSession();
    browserAlertSession = offline;
    const started = new Date("2026-12-13T03:52:35.227Z");
    const time = (offset: number) => new Date(started.getTime() + offset);
    const scan = (offset: number, minutes = threshold) => refreshSessionStalls(pool, minutes, null, time(offset));
    async function message(sessionId: string, state: string, stamp = started) {
      const messageId = randomUUID();
      await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
        VALUES($1,$2,$3,'owned',$4,'sender','fixture',$5,1,$6,$6)`, [projectId,messageId,randomUUID(),sessionId,state,stamp]);
      return messageId;
    }
    // Shape of the incident: the processing attempt started 33 seconds earlier, lost its start reply and has no native turn.
    // The following message was queued behind it. Use isolated identifiers and the time of the original gate transition.
    const original = await message(blocked,"unknown");
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','unknown',$6,1,$7,$8)`,
      [projectId,randomUUID(),original,blocked,randomUUID(),"a".repeat(64),time(-33000),started]);
    const follower = await message(blocked,"queued",time(1000));
    await pool.query("UPDATE session_recovery_gate SET phase='open',version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId,blocked]);
    await pool.query("UPDATE session_recovery_gate SET phase='blocked',updated_at=$3,version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId,blocked,started]);
    const unknownId = await message(unknown,"unknown");
    const queuedId = await message(queued,"queued");
    await message(queued,"queued",time(1));
    const offlineId = await message(offline,"queued");
    await pool.query(`INSERT INTO session_native_observation(project_id,session_id,thread_id,connection_id,version,observed_at,last_event_at,freshness,projection)
      VALUES($1,$2,$3,$4,1,$5,$5,'live','{}')`, [projectId,offline,`thread-${offline}`,randomUUID(),started]);
    const inbox = async () => {
      const response = await app.inject({url:`/api/projects/${projectId}/decisions-for-me`,headers:{authorization:`Bearer ${ownerToken}`}});
      assert.equal(response.statusCode,200,response.body);
      return response.json().sessionAttention as Awaited<ReturnType<typeof openOwnerSessionAttention>>;
    };
    const sessions = [blocked,unknown,queued,offline];
    await scan(600000);
    assert.deepEqual((await inbox()).filter(a => sessions.includes(a.sessionId)), []);
    await scan(600001);
    await scan(600002);
    const alerts = (await inbox()).filter(a => sessions.includes(a.sessionId));
    assert.equal(alerts.length, 4);
    for (const [session, id, reason] of [[blocked,original,"恢复闸门被挡住"],[unknown,unknownId,"消息的处理结果待核对"],
      [queued,queuedId,"最早的消息仍在排队"],[offline,offlineId,"消息仍在排队，当前原生连接不可用"]]) {
      const alert = alerts.find(a => a.sessionId === session)!;
      assert.deepEqual([alert.reason,alert.causeMessageId,alert.startedAt],[reason,id,started.toISOString()]);
      assert.ok(alert.nextStep.includes(id!));
    }
    assert.equal((await get("/decisions-for-me")).sessionAttention, undefined, "an agent does not receive the owner's attention list");
    assert.ok(!(await get("/session-attention")).items.some((a: { sessionId: string }) => sessions.includes(a.sessionId)),
      "the legacy history remains readable and hides the new stall incidents");
    const operatorInbox = await app.inject({ url: `/api/projects/${projectId}/decisions-for-me`,
      headers: { authorization: `Bearer ${operatorToken}` } });
    assert.equal(operatorInbox.statusCode, 200, operatorInbox.body);
    assert.equal(operatorInbox.json().sessionAttention, undefined, "management permission alone does not identify the owner");
    const attempts: string[] = [];
    const unreliable = new SessionAttentionPump({store:pgSessionAttentionStore(pool),canWrite:()=>true,requirementsSessions:async()=>[requirement(requirementsC)],
      post: async (...args) => {
        const result = await realPost(...args);
        if (args[2].includes(original)) {
          attempts.push(args[4]);
          if (attempts.length === 1) throw new Error("lost message acknowledgement");
        }
        return result;
      } });
    await unreliable.tick(); await unreliable.tick(); await realPump.tick();
    const received = await app.inject({
      url: `/api/projects/${projectId}/session-work/${encodeURIComponent(`owned:${requirementsC}`)}/messages`,
      headers: { authorization: `Bearer ${requirementsToken}` },
    });
    assert.equal(received.statusCode, 200, received.body);
    const notices = (received.json().items as Array<{ content: string }>).filter(item => item.content.includes(original));
    assert.equal(notices.length, 1);
    for (const part of [blocked,"恢复闸门被挡住",started.toISOString(),original,"work message"]) {
      assert.ok(notices[0]!.content.includes(part));
    }
    assert.equal(attempts.length, 1, "the journal resolves the lost acknowledgement without another send");
    await pool.query("UPDATE session_message SET state='failed',version=version+1,updated_at=$3 WHERE project_id=$1 AND message_id=$2",[projectId,original,time(602000)]);
    await pool.query("UPDATE session_message SET state='cancelled',version=version+1,updated_at=$3 WHERE project_id=$1 AND message_id=$2",[projectId,follower,time(602000)]);
    await pool.query("UPDATE session_recovery_gate SET phase='open',version=version+1,updated_at=$3 WHERE project_id=$1 AND session_id=$2",[projectId,blocked,time(602000)]);
    await scan(602001);
    assert.ok(!(await inbox()).some(a => a.sessionId === blocked));
    const history = await app.inject({url:`/api/projects/${projectId}/session-attention`,headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(history.statusCode,200,history.body);
    assert.ok(history.json().items.find((a: { sessionId: string }) => a.sessionId === blocked)?.resolvedAt);
    const recurrence = await message(blocked,"queued",time(603000));
    await scan(663001,1);
    const next = (await inbox()).find(a => a.sessionId === blocked)!;
    assert.equal(next.causeMessageId,recurrence);
    assert.notEqual(next.id,alerts.find(a => a.sessionId === blocked)!.id);
  });

  async function addLine(sessionId: string) {
    const taskId = randomUUID();
    await apply({ type: "task.create", taskId, title: "Wait in line", content: "# T", acceptance: "Done", owner: roleId });
    return (await apply({ type: "line.append", sessionId, taskId, expectedTaskVersion: 1, reason: "isolated replay" })).entityId;
  }
  async function post(sessionId: string) {
    const messageId = randomUUID();
    await apply({ type: "session.message.post", messageId, target: { kind: "owned", sessionId }, content: "Wait for dispatch" });
    return messageId;
  }
  async function ownerRead(path: string) {
    const response = await app.inject({url:`/api/projects/${projectId}${path}`,headers:{authorization:`Bearer ${ownerToken}`}});
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }
  const ownerAlerts = async (): Promise<Awaited<ReturnType<typeof openOwnerSessionAttention>>> =>
    (await ownerRead("/decisions-for-me")).sessionAttention;

  let browserIdleQueue: { sessionId: string; messageId: string; entryId: string };
  await t.test("idle open Sessions raise the existing attention with both queue identifiers and clear on progress", async () => {
    const mixed = await makeSession(), lineOnly = await makeSession(), messageOnly = await makeSession();
    const gateClosed = await makeSession(), nativeActive = await makeSession(), forBrowser = await makeSession();
    const messageId = await post(mixed), messageOnlyId = await post(messageOnly);
    const queueEntryId = await addLine(mixed), lineOnlyId = await addLine(lineOnly);
    browserIdleQueue = { sessionId: forBrowser, entryId: await addLine(forBrowser), messageId: await post(forBrowser) };
    await post(gateClosed);
    const nativeMessage = await post(nativeActive);
    await pool.query(`INSERT INTO session_native_observation(project_id,session_id,thread_id,connection_id,version,observed_at,last_event_at,freshness,projection)
      VALUES($1,$2,$3,$4,1,now(),now(),'live','{"currentTurn":{"id":"external","status":"inProgress"}}')`,
      [projectId, nativeActive, `thread-${nativeActive}`, randomUUID()]);
    await pool.query(`UPDATE session_recovery_gate SET phase='blocked',version=version+1,updated_at=now()
      WHERE project_id=$1 AND session_id=$2`, [projectId, gateClosed]);

    const { rows } = await pool.query(`SELECT created_at FROM session_message
      WHERE project_id=$1 AND message_id=$2`, [projectId, messageId]);
    const mixedSince = Math.min(new Date(rows[0].created_at).getTime(),
      Date.parse((await workflow.listSessionLineEntries(lead, projectId, mixed))[0]!.appendedAt));
    const scan = (at: number) => refreshSessionStalls(pool, 12, null, new Date(at));
    await scan(mixedSince + 300_000);
    assert.equal((await ownerAlerts()).find(alert => alert.sessionId === mixed), undefined, "five minutes exactly is not overdue");
    const overdue = Date.now() + 300_001;
    await scan(overdue);
    const alerts = await ownerAlerts();
    const alert = alerts.find(item => item.sessionId === mixed)!;
    assert.deepEqual([alert.reason, alert.causeMessageId, alert.causeQueueEntryId], [
      "会话空闲，排队事项超过 5 分钟未开始", messageId, queueEntryId,
    ]);
    assert.equal(alerts.find(item => item.sessionId === lineOnly)?.causeQueueEntryId, lineOnlyId);
    assert.equal(alerts.find(item => item.sessionId === messageOnly)?.causeMessageId, messageOnlyId);
    assert.equal(alerts.find(item => item.sessionId === gateClosed), undefined, "the blocked gate uses its own rule");
    assert.equal(alerts.find(item => item.sessionId === nativeActive), undefined, "a live native Turn counts as work");
    await pool.query(`UPDATE session_native_observation SET version=version+1,projection=$3
      WHERE project_id=$1 AND session_id=$2`, [projectId, nativeActive, JSON.stringify({ currentTurn: {
      id: "external", status: "completed", terminalObservedAt: new Date(overdue).toISOString(),
    } })]);
    await scan(overdue + 1);
    assert.equal((await ownerAlerts()).find(item => item.sessionId === mixed)?.id, alert.id, "one continuing incident");
    const leaderAlert = (await ownerRead("/session-attention")).items.find((item: { attentionId: string }) => item.attentionId === alert.id);
    assert.deepEqual([leaderAlert.sessionId, leaderAlert.causeMessageId, leaderAlert.causeQueueEntryId], [mixed, messageId, queueEntryId]);

    await realPump.tick();
    await realPump.tick();
    const mixedNotices = (await messagesOf(requirementsC)).filter(message => message.content.includes(queueEntryId));
    assert.equal(mixedNotices.length, 1);
    for (const id of [mixed, messageId, queueEntryId]) assert.ok(mixedNotices[0]!.content.includes(id));

    const businessMessages = new SessionMessageService({ ...deps, clock: { now: () => new Date(overdue + 2).toISOString() },
      grantFor: async (message, session) => ({ projectId, sessionId: session.id, senderActorId: message.senderActorId,
        receiverActorId: "worker", receiverRoleId: session.roleId, cwd: session.cwd, enabled: true }) });
    await businessMessages.beginDispatch(projectId, messageId, randomUUID(), randomUUID(), "a".repeat(64));
    assert.ok(!(await ownerAlerts()).some(item => item.sessionId === mixed), "starting work clears the alert before the next scan");
    await scan(overdue + 3);
    const settledAlert = (await ownerRead("/session-attention")).items.find((item: { attentionId: string }) => item.attentionId === alert.id);
    assert.ok(settledAlert.resolvedAt, "the existing outlet retains the original identifiers after resolution");
    await businessMessages.bindTurn(projectId, messageId, { id: "resumed-" + messageId, status: "inProgress" });
    await businessMessages.settle(projectId, messageId, { id: "resumed-" + messageId, status: "completed",
      completedAtUtc: new Date(overdue + 2).toISOString() }, null);
    await scan(overdue + 4);
    assert.ok(!(await ownerAlerts()).some(item => item.sessionId === mixed), "remaining work gets a fresh idle window");
    assert.ok(!(await ownerAlerts()).some(item => item.sessionId === nativeActive), "the completed native Turn starts a fresh idle window");
    await scan(overdue + 300_003);
    const afterIdleWindow = await ownerAlerts();
    const nativeAlert = afterIdleWindow.find(item => item.sessionId === nativeActive);
    assert.equal(nativeAlert?.causeMessageId, nativeMessage);
    assert.equal(nativeAlert?.reason, alert.reason);
    const recurrence = afterIdleWindow.find(item => item.sessionId === mixed)!;
    assert.equal(recurrence.causeQueueEntryId, queueEntryId);
    assert.equal(recurrence.causeMessageId, null);
    assert.notEqual(recurrence.id, alert.id);
  });

  const browserOverlaps: Array<{ sessionId: string; messageId: string; entryId: string; recover(): Promise<void> }> = [];
  for (const { minutes, firstScan, crossesFiveMinutes } of [
    { minutes: 2, firstScan: 121_000, crossesFiveMinutes: true },
    { minutes: 10, firstScan: 661_000, crossesFiveMinutes: false },
  ]) await t.test(`queue overlap keeps the head and the original notice at a ${minutes}-minute threshold`, async () => {
    const sessionId = await makeSession();
    const messageId = await post(sessionId);
    const previousHead = await addLine(sessionId), entryId = await addLine(sessionId);
    await apply({ type: "line.move", entryId, expectedVersion: 1, direction: "forward" });
    const entries = await workflow.listSessionLineEntries(lead, projectId, sessionId);
    assert.deepEqual(entries.map(entry => entry.id), [entryId, previousHead]);
    const { rows: [message] } = await pool.query("SELECT created_at FROM session_message WHERE project_id=$1 AND message_id=$2",
      [projectId, messageId]);
    const since = message.created_at.getTime();
    const scan = (elapsed: number) => refreshSessionStalls(pool, minutes, null, new Date(since + elapsed));
    const current = async () => (await ownerAlerts()).filter(alert => alert.sessionId === sessionId);
    const attempts: string[] = [];
    const pump = () => new SessionAttentionPump({ store: pgSessionAttentionStore(pool), canWrite: () => true,
      requirementsSessions: async () => [requirement(requirementsC)], onError: error => { throw error; },
      post: async (...args) => {
        if (args[2].includes(sessionId)) attempts.push(args[4]);
        return realPost(...args);
      },
    });
    await scan(firstScan);
    const initial = await current();
    assert.equal(initial.length, 1);
    const original = initial[0]!;
    assert.equal(original.reason, "最早的消息仍在排队");
    if (crossesFiveMinutes) assert.equal(original.causeQueueEntryId, undefined, "the ordinary notice comes first");
    await pump().tick();
    const notice = async () => (await messagesOf(requirementsC)).filter(item => item.content.includes(sessionId));
    const beforeNotices = await notice();
    assert.equal(beforeNotices.length, 1);
    const receipt = async () => (await pool.query(`SELECT d.*,j.command_hash,j.result AS receipt FROM session_attention_delivery d
      JOIN operation_journal j USING(project_id,operation_id) WHERE d.project_id=$1 AND d.attention_id=$2`,
      [projectId, original.id])).rows;
    const beforeReceipt = await receipt();
    assert.equal(beforeReceipt.length, 1);
    assert.equal(beforeReceipt[0].state, "posted");
    assert.equal(beforeReceipt[0].message_id, beforeNotices[0].message_id);
    assert.ok(beforeReceipt[0].attempted_at);
    assert.equal(beforeReceipt[0].receipt.status, "applied");
    assert.deepEqual(attempts, [beforeReceipt[0].operation_id]);

    if (crossesFiveMinutes) {
      await scan(300_000);
      assert.equal((await current())[0]?.causeQueueEntryId, undefined);
      await scan(300_001);
    }
    const active = await current();
    assert.deepEqual(active.map(alert => [alert.id, alert.sessionId, alert.causeMessageId, alert.causeQueueEntryId]),
      [[original.id, sessionId, messageId, entryId]], "the same incident includes the actual head");
    if (crossesFiveMinutes) {
      const head = (await workflow.listSessionLineEntries(lead, projectId, sessionId))[0]!;
      await apply({ type: "line.move", entryId, expectedVersion: head.version, direction: "back" });
      await scan(300_002);
      assert.deepEqual((await current()).map(alert => [alert.id, alert.causeQueueEntryId]), [[original.id, previousHead]]);
      const moved = (await workflow.listSessionLineEntries(lead, projectId, sessionId))[1]!;
      await apply({ type: "line.move", entryId, expectedVersion: moved.version, direction: "forward" });
      await scan(300_003);
    }
    const sendItem = (await pgSessionAttentionStore(pool).open(7)).find(item => item.attentionId === original.id);
    assert.equal(attentionText(sendItem!), beforeNotices[0].content, "workbench context does not change the original notice body");
    await pump().tick();
    assert.deepEqual(await receipt(), beforeReceipt);
    assert.deepEqual(await notice(), beforeNotices);
    assert.deepEqual(attempts, [beforeReceipt[0].operation_id]);

    const recover = async () => {
      const elapsed = 662_000;
      const messages = new SessionMessageService({ ...deps, clock: { now: () => new Date(since + elapsed).toISOString() },
        grantFor: async (message, session) => ({ projectId, sessionId: session.id, senderActorId: message.senderActorId,
          receiverActorId: "worker", receiverRoleId: session.roleId, cwd: session.cwd, enabled: true }) });
      await messages.beginDispatch(projectId, messageId, randomUUID(), randomUUID(), "a".repeat(64));
      assert.deepEqual(await current(), [], "work starting removes the current alert");
      await scan(elapsed + 1);
      await pump().tick();
      await pump().tick();
      const history = (await ownerRead("/session-attention")).items.find((alert: { attentionId: string }) => alert.attentionId === original.id);
      assert.ok(history?.resolvedAt);
      assert.deepEqual([history.causeMessageId, history.causeQueueEntryId], [messageId, entryId]);
      assert.deepEqual(await receipt(), beforeReceipt);
      assert.deepEqual(await notice(), beforeNotices);
      assert.deepEqual(attempts, [beforeReceipt[0].operation_id], "recovery never sends another notice for the original");
    };
    if (playwrightModule) browserOverlaps.push({ sessionId, messageId, entryId, recover });
    else await recover();
  });

  // 12. The capacity view (`work acceptance`), run for real: an unbound Session carries the reasons and is not ready for acceptance, a bound one is.
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [], canWrite: () => false, leaderSession: async () => null, qualify: async () => null,
    boundRecipient: async () => "worker", capabilities: acceptanceCapabilityProblemsFor({ usability: judge, executionAuthority: async () => true, senderAuthorized: async () => true,
      config: async () => ({ boundRecipient: async () => "worker", messageGrant: () => true }) }) });
  const capacity = (await relay.capacity(lead, projectId)) as Array<{ sessionId: string; missingCapabilities: string[]; readyForAcceptance: boolean }>;
  const cap = (id: string) => capacity.find(x => x.sessionId === id)!;
  assert.ok(cap(stuck).missingCapabilities.includes("BUSINESS_IDENTITY_UNBOUND"), `capacity reads back the reason: ${JSON.stringify(cap(stuck).missingCapabilities)}`); assert.equal(cap(stuck).readyForAcceptance, false);
  assert.ok(!cap(flaky).missingCapabilities.some(code => code.startsWith("BUSINESS_IDENTITY") || code === "USABILITY_UNKNOWN"), "a bound Session has no usability problem");
  judgeMode = "throws";
  assert.ok(((await relay.capacity(lead, projectId)) as typeof capacity).every(x => x.missingCapabilities.includes("USABILITY_UNKNOWN") || x.missingCapabilities.includes("SESSION_NOT_READY")), "a failing judgement is a capacity problem too");
  judgeMode = "real";

  // 13. The workbench page itself, against this real server (no fixture): the page shows 不可用 and the reason for the unbound Session, not 空闲 or 就绪,
  // and the bound Session still reads as free. Only when a browser is available (CI sets the module path; locally see the Task report).
  if (playwrightModule) {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const { chromium } = (await import(pathToFileURL(playwrightModule).href)).default;
    const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
    t.after(() => browser.close());
    const stuckTitle = (await get(`/session-work/${encodeURIComponent(`owned:${stuck}`)}`)).session.title as string;
    const flakyTitle = (await get(`/session-work/${encodeURIComponent(`owned:${flaky}`)}`)).session.title as string;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    // This Role's Sessions have no current assignment, so the directory files them under 历史与待归类; open the Session itself and read its page.
    await page.goto(`${base}/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${stuck}`)}`);
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("button", { name: /历史与待归类/ }).click();
    await page.getByText(/不可用 · /).first().waitFor({ timeout: 30000 }).catch(async (e: Error) => { throw new Error(`${e.message}\nPAGE: ${(await page.locator("body").innerText()).slice(0, 2500)}`); });
    const body = await page.locator("body").innerText();
    assert.match(body, /不可用 · 没有绑定业务身份/, `the Session's own page says 不可用 and why: ${body.slice(0, 1200)}`);
    assert.ok(!/空闲/.test(await page.locator("section[aria-label=正在做]").innerText()), "the current-work badge does not say 空闲");
    const nav = await page.locator("body").innerText();
    assert.ok(/不可用/.test(nav), "the directory entry of the Session says 不可用");
    if (process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR}/real-unusable-session-page.png`, fullPage: true });
    await page.goto(`${base}/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${flaky}`)}`);   // the token lives in page memory only
    await page.getByLabel("访问令牌").fill(token); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.locator("section[aria-label=正在做]").waitFor({ timeout: 30000 }).catch(async (e: Error) => { throw new Error(`${e.message}\nPAGE: ${(await page.locator("body").innerText()).slice(0, 2500)}`); });
    assert.ok(!/不可用/.test(await page.locator("section[aria-label=正在做]").innerText()), "the bound Session's page is unchanged");
    if (process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR}/real-bound-session-page.png`, fullPage: true });

    await page.goto(`${base}/p/${projectId}/overview#waiting-runtime`);
    await page.getByLabel("访问令牌").fill(ownerToken); await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByText("消息仍在排队，当前原生连接不可用", { exact: true }).waitFor();
    assert.ok(await page.locator(`a[href*="${browserAlertSession!}"]`).count() > 0, "the owner's reminder links to its Session");
    const { sessionId, messageId, entryId } = browserIdleQueue!;
    const idleAlert = page.getByText("会话空闲，排队事项超过 5 分钟未开始", { exact: true }).filter({ visible: true });
    const link = idleAlert.and(page.locator(`a[href*="${sessionId}"]`));
    await link.waitFor();
    const alertRow = page.locator("li[data-waiting-row=runtime]").filter({ has: link });
    await alertRow.getByRole("button", { name: /展开详情/ }).click();
    await alertRow.getByText("来源与完整标识", { exact: true }).click();
    for (const id of [sessionId, messageId, entryId]) await alertRow.getByText(id, { exact: true }).waitFor();
    if (process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR)
      await alertRow.screenshot({ path: `${process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR}/idle-queue-attention.png` });
    for (const overlap of browserOverlaps) {
      const row = page.locator("li[data-waiting-row=runtime]").filter({
        has: page.getByRole("link", { name: "最早的消息仍在排队", exact: true }).and(page.locator(`a[href*="${overlap.sessionId}"]`)),
      });
      await row.getByRole("button", { name: /展开详情/ }).click();
      await row.getByText("来源与完整标识", { exact: true }).click();
      for (const id of [overlap.sessionId, overlap.messageId, overlap.entryId]) await row.getByText(id, { exact: true }).waitFor();
      if (process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR)
        await row.screenshot({ path: `${process.env.EVOLOOP_UNUSABLE_SCREENSHOT_DIR}/overlap-${overlap.sessionId}.png` });
    }
    for (const overlap of browserOverlaps) await overlap.recover();
    if (browserOverlaps.length) {
      await page.reload();
      await page.getByLabel("访问令牌").fill(ownerToken);
      await page.getByRole("button", { name: "进入", exact: true }).click();
      await page.getByText("消息仍在排队，当前原生连接不可用", { exact: true }).waitFor();
      for (const overlap of browserOverlaps)
        assert.equal(await page.locator(`li[data-waiting-row=runtime] a[href*="${overlap.sessionId}"]`).count(), 0);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
});
