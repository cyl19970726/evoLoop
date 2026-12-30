// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 规矩当文档存, against a real database, with the real commands: whose page is read, who may let a version count or take it away, and that the one
// who tries the work reads what the one who did it was given.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import type { WorkRule } from "@evoloop/contracts/work-rules";
import { RuntimeWorkflowService, WorkflowService, type WorkflowDependencies } from "@evoloop/core";
import { commandPermissionPolicy } from "../../core/src/command-policy.ts";
import { readRule, readRuleVersion } from "@evoloop/core/work-rules";
import { AcceptanceRelayService } from "../../../apps/coordinator/src/acceptance-relay/service.ts";
import { ConfigurationSectionClosed } from "../../../apps/coordinator/src/configuration-sections.ts";
import { RuntimeRunner } from "../../../apps/coordinator/src/runtime/runner.ts";
import { pageProblem, taskMethodSource } from "../../../apps/coordinator/src/task-methods/index.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { kindsOfWorkFacts } from "../src/kinds-of-work.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `rules_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool, { lead: async () => true });
const projectId = randomUUID(), leadRole = randomUUID(), deskRole = randomUUID(), sessionId = randomUUID();
// A page this repository has: what is read as long as nobody agreed to the document.
const PAGE = "method-change-software", IMPROVE = "method-improve-one-thing";
const hash = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");

let rules: () => Promise<WorkRule[]> = async () => [];
const settings = { leaderRoleId: null, owner: "person", timeZone: "Asia/Shanghai" };
const source = taskMethodSource(join(import.meta.dirname, "../../.."), { of: () => rules(),
  read: (project, rule, reader) => reader ? readRule(reader, rule, hash) : uow.read(project, own => readRule(own, rule, hash)),
  version: (project, documentId, revisionId) => uow.read(project, own => readRuleVersion(own, documentId, revisionId, hash)) });
const deps: WorkflowDependencies = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash },
  taskMethods: { describe: async (name, project, reader) => name === IMPROVE ? { name, title: "改进任务", maturity: "trial", parts: ["document"] } : source.describe(name, project, reader), unreadable: source.unreadable, resultReviewer: () => null },
  memberRegistered: async () => true, canReceiveHandoff: async () => true, sessionLineBusinessActor: async (_project, id) => id === sessionId ? "night-actor" : null,
  workRules: { facts: async () => ({ rules: await rules(), owner: "person", improvement: settings }), problem: pageProblem } };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
const who = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true, ...more });
const lead = who("leader-actor"), user = who("person", { identityKind: "human" }), writer = who("dev-actor"), night = who("night-actor"), checker = who("checker"),
  // Allowed exactly to archive and to restore, and nothing else that decides.
  keeper = who("keeper", { decisions: false, extraCommands: ["document.archive", "document.restore"] });

before(async () => {
  await migrate(url!, schema);
  await apply({ type: "project.create", title: "Rules as documents" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [role, proposal] of [[leadRole, { templateKey: "lead" }], [deskRole, { roleClass: "business" }]] as const) {
      const revision = randomUUID();
      await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
        VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, role, revision]);
      await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
        VALUES($1,$2,$3,1,'trial',$4,'lead','trial',now(),now()+interval '1 day')`, [projectId, role, revision, proposal]);
    }
    await client.query("COMMIT");
  } finally { client.release(); }
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())", [projectId, { routes: [], members: [
    { name: "leader", roleId: leadRole, actorId: "leader-actor" }, { name: "night-a", roleId: deskRole, actorId: "night-actor" }, { name: "dev", roleId: deskRole, actorId: "dev-actor" }] }]);
  await apply({ type: "runtime.session.reserve", sessionId, roleId: deskRole, cwd: "/tmp/rules", authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await runtime.beginSessionCreate(projectId, sessionId);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId: deskRole, cwd: "/tmp/rules", authorizationScope: "project",
    nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`, resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox,
      approvalPolicy: saved.approvalPolicy, executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});

// `written`: it came in through the command entry, as everything a person or an agent sends does.
const send = (data: Record<string, unknown>, by: Principal, written = true): Promise<CommandResult> =>
  workflow.execute(by, { operationId: randomUUID(), ...data, projectId } as Command, [], undefined, undefined, written)
    .catch(error => ({ status: "rejected", operationId: "", code: (error as { code?: string }).code ?? "ERROR", message: String(error.message ?? error) }));
async function apply(data: Record<string, unknown>, by: Principal = lead) {
  const result = await send(data, by);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as Extract<CommandResult, { status: "applied" }>;
}
async function refused(code: string, data: Record<string, unknown>, by: Principal, written = true): Promise<string> {
  const result = await send(data, by, written) as { status: string; code: string; message: string };
  assert.deepEqual([result.status, result.code], ["rejected", code], JSON.stringify([data.type, by.actorId, result]));
  return result.message;
}
const page = (title: string) => `---\nname: ${PAGE}\ndescription: 一类活的方法\nmetadata:\n  kind: task-method\n  title: ${title}\n  maturity: trial\n---\n\n# ${title}\n\n先看，再动手。\n`;
const document = (documentId: string) => uow.read(projectId, async reader => (await reader.getDocument(documentId))!);
const on = async (documentId: string) => ({ documentId, expectedVersion: (await document(documentId)).version });
/** A document that is the page PAGE from now on; `more`: for whom, and who agrees at the least. */
async function rule(more: Partial<WorkRule> = {}, title = "第一版", by = writer) {
  const documentId = randomUUID();
  await apply({ type: "document.create", documentId, title: "改软件怎么做", body: page(title), kind: "spec" }, by);
  rules = async () => [{ name: PAGE, documentId, members: ["night-a"], asks: "leader", ...more }];
  return documentId;
}
const revise = async (documentId: string, title: string, reason: string, by = writer) => (await apply({ type: "document.revise", ...await on(documentId), body: page(title), reason }, by)).revisionId!;
const publish = async (documentId: string) => ({ type: "document.publish", ...await on(documentId), revisionId: (await document(documentId)).currentRevisionId, reason: "点头" });
const agree = async (documentId: string, by: Principal) => { await apply(await publish(documentId), by); return (await document(documentId)).adoptedRevisionId!; };
/** The page as whoever is given work now is given it. */
const reads = async () => (await source.describe(PAGE, projectId))?.title;
const agreements = async (documentId: string) => (await pool.query("SELECT actor_id,revision_id,reason FROM document_decision WHERE project_id=$1 AND document_id=$2 ORDER BY created_at,decision_id", [projectId, documentId])).rows;
async function improvement(fields: { start?: boolean; kind?: string } = {}) {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "改软件先看再动手", owner: deskRole, consumer: "checker", acceptance: "装的地方看得到新写法", completionBoundary: "used", method: IMPROVE,
    content: `## 改哪一样\n\n哪一类：${fields.kind ?? "做法"}\n改到谁：night-a\n要先问的：没有\n\n改成：先看，再动手。\n\n## 谁提的\n\n谁：night-a\n原话在哪：交接记录第 3 条\n` });
  if (fields.start !== false) await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "开工" });
  return `改进任务：${taskId}`;
}

test("a document that no rule names is agreed to, taken down and brought back as before, and cannot be taken back in one step", async () => {
  const documentId = await rule(), first = (await document(documentId)).currentRevisionId;
  rules = async () => [];
  const code = await reads();
  await agree(documentId, writer); await revise(documentId, "第二版", "改一句"); await agree(documentId, writer);
  await refused("NOT_A_RULE", { type: "document.returnTo", ...await on(documentId), revisionId: first, reason: "退" }, user);
  const down = await apply({ type: "document.archive", ...await on(documentId), reason: "不用了" }, keeper);
  assert.equal(down.notices, undefined);
  await apply({ type: "document.restore", ...await on(documentId), reason: "又要用了" }, keeper);
  assert.equal((await agreements(documentId)).length, 2, "brought back, nobody agreed to it again");
  assert.equal(await reads(), code); assert.ok(code);
});

test("a rule counts from the moment somebody agreed to it, and until then the page of the code does", async () => {
  rules = async () => []; const code = await reads(), documentId = await rule({ members: "all", asks: "user" });
  assert.equal(await reads(), code);
  assert.deepEqual((await source.rules(projectId)).map(item => item.state), ["not_agreed"]);
  assert.match(await refused("RULE_NOT_AGREED", await publish(documentId), writer), /只能由统筹或者使用者本人来/);
  assert.match(await refused("RULE_NOT_AGREED", await publish(documentId), lead), /配置里写了这份归使用者点头/);
  assert.match(await refused("RULE_NOT_AGREED", await publish(documentId), user, false), /系统自动做的/);
  const revisionId = await agree(documentId, user);
  assert.equal(await reads(), "第一版");
  const [listed] = (await source.list(projectId)).filter(item => item.name === PAGE);
  assert.deepEqual([listed?.document?.documentId, listed?.document?.revisionId, listed?.document?.agreedBy], [documentId, revisionId, "person"], "where it is from, which version, who agreed");
  await revise(documentId, "第二版", "改一句");
  assert.equal(await reads(), "第一版", "nobody agreed to the newer one");
  // The text of a document that is no such page would leave everybody without one.
  await apply({ type: "document.revise", ...await on(documentId), body: "# 没有开头那几行\n", reason: "写坏了" }, writer);
  assert.match(await refused("RULE_TEXT_INVALID", await publish(documentId), user), /开头没有写明/);
  await apply({ type: "document.revise", ...await on(documentId), body: page("第三版").replace("  maturity:", "  parts: PR、画搞\n  maturity:"), reason: "写错一样" }, writer);
  assert.match(await refused("RULE_TEXT_INVALID", await publish(documentId), user), /不认得的零件：画搞/, "no Task of the kind could be made by it");
  assert.equal(await reads(), "第一版");
  // Written down where nothing stands: that is said, to whoever asks for it, and the page of the code does not take its place.
  rules = async () => [{ name: PAGE, documentId: randomUUID(), members: "all", asks: "user" }];
  const create = (method: string) => ({ type: "task.create", taskId: randomUUID(), title: "改一个按钮", content: "# 改一个按钮", acceptance: "看得到", owner: deskRole, method });
  assert.match(await refused("TASK_METHOD_UNKNOWN", create(PAGE), lead), /存成了文档，现在读不到：没有这份文档/);
  assert.match(await refused("TASK_METHOD_UNKNOWN", create("method-nobody-wrote"), lead), /没有名为 method-nobody-wrote 的方法/);
  assert.equal(await reads(), undefined);
});

test("the Leader agrees only to what an 改进任务 in progress is about, reaches no further than it may, and was written by somebody else", async () => {
  const going = await improvement(), waiting = await improvement({ start: false }), asRule = await improvement({ kind: "规矩" });
  const refusedFor = async (reason: string, why: RegExp, more: Partial<WorkRule> = {}, by = writer) => {
    const documentId = await rule(more); await revise(documentId, "第二版", reason, by);
    assert.match(await refused("RULE_NOT_AGREED", await publish(documentId), lead), why, reason);
    await agree(documentId, user);
  };
  await refusedFor("改一句", /第一行没写是哪件改进任务/);
  await refusedFor(`先看再动手\n${going}`, /第一行没写是哪件改进任务/);
  await refusedFor(waiting, /不是正在做的改进任务/);
  await refusedFor(`改进任务：${randomUUID()}`, /不是正在做的改进任务/);
  await refusedFor(asRule, /改的是规矩/);
  // The Task says one member; the configuration says everyone, and that is whom it reaches.
  await refusedFor(going, /改到所有人/, { members: "all" });
  await refusedFor(going, /改到统筹自己头上/, { members: ["leader"] });
  await refusedFor(going, /归使用者点头/, { asks: "user" });
  await refusedFor(going, /写的人不能给自己点头/, {}, lead);
  const documentId = await rule(); await revise(documentId, "第二版", `${going}\n先看再动手`);
  await agree(documentId, lead); assert.equal(await reads(), "第二版");
  // What the user wrote, the user may agree to.
  await revise(documentId, "第三版", "我自己改的", user); await agree(documentId, user); assert.equal(await reads(), "第三版");
});

test("every command that lets a document count, or stop counting, goes through the same door", async () => {
  const going = await improvement(), documentId = await rule(), first = await agree(documentId, user);
  await revise(documentId, "第二版", going); await agree(documentId, user);
  // The first one's text once more, by hand: that takes the second one away too.
  const again = await revise(documentId, "第一版", going);
  const ways: Record<string, () => Promise<Record<string, unknown>>> = {
    "document.adopt": async () => ({ ...await on(documentId), revisionId: again, reason: going }),
    "document.publish": async () => ({ ...await on(documentId), revisionId: again, reason: going }),
    "document.archive": async () => ({ ...await on(documentId), reason: going }),
    "document.returnTo": async () => ({ ...await on(documentId), revisionId: first, reason: going }),
    "document.restore": async () => { await apply({ type: "document.archive", ...await on(documentId), reason: "先撤下" }, user); return { ...await on(documentId), reason: going }; },
  };
  // One that is new stands here with what it does, or among those that change nothing about which version counts.
  const harmless = ["document.create", "document.revise", "document.reportDay.set"];
  assert.deepEqual(Object.keys(commandPermissionPolicy).filter(type => type.startsWith("document.")).sort(), [...Object.keys(ways), ...harmless].sort());
  for (const [type, fields] of Object.entries(ways)) {
    const command = { type, ...await fields() };
    assert.match(await refused("RULE_NOT_AGREED", command, lead), /生效的那一版不是统筹点的头/, type);
    if (type === "document.archive" || type === "document.restore") assert.match(await refused("RULE_NOT_AGREED", command, keeper), /单开的归档、恢复权在这里不算/, type);
    await refused("RULE_NOT_AGREED", command, writer);
  }
  assert.equal((await agreements(documentId)).length, 2);
  // While it is not known which documents are rules, nothing is agreed to.
  const known = rules; rules = async () => { throw new ConfigurationSectionClosed("workRules"); };
  await assert.rejects(workflow.execute(user, { type: "document.restore", operationId: randomUUID(), projectId, ...await on(documentId), reason: "恢复" } as Command, [], undefined, undefined, true), ConfigurationSectionClosed);
  rules = known;
  assert.deepEqual((await source.rules(projectId)).map(item => item.state), ["taken_down"]);
  await apply({ type: "document.restore", ...await on(documentId), reason: "恢复" }, user);
  assert.equal(await reads(), "第二版");
  assert.deepEqual((await agreements(documentId)).map(item => item.actor_id), ["person", "person", "person"], "brought back is agreed to anew");
});

test("what the Leader agreed to the Leader takes back in one step, and one nobody agreed to is not brought along", async () => {
  const going = await improvement(), documentId = await rule(), first = await agree(documentId, user);
  await revise(documentId, "第二版", going); const second = await agree(documentId, lead);
  const third = await revise(documentId, "第三版", going);
  await refused("NOT_AGREED_BEFORE", { type: "document.returnTo", ...await on(documentId), revisionId: third, reason: "退" }, lead);
  await refused("INVALID_STATE", { type: "document.returnTo", ...await on(documentId), revisionId: second, reason: "退" }, lead);
  await refused("RULE_NOT_AGREED", { type: "document.returnTo", ...await on(documentId), revisionId: first, reason: "退" }, writer);
  const back = await apply({ type: "document.returnTo", ...await on(documentId), revisionId: first, reason: "第二版不好用" }, lead);
  assert.match(back.notices!.join(), /另有一版没点头的，没有带上/);
  assert.equal(await reads(), "第一版");
  const now = await document(documentId);
  assert.deepEqual([now.adoptedRevisionId, now.currentRevisionId, back.revisionId], Array(3).fill(back.revisionId)); assert.notEqual(back.revisionId, first);
  assert.deepEqual((await agreements(documentId)).map(item => [item.actor_id, item.revision_id]), [["person", first], ["leader-actor", second], ["leader-actor", back.revisionId]]);
  // Nothing newer stands there now, so nothing is said about it.
  assert.equal((await apply({ type: "document.returnTo", ...await on(documentId), revisionId: second, reason: "还是第二版" }, lead)).notices, undefined);
  assert.equal(await reads(), "第二版");
  // One of the user's stands behind it, and taking the whole document down takes that one away too.
  assert.match(await refused("RULE_NOT_AGREED", { type: "document.archive", ...await on(documentId), reason: "撤" }, lead), /以前有一版不是统筹点的头/);
});

test("a version of the Leader's own in front of the user's does not make that one the Leader's to undo", async () => {
  const going = await improvement(), documentId = await rule(), first = await agree(documentId, user);
  await revise(documentId, "第二版", going); const second = await agree(documentId, user);
  await revise(documentId, "第三版", going); await agree(documentId, lead);
  assert.match(await refused("RULE_NOT_AGREED", { type: "document.returnTo", ...await on(documentId), revisionId: first, reason: "退" }, lead), /太旧了/);
  assert.match(await refused("RULE_NOT_AGREED", { type: "document.archive", ...await on(documentId), reason: "撤" }, lead), /以前有一版不是统筹点的头/);
  // The first one's text by hand, spaced a little differently, is still the first one.
  await apply({ type: "document.revise", ...await on(documentId), body: `${page("第一版")}\n \n`, reason: going }, writer);
  assert.match(await refused("RULE_NOT_AGREED", await publish(documentId), lead), /太旧了/);
  assert.equal(await reads(), "第三版");
  // As far as the user's last one, the Leader may; the user may go further.
  await apply({ type: "document.returnTo", ...await on(documentId), revisionId: second, reason: "第三版不好用" }, lead); assert.equal(await reads(), "第二版");
  await apply({ type: "document.returnTo", ...await on(documentId), revisionId: first, reason: "还是第一版" }, user); assert.equal(await reads(), "第一版");
});

test("what only the Leader ever agreed to the Leader takes down and brings back, unless it was somebody else who took it down", async () => {
  rules = async () => []; const code = await reads();
  const going = await improvement(), documentId = await rule(); await revise(documentId, "第二版", going); await agree(documentId, lead);
  const operationId = randomUUID(), down = await apply({ type: "document.archive", operationId, ...await on(documentId), reason: "两版都不好用" }, lead);
  assert.match(down.notices!.join(), /撤下了：两版都不好用/);
  const kept = (await pool.query("SELECT actor_id,result FROM operation_journal WHERE project_id=$1 AND operation_id=$2", [projectId, operationId])).rows[0];
  assert.equal(kept.actor_id, "leader-actor"); assert.match(JSON.stringify(kept.result), /两版都不好用/, "who, when and why can be looked up");
  assert.equal(await reads(), code, "as if it had never been there");
  await refused("DOCUMENT_ARCHIVED", { type: "document.returnTo", ...await on(documentId), revisionId: (await document(documentId)).adoptedRevisionId, reason: "退" }, user);
  await apply({ type: "document.restore", ...await on(documentId), reason: "再用用" }, lead); assert.equal(await reads(), "第二版");
  await apply({ type: "document.archive", ...await on(documentId), reason: "不要了" }, user);
  assert.match(await refused("RULE_NOT_AGREED", { type: "document.restore", ...await on(documentId), reason: "再用用" }, lead), /不是统筹撤下的/);
  await apply({ type: "document.restore", ...await on(documentId), reason: "再用用" }, user);
  // The user brought it back: from here on only the user takes it away.
  await refused("RULE_NOT_AGREED", { type: "document.archive", ...await on(documentId), reason: "撤" }, lead);
});

test("work that was given out goes on by the version it was given, sent again word for word, and whoever tries it reads that one", async () => {
  const documentId = await rule({ asks: "user", members: "all" }), given = await agree(documentId, user);
  const started = async (title: string) => { const taskId = randomUUID();
    await apply({ type: "task.create", taskId, title, content: `# ${title}`, acceptance: "看得到", owner: deskRole, consumer: "checker", method: PAGE });
    await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "开工" }); return taskId; };
  const version = async (taskId: string) => (await uow.read(projectId, reader => reader.getTask(taskId)))!.version;
  const taskId = await started("改一个按钮"), runId = randomUUID();
  // It is that member's: only they record what the Run made.
  await apply({ type: "task.assignment.set", taskId, expectedTaskVersion: await version(taskId), target: { kind: "owned", sessionId }, recipientActorId: "night-actor", expectedVersion: 0, reason: "派给夜班" });
  await apply({ type: "runtime.run.reserve", runId, taskId, sessionId, expectedVersion: await version(taskId), input: "照任务做" });
  const runner = new RuntimeRunner({ runtimeFactory: () => ({}) as never, workflow, trusted: runtime, principals: [lead], canWrite: () => true, allowedCwd: async () => true, hasGrant: () => true,
    taskMethodForHandoff: (name, project, was) => source.forHandoff(name, project, was),
    cliEntryForRun: async () => ({ command: "evoloop", actorId: "night-actor" }) as never });
  const prepare = async () => { const run = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
    return (runner as unknown as { lightweightInput(...of: unknown[]): Promise<{ input: string; contentHash: string; protocol: string; byteLength: number; pages: never[] }> }).lightweightInput(lead, run, (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))); };
  const first = await prepare();
  assert.match(first.input, /方法「第一版」/); assert.ok(first.input.includes(`/documents/${documentId}/revisions/${given}'`), first.input);
  await runtime.beginDispatch(projectId, runId, { protocol: first.protocol, contentHash: first.contentHash, byteLength: first.byteLength }, first.pages);
  const events = await uow.read(projectId, reader => reader.listRuntimeEvents(runId)), noted = events.filter(event => event.kind === "run.methodPages");
  assert.equal(noted.length, 1); assert.match(noted[0]!.detail, /^这一轮读的手册页：「第一版」。\n/);
  assert.deepEqual(await runtime.methodPages(projectId, runId), [{ name: PAGE, contentHash: hash(page("第一版")), document: { documentId, revisionId: given } }]);

  await revise(documentId, "第二版", "改一句"); const newer = await agree(documentId, user);
  const second = await prepare(); assert.equal(second.input, first.input); assert.deepEqual(second.pages, [], "written down once");

  const stored = (await uow.read(projectId, reader => reader.getRuntimeRun(runId)))!;
  await runtime.bindTurn(projectId, runId, { id: `turn-${runId}`, status: "inProgress" }, { kind: "startReply", operationId: stored.operationId });
  await runtime.recordTurn(projectId, runId, `turn-${runId}`, "completed", "done", { completedAtUtc: new Date().toISOString() });
  const relay = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [checker], canWrite: () => true, leaderSession: async () => null, qualify: async () => null, capabilities: async () => [],
    taskMethodForHandoff: (name, project, was) => source.forHandoff(name, project, was) });
  const tried = async (of: string, ran?: string) => {
    await apply({ type: "delivery.record", taskId: of, expectedVersion: await version(of), technicalResult: "passed", technicalEvidence: "看过", reason: "做好了", artifactRef: "https://github.com/owner/repo/pull/7", artifactRevision: "a".repeat(40), contentHash: "a".repeat(64), ...(ran && { runId: ran }) }, night);
    const relation = (relay as unknown as { methodGuidance(...of: unknown[]): Promise<{ guidance: string } | null> }), task = (await workflow.getTask(lead, projectId, of));
    return (await relation.methodGuidance(projectId, of, task.task.currentRevisionId, task.deliveries!.at(-1)!.id, null))!.guidance;
  };
  const same = await tried(taskId, runId);
  assert.match(same, /方法「第一版」/); assert.ok(same.includes(given)); assert.doesNotMatch(same, /不知道/);
  // It came from no such Run: by what counts now, and it says so.
  const loose = await started("改另一个按钮"), other = await tried(loose);
  assert.match(other, /方法「第二版」/); assert.ok(other.includes(newer)); assert.match(other, /不知道做的人读的是哪一版/);
  // The list of the kinds of work goes by the same record: this one was done by the page of before, that one nobody knows.
  const facts = await kindsOfWorkFacts(pool, projectId, 30), readBy = (of: string) => facts.tasks.find(task => task.taskId === of)!.pageHash, inForce = (await source.listChanged(projectId)).items.find(item => item.name === PAGE)!;
  assert.deepEqual([readBy(taskId), readBy(loose), inForce.contentHash], [hash(page("第一版")), null, hash(page("第二版"))]);
  assert.equal(facts.tasks.find(task => task.taskId === taskId)!.deliveries[0]!.sessionId, sessionId);
  // While it is not known which pages are kept as documents, whoever looks at their own work is told that, and not nothing.
  const known = rules; rules = async () => { throw new ConfigurationSectionClosed("workRules"); };
  const mine = async (of: string) => String((await relay.directForTask(checker, projectId, of) as { methodGuidance?: string } | null)?.methodGuidance);
  assert.match(await mine(loose), /方法现在读不到.*workRules.*写错了/);
  assert.match(await mine(taskId), /方法「第一版」/, "which one it was given is written down, and needs no configuration");
  rules = known;
  // A page of the code changes only with the service: what was said there stays as it was, word for word.
  rules = async () => [];
  assert.doesNotMatch(await tried(await started("改第三个按钮")), /不知道/);
});
