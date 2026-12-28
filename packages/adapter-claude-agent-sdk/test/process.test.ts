import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { ChildProcess } from "node:child_process";
import { endGroup, signalGroup, spawnClaudeProcess } from "../src/process.js";

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** What is sent to anybody, without the question whether somebody is there. `taken`: the numbers are somebody else's by now, so that the question is answered with yes. */
function signals(t: TestContext) {
  const sent: Array<[number, unknown]> = [], state = { taken: false }, kill = process.kill.bind(process);
  t.mock.method(process, "kill", (pid: number, signal?: string | number) => {
    if (state.taken) { if (signal !== 0) sent.push([pid, signal]); return true; }
    if (signal !== 0) sent.push([pid, signal]);
    return kill(pid, signal);
  });
  return { sent, state };
}
function start(script: string) {
  const controller = new AbortController();
  const child = spawnClaudeProcess({ command: process.execPath, args: ["-e", script], env: process.env, signal: controller.signal } as Parameters<typeof spawnClaudeProcess>[0], { beforeUserWrite: () => true });
  return { child: child as ChildProcess, controller };
}
const line = async (child: ChildProcess) => String((await once(child.stdout!, "data"))[0]).trim();
/** Starts another program in its own group, says its number, and ends. */
const leaves = (seconds: number) => `const left = require("node:child_process").spawn("sleep", ["${seconds}"], { stdio: "ignore" }); left.unref(); console.log(left.pid);`;

test("a child that ended by itself is not signalled by an abort that comes later, nor when it is ended", async t => {
  const { sent } = signals(t), { child, controller } = start("");
  await once(child, "exit");
  controller.abort(); signalGroup(child, "SIGKILL"); assert.equal(await endGroup(child), true);
  assert.deepEqual(sent, []);
});

test("a child that ends when it is told to is not killed afterwards", async t => {
  const { sent } = signals(t), { child } = start(`console.log("up"); setInterval(() => {}, 1000)`);
  await line(child);
  assert.equal(await endGroup(child), true); assert.deepEqual(sent, [[-child.pid!, "SIGTERM"]]);
});

test("one that does not end when it is told to is killed", async t => {
  const { sent } = signals(t), { child } = start(`process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000)`);
  await line(child);
  assert.equal(await endGroup(child, 200), true); assert.deepEqual(sent.map(([, signal]) => signal), ["SIGTERM", "SIGKILL"]);
});

test("what it had started and left in its group is still ended, by an abort and by the end", async () => {
  for (const how of ["abort", "end"] as const) {
    const { child, controller } = start(leaves(30)), left = Number(await line(child));
    if (child.exitCode === null) await once(child, "exit");
    await wait(300); assert.equal(alive(left), true, how);
    if (how === "abort") controller.abort(); else assert.equal(await endGroup(child), true);
    for (let tries = 0; alive(left) && tries < 40; tries++) await wait(50);
    assert.equal(alive(left), false, how);
  }
});

test("what it left in its group and does not end when it is told to is killed, also when the child itself did end", async () => {
  const { child } = start(`const left = require("node:child_process").spawn("/bin/sh", ["-c", "trap '' TERM; echo $$; exec sleep 20"], { stdio: ["ignore", "inherit", "ignore"] }); setInterval(() => {}, 1000)`);
  const left = Number(await line(child)); assert.equal(alive(left), true);
  assert.equal(await endGroup(child), true); assert.equal(child.signalCode, "SIGTERM");
  for (let tries = 0; alive(left) && tries < 40; tries++) await wait(50);
  assert.equal(alive(left), false);
});

test("once nobody is left in the group its number may be another program's: that one is not signalled", async t => {
  const { sent, state } = signals(t), { child, controller } = start(leaves(1)), left = Number(await line(child));
  for (let tries = 0; alive(left) && tries < 60; tries++) await wait(50);
  await wait(1_500); state.taken = true;
  controller.abort(); signalGroup(child, "SIGKILL"); await endGroup(child);
  assert.deepEqual(sent, []);
});

test("no room to start one is said at once, and what node says about it afterwards ends nothing", async t => {
  t.mock.method(ChildProcess.prototype as unknown as { spawn(options: unknown): unknown }, "spawn", function (this: ChildProcess) {
    process.nextTick(() => this.emit("error", Object.assign(new Error("spawn claude EMFILE"), { code: "EMFILE" })));
    return -24;
  });
  assert.throws(() => start(""), /could not be started/);
  await wait(20);
});

test("what it says can stop being readable without ending the service", async () => {
  const { child } = start("setTimeout(() => {}, 100)");
  child.stdout!.destroy(new Error("read EIO")); child.stderr!.destroy(new Error("read EIO"));
  await once(child, "exit");
});
