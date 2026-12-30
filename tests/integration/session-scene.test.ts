import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import type { Principal } from "@evoloop/contracts";
import type { SessionTimelinePage } from "@evoloop/contracts/session-timeline";
import { createScene } from "../../apps/coordinator/src/scene/compose.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

test("what the scene asks the database: the Session, whether it works, who shares its directory, its latest Turn", async t => {
  const url = process.env.TEST_DATABASE_URL!, schema = `scene_${randomUUID().replaceAll("-", "")}`; await migrate(url, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }), root = await mkdtemp(join(tmpdir(), "scene-db-"));
  t.after(async () => { await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); await rm(root, { recursive: true, force: true }); });
  const projectId = randomUUID(), roleId = fixtureRoleId("scene-fixture"), [alone, one, two] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'scene',now())", [projectId]); await seedFixtureRole(pool, projectId, roleId);
  const opened = (id: string, cwd: string) => pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at,runtime_provider)
      VALUES($1,$2,$3,$4,'project','danger-full-access','never','ready',1,$5,$5,$6,'fixture',now(),now(),'codex')`, [projectId, id, roleId, cwd, `thread-${id}`, randomUUID()]);
  for (const [id, cwd] of [[alone, join(root, "a")], [one, root], [two, root]] as const) await opened(id, cwd);
  const entry = { id: "e", turnId: "t2", nativeItemId: "i", nativeKind: "commandExecution", kind: "tool", summary: "Command", preview: "npm test", state: "failed", exitCode: 1, durationMs: 1500, occurredAt: "2026-12-24T00:00:00.000Z" };
  const page = { entries: [entry, { ...entry, id: "f", nativeKind: "fileChange" }], turns: [{ id: "t1", startedAt: "2026-12-24T00:00:00.000Z" }, { id: "t2", startedAt: "2026-12-24T00:01:00.000Z" }] } as unknown as SessionTimelinePage, asked: string[] = [];
  const scene = createScene(pool, () => ({ page: async () => page }), () => ({ read: async (_p, _project, _session, turnId) => { asked.push(turnId); return { available: false, reason: "没有记录" }; } }),
    { root: join(root, "copies"), own: () => null, ownDirectories: () => [], isOwner: async () => true, canWrite: () => true, lock: () => () => {}, redact: text => text, now: () => new Date().toISOString(), note: () => {} });
  t.after(() => scene.close());
  const who = { actorId: "reader", projectIds: [projectId], permissions: ["session"] } as Principal;
  const seen = await scene.processes(who, projectId, alone);
  assert.deepEqual(seen.commands, [{ entryId: "e", turnId: "t2", nativeItemId: "i", command: "npm test", state: "failed", exitCode: 1, check: false, startedAt: "2026-12-24T00:00:00.000Z", endedAt: "2026-12-24T00:00:01.500Z" }]);
  assert.equal(seen.unavailable?.includes("共用") ?? false, false); assert.match((await scene.processes(who, projectId, one)).unavailable!, /共用这个目录/);
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE session_id=$1", [two]);
  assert.equal((await scene.processes(who, projectId, one)).unavailable?.includes("共用") ?? false, false, "a closed Session shares nothing");
  assert.match((await scene.changes(who, projectId, one, "turn")).unavailable!, /不是一个 Git 工作树/); assert.deepEqual(asked, []);
  await assert.rejects(scene.processes(who, projectId, randomUUID()), { code: "NOT_FOUND" });
  // Where the Sessions are at work, not only where they were set to: two in directories of their own meet in a third.
  const repo = join(await realpath(root), "repo"), git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root });
  git("init", "-q", repo); git("-C", repo, "commit", "-q", "--allow-empty", "-m", "base"); for (const name of ["x", "y", "z"]) git("-C", repo, "worktree", "add", "-q", join(repo, "..", name));
  const [ann, ben] = [randomUUID(), randomUUID()]; await opened(ann, join(repo, "..", "x")); await opened(ben, join(repo, "..", "y"));
  // Asked once what the engine told of both has been taken in: it is taken in one after another for each Session, not across them.
  const shares = async () => { await scene.directory(projectId, ann, root); await scene.directory(projectId, ben, root); const out: boolean[] = []; for (const id of [ann, ben]) out.push(/共用这个目录/.test((await scene.processes(who, projectId, id)).unavailable ?? "")); return out; };
  scene.onCommandAt(projectId, ann, "t", "i", join(repo, "..", "z")); assert.deepEqual(await shares(), [false, false]);
  scene.onFilesAt(projectId, ben, "t", [join(repo, "..", "z", "a.txt")]); assert.deepEqual(await shares(), [true, true]);
  scene.onTurnBegun(projectId, ann, "u"); scene.onCommandAt(projectId, ann, "u", "i", join(repo, "..", "y")); assert.deepEqual(await shares(), [false, false], "the one that was given it has left it");
  const { busy, turnDiff } = (scene as unknown as { deps: { busy(p: string, s: string): Promise<string | null>; turnDiff(...a: unknown[]): Promise<unknown> } }).deps;
  assert.equal(await busy(projectId, alone), null);
  await pool.query("UPDATE session_recovery_gate SET phase='blocked',cause_kind='message',cause_id=$2,cause_state='failed',reason='x',blocked_since=now(),version=version+1 WHERE session_id=$1", [alone, randomUUID()]);
  assert.equal((await pool.query("SELECT project_session_state($1,$2) AS state", [projectId, alone])).rows[0].state, "blocked"); assert.equal(await busy(projectId, alone), null, "it waits for a person after a Turn that failed; nothing runs");
  await pool.query("UPDATE runtime_session SET state='unknown',version=version+1 WHERE session_id=$1", [alone]); assert.equal(await busy(projectId, alone), "unknown");
  assert.equal(await busy(projectId, randomUUID()), "unknown", "nothing known is not the same as idle");
  assert.deepEqual([await turnDiff(who, projectId, one), asked], [{ reason: "没有记录" }, ["t2"]]);
});
