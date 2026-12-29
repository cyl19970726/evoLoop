// Ending an own Session stops the whole of each command its agent left, from the outermost shell in: stopping only the program
// at work would let the shell around it go on to its next step.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { at, mine, ok, rows, until, wait } from "./own-session-harness.js";

/** What the script has written into the worktree. */
const written = (cwd: string) => existsSync(cwd) ? readdirSync(cwd).filter(name => name.endsWith(".txt")).sort() : [];
const loop = "for i in $(seq 1 20); do echo $i > step-$i.txt; sleep 3; done";

async function running(script: string, first: string, text = "跑脚本") {
  writeFileSync(at("command.sh"), script);
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && (text !== "跑脚本" || value.activity === "working"));
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
  const cwd = record!.cwd;
  await until("the script writes", async () => written(cwd), names => names.includes(first));
  return { id, cwd };
}
const end = async (id: string, how: "keep" | "discard" | "pull_request", expectedTree: string | null) => {
  const view = await ok(`/own-sessions/${id}`);
  return mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how });
};
/** Longer than any step of the scripts: nothing of them happens after the answer. */
const quiet = async (cwd: string) => {
  const before = written(cwd);
  await wait(7_000);
  assert.deepEqual(written(cwd), before, "the command went on after it was to be stopped");
};

const SHAPES: Array<[string, string, string]> = [
  ["a loop with a sleep in it", loop, "step-1.txt"],
  ["one step after another", "echo a > a.txt; sleep 30; echo b > b.txt", "a.txt"],
  ["a shell inside a shell", `bash -c 'bash -c "${loop.replaceAll("$", "\\$")}"; echo b > b.txt'; echo c > c.txt`, "step-1.txt"],
  ["an outer shell that ignores TERM", `trap '' TERM; ${loop}`, "step-1.txt"],
  // The shell puts the signal aside until what it is waiting for is over: that must not be let happen meanwhile.
  ["an outer shell that traps TERM and goes on", "trap 'true' TERM; echo a > a.txt; sleep 1.5; echo b > b.txt; sleep 30", "a.txt"],
];
for (const [shape, script, first] of SHAPES) test(`put aside: ${shape} is stopped as a whole`, async () => {
  const session = await running(script, first);
  const reply = await end(session.id, "keep", null);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.state, "kept");
  await quiet(session.cwd);
  assert.deepEqual(written(session.cwd).filter(name => ["b.txt", "c.txt", "late.txt"].includes(name)), [], `a later step ran: ${written(session.cwd)}`);
});

test("put aside: a helper still at work, whose Turn is long over, is stopped with its command and does not run it again", async () => {
  const session = await running(loop, "step-2.txt", "放个帮手");
  await until("the Turn is over", () => ok(`/own-sessions/${session.id}`), value => value.activity === "idle");
  const reply = await end(session.id, "keep", null);
  assert.equal(reply.status, 200, JSON.stringify(reply.body)); assert.equal(reply.body.state, "kept");
  // Run again, it would write its first step anew.
  rmSync(join(session.cwd, "step-1.txt")); await quiet(session.cwd);
});

for (const how of ["discard", "pull_request"] as const) test(`${how}: the loop is stopped as a whole, then the way goes on`, async () => {
  const session = await running(loop, "step-1.txt");
  const seen = await ok(`/own-sessions/${session.id}/ending`);
  await until("writing on", async () => written(session.cwd), names => names.includes("step-2.txt"));
  const refused = await end(session.id, how, seen.tree);
  assert.equal(refused.body.code, "CHANGES_MOVED", JSON.stringify(refused.body));
  await quiet(session.cwd);
  const again = await ok(`/own-sessions/${session.id}/ending`);
  const done = await end(session.id, how, again.tree);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  if (how === "pull_request") return quiet(session.cwd);
  await until("ended", () => ok(`/own-sessions/${session.id}`), value => value.state === "ended");
  assert.equal(existsSync(session.cwd), false);
});
