// What the page of the subscriptions asks of the database (docs/architecture/subscriptions-today.md): the Session of a thread, what was counted on a day, and the pauses for a used-up quota.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { quotaPauses, sessionsOfThreads, usedOnDay } from "../src/subscriptions.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1)))) throw new Error("subscriptions test requires a dedicated evoLoop test database");
const schema = `el_subscriptions_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const project = randomUUID(), other = randomUUID(), role = randomUUID();

before(async () => {
  await migrate(url!, schema);
  for (const id of [project, other]) await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Subscriptions test',now())", [id]);
});
after(async () => {
  await pool.end();
  const client = new pg.Client({ connectionString: url }); await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await client.end(); }
});
async function session(of: string, provider: "claude" | "codex", state = "ready"): Promise<{ sessionId: string; thread: string }> {
  const sessionId = randomUUID(), thread = randomUUID();
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
    VALUES($1,$2,$3,'/tmp/subscriptions','project','danger-full-access','never',$7,1,$4,$4,$5,'worker',now(),now(),$6)`, [of, sessionId, role, thread, randomUUID(), provider, state]);
  return { sessionId, thread };
}
const used = (of: string, sessionId: string, day: string, input: number, output: number) => pool.query("INSERT INTO session_usage_daily(project_id,session_id,day,input_tokens,output_tokens) VALUES($1,$2,$3,$4,$5)", [of, sessionId, day, input, output]);

test("the threads of this project are found, and nobody else's", async () => {
  const mine = await session(project, "codex"), theirs = await session(other, "codex");
  assert.deepEqual(await sessionsOfThreads(pool, project, [mine.thread, theirs.thread, "no thread at all"]), [{ thread: mine.thread, sessionId: mine.sessionId, roleId: role }]);
  assert.deepEqual(await sessionsOfThreads(pool, project, []), []);
});

test("what was counted on one day, as numbers, with the engine and the thread", async () => {
  const claude = await session(project, "claude"), theirs = await session(other, "claude");
  await used(project, claude.sessionId, "2026-12-26", 1, 1); await used(project, claude.sessionId, "2026-12-27", 3_000_000_000, 20); await used(other, theirs.sessionId, "2026-12-27", 5, 5);
  assert.deepEqual(await usedOnDay(pool, project, "2026-12-27"), [{ sessionId: claude.sessionId, roleId: role, thread: claude.thread, engine: "claude", inputTokens: 3_000_000_000, outputTokens: 20 }]);
  assert.deepEqual(await usedOnDay(pool, project, "2026-12-28"), []);
});

test("only a pause that lasts, and only for a used-up quota, with the thread that was refused", async () => {
  const refused = await session(project, "codex"), opened = "2026-12-27T01:00:00.000Z", back = "2026-12-27T06:00:00.000Z";
  const hold = (of: string, provider: string, category: string, state: string, cause: string | null, reset: string | null) => pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at,quota_reset_at,released_at,released_by)
    VALUES($1,$2,$3,$4,$5,$6,'fixture',1,$7,$8,$9,$10)`, [of, randomUUID(), provider, state, category, cause, opened, reset, state === "released" ? back : null, state === "released" ? "lead" : null]);
  await hold(project, "codex", "quota_exhausted", "released", refused.sessionId, back); await hold(project, "claude", "authentication_failed", "held", null, null); await hold(other, "codex", "quota_exhausted", "held", null, null);
  assert.deepEqual(await quotaPauses(pool, project), []);
  await hold(project, "codex", "quota_exhausted", "held", refused.sessionId, back);
  assert.deepEqual(await quotaPauses(pool, project), [{ engine: "codex", openedAt: Date.parse(opened), resetAt: Date.parse(back), thread: refused.thread }]);
  assert.deepEqual(await quotaPauses(pool, other), [{ engine: "codex", openedAt: Date.parse(opened), resetAt: null, thread: null }]);
});
