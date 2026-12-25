// A look-only own Session keeps its rule when the own Session records cannot be read for a while. No database: the records come
// from a stand-in pool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOK_ONLY_INSTRUCTIONS, OwnSessionSnapshot } from "../src/own-sessions/snapshot.js";

const projectId = "project-1", at = new Date().toISOString();
const row = (id: string, sessionId: string, mode: string) => ({ project_id: projectId, own_session_id: id, seat_id: `seat-${id}`, session_id: sessionId,
  role_id: "role-1", title: "t", mode, repository_id: null, cwd: `/tmp/own-${id}`, model: "gpt-6-sol", runtime_provider: "codex", state: "open",
  prepared: true, owner_actor_id: "owner", attempts: 0, version: 1, created_at: at, last_at: at, removing: false });

test("a look-only Session's rule stays when a read of the records fails; a team seat and a Session that may change things get none", async () => {
  const state = { fail: false, rows: [row("look", "session-look", "look"), row("free", "session-free", "branch_new")] };
  const snapshot = new OwnSessionSnapshot({ query: async () => {
    if (state.fail) throw new Error("connection refused");
    return { rows: state.rows };
  } } as unknown as ConstructorParameters<typeof OwnSessionSnapshot>[0]);
  await snapshot.refresh();
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS);
  assert.equal(snapshot.instructionsOf(projectId, "session-free"), null);
  assert.equal(snapshot.instructionsOf(projectId, "session-team"), null);
  assert.equal(snapshot.instructionsOf("project-2", "session-look"), null, "the same Session ID in another project is another Session");

  state.fail = true;
  await assert.rejects(snapshot.refresh());
  assert.deepEqual(snapshot.records(), [], "the last read no longer stands for anything");
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS, "the rule is not lost with the read");
  assert.equal(snapshot.instructionsOf(projectId, "session-free"), null);
  assert.equal(snapshot.instructionsOf(projectId, "session-team"), null);
  assert.deepEqual(snapshot.directories(), ["/tmp/own-look", "/tmp/own-free"], "nor that these directories are only their opener's to read");

  // A Session that has ended is no longer read, and is still what it was.
  state.fail = false; state.rows = [];
  await snapshot.refresh();
  assert.equal(snapshot.instructionsOf(projectId, "session-look"), LOOK_ONLY_INSTRUCTIONS);
});
