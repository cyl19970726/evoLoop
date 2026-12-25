// What is left running after the owner pressed: a command the Turn of the pull request began is stopped before the worktree goes,
// and commands a killed service left held are found and stopped by the next press.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { at, crash, mine, ok, rows, until } from "./own-session-harness.js";

const alive = (pid: number) => { try { return !execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)]).toString().trim().startsWith("Z"); } catch { return false; } };
/** A process and everything under it. */
const under = (top: number) => {
  const all = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid="]).toString().trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
  const found = [top];
  for (let i = 0; i < found.length; i++) found.push(...all.filter(([, parent]) => parent === found[i]).map(([pid]) => pid!));
  return found;
};
const pidIn = async () => Number(await until("the command runs", async () => existsSync(at("left.pid")) ? readFileSync(at("left.pid"), "utf8").trim() : "", value => !!value));
async function session(text: string) {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await until("open", () => ok(`/own-sessions/${id}`), value => value.state === "open");
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
  return { id, cwd: record!.cwd };
}
const idle = (id: string) => until("idle", () => ok(`/own-sessions/${id}`), value => value.activity === "idle");

test("a command and a service begun by the Turn of the pull request are stopped before the worktree goes", async () => {
  mkdirSync(at("bin"), { recursive: true });
  writeFileSync(at("bin/gh"), `#!/bin/sh
if [ "$2" = create ]; then touch '${at("bin/opened")}'; echo https://github.com/example/app/pull/7; exit; fi
if [ -f '${at("bin/opened")}' ]; then echo '[{"number":7,"url":"https://github.com/example/app/pull/7","state":"OPEN"}]'; else echo '[]'; fi
`, { mode: 0o755 });
  writeFileSync(at("switch/leave"), "on");
  writeFileSync(at("command.sh"), `echo $$ > '${at("left.pid")}'; '${process.execPath}' -e "require('net').createServer().listen(0); setInterval(() => {}, 1000)"; sleep 60`);
  const { id, cwd } = await session("改三个文件");
  await idle(id);
  const view = await ok(`/own-sessions/${id}`), ending = await ok(`/own-sessions/${id}/ending`);
  const reply = await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: ending.tree, how: "pull_request" });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const pid = await pidIn(), group = under(pid);
  await until("ended", () => ok(`/own-sessions/${id}`), value => value.state === "ended");
  assert.equal(existsSync(cwd), false);
  assert.deepEqual(group.filter(alive), [], "still running after its worktree went");
});

test("commands a killed service left held are stopped by the next press", async () => {
  writeFileSync(at("command.sh"), `echo $$ > '${at("held.pid")}'; for i in $(seq 1 30); do echo $i > step-$i.txt; sleep 2; done`);
  const { id } = await session("留个命令");
  await idle(id);
  const pid = Number(await until("the command runs", async () => existsSync(at("held.pid")) ? readFileSync(at("held.pid"), "utf8").trim() : "", value => !!value));
  // As a stop that got as far as holding them.
  const group = under(pid);
  for (const one of group) process.kill(one, "SIGSTOP");
  await crash();
  assert.deepEqual(group.filter(alive), group, "held processes stay when the service is killed");
  await until("put aside", async () => {
    const view = await ok(`/own-sessions/${id}`);
    return (await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: null, how: "keep" })).body;
  }, value => value.state === "kept");
  assert.deepEqual(group.filter(alive), []);
});
