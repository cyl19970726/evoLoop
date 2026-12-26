// Shared setup for the Flow integration tests (dedicated PostgreSQL only): one project whose seats all share one trial
// Role, real ready Sessions, a team revision naming them, a Flow applied through the CLI's manifest reader, and the
// engine paths a Task takes: first Delivery, check tick, observations, a real rework cycle through the Session line.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { type AcceptanceRoute, cancelStaleAcceptance, listFlowRecipients } from "@evoloop/adapter-postgres/acceptance-queue";
import { RuntimeWorkflowService, WorkflowService, type WorkflowDependencies } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import type { Principal } from "@evoloop/contracts";
import { tickAcceptanceQueue } from "../../apps/coordinator/src/acceptance-relay/automatic.js";
import { mergeAcceptanceRoutes } from "../../apps/coordinator/src/acceptance-relay/flow-routes.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { SessionLinePump } from "../../apps/coordinator/src/session-line/pump.js";
import { readManifest } from "../../apps/cli/src/team-manifest.js";
import { projectPlan, projectProblems, readProjectDirectory, type AppliedState } from "../../apps/cli/src/project-manifest.js";
import { seedSealingWorkerSubmission } from "../../packages/adapter-postgres/test/signed-worker-fixture.js";

export type Seat = { name: string; actorId: string };

async function copyDirectory(t: TestContext, from: string, patch: (text: string) => string): Promise<string> {
  const to = await mkdtemp(join(tmpdir(), "project-dir-"));
  t.after(() => rm(to, { recursive: true, force: true }));
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(from, rel), { withFileTypes: true })) {
      const path = join(rel, entry.name);
      if (entry.isDirectory()) { await mkdir(join(to, path)); await walk(path); }
      else await writeFile(join(to, path), patch(await readFile(join(from, path), "utf8")));
    }
  };
  await walk("");
  return to;
}
export type ConditionResult = { number: number; result: "passed" | "notChecked" } | { number: number; result: "failed"; reason: string };

export async function flowProject(t: TestContext, options: { seats: Seat[]; leader: string; flowFile: URL; patchFlow?: (text: string) => string;
  /** Identities besides `owner` that count as the Leader's, as when the Session line is controlled by the Leader's own identity. */
  leaderActors?: string[];
  /** Who may nominate, asked as the coordinator asks it. Absent: `owner` and `leaderActors`. */
  nominator?: NonNullable<WorkflowDependencies["reviewNominatorClass"]>;
  /** Extra team.yml fields (channels, notices), given the seats' actor IDs. */
  teamExtra?: (actorOf: (seat: string) => string) => Record<string, unknown>;
  /** The check before work is given out, as the coordinator wires it. Absent: not looked at. */
  capabilityGate?: NonNullable<WorkflowDependencies["capabilityGate"]>;
  /** The identity that decides for the project (private `projectOwners`), able to answer decision requests. Absent: none configured. */
  projectOwner?: string } | { directory: URL; leader: string }) {
  const database = process.env.TEST_DATABASE_URL;
  assert.ok(database);
  const schema = "flow_" + randomUUID().replaceAll("-", "").slice(0, 16);
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const scratch = await mkdtemp(join(tmpdir(), "flow-"));
  t.after(async () => {
    await pool.end();
    await rm(scratch, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: database });
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const uow = new PostgresUnitOfWork(pool), hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const businessActors = new Map<string, string>();
  const boss = "projectOwner" in options ? options.projectOwner : undefined;
  const deps = { uow, ...("capabilityGate" in options && options.capabilityGate ? { capabilityGate: options.capabilityGate } : {}),
    ...(boss ? { projectOwner: async () => boss, decisionRequestRecipients: [] as Principal[] } : {}), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
    sessionLineBusinessActor: async (_: string, sessionId: string) => businessActors.get(sessionId) ?? null,
    // The identity file: every seat's identity is a registered project member once its Session exists.
    memberRegistered: async (_: string, actorId: string) => [...businessActors.values()].includes(actorId),
    // The Leader's identity is the one that may nominate a Task for architecture review.
    reviewNominatorClass: "nominator" in options && options.nominator ? options.nominator : async (_: string, actorId: string) => actorId === "owner" || "leaderActors" in options && options.leaderActors?.includes(actorId) ? "leader" as const : null };
  const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
  // A directory is copied with each Role's review date moved inside its trial from today, as a real file would be written.
  const review = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const dir = "directory" in options ? await readProjectDirectory(await copyDirectory(t, fileURLToPath(options.directory),
    text => text.replace(/reviewAtUtc: '[^']*'/g, `reviewAtUtc: '${review}'`))) : null;
  // A directory's synthetic IDs are used as they are: every test has its own schema.
  const projectId = dir?.projectId ?? randomUUID(), roleId = randomUUID(), roleRevisionId = randomUUID();
  const principal = (actorId: string, permissions: Principal["permissions"] = ["task", "document", "session"]): Principal =>
    ({ actorId, projectIds: [projectId], permissions, decisions: true });
  if (boss) deps.decisionRequestRecipients!.push({ ...principal(boss), decisionSubject: `local:${boss}` });
  const owner = principal("owner", ["task", "document", "session", "management"]);
  // The Session line's controller and the Flow check sender: engine identities, never the Leader's.
  const lineDispatcher = principal("line-dispatcher", ["task", "document", "session", "management"]);
  const checkSender = principal("flow-dispatcher", ["task", "session", "document"]);
  /** `written`: as the command entry runs it, so a message in it may nominate. */
  const run = async (command: Record<string, unknown>, as: Principal, written = false) =>
    workflow.execute(as, { projectId, operationId: randomUUID(), ...command } as never, [], undefined, undefined, written)
    .catch(error => ({ status: "rejected" as const, code: (error as { code?: string }).code ?? "ERROR", message: String(error) }));
  const apply = async (command: Record<string, unknown>, as: Principal = owner) => {
    const result = await run(command, as);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result as { status: "applied"; revisionId?: string };
  };
  const refuse = async (command: Record<string, unknown>, as: Principal = owner) => {
    const result = await run(command, as);
    assert.equal(result.status, "rejected", JSON.stringify(result));
    return result as { code: string; message: string };
  };

  const createOperationId = randomUUID();
  await apply({ type: "project.create", title: "Flow", operationId: createOperationId });
  const actors: Record<string, Principal> = {}, sessions: Record<string, string> = {};
  /** A real ready Session of a seat, reserved by the seat's own identity (identities and Sessions are made outside YAML). */
  const reserveSeat = async (name: string, actor: Principal, seatRole: string, id: string = randomUUID()) => {
    await apply({ type: "runtime.session.reserve", sessionId: id, roleId: seatRole, cwd: `/tmp/flow-${id}`,
      authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" }, actor);
    await runtime.beginSessionCreate(projectId, id);
    const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(id)))!;
    await runtime.bindSession(projectId, id, { owner: "evoloop-codex-app-server", projectId, sessionId: id, roleId: seatRole, cwd: saved.cwd,
      authorizationScope: "project", nativeThreadId: `thread-${id}`, nativeSessionId: `native-${id}`,
      resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
        executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
    businessActors.set(id, actor.actorId);
    actors[name] = actor;
    sessions[name] = id;
  };
  /** What the project has applied, as `project plan` reads it over HTTP. */
  const appliedState = async (): Promise<AppliedState> => uow.read(projectId, async reader => ({
    roles: (await reader.listRoles(100)).items, roleSettings: await reader.roleSettings?.current() ?? [],
    team: await reader.team?.current().then(t => t ? { version: t.version, spec: t.spec } : null) ?? null, flows: await reader.flows?.current() ?? [] }));
  /** One `project plan` and `project apply` pass: the steps it applied, and the refusal it stopped at, if any. */
  const applyDirectory = async () => {
    const state = await appliedState();
    assert.deepEqual(projectProblems(dir!.files, state), []);
    const plan = projectPlan(dir!.files, state, { createOperationId });
    const applied: string[] = [];
    for (const step of plan.steps) {
      const result = await run(step.command(randomUUID()) as never, owner);
      if (result.status !== "applied") return { plan, applied, stopped: { step: `${step.label} ${step.path}`, code: (result as { code: string }).code } };
      applied.push(`${step.label} ${step.path}`);
    }
    return { plan, applied, stopped: null };
  };
  if (!("directory" in options)) {
  const seed = await pool.connect();
  try {
    await seed.query("BEGIN");
    await seed.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','owner',now(),now()+interval '1 day',now())`, [projectId, roleId, roleRevisionId]);
    await seed.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'owner','trial',now(),now()+interval '1 day')`, [projectId, roleId, roleRevisionId]);
    await seed.query("COMMIT");
  } finally { seed.release(); }

  for (const seat of options.seats) await reserveSeat(seat.name, seat.name === options.leader ? owner : principal(seat.actorId), roleId);
  // team.configure has its own tests and checks registered signers; write the revision the way it would be stored.
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())", [projectId,
    { members: options.seats.map(s => ({ name: s.name, roleId, actorId: actors[s.name]!.actorId, sessionId: sessions[s.name] })), routes: [],
      ...options.teamExtra?.(seat => actors[seat]!.actorId) }]);

  const file = join(scratch, "flow.yml");
  const text = (await readFile(options.flowFile, "utf8")).replace(/^projectId: .*$/m, `projectId: ${projectId}`);
  await writeFile(file, options.patchFlow ? options.patchFlow(text) : text);
  const manifest = await readManifest(file, "flow");
  assert.equal((await workflow.execute(owner, manifest.command(randomUUID()))).status, "applied");
  }

  const task = async (taskId: string) => (await uow.read(projectId, reader => reader.getTask(taskId)))!;
  const createTask = async (fields: Record<string, unknown> = {}) => {
    const taskId = randomUUID();
    await apply({ type: "task.create", taskId, title: "Change", content: "Make the fixed change.", acceptance: "1. The change works.",
      owner: roleId, kind: "implementation", ...fields });
    return taskId;
  };
  /** What a Delivery may set besides the defaults: its PR, its commit (default: a commit of its own), its evidence. */
  type DeliveryFields = { artifactRef?: string; artifactRevision?: string; technicalEvidence?: string };
  const deliver = async (taskId: string, runId: string, author: string, fields: DeliveryFields = {}) => {
    const operationId = randomUUID(), version = (await task(taskId)).version;
    const intent = { artifactRef: `fixture:${runId}`, artifactRevision: hash(runId).slice(0, 40), contentHash: hash(runId), technicalResult: "passed" as const,
      technicalEvidence: `#999 ${runId.slice(0, 8)} focused tests`, reason: "Record the change", ...fields };
    await seedSealingWorkerSubmission(pool, projectId, taskId, runId, actors[author]!.actorId, operationId, version, intent);
    const result = await apply({ type: "delivery.record", operationId, taskId, runId, expectedVersion: version, ...intent }, actors[author]);
    return result.revisionId!;
  };
  const finishRun = async (runId: string) => {
    await runtime.beginDispatch(projectId, runId);
    const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
    await runtime.bindTurn(projectId, runId, { id: `turn-${runId}` }, { kind: "startReply", operationId: stored.operationId });
    await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "Fixed result", { completedAtUtc: new Date().toISOString() });
  };
  /** The author's first Run and Delivery, started directly (the line entry is appended and removed, as a Leader would). */
  const firstDelivery = async (taskId: string, author: string, fields: DeliveryFields = {}) => {
    await apply({ type: "line.append", sessionId: sessions[author], taskId, expectedTaskVersion: (await task(taskId)).version, reason: "Author's line" }, lineDispatcher);
    const entry = (await workflow.listSessionLineEntries(owner, projectId, sessions[author]!)).find(item => item.taskId === taskId)!;
    await apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Run directly" }, lineDispatcher);
    await apply({ type: "task.start", taskId, expectedVersion: (await task(taskId)).version, reason: "Start" }, lineDispatcher);
    const runId = randomUUID();
    await apply({ type: "runtime.run.reserve", runId, taskId, sessionId: sessions[author], expectedVersion: (await task(taskId)).version, input: "Do it." }, lineDispatcher);
    await finishRun(runId);
    return { runId, deliveryId: await deliver(taskId, runId, author, fields) };
  };

  const messages = new SessionMessageService({ ...deps, grantFor: async (item, session) => ({
    projectId, sessionId: session.id, senderActorId: item.senderActorId, receiverRoleId: session.roleId,
    receiverActorId: businessActors.get(session.id)!, cwd: session.cwd, maxTurns: 10, enabled: true }) });
  /** Settle every queued message of one Session as a completed turn, as the Session's runtime would. */
  const settleMessages = async (sessionId: string) => {
    for (const m of (await messages.pending(projectId, 100)).filter(m => m.target.kind === "owned" && m.target.sessionId === sessionId)) {
      const turn = randomUUID();
      await messages.beginDispatch(projectId, m.id, randomUUID(), randomUUID(), hash("test admission"));
      await messages.bindTurn(projectId, m.id, { id: turn, status: "inProgress" });
      await messages.settle(projectId, m.id, { id: turn, status: "completed", completedAtUtc: deps.clock.now() }, "Received");
    }
  };
  /** What a check Session's runtime does with queued check messages whose Delivery has been handled: cancel them. */
  const withdrawStale = async (seat: string) => {
    for (const m of (await messages.pending(projectId, 100)).filter(m => m.target.kind === "owned" && m.target.sessionId === sessions[seat]))
      await cancelStaleAcceptance(pool, projectId, m.id);
  };
  /** A returned Delivery's rework entry run the way the Session line runs it: confirmation, acknowledgement, Run, Delivery. */
  const reworkDelivery = async (taskId: string, author: string, fields: DeliveryFields = {}) => {
    const pump = new SessionLinePump({ workflow, credentials: async () => [lineDispatcher], enabled: async () => true, canWrite: () => true,
      pollIntervalMs: 1000, onError: error => { throw error; }, recipientActorId: async () => actors[author]!.actorId, retryBackoffMs: () => 0 });
    const before = new Set((await uow.read(projectId, reader => reader.listRuntimeRuns(taskId))).map(r => r.id));
    await pump.tick();
    await pump.tick();
    await settleMessages(sessions[author]!);
    const assignment = (await workflow.getTaskAssignment(owner, projectId, taskId))!;
    await apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: assignment.version, expectedTaskVersion: (await task(taskId)).version,
      evidence: "Read the fixed Task and the returned observation", verdict: "confirm", plan: "Correct it in the original Session",
      expectedRevisionId: (await task(taskId)).currentRevisionId }, actors[author]);
    for (let i = 0; i < 4; i++) await pump.tick();
    const runs = (await uow.read(projectId, reader => reader.listRuntimeRuns(taskId))).filter(r => !before.has(r.id));
    assert.equal(runs.length, 1, "the line starts exactly one rework Run");
    await finishRun(runs[0]!.id);
    return { runId: runs[0]!.id, deliveryId: await deliver(taskId, runs[0]!.id, author, fields) };
  };

  /** One acceptance-queue tick with routes from the team's Sessions and the Flow sender, as the coordinator builds them,
   * plus any old private automaticAcceptance routes. */
  let lastRelay: AcceptanceRelayService | null = null;
  const tickChecks = async (legacy: AcceptanceRoute[] = []) => {
    const merged = mergeAcceptanceRoutes({ flow: await listFlowRecipients(pool), legacy,
      senders: [{ projectId, sender: checkSender.actorId }], leaderSenders: [] });
    const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [checkSender],
      canWrite: () => true, leaderSession: async () => sessions[options.leader]!, qualify: async () => null, capabilities: async () => [] });
    lastRelay = relay;
    await tickAcceptanceQueue({ pool, workflow, relay, routes: async () => merged.routes, canWrite: () => true,
      principals: async () => [checkSender], qualify: async () => null });
    return merged;
  };
  const queue = async (deliveryId: string) => (await pool.query(`SELECT check_id,recipient,state FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=$2 ORDER BY check_id`, [projectId, deliveryId])).rows as { check_id: string; recipient: string; state: string }[];
  const observe = (seat: string, taskId: string, deliveryId: string, result: "used" | "notUsed" | "failed", conditionResults?: ConditionResult[]) =>
    apply({ type: "observation.record", taskId, deliveryId, observer: actors[seat]!.actorId, observerKind: "agent", result,
      evidence: `${seat} checked the fixed Delivery`, reason: result,
      // A pass names every condition: the fixtures' Tasks have one unless a test passes its own list.
      ...(conditionResults ? { conditionResults } : result === "used" ? { conditionResults: [{ number: 1, result: "passed" as const }] } : {}) }, actors[seat]);
  const closeCommand = async (taskId: string, deliveryId: string) => ({ type: "task.close", taskId, deliveryId,
    expectedVersion: (await task(taskId)).version, acceptanceResult: "met", acceptanceEvidence: "every check used", reason: "done" });
  const notices = async (kind?: string) => (await pool.query(`SELECT kind,level,source_actor_id,source_ref AS ref FROM leader_result_notice
    WHERE project_id=$1 ${kind ? "AND kind=$2" : ""} ORDER BY occurred_at,kind`, kind ? [projectId, kind] : [projectId])).rows;
  /** Every Session message of the project: who sent it to which Session. */
  const sessionMessages = async () => (await pool.query("SELECT session_id,sender_actor_id,context_task_id FROM session_message WHERE project_id=$1 ORDER BY created_at",
    [projectId])).rows as { session_id: string; sender_actor_id: string; context_task_id: string | null }[];

  /** Directory mode: the seats of the directory's team, each reserved by its own identity (the Leader's with decision rights). */
  const reserveMembers = async () => {
    const team = (dir!.files.find(f => f.kind === "team")!.manifest.intent as { spec: { members: Array<{ name: string; actorId: string; roleId: string; sessionId?: string }> } }).spec;
    for (const m of team.members) if (m.sessionId)
      await reserveSeat(m.name, m.name === options.leader ? principal(m.actorId, ["task", "document", "session", "management"]) : principal(m.actorId), m.roleId, m.sessionId);
  };
  /** `work acceptance mine` › direct, as one seat reads it. Needs one `tickChecks` before. */
  const mine = async (seat: string) => (await lastRelay!.mineDirect(actors[seat]!, projectId)).items as Array<Record<string, unknown>>;
  return { pool, uow, workflow, runtime, mine, decider: deps.decisionRequestRecipients?.[0] ?? null, projectId, roleId, owner, lineDispatcher, checkSender, actors, sessions, run, apply, refuse, task, reserveSeat, principal,
    createTask, finishRun, firstDelivery, reworkDelivery, tickChecks, queue, observe, closeCommand, notices, sessionMessages, settleMessages, withdrawStale,
    appliedState, applyDirectory, reserveMembers, createOperationId };
}
