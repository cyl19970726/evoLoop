/**
 * A service of one's own to try the client against: a real coordinator on a real PostgreSQL, a stand-in for the Codex program, and made-up data twice the
 * size of the largest instance (15 agents, 600 tasks with 300 under way, 2000 documents, one chat of 20,000 items, one with Turns of 400 steps), and a second small project.
 *   node --import tsx apps/desktop/scripts/stand/stand.ts up|stop|start|down|info|set|pr <directory outside the repository>
 * `up` makes and fills it (some minutes), `stop` and `start` are for the coordinator alone (`stop --hard` kills it), `down` stops everything the
 * stand started and deletes the directory. `up --own` makes the small one for trying coding Sessions: a repository of its own and three agents,
 * no mass of data. README.md says what can be tried in it, `--real`, which puts the real Codex there in place of the stand-in, and `--claude`,
 * which makes the seats Claude.
 * EVOLOOP_PG_BIN_DIR is a PostgreSQL 18 bin directory. The address is printed; the tokens are only in <directory>/tokens.json.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { start as startDatabase, stop as stopDatabase } from "../../../../scripts/ops/test-pg.mjs";
import { makeLookTree, makePrograms, makeRepository, type Repository } from "./repo.ts";
import { SCENES } from "./scenes.mjs";
import { note, same, startedAt } from "./pids.mjs";
import { makeRealEngine, realEngine } from "./real.ts";
import { claudeEngine, makeClaudeEngine, rounds } from "./claude.ts";
import { directoryOf, end, inside, marker, survey } from "./sweep.ts";

const repository = fileURLToPath(new URL("../../../..", import.meta.url)), [, , action, where, ...options] = process.argv;
const usage = "stand.ts up|stop|start|down|info|set|pr <directory outside the repository> [--own [--real --gateway <url> [--model <name>] [--codex <path>]] | --claude <config directory> [--model <name>] [--closed <port,port>] [--seats a,b,c] [--edit <name>] | --hard | name=value | merged|closed <number> | checks <number> none|running|failed|passed|conflict|unknown]";
if (!action || !where || resolve(where).startsWith(resolve(repository) + sep)) throw new Error(usage);
/** The nearest part that exists, resolved, and the rest. */
function resolved(path: string): string {
  const whole = resolve(path);
  return existsSync(whole) ? realpathSync(whole) : whole === dirname(whole) ? whole : join(resolved(dirname(whole)), basename(whole));
}
/** Resolved, so that what a process calls its directory compares equal (/tmp is /private/tmp here). */
const root = resolved(where), binDir = process.env.EVOLOOP_PG_BIN_DIR ?? "", at = (name: string) => join(root, name), wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const secret = (name: string, value: unknown) => writeFileSync(at(name), JSON.stringify(value, null, 2), { mode: 0o600 });
const read = <T,>(name: string): T => JSON.parse(readFileSync(at(name), "utf8")) as T;
interface Stand { origin: string; port: number; database: string; pid: number | null; started?: string | null; projects: string[]; own?: Repository & { othersPort: number }; model?: string;
  /** With `--claude`: the seats and where each works. */
  seats?: { name: string; cwd: string; edits: boolean }[] }
const owner = "项目所有者", model = "gpt-6-sol", scope = "project";

async function start(): Promise<void> {
  const stand = read<Stand>("stand.json"), log = openSync(at("coordinator.log"), "a");
  // In a stand with a repository the coordinator finds the stand's own `gh` first, and no login of this machine's `gh`.
  const own = stand.own ? { PATH: `${at("bin")}:${process.env.PATH}`, GH_CONFIG_DIR: at("gh"), EVOLOOP_STAND: root } : { PATH: process.env.PATH };
  const child = spawn(process.execPath, [join(repository, "apps/coordinator/dist/main.js")], { cwd: at("work"), detached: true, stdio: ["ignore", log, log],
    env: { ...own, HOME: root, TMPDIR: process.env.TMPDIR, EVOLOOP_DATABASE_URL: stand.database, EVOLOOP_AUTH_FILE: at("tokens.json"), EVOLOOP_INTEGRATIONS_FILE: at("integrations.json"),
      EVOLOOP_BLOB_ROOT: at("blobs"), EVOLOOP_PORT: String(stand.port) } });
  child.unref();
  const started = startedAt(child.pid!);
  note(root, child.pid!, "协调服务", started);
  secret("stand.json", { ...stand, pid: child.pid, started });
  for (let tries = 0; ; tries += 1) {
    if (await fetch(`${stand.origin}/health`).then(reply => reply.ok, () => false)) return;
    if (child.exitCode !== null || tries > 300) throw new Error(`the coordinator did not start; see ${at("coordinator.log")}`);
    await wait(100);
  }
}
async function stop(hard = false): Promise<void> {
  const stand = read<Stand>("stand.json");
  if (!stand.pid || !isCoordinator(stand)) return;
  // While it still runs, what it started can be told by its parent. Written down now, `down` can prove it later.
  for (const one of survey(root).own) note(root, one.pid, one.why, one.started);
  process.kill(stand.pid, hard ? "SIGKILL" : "SIGTERM");
  for (let tries = 0; same(stand.pid, stand.started); tries += 1) { if (tries === 100) process.kill(stand.pid, "SIGKILL"); await wait(100); }
  secret("stand.json", { ...stand, pid: null, started: null });
}

/**
 * A process id is used again, and every instance on this machine runs a command of the same name. So it is this stand's coordinator only when it
 * started at the moment written down, its directory is inside the stand, and it is that program.
 */
function isCoordinator({ pid, started }: Stand): boolean {
  if (!pid || !same(pid, started) || !inside(root, directoryOf(pid))) return false;
  try { return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)]).toString().includes(join("apps", "coordinator", "dist", "main.js")); } catch { return false; }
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
const proposal = (title: string, firstTaskId: string, projectId: string, workflow = "读任务，做完，登记。", ownerScope = "导出和报表这一块") => ({ title, roleClass: "business", templateKey: "functional-development", goal: `${title}：做完并回报结果。`, independentResponsibility: "在本职责内自己判断。", ownerScope,
  inputs: ["任务"], writableAssets: ["文档"], deliverables: ["交付"], triggers: ["收到任务"], workflow, handoffBoundary: "跨职责的交给统筹。",
  evidence: ["backlog", "effect", "cost"].map(kind => ({ kind, observation: "造的数据。", sourceRef: `project:${projectId}`, observedAtUtc: now })),
  alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "造的数据。", estimatedCost: "低" })),
  firstTaskId, baseline: "无", expectedEffect: "有人承接。", costLimit: "无", trialDays: 14, reviewAtUtc: soon, exitCriteria: "两周后看。" });

async function up(asked: boolean, options: string[]): Promise<void> {
  if (existsSync(at("stand.json"))) throw new Error(`${root} is in use: stop it with "down" first`);
  if (options.includes("--claude") && options.includes("--real")) throw new Error("--claude and --real are two engines: give one");
  if (!options.includes("--claude") && ["--seats", "--edit", "--closed"].some(name => options.includes(name))) throw new Error("--seats, --edit and --closed go with --claude");
  const claude = options.includes("--claude") ? claudeEngine(repository, root, options) : null;
  const real = options.includes("--real") ? await realEngine(options) : null, own = asked || !!real || !!claude, used = claude?.model ?? real?.model ?? model;
  const seated = claude?.names ?? ["统筹", "开发甲", "开发乙"], leader = seated[0]!;
  // `down` deletes this directory, so it may only be one the stand made or an empty one.
  if (existsSync(root) && readdirSync(root).length) throw new Error(`${root} is not empty`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(at(marker), "A stand made by apps/desktop/scripts/stand/stand.ts. `stand.ts down` deletes this directory.\n");
  for (const dir of ["database", "blobs", "work", "codex"]) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
  const { url } = await startDatabase({ root: at("database"), name: "stand", worktree: repository, branch: undefined, binDir });
  execFileSync(process.execPath, [join(repository, "apps/coordinator/dist/migrate.js")], { env: { ...process.env, EVOLOOP_DATABASE_URL: url }, stdio: "ignore" });
  const port = await new Promise<number>(done => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); }); });
  const [big, small] = [randomUUID(), randomUUID()], projects = [big, small], permissions = ["task", "document", "session", "management"];
  // The programs go in after the repository: the refusing hook belongs in the remote it makes. A model is told how a change gets in and online.
  const made = own ? makeRepository(root, claude ? { "AGENTS.md": `# 在这个仓库里干活\n\n- 改动开分支，推上去，用 \`gh pr create\` 开 PR，用 \`gh pr merge\` 合。\n- 测试：\`npm test\`。\n- 合进 \`main\` 以后跑 \`deploy\` 才算上线。正在线上的那一份在 \`${at("online")}\`：要用线上的东西，用那里的。\n` } : {}) : null;
  if (made) makePrograms(root);
  const names = own ? seated : ["统筹", "开发甲", "开发乙", "开发丙", "独立体验", "复盘", "群助手", "需求", "设计", "文档", "发布", "巡检", "数据", "客服", "增长"];
  // With a repository, two of the seats work in working trees of it, so there is real code to change before anybody can open a Session of their own.
  // With `--claude` one seat has the branch of its own and every other one a checkout that only looks.
  const directory = (n: number) => made && claude ? (names[n] === claude.edit ? made.worktrees.seat : makeLookTree(root, made.path, `seat-${n}`))
    : made && n ? [made.worktrees.seat, made.worktrees.look][n - 1]! : at(`work/${n === 0 ? (own ? "talk-30" : "talk-20000") : n === 1 ? "steps-8000" : `talk-${300 + n * 40}`}-${n}`);
  const agents = names.map((name, n) => ({ name, projectId: big, sessionId: randomUUID(), cwd: directory(n) }));
  agents.push(...(own ? [leader] : [leader, "群助手"]).map((name, n) => ({ name, projectId: small, sessionId: randomUUID(), cwd: at(`work/talk-${own ? 30 : 300}-small-${n}`) })));
  for (const { cwd } of agents) mkdirSync(cwd, { recursive: true });
  const key = () => randomBytes(24).toString("hex"), tokens = { owner: key(), leader: key(), other: key(), small: key(), notices: key(), sessions: key() };
  // With `--claude` every seat is somebody of its own to the service, and the last one that neither leads nor edits tries what others deliver.
  const seatTokens = new Map(seated.map((name, n) => [name, n ? key() : tokens.leader])), notices = "系统通知";
  const tester = claude ? seated.slice(1).filter(name => name !== claude.edit).at(-1) : undefined;
  secret("tokens.json", [{ token: tokens.owner, actorId: owner, projectIds: projects, permissions, identityKind: "human", decisions: true }, { token: tokens.leader, actorId: leader, projectIds: projects, permissions, identityKind: "agent", decisions: true },
    { token: tokens.other, actorId: "另一个人", projectIds: [big], permissions, identityKind: "human", decisions: true },
    { token: tokens.small, actorId: "只看小项目的人", projectIds: [small], permissions, identityKind: "human", decisions: true },
    ...claude ? [...seated.slice(1).map(name => ({ token: seatTokens.get(name), actorId: name, projectIds: [big], permissions: ["task", "document", "session"], identityKind: "agent" })),
      { token: tokens.notices, actorId: notices, projectIds: [big], permissions: ["session"], identityKind: "agent" },
      { token: tokens.sessions, actorId: "自己开的会话", projectIds: [big], permissions: ["session"], identityKind: "agent" }] : []]);
  // The database takes anybody who reaches it, and can run programs: a seat does not.
  const engine = claude ? makeClaudeEngine(root, repository, { ...claude, closed: [...claude.closed, Number(new URL(url).port)] }, { origin: `http://127.0.0.1:${port}`,
    seats: agents.map(agent => ({ sessionId: agent.sessionId, projectId: agent.projectId, token: seatTokens.get(agent.name)! })), others: { projectId: big, token: tokens.sessions } }) : null;
  const program = engine?.executable ?? at("codex/codex");
  const codexHome = real ? makeRealEngine(root, program, real).codexHome : at("codex");
  if (!real && !claude) writeFileSync(program, `#!/bin/sh\nexport EVOLOOP_STAND_STATE='${at("codex")}'\n${own ? `export PATH='${at("bin")}':"$PATH"\n` : ""}exec '${process.execPath}' '${join(repository, "apps/desktop/scripts/stand/codex.mjs")}' "$@"\n`, { mode: 0o755 });
  // The stand-in does no harm where a real one would need a cage to look at a Session's copy in (`review`).
  // It can only pass the surface check; the real program passes the exact one, which asking a question with options needs.
  /** Who signs for this seat: with `--claude` the seat itself, else the one identity of all seats. */
  const signs = (agent: { name: string; projectId: string }) => claude && agent.projectId === big ? agent.name : leader;
  const seat = (name: string | undefined) => agents.find(agent => agent.projectId === big && agent.name === name);
  /** What makes one seat's work reach the next without anybody passing it on. A real instance turns each of these on by itself. */
  const teamwork = (roles: Map<string, string>) => !engine ? {} : {
    projectOwners: [{ projectId: big, actorId: owner }],
    ...roles.size ? {
      ...tester ? { automaticAcceptance: [{ projectId: big, sessionId: seat(tester)!.sessionId, recipient: tester, sender: leader }] } : {},
      leaderResultNotices: { enabled: true, targets: [{ projectId: big, sessionId: seat(leader)!.sessionId, receiverRoleId: roles.get(seat(leader)!.sessionId), receiverActorId: leader, senderActorId: notices }] },
    } : {},
  };
  const integrations = (roles: Map<string, string>) => secret("integrations.json", {
    ...teamwork(roles),
    runtime: { enabled: true, ...(claude ? { provider: "claude", claude: { executable: program, configRoot: claude.config, maxTurns: rounds.steps, maxConcurrentTurns: rounds.atOnce } }
        : { executable: program, protocolVersion: "0.170.0", ...(real ? { protocolCheck: "exact" } : { protocolCheck: "surface", minimumVersion: "0.170.0", review: { codex: program } }), codexHome }),
      // The second is for the owner, without which stopping a Turn that is under way is refused.
      grants: agents.flatMap(agent => roles.has(agent.sessionId) ? [leader, owner].map(actorId => ({ projectId: agent.projectId, actorId, roleId: roles.get(agent.sessionId), authorizationScope: scope, cwd: agent.cwd, model: used })) : []),
      // So the stand-in can ask a question with options (Codex only). This file is the stand's own; whether a real instance turns it on is its owner's call.
      ...engine ? { materialCli: agents.filter(agent => agent.projectId === big && roles.has(agent.sessionId)).map(agent => ({ projectId: big, sessionId: agent.sessionId, sessionActorId: leader, cliActorId: agent.name, command: engine.cli(agent.sessionId) })) }
        : { nativeUserInput: true, nativeUserInputRoles: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, roleId: roles.get(agent.sessionId) }] : []) } },
    // The owner may speak to every seat; with `--claude` the seats also speak to each other, and the notices of results reach the first.
    sessionMessages: { enabled: true, pollIntervalMs: 500, grants: agents.flatMap(agent => !roles.has(agent.sessionId) ? []
      : [owner, ...claude && agent.projectId === big ? [...seated, ...agent.name === leader ? [notices] : []].filter(name => name !== agent.name) : []]
        .map(senderActorId => ({ projectId: agent.projectId, sessionId: agent.sessionId, senderActorId, receiverActorId: signs(agent), receiverRoleId: roles.get(agent.sessionId), cwd: agent.cwd, enabled: true }))) },
    residentQueue: { enabled: true, roleActors: agents.flatMap(agent => roles.has(agent.sessionId) ? [{ projectId: agent.projectId, roleId: roles.get(agent.sessionId), actorId: signs(agent) }] : []), actionGrants: [] },
    directInputs: { enabled: true, grants: agents.map(agent => ({ projectId: agent.projectId, sessionId: agent.sessionId, senderActorId: owner, canSteer: true, canStart: true })) },
    // Sessions of one's own, as an instance with no projectOwners offers them: the entry itself names the owner.
    ...made ? { ownSessions: { projects: [{ projectId: big, actorId: leader, ownerActorId: owner, root: at("own-worktrees"), terminal: true,
      repositories: [{ id: "app", name: "示例仓库", path: made.path, defaultBranch: made.defaultBranch, prepare: [at("bin/prepare")] }],
      models: [{ model: used, name: used, runtime: claude ? "claude" : "codex", default: true }] }] } } : {},
  });
  integrations(new Map());
  // A service that belongs to nobody's working tree, for what must be refused.
  const others = made ? await elsewhere() : 0;
  secret("stand.json", { origin: `http://127.0.0.1:${port}`, port, database: url, pid: null, projects, ...(real || claude ? { model: used } : {}), ...(made ? { own: { ...made, othersPort: others } } : {}),
    ...(claude ? { seats: agents.filter(agent => agent.projectId === big).map(({ name, cwd }) => ({ name, cwd, edits: name === claude.edit })) } : {}) } satisfies Stand);
  await start();

  const send = (projectId: string, payload: Record<string, unknown>) => command(tokens.owner, projectId, payload), roles = new Map<string, string>(), tasks = projects.map(() => randomUUID());
  const task = (projectId: string, title: string, roleId: string, taskId: string = randomUUID()) =>
    send(projectId, { type: "task.create", affectsInterface: false, taskId, title, content: `## 目标\n${title}\n\n造的数据，用来试客户端。\n\n关闭后下一步：无`, acceptance: "能打开。", owner: roleId, completionBoundary: "delivered", noStageReason: "造的数据，不属于哪个阶段。" });
  // The scope is part of the notice each seat is sent. A --claude stand may have another scene laid over it (flower.ts), so it names no business.
  const scopeOf = claude ? "试用" : undefined;
  for (const agent of agents) {
    const roleId = randomUUID(), n = projects.indexOf(agent.projectId);
    if (agent.name === leader) {
      // The first Role of a project comes with the project; the first Task needs it.
      const { operationId } = await send(agent.projectId, { type: "project.create", title: ["示例项目", "另一个项目"][n] });
      const { firstTaskId: _none, ...first } = proposal(agent.name, "", agent.projectId, undefined, scopeOf);
      await send(agent.projectId, { type: "role.bootstrap", roleId, projectCreateOperationId: operationId, proposal: { ...first, roleClass: "system", templateKey: "lead" }, reason: "造的数据" });
      await task(agent.projectId, "第一件事", roleId, tasks[n]);
      roles.set(agent.sessionId, roleId);
      continue;
    }
    const way = claude && agent.projectId === big ? `改代码的是${claude.edit}${tester ? `，试别人交付的是${tester}` : ""}。读任务，做完，登记。` : undefined;
    const { version = 1 } = await send(agent.projectId, { type: "role.propose", roleId, proposal: proposal(agent.name, tasks[n]!, agent.projectId, way, scopeOf) });
    await send(agent.projectId, { type: "role.decide", roleId, expectedVersion: version, decision: "accept-trial", reason: "造的数据" });
    roles.set(agent.sessionId, roleId);
  }
  integrations(roles);
  await stop(); await start();
  for (const agent of agents) await command(tokens.leader, agent.projectId, { type: "runtime.session.reserve", sessionId: agent.sessionId, roleId: roles.get(agent.sessionId), cwd: agent.cwd, authorizationScope: scope, model: used });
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
  // No filler with `--claude`: a model would take it for work to do.
  await many(claude ? 0 : own ? 3 : 599, async n => {
    const taskId = randomUUID();
    await task(big, `第 ${n + 1} 件事：${["把导出改对", "补一条验收", "看一遍旧数据", "写给新人的说明"][n % 4]}`, lead, taskId);
    if (n < 300) await send(big, { type: "task.start", taskId, expectedVersion: 1, reason: "造的数据" });
  });
  await many(claude ? 0 : own ? 3 : 2000, n => send(big, { type: "document.create", documentId: randomUUID(), title: `第 ${n + 1} 篇`, body: `# 第 ${n + 1} 篇\n\n${"造的正文，占一点地方。\n\n".repeat(5 + n % 60)}` }));
  await many(own ? 0 : 12, n => command(tokens.leader, n < 8 ? big : small, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: owner, subject: `第 ${n + 1} 个要你定的事`, question: "要不要这么做？", options: ["要", "不要"], ...(n < 8 ? { sessionId: agents[n]!.sessionId } : {}) }));
  secret("agents.json", agents);
}

/** Starts a server in a directory of the stand that is no working tree, and says its port. */
async function elsewhere(): Promise<number> {
  const home = at("elsewhere"), out = openSync(at("elsewhere.log"), "a");
  mkdirSync(join(home, "web"), { recursive: true });
  writeFileSync(join(home, "web", "checkout.html"), "<!doctype html><meta charset=utf-8><title>别人的服务</title><h1>别人的服务：客户端不该连得到这里</h1>");
  const child = spawn(process.execPath, [fileURLToPath(new URL("server.mjs", import.meta.url))], { cwd: home, detached: true, stdio: ["ignore", out, out], env: { PATH: process.env.PATH } });
  child.unref();
  note(root, child.pid!, "不属于工作树的服务");
  for (let tries = 0; tries < 100; tries += 1) { const port = /127\.0\.0\.1:(\d+)/.exec(readFileSync(at("elsewhere.log"), "utf8"))?.[1]; if (port) return Number(port); await wait(50); }
  throw new Error("the other service did not start");
}

function info(): void {
  const stand = read<Stand>("stand.json"), own = stand.own;
  if (!own) return console.log(`${stand.origin}  (tokens: ${at("tokens.json")})`);
  console.log(`服务 ${stand.origin}  令牌在 ${at("tokens.json")}（第一个是项目所有者）`);
  console.log(`仓库 ${own.path}（默认分支 ${own.defaultBranch}，远端 ${own.remote}）
${stand.seats ? stand.seats.map(seat => `${seat.name}的目录 ${seat.cwd}（${seat.edits ? `能改，${own.branches.seat}` : "只看，游离检出"}）`).join("\n")
    : `开发甲的工作树 ${own.worktrees.seat}（${own.branches.seat}）；开发乙的 ${own.worktrees.look}（只看，游离检出）`}
线上那一份 ${own.online}，合并以后跑 ${at("bin/deploy")} 才换
分支：空闲 ${own.branches.free}；已在别处检出 ${own.branches.checkedOut}（${own.worktrees.elsewhere}）；只在远端 ${own.branches.remoteOnly}；本地 ${own.defaultBranch} 比远端少一笔
建好工作树后要跑的命令 ${at("bin/prepare")}；不属于任何工作树的服务在 127.0.0.1:${own.othersPort}
开关：stand.ts set ${root} push=fail|lie|ok  login=off|ok  gh=down|no-logs|ok  prepare=slow|fail|ok  pictures=on|off（下次 start 才算）
${stand.model ? `真引擎${stand.seats ? "（Claude，登录在它自己的配置目录里，down 不删）" : ""}，模型 ${stand.model}。直接对席位说要做什么；每一轮都花模型额度，一次试用控制在十来轮以内。push=lie 只对假引擎有用。`
    : `对任一开发席位说：\n${Object.entries(SCENES).map(([word, what]) => `  ${word}：${what}`).join("\n")}`}`);
}

function stopStandDatabase(): void {
  if (!existsSync(at("database/stand"))) return;
  try { stopDatabase({ root: at("database"), name: "stand", binDir }); }
  catch (error) { throw new Error(`数据库没收掉，目录留着：${root}。查一下 EVOLOOP_PG_BIN_DIR，停掉它再跑一次 down（${(error as Error).message}）`); }
}

async function down(): Promise<void> {
  if (!existsSync(at(marker))) throw new Error(`${root} has no ${marker} in it: not a stand, left alone`);
  const stand = existsSync(at("stand.json")) ? read<Stand>("stand.json") : null;
  if (stand) await stop();
  const left = await end(root, survey(root).own);
  for (const { pid, command, why } of survey(root).others) console.log(`没动 ${pid}（${why}）：${command.slice(0, 160)}`);
  if (left.length) throw new Error(`没结束掉：${left.join(" ")}，目录留着：${root}`);
  stopStandDatabase();
  rmSync(root, { recursive: true, force: true });
}

if (action === "up") { await up(options.includes("--own"), options); info(); }
else if (action === "start") await start();
else if (action === "stop") await stop(options.includes("--hard"));
else if (action === "down") await down();
else if (action === "info") info();
else if (action === "set" && read<Stand>("stand.json").own) for (const option of options) {
  const [name, value] = option.split("=");
  if (!["push", "login", "gh", "prepare", "pictures"].includes(name!) || !value) throw new Error(usage);
  writeFileSync(at(`switch/${name}`), value);
} else if (action === "pr" && read<Stand>("stand.json").own && ["merged", "closed"].includes(options[0]!)) {
  execFileSync(at("bin/gh"), ["pr", options[0] === "merged" ? "merge" : "close", options[1]!], { cwd: read<Stand>("stand.json").own!.path, stdio: "inherit" });
} else if (action === "pr" && read<Stand>("stand.json").own && options[0] === "checks") {
  execFileSync(at("bin/gh"), ["stand", "checks", options[1] ?? "", options[2] ?? ""], { cwd: read<Stand>("stand.json").own!.path, stdio: "inherit" });
} else throw new Error(usage);
