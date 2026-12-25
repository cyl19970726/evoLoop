// Ending an own Session asks nothing of the processes its agent left: what one does when asked is a further step, and what it
// begins then would be nobody's. Left behind by a Turn that is long over, as a background command is.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import test from "node:test";
import { at, mine, ok, rows, until, wait } from "./own-session-harness.js";

/** What the script has written into the worktree. */
const written = (cwd: string) => existsSync(cwd) ? readdirSync(cwd).filter(name => name.endsWith(".txt")).sort() : [];

const ASKED: Array<[string, string]> = [
  ["a shell that begins something when asked to end", `trap 'sh -c "sleep 3; echo late > late.txt"; exit' TERM; echo a > a.txt; sleep 60 & wait`],
  ["a shell that goes on from its wait when asked to end", "trap 'true' TERM; echo a > a.txt; sleep 60 & wait; echo b > b.txt; sleep 30"],
  ["a shell that takes its group with it", "trap 'kill 0' TERM; echo a > a.txt; sleep 60 & wait; echo b > b.txt"],
  ["a program that begins something when asked to end", `echo a > a.txt; exec '${process.execPath}' -e "process.on('SIGTERM', () => { require('child_process').spawn('sh', ['-c', 'sleep 3; echo late > late.txt'], { stdio: 'ignore' }); process.exit(0); }); setInterval(() => {}, 1000)"`],
];
for (const [shape, script] of ASKED) test(`left in the background: ${shape} is given no further step`, async () => {
  writeFileSync(at("command.sh"), script);
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "留个命令", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await until("open", () => ok(`/own-sessions/${id}`), value => value.state === "open");
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
  await until("the command runs", async () => written(record!.cwd), names => names.includes("a.txt"));
  await until("its Turn is over", () => ok(`/own-sessions/${id}`), value => value.activity === "idle");
  await wait(4_000);
  const { version } = await ok(`/own-sessions/${id}`);
  const reply = await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: version, expectedTree: null, how: "keep" });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  // Longer than anything the scripts would have gone on to.
  await wait(7_000);
  assert.deepEqual(written(record!.cwd), ["a.txt"]);
});
