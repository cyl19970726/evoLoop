// Who reads what was said in a group (docs/architecture/group-assistant-harness.md §6): whoever may write there. Through the real routes, the CLI's own
// commands and PostgreSQL.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import Fastify from "fastify";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgGroupOutbound, PgGroupTakeovers, takeoverId } from "@evoloop/adapter-postgres/group-harness";
import { registerDecisionAnswerRoutes } from "../../apps/coordinator/src/group-harness/decision-answers.ts";
import { registerGroupHarnessRoutes } from "../../apps/coordinator/src/group-harness/routes.ts";
import { groupCommand } from "../../apps/cli/src/group-harness.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_group_words_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") } });
const projectId = randomUUID(), one = { group: randomUUID(), session: randomUUID(), actor: "assistant-1" }, two = { group: randomUUID(), session: randomUUID(), actor: "assistant-2" };
const who = (actorId: string, permissions: Principal["permissions"], projects = [projectId]): Principal => ({ actorId, projectIds: projects, permissions });
const leader: Principal = { ...who("leader", ["task", "document", "session", "management"]), decisions: true };
const people: Record<string, Principal> = { leader, "assistant-1": who("assistant-1", ["task", "session"]), "assistant-2": who("assistant-2", ["task", "session"]), member: who("member", ["task", "document", "session"]),
  // Whoever may not write there does not read there either, whatever else they hold.
  mute: who("assistant-1", ["session"]), manager: who("manager", ["management"]), elsewhere: who("assistant-1", ["task", "session"], [randomUUID()]) };
const app = Fastify();

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(leader, { type: "project.create", projectId, operationId: randomUUID(), title: "Words" });
  const now = new Date().toISOString();
  for (const [i, { group, session, actor }] of [one, two].entries()) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica");
      await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
        VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,$7,now(),now())`, [projectId, session, randomUUID(), `thread-${session}`, `native-${session}`, randomUUID(), actor]);
      await c.query("COMMIT");
    } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
    const result = await workflow.execute(leader, { type: "message.group.register", projectId, operationId: randomUUID(), groupId: group, provider: "wechat", connectionId: "wx",
      conversationId: `group-${i}@chatroom`, label: `${i + 1} 号群`, audience: "agency", ownerActorId: "leader", sessionId: session, wake: "doorbell" } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
    await new PgGroupOutbound(pool, projectId).save({ outboundId: randomUUID(), groupId: group, sessionId: session, text: `${i + 1} 号群里说的话`, kind: "message", verdict: "pass", rules: [], findings: [],
      isQuestion: false, withResult: false, seenCursor: null, actorId: actor, createdAt: now });
    await pool.query(`INSERT INTO group_turn_observation(project_id,session_id,turn_id,group_id,message_id,turn_started_at,turn_settled_at,read_state,item_count,platform_results,platform_rejections,observed_at)
      VALUES($1,$2,'t-1',$3,$4,now(),now(),'read',0,0,0,now())`, [projectId, session, group, randomUUID()]);
    await new PgGroupTakeovers(pool, projectId).recordTakeovers([{ groupId: group, sessionId: session, turnId: "t-1", eventCursor: "1", senderLabel: "负责人", signal: "重新", category: "correct", excerpt: `${i + 1} 号群里的原话`, observedAt: now }]);
    await pool.query(`INSERT INTO decision_group_answer(project_id,claim_id,group_id,evidence_kind,evidence_ref,submitted_by,submitted_at,state,speaker_actor_id,answer_text,refusal_code,refusal_message,settled_at,version)
      VALUES($1,$2,$3,'incoming','1',$4,now(),'refused','owner',$5,'NOT_AN_ANSWER','x',now(),1)`, [projectId, randomUUID(), group, actor, `${i + 1} 号群里的回答`]);
  }
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = people[String(request.headers["x-who"])] ?? null; });
  app.setErrorHandler((error, _request, reply) => error instanceof DomainError ? reply.code(error.code === "FORBIDDEN" ? 403 : 409).send({ code: error.code, message: error.message }) : reply.code(500).send({ code: String(error) }));
  registerGroupHarnessRoutes(app, workflow, pool);
  registerDecisionAnswerRoutes(app, workflow, pool, { speakers: async () => [], subjectsFor: () => [], now: () => new Date().toISOString() });
});
after(async () => {
  await app.close(); await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

/** What `evoloop group …` prints for this person, or the refusal. */
async function group(person: string, words: string[], options: Record<string, string> = {}): Promise<string[] | string> {
  const call = async (method: "GET" | "POST", path: string, payload?: unknown): Promise<Record<string, unknown>> => {
    const response = await app.inject({ method, url: path, headers: { "x-who": person }, ...payload === undefined ? {} : { payload: payload as object } });
    if (response.statusCode !== 200) throw new Error(response.json().code);
    return response.json();
  };
  try {
    const answer = await groupCommand({ words: ["group", ...words], option: key => options[key], has: key => key in options }, { get: path => call("GET", path), post: (path, body) => call("POST", path, body) }, projectId) as { items: Array<{ text?: string; excerpt?: string; answerText?: string }> };
    return answer.items.map(item => item.text ?? item.excerpt ?? item.answerText ?? "");
  } catch (error) { return (error as Error).message; }
}

test("what was sent to a group, and the group's own words in a takeover or an answer, are read by its assistant and by a project manager", async () => {
  for (const [command, said] of [["outbound", "说的话"], ["takeovers", "的原话"], ["answers", "的回答"]] as const) {
    const [first, second] = [`1 号群里${said}`, `2 号群里${said}`];
    assert.deepEqual([await group("assistant-1", [command], { group: one.group }), await group("assistant-2", [command], { group: two.group }), await group("leader", [command], { group: one.group })], [[first], [second], [first]], command);
    assert.deepEqual((await group("leader", [command]) as string[]).toSorted(), [first, second], `${command}: over every group, a manager`);
    for (const person of ["assistant-2", "member", "mute", "manager", "elsewhere", "nobody"]) assert.equal(await group(person, [command], { group: one.group }), "FORBIDDEN", `${command}: ${person}`);
    for (const person of ["assistant-1", "member", "manager"]) assert.equal(await group(person, [command]), "FORBIDDEN", `${command} without a group: ${person}`);
    // A group nobody has is refused like one that is somebody else's.
    assert.deepEqual([await group("member", [command], { group: randomUUID() }), await group("leader", [command], { group: randomUUID() })], ["FORBIDDEN", []], command);
  }
  // Naming the Session instead of the group is not naming the group.
  assert.equal(await group("assistant-1", ["takeovers"], { session: one.session }), "FORBIDDEN");
  assert.deepEqual(await group("assistant-1", ["takeovers"], { group: one.group, session: one.session, state: "open" }), ["1 号群里的原话"]);
});

test("the rest stays with every member, and what a group's assistant does with a takeover still goes through", async () => {
  for (const words of [["cards"], ["orders"], ["practices"]]) assert.deepEqual(await group("member", words), [], words.join(" "));
  const id = takeoverId(projectId, one.group, "1"), answer = { cause: "做法本里没有这一条，所以又问了一遍", "no-practice": "只是追问进度，规则已经写了" };
  assert.equal(await group("assistant-2", ["takeover", "answer", id], answer), "FORBIDDEN");
  await group("assistant-1", ["takeover", "answer", id], answer);
  assert.deepEqual([await group("assistant-1", ["takeovers"], { group: one.group, state: "open" }), await group("assistant-1", ["takeovers"], { group: one.group, state: "answered" })], [[], ["1 号群里的原话"]]);
});
