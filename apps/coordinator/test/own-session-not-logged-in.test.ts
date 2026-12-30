// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The service's machine is not logged in to GitHub: no pull request is asked for, by either button, and nothing is stopped, said or pushed.
// The whole service, with a stand-in engine. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { at, mine, ok, over, rows, tell, until, working } from "./own-session-harness.js";

const gh = (script: string) => writeFileSync(at("bin/gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
const why = "服务那台电脑没登录 GitHub，提不了 PR。";

test("refused before anything is done; the buttons are told, and told again once it is logged in", async () => {
  gh("exit 4"); const { id } = await working(), view = () => ok(`/own-sessions/${id}`);
  const said = await until("it is said on the Session", view, value => !!value.pullRequestBlocked); assert.equal(said.pullRequestBlocked, why);
  const { tree } = await ok(`/own-sessions/${id}/ending`), before = await view(), words = async () => (await rows("SELECT count(*)::int AS n FROM agent_seat_message WHERE seat_id=$1", [before.seatId]))[0]!.n, n = await words();
  for (const [path, body] of [["pull-request", {}], ["end", { expectedVersion: before.version, expectedTree: tree, how: "pull_request" }]] as const) {
    const reply = await mine(`/own-sessions/${id}/${path}`, { operationId: randomUUID(), ...body });
    assert.deepEqual([reply.status, reply.body.code, reply.body.message], [409, "GITHUB_NOT_LOGGED_IN", `${why}什么都没推，改动都还在。`]);
  }
  const after = await view(); assert.deepEqual([after.activity, after.state, after.version, await words()], ["working", "open", before.version, n], "it goes on with what it was at");
  assert.equal(execFileSync("git", ["-C", at("origin.git"), "branch", "--list", before.branch], { encoding: "utf8" }), "");

  gh("echo '[]'"); const operationId = randomUUID(); tell("完"); await over(id);
  // Asked again on the press itself, and what it finds is told at once.
  await ok(`/own-sessions/${id}/pull-request`, { operationId }); assert.equal((await view()).pullRequestBlocked, undefined); await over(id);
  await until("it is answered", view, value => !!value.problem);
  // The same request again: what it did stands, though nothing could be asked for now.
  gh("exit 4"); const repeat = await mine(`/own-sessions/${id}/pull-request`, { operationId }); assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
});
