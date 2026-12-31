// A whole built service on a database of its own, with a stand-in for the Codex program and one project whose owner may open
// own Sessions. Used by the own Session tests; not a test file itself. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error("A dedicated evoloop test database is required");
const repository = fileURLToPath(new URL("../../..", import.meta.url));
export const projectId = randomUUID(), owner = "项目所有者", leader = "统筹", permissions = ["task", "document", "session", "management"];
export const tokens = Object.fromEntries(["owner", "leader", "other", "requirements", "seat"].map(name => [name, randomBytes(24).toString("hex")])) as Record<"owner" | "leader" | "other" | "requirements" | "seat", string>;
const database = `evoloop_own_${randomBytes(6).toString("hex")}_test`;
const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-own-service-")));
export const at = (name: string) => join(home, name);
let server: ChildProcess | null = null, databaseUrl = "", log = "";
export let origin = "";
export const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const admin = async (sql: string) => { const client = new pg.Client({ connectionString: base }); await client.connect(); try { await client.query(sql); } finally { await client.end(); } };

/** A small program with one test, cloned from a remote of its own. */
function makeRepository(): string {
  const origin = at("origin.git"), path = at("app");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, path], { stdio: "ignore" });
  git(path, "config", "user.name", "试验"); git(path, "config", "user.email", "test@example.test");
  mkdirSync(join(path, "src")); mkdirSync(join(path, "web")); mkdirSync(join(path, "test"));
  writeFileSync(join(path, "src", "money.js"), "export const money = value => `¥${value}`;\n");
  writeFileSync(join(path, "web", "checkout.css"), ".checkout { display: block; }\n");
  writeFileSync(join(path, "test", "money.test.js"), 'import test from "node:test";\ntest("money", () => {});\n');
  writeFileSync(join(path, "package.json"), '{ "type": "module" }\n');
  git(path, "add", "-A"); git(path, "commit", "-q", "-m", "start"); git(path, "push", "-q", "origin", "main");
  return path;
}

before(async () => {
  await admin(`CREATE DATABASE ${database}`);
  const url = new URL(base); url.pathname = `/${database}`; databaseUrl = url.href;
  execFileSync(process.execPath, [join(repository, "apps/coordinator/dist/migrate.js")], { env: { ...process.env, EVOLOOP_DATABASE_URL: url.href }, stdio: "ignore" });
  const app = makeRepository(), program = at("codex/codex");
  // With `switch` beside its state, the stand-in really changes the working tree when a message names a scene (scripts/stand/scenes.mjs).
  for (const directory of ["codex", "blobs", "work", "switch"]) mkdirSync(at(directory), { mode: 0o700 });
  // It is logged in, and cannot say anything of a pull request; a test that needs more writes its own there.
  mkdirSync(at("bin")); writeFileSync(at("bin/gh"), `#!/bin/sh\nif [ "$*" = 'pr list --limit=1 --json=number' ]; then echo '[]'; else exit 1; fi\n`, { mode: 0o755 });
  writeFileSync(program, `#!/bin/sh\nexport EVOLOOP_STAND_STATE='${at("codex")}'\nexec '${process.execPath}' '${join(repository, "apps/desktop/scripts/stand/codex.mjs")}' "$@"\n`, { mode: 0o755 });
  writeFileSync(at("tokens.json"), JSON.stringify([
    { token: tokens.owner, actorId: owner, projectIds: [projectId], permissions, identityKind: "human", decisions: true },
    { token: tokens.leader, actorId: leader, projectIds: [projectId], permissions, identityKind: "agent", decisions: true },
    { token: tokens.other, actorId: "另一个人", projectIds: [projectId], permissions, identityKind: "human", decisions: true },
    { token: tokens.requirements, actorId: "requirements", projectIds: [projectId], permissions, identityKind: "agent", decisions: true },
    { token: tokens.seat, actorId: "只管任务和文档的席位", projectIds: [projectId], permissions: ["task", "document"], identityKind: "agent" }]), { mode: 0o600 });
  // No projectOwners: the entry itself names the owner.
  writeFileSync(at("integrations.json"), JSON.stringify({
    runtime: { enabled: true, nativeUserInput: true, executable: program, review: { codex: program }, protocolVersion: "0.170.0", protocolCheck: "surface", minimumVersion: "0.170.0", codexHome: at("codex"), grants: [] },
    sessionMessages: { enabled: true, pollIntervalMs: 500, grants: [] },
    directInputs: { enabled: true, grants: [] },
    ownSessions: { projects: [{ projectId, actorId: leader, ownerActorId: owner, root: at("own-worktrees"),
      repositories: [{ id: "app", name: "示例仓库", path: app, defaultBranch: "main" }], models: [{ model: "gpt-6-sol", name: "gpt-6-sol", runtime: "codex", default: true }] }] },
  }), { mode: 0o600 });
  const port = await new Promise<number>(done => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)); }); });
  origin = `http://127.0.0.1:${port}`;
  writeFileSync(at("routes.mjs"), `import dc from "node:diagnostics_channel";
import { appendFileSync, readFileSync } from "node:fs";
const kill = process.kill.bind(process);
// A process named there is one of somebody else's to this service: no signal reaches it.
process.kill = (pid, signal) => { let named = ""; try { named = readFileSync(${JSON.stringify(at("out-of-reach"))}, "utf8"); } catch { /* none is */ }
  if (named.split(/\\s+/).includes(String(pid)) && signal !== 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM", errno: -1, syscall: "kill" });
  return kill(pid, signal); };
dc.subscribe("fastify.initialization", ({ fastify }) => fastify.addHook("onRoute", route => { for (const method of [route.method].flat()) appendFileSync(${JSON.stringify(at("routes.jsonl"))}, JSON.stringify({ method, url: route.url }) + "\\n"); }));
`);
  boot = async (up = reply => reply.ok) => {
    server = spawn(process.execPath, ["--import", at("routes.mjs"), join(repository, "apps/coordinator/dist/main.js")], { cwd: at("work"), stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: `${at("bin")}:${process.env.PATH}`, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, HOME: home,
        EVOLOOP_DATABASE_URL: url.href, EVOLOOP_AUTH_FILE: at("tokens.json"), EVOLOOP_INTEGRATIONS_FILE: at("integrations.json"), EVOLOOP_BLOB_ROOT: at("blobs"), EVOLOOP_PORT: String(port) } });
    server.stdout!.on("data", chunk => { log += chunk; }); server.stderr!.on("data", chunk => { log += chunk; });
    tellWhyItEnds(server);
    for (let tries = 0; !await fetch(`${origin}/health`).then(up, () => false); tries += 1) {
      assert.ok(server.exitCode === null && tries < 300, `the service did not start:\n${log.slice(-2000)}`);
      await wait(100);
    }
  };
  await boot();
  const send = async (payload: Record<string, unknown>) => {
    const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
      body: JSON.stringify({ operationId: randomUUID(), projectId, ...payload }) });
    const body = await reply.json() as Record<string, any>;
    assert.equal(body.status, "applied", JSON.stringify(body));
    return body;
  };
  const created = await send({ type: "project.create", title: "示例项目" });
  await send({ type: "role.bootstrap", roleId: randomUUID(), projectCreateOperationId: created.operationId, reason: "试验", proposal: {
    title: "统筹", roleClass: "system", templateKey: "lead", goal: "统筹", independentResponsibility: "自己判断。", ownerScope: "试验", inputs: ["任务"], writableAssets: ["文档"],
    deliverables: ["交付"], triggers: ["收到任务"], workflow: "读任务，做完。", handoffBoundary: "无", evidence: ["backlog", "effect", "cost"].map(kind =>
      ({ kind, observation: "试验。", sourceRef: `project:${projectId}`, observedAtUtc: new Date().toISOString() })),
    alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "试验。", estimatedCost: "低" })),
    baseline: "无", expectedEffect: "有人承接。", costLimit: "无", trialDays: 14, reviewAtUtc: new Date(Date.now() + 14 * 864e5).toISOString(), exitCriteria: "两周后看。" } });
});

/** Those a test ended itself, by the ways below, or waits for to end. */
const ended = new WeakSet<ChildProcess>();
/** A service nobody here ended leaves only refused connections to the test that asked it: how it ended, and the last it said, is told where the test's own words go. */
const tellWhyItEnds = (mine: ChildProcess) => void mine.once("exit", (code, signal) => {
  if (ended.has(mine)) return;
  // What it said last may still be on its way.
  setTimeout(() => console.error(`The service ended, and no test ended it: exit code ${code}, signal ${signal}. The last it said:\n${log.trimEnd().split("\n").slice(-60).join("\n")}`), 200);
});
let boot: (up?: (health: Response) => boolean) => Promise<void>;
const halt = async () => {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise(done => server!.once("exit", done));
  ended.add(server); server.kill("SIGTERM"); await Promise.race([gone, wait(10_000)]);
  if (server.exitCode === null) server.kill("SIGKILL");
};
/** Killed where it stands, with no chance to put anything in order, and started again. */
export const crash = async (meanwhile: () => void = () => {}) => {
  const gone = new Promise(done => server!.once("exit", done));
  ended.add(server!); server!.kill("SIGKILL"); await gone; meanwhile(); await boot();
};
/** Every connection to the database ends, and it takes no new one for this long: as when its server starts again. */
export const databaseAway = async (ms: number, meanwhile: () => Promise<void> = async () => {}) => {
  await admin(`ALTER DATABASE ${database} WITH ALLOW_CONNECTIONS false`);
  try { await admin(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${database}'`); await meanwhile(); await wait(ms); }
  finally { await admin(`ALTER DATABASE ${database} WITH ALLOW_CONNECTIONS true`); }
};
export const service = () => server!;
/** The service, by a test that waits for it to end by itself. */
export const ending = () => { ended.add(server!); return server!; };
/** A connection of the test's own to the database the service runs on; whoever asks for it ends it. */
export const connect = async () => { const client = new pg.Client({ connectionString: databaseUrl }); await client.connect(); return client; };
/** The same service started again on what it has written so far, as after an upgrade. */
export const restart = async (meanwhile: () => Promise<unknown> = async () => {}, up?: (health: Response) => boolean) => { await halt(); await meanwhile(); await boot(up); };

after(async () => {
  await halt();
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  rmSync(home, { recursive: true, force: true });
});

export const as = (token: string) => async (path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const reply = await fetch(`${origin}/api/projects/${projectId}${path}`, { method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) } });
  const text = await reply.text();
  return { status: reply.status, body: reply.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
};
export const mine = as(tokens.owner), theirs = as(tokens.other);
export const ok = async (path: string, body?: unknown) => { const reply = await mine(path, body); assert.equal(reply.status, 200, `${path}: ${reply.status} ${JSON.stringify(reply.body)}\n${log.slice(-1500)}`); return reply.body; };
export async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let last: T | undefined;
  for (let tries = 0; tries < 150; tries += 1) { last = await read(); if (done(last)) return last; await wait(200); }
  throw new Error(`${what}: ${JSON.stringify(last)}\n${log.slice(-1500)}`);
}

/** One query on the database the service runs on. */
export async function rows<T = Record<string, any>>(sql: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: databaseUrl }); await client.connect();
  try { return (await client.query(sql, values)).rows as T[]; } finally { await client.end(); }
}
/**
 * All that was said to an own Session has had its Turn, and that is over. `idle` alone does not say so: it is also what an open Session answers
 * while words still wait for theirs to begin. Words put into a Turn that goes on have none of their own: that one is waited for. For words said
 * while nothing goes on. Never made ready, it says why.
 */
export const over = async (id: string) => {
  await until("a Turn for all that was said, and over", () => rows<{ content: string; delivery: string | null; turn: string | null; session: string; problem: string | null }>(`SELECT w.content, w.delivery, p.state AS turn, s.state AS session, s.problem
    FROM own_session s JOIN agent_seat_message w ON w.project_id=s.project_id AND w.seat_id=s.seat_id AND w.state<>'cancelled'
    LEFT JOIN session_message_processing p ON p.project_id=w.project_id AND p.message_id=w.session_message_id WHERE s.own_session_id=$1`, [id]),
  said => said.length > 0 && said.every(({ delivery, turn }) => delivery === "interjected" || turn === "completed" || turn === "failed"));
  return until("open and idle", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "idle");
};
export const routes = (): Array<{ method: string; url: string }> => [...new Set(readFileSync(at("routes.jsonl"), "utf8").trim().split("\n"))].map(line => JSON.parse(line));
export const serviceLog = () => log;
/** What was counted for this Session. */
export const used = async (sessionId: string) => Number((await rows<{ n: string }>("SELECT coalesce(sum(input_tokens),0) AS n FROM session_usage_daily WHERE session_id=$1", [sessionId]))[0]!.n);
/** What the engine itself says the newest Session used: more at each word it hears. */
export const says = (): number => readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).findLast(line => line.kind === "used")?.used ?? 0;
let words = 0;
/** What the engine does next, once it listens: `用` it says it used more, `完` and its Turn ends, `满` and it fails half way because the conversation no longer fits the model, `断` and the engine itself ends. */
export const tell = (word: "用" | "完" | "满" | "断") => writeFileSync(at("switch/turn"), `${word} ${words += 1}`);
/**
 * An own Session with a Turn that goes on until it is told otherwise. It is shown at work a moment before the engine listens, and a word written in between is an old one
 * to it: it would wait for ever. The engine says its first use after it has looked at what stands there, so that is waited for.
 */
export const working = async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "听开关的", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const view = await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "working" && !!value.sessionId);
  await until("its first use is counted", () => used(view.sessionId), n => n === 1000);
  return { id, sessionId: view.sessionId as string };
};
/** Somebody of the team with a Session of their own to answer in, who answers a chat group; `requirements` is who they are. */
export async function colleague(): Promise<{ seat: string; session: string; role: string }> {
  const seat = randomUUID(), session = randomUUID(), cwd = at("work/colleague"), scope = "team";
  const [lead] = await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1", [projectId]);
  const role = lead!.role_id, config = JSON.parse(readFileSync(at("integrations.json"), "utf8"));
  mkdirSync(cwd);
  config.runtime.grants = ["requirements", owner].map(actorId => ({ projectId, actorId, roleId: role, authorizationScope: scope, cwd, model: "gpt-6-sol" }));
  config.sessionMessages.grants = [{ projectId, sessionId: session, senderActorId: owner, receiverActorId: "requirements", receiverRoleId: role, cwd, enabled: true }];
  config.residentQueue = { enabled: true, roleActors: [{ projectId, roleId: role, actorId: "requirements" }], actionGrants: [] };
  writeFileSync(at("integrations.json"), JSON.stringify(config), { mode: 0o600 });
  await restart();
  const reserved = await fetch(`${origin}/api/commands`, { method: "POST", headers: { authorization: `Bearer ${tokens.requirements}`, "content-type": "application/json" }, body: JSON.stringify({ type: "runtime.session.reserve", projectId, operationId: randomUUID(), sessionId: session, roleId: role,
    cwd, authorizationScope: scope, model: "gpt-6-sol" }) }).then(reply => reply.text());
  assert.match(reserved, /"applied"/, reserved);
  await until("the colleague's Session", () => rows<{ state: string }>("SELECT state FROM runtime_session WHERE session_id=$1", [session]), found => found[0]?.state === "ready");
  await ok("/seats", { operationId: randomUUID(), seatId: seat, roleId: role, name: "同事", sessionId: session, reason: "试验" });
  await rows(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,
      reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
    VALUES($1,$2,'test','c','g','示例群','group','customer',$4,$3,'connector',30,'active',$4,$4,1,now(),now())`, [projectId, randomUUID(), session, owner]);
  return { seat, session, role };
}
