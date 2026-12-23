/**
 * A service of one's own to try the client against: a real coordinator on a real PostgreSQL, a stand-in for the Codex program, and made-up data twice the
 * size of the largest instance (15 agents, 600 tasks with 300 under way, 2000 documents, one chat of 20,000 items, one with Turns of 400 steps), and a second small project.
 *   node --import tsx apps/desktop/scripts/stand/stand.ts up|stop|start|down <directory outside the repository>
 * `up` makes and fills it (some minutes), `stop` and `start` are for the coordinator alone, `down` stops everything and deletes the directory.
 * EVOLOOP_PG_BIN_DIR is a PostgreSQL 18 bin directory. The address is printed; the tokens are only in <directory>/tokens.json.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { start as startDatabase, stop as stopDatabase } from "../../../../scripts/ops/test-pg.mjs";

const repository = fileURLToPath(new URL("../../../..", import.meta.url)), [, , action, where] = process.argv;
if (!action || !where || resolve(where).startsWith(resolve(repository) + sep)) throw new Error("stand.ts up|stop|start|down <directory outside the repository>");
const root = resolve(where), binDir = process.env.EVOLOOP_PG_BIN_DIR ?? "", at = (name: string) => join(root, name), wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const secret = (name: string, value: unknown) => writeFileSync(at(name), JSON.stringify(value, null, 2), { mode: 0o600 });
const read = <T,>(name: string): T => JSON.parse(readFileSync(at(name), "utf8")) as T;
interface Stand { origin: string; port: number; database: string; pid: number | null; projects: string[] }
const owner = "项目所有者", leader = "统筹", model = "gpt-6-sol", scope = "project";

async function start(): Promise<void> {
  const stand = read<Stand>("stand.json"), log = openSync(at("coordinator.log"), "a");
  const child = spawn(process.execPath, [join(repository, "apps/coordinator/dist/main.js")], { cwd: at("work"), detached: true, stdio: ["ignore", log, log],
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR, EVOLOOP_DATABASE_URL: stand.database, EVOLOOP_AUTH_FILE: at("tokens.json"), EVOLOOP_INTEGRATIONS_FILE: at("integrations.json"),
      EVOLOOP_BLOB_ROOT: at("blobs"), EVOLOOP_PORT: String(stand.port) } });
  child.unref();
  secret("stand.json", { ...stand, pid: child.pid });
  for (let tries = 0; ; tries += 1) {
    if (await fetch(`${stand.origin}/health`).then(reply => reply.ok, () => false)) return;
    if (child.exitCode !== null || tries > 300) throw new Error(`the coordinator did not start; see ${at("coordinator.log")}`);
    await wait(100);
  }
}
async function stop(): Promise<void> {
  const stand = read<Stand>("stand.json"), alive = () => { try { process.kill(stand.pid!, 0); return true; } catch { return false; } };
  if (!stand.pid || !alive()) return;
  process.kill(stand.pid, "SIGTERM");
  for (let tries = 0; alive(); tries += 1) { if (tries === 100) process.kill(stand.pid, "SIGKILL"); await wait(100); }
  secret("stand.json", { ...stand, pid: null });
}

/** Sends one command; anything but `applied` stops the filling. */
async function command(token: string, projectId: string, payload: Record<string, unknown>): Promise<Record<string, any>> {
  const { origin } = read<Stand>("stand.json");
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ projectId, operationId: randomUUID(), ...payload }) });
  const result = await reply.json() as Record<string, any>;
  if (result.status !== "applied") throw new Error(`${payload.type}: ${JSON.stringify(result).slice(0, 600)}`);
  return result;
}
async function many(count: number, make: (n: number) => Promise<unknown>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (next < count) await make(next++); }));
}
const now = new Date().toISOString(), soon = new Date(Date.now() + 14 * 864e5).toISOString();
const proposal = (title: string, firstTaskId: string, projectId: string) => ({ title, roleClass: "business", templateKey: "functional-development", goal: `${title}：做完并回报结果。`, independentResponsibility: "在本职责内自己判断。", ownerScope: "试用",
  inputs: ["任务"], writableAssets: ["文档"], deliverables: ["交付"], triggers: ["收到任务"], workflow: "读任务，做完，登记。", handoffBoundary: "跨职责的交给统筹。",
  evidence: ["backlog", "effect", "cost"].map(kind => ({ kind, observation: "造的数据。", sourceRef: `project:${projectId}`, observedAtUtc: now })),
  alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "造的数据。", estimatedCost: "低" })),
  firstTaskId, baseline: "无", expectedEffect: "有人承接。", costLimit: "无", trialDays: 14, reviewAtUtc: soon, exitCriteria: "两周后看。" });

async function up(): Promise<void> {
  if (existsSync(at("stand.json"))) throw new Error(`${root} is in use: stop it with "down" first`);
  for (const dir of ["", "database", "blobs", "work", "codex"]) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
  const { url } = await startDatabase({ root: at("database"), name: "stand", worktree: repository, branch: undefined, binDir });
  execFileSync(process.execPath, [join(repository, "apps/coordinator/dist/migrate.js")], { env: { ...process.env, EVOLOOP_DATABASE_URL: url }, stdio: "ignore" });
  const port = await new Promise<number>(done => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); }); });
  const [big, small] = [randomUUID(), randomUUID()], projects = [big, small], permissions = ["task", "document", "session", "management"];
  const names = ["统筹", "开发甲", "开发乙", "开发丙", "独立体验", "复盘", "群助手", "需求", "设计", "文档", "发布", "巡检", "数据", "客服", "增长"];
  const agents = names.map((name, n) => ({ name, projectId: big, sessionId: randomUUID(), cwd: at(`work/${n === 0 ? "talk-20000" : n === 1 ? "steps-8000" : `talk-${300 + n * 40}`}-${n}`) }));
  agents.push(...["统筹", "群助手"].map((name, n) => ({ name, projectId: small, sessionId: randomUUID(), cwd: at(`work/talk-300-small-${n}`) })));
  for (const { cwd } of agents) mkdirSync(cwd, { recursive: true });
  const key = () => randomBytes(24).toString("hex"), tokens = { owner: key(), leader: key(), other: key(), small: key() };
  secret("tokens.json", [{ token: tokens.owner, actorId: owner, projectIds: projects, permissions, identityKind: "human", decisions: true }, { token: tokens.leader, actorId: leader, projectIds: projects, permissions, identityKind: "agent", decisions: true },
    { token: tokens.other, actorId: "另一个人", projectIds: [big], permissions, identityKind: "human", decisions: true },
    { token: tokens.small, actorId: "只看小项目的人", projectIds: [small], permissions, identityKind: "human", decisions: true }]);
  const program = at("codex/codex");
  writeFileSync(program, `#!/bin/sh\nexport EVOLOOP_STAND_STATE='${at("codex")}'\nexec '${process.execPath}' '${join(repository, "apps/desktop/scripts/stand/codex.mjs")}' "$@"\n`, { mode: 0o755 });
  const integrations = (roles: Map<string, string>) => secret("integrations.json", {
    runtime: { enabled: true, executable: program, protocolVersion: "0.170.0", protocolCheck: "surface", minimumVersion: "0.170.0", codexHome: at("codex"),
      grants: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, actorId: leader, roleId: roles.get(agent.sessionId), authorizationScope: scope, cwd: agent.cwd, model }] : []),
      // So the stand-in can ask a question with options. This file is the stand's own; whether a real instance turns it on is its owner's call.
      nativeUserInput: true, nativeUserInputRoles: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, roleId: roles.get(agent.sessionId) }] : []) },
    sessionMessages: { enabled: true, pollIntervalMs: 500, grants: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, sessionId: agent.sessionId, senderActorId: owner, receiverActorId: leader, receiverRoleId: roles.get(agent.sessionId), cwd: agent.cwd, enabled: true }] : []) },
    residentQueue: { enabled: true, roleActors: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, roleId: roles.get(agent.sessionId), actorId: leader }] : []), actionGrants: [] },
    directInputs: { enabled: true, grants: agents.map(agent => ({ projectId: agent.projectId, sessionId: agent.sessionId, senderActorId: owner, canSteer: true, canStart: true })) },
  });
  integrations(new Map());
  secret("stand.json", { origin: `http://127.0.0.1:${port}`, port, database: url, pid: null, projects } satisfies Stand);
  await start();

  const send = (projectId: string, payload: Record<string, unknown>) => command(tokens.owner, projectId, payload), roles = new Map<string, string>(), tasks = projects.map(() => randomUUID());
  const task = (projectId: string, title: string, roleId: string, taskId: string = randomUUID()) =>
    send(projectId, { type: "task.create", affectsInterface: false, taskId, title, content: `## 目标\n${title}\n\n造的数据，用来试客户端。\n\n关闭后下一步：无`, acceptance: "能打开。", owner: roleId, completionBoundary: "delivered", noStageReason: "造的数据，不属于哪个阶段。" });
  for (const agent of agents) {
    const roleId = randomUUID(), n = projects.indexOf(agent.projectId);
    if (agent.name === leader) {
      // The first Role of a project comes with the project; the first Task needs it.
      const { operationId } = await send(agent.projectId, { type: "project.create", title: ["示例项目", "另一个项目"][n] });
      const { firstTaskId: _none, ...first } = proposal(agent.name, "", agent.projectId);
      await send(agent.projectId, { type: "role.bootstrap", roleId, projectCreateOperationId: operationId, proposal: { ...first, roleClass: "system", templateKey: "lead" }, reason: "造的数据" });
      await task(agent.projectId, "第一件事", roleId, tasks[n]);
      roles.set(agent.sessionId, roleId);
      continue;
    }
    const { version = 1 } = await send(agent.projectId, { type: "role.propose", roleId, proposal: proposal(agent.name, tasks[n]!, agent.projectId) });
    await send(agent.projectId, { type: "role.decide", roleId, expectedVersion: version, decision: "accept-trial", reason: "造的数据" });
    roles.set(agent.sessionId, roleId);
  }
  integrations(roles);
  await stop(); await start();
  for (const agent of agents) await command(tokens.leader, agent.projectId, { type: "runtime.session.reserve", sessionId: agent.sessionId, roleId: roles.get(agent.sessionId), cwd: agent.cwd, authorizationScope: scope, model });
  // Saying something straight into a Turn asks for the Role and its Session to know each other, which needs the Session to be there.
  const get = (path: string) => fetch(`${read<Stand>("stand.json").origin}/api/projects/${path}`, { headers: { authorization: `Bearer ${tokens.owner}` } }).then(reply => reply.json()) as Promise<any>;
  for (const projectId of projects) for (let tries = 0; !(await get(`${projectId}/work-board`)).sessions.every((session: { state: string }) => session.state === "ready"); tries += 1) { if (tries > 300) throw new Error("the Sessions did not start"); await wait(100); }
  for (const { name, projectId, sessionId } of agents) {
    const roleId = roles.get(sessionId)!, found = await get(`${projectId}/roles/${roleId}`);
    await send(projectId, { type: "role.bindSession", roleId, expectedVersion: found.role?.version ?? found.version, sessionId, note: "造的数据" });
    // Every resident agent has a seat, so its chat is the seat's.
    const reply = await fetch(`${read<Stand>("stand.json").origin}/api/projects/${projectId}/seats`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
      body: JSON.stringify({ operationId: randomUUID(), seatId: randomUUID(), roleId, name, sessionId, reason: "造的数据" }) });
    if (!reply.ok) throw new Error(`seat ${name}: ${await reply.text()}`);
  }
  const lead = roles.get(agents[0]!.sessionId)!;
  await many(599, async n => {
    const taskId = randomUUID();
    await task(big, `第 ${n + 1} 件事：${["把导出改对", "补一条验收", "看一遍旧数据", "写给新人的说明"][n % 4]}`, lead, taskId);
    if (n < 300) await send(big, { type: "task.start", taskId, expectedVersion: 1, reason: "造的数据" });
  });
  await many(2000, n => send(big, { type: "document.create", documentId: randomUUID(), title: `第 ${n + 1} 篇`, body: `# 第 ${n + 1} 篇\n\n${"造的正文，占一点地方。\n\n".repeat(5 + n % 60)}` }));
  await many(12, n => command(tokens.leader, n < 8 ? big : small, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: owner, subject: `第 ${n + 1} 个要你定的事`, question: "要不要这么做？", options: ["要", "不要"], ...(n < 8 ? { sessionId: agents[n]!.sessionId } : {}) }));
  secret("agents.json", agents);
}

if (action === "up") { await up(); console.log(`${read<Stand>("stand.json").origin}  (tokens: ${at("tokens.json")})`); }
else if (action === "start") await start();
else if (action === "stop") await stop();
else if (action === "down") { if (existsSync(at("stand.json"))) await stop(); stopDatabase({ root: at("database"), name: "stand", binDir }); rmSync(root, { recursive: true, force: true }); }
else throw new Error(`unknown: ${action}`);
