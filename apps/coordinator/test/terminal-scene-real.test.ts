// A real terminal on an own Session, wired to the session scene as main.ts wires them: a server the owner starts in the terminal is read
// by the scene within seconds (and whoever looks is told to read again), and once Ctrl-C stops it, it is gone again within seconds.
import assert from "node:assert/strict";
import { connect, createServer } from "node:net";
import { test } from "node:test";
import type { SceneChanged } from "../src/scene/service.ts";
import { TerminalManager, type Attachment } from "../src/terminal/manager.ts";
import { loadPty } from "../src/terminal/pty.ts";
import { endProcesses, listProcesses } from "../src/terminal/processes.ts";
import { own, projectId, world } from "./scene-world.ts";
import type { SceneProcesses } from "@evoloop/contracts/scene";

const pty = loadPty();
const skip = "problem" in pty ? pty.problem : (process.platform !== "darwin" && process.platform !== "linux") ? "macOS and Linux" : false;
const until = async (what: () => boolean | Promise<boolean>, ms: number) => { const end = Date.now() + ms; while (!(await what()) && Date.now() < end) await new Promise(r => setTimeout(r, 100)); return what(); };
const freePort = () => new Promise<number>(resolve => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
const listening = (port: number) => new Promise<boolean>(resolve => { const s = connect({ host: "127.0.0.1", port }); s.once("connect", () => { s.destroy(); resolve(true); }); s.once("error", () => resolve(false)); });

test("a dev server started in the owner's terminal: the scene reads it within seconds and tells whoever looks; Ctrl-C, and it is gone within seconds", { skip }, async t => {
  let terminals: TerminalManager | null = null;
  const w = await world(t, undefined, { terminalPids: sessionId => terminals?.terminalPids(sessionId) ?? [] });
  let id = 0;
  terminals = new TerminalManager({ pty: loadPty, host: "test", env: process.env, now: () => new Date().toISOString(), ids: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    listProcesses: () => listProcesses(), endProcesses: targets => endProcesses(targets, 1000), stillAllowed: async () => null, onError: error => { throw error; },
    // As main.ts: the terminal tells the scene when the owner is at work and done.
    activity: (p, s, terminalId, active) => w.state.scene.terminalActive(p, s, terminalId, active),
    store: { claim: async row => ({ record: { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] } as never, created: true }),
      started: async () => {}, snapshot: async () => {}, close: async () => {}, forSession: async () => [], leftOpen: async () => [] } });
  t.after(() => terminals!.stopAll());
  const heard: SceneChanged[] = [];
  w.state.scene.subscribe(event => heard.push(event));
  const read = async () => (await w.get<SceneProcesses>("processes")).body.services;
  assert.deepEqual(await read(), [], "nothing listens yet (and the page now looks at this scene)");

  const terminal = await terminals.open(projectId, own, "owner", w.wt, { operationId: "40000000-0000-4000-8000-000000000901", cols: 100, rows: 30 });
  let out = "";
  const link = terminals.attach(projectId, terminal.id, { sendBinary: d => { out += d.toString("utf8"); }, sendText: () => {}, close: () => {} } satisfies Attachment);
  await new Promise(r => setTimeout(r, 2000));                                   // the login shell is at its prompt
  const port = await freePort();
  const started = Date.now();
  link.input(Buffer.from(`${JSON.stringify(process.execPath)} -e "require('net').createServer().listen(${port},'127.0.0.1')"\r`));
  assert.ok(await until(() => listening(port), 10000), out.slice(-300));
  assert.ok(await until(() => heard.some(e => e.what.includes("processes")), 8000), "whoever looks is told to read again");
  const toldAfter = Date.now() - started;
  assert.ok(toldAfter < 7000, `told after ${toldAfter} ms`);
  const services = await read();
  assert.deepEqual(services.map(s => [s.port, s.by]), [[port, "terminal"]], "read as the owner's, from the terminal");

  heard.length = 0;
  const stopped = Date.now();
  link.input(Buffer.from([3]));                                                  // Ctrl-C
  assert.ok(await until(async () => !(await listening(port)), 5000), "the server stopped");
  assert.ok(await until(() => heard.some(e => e.what.includes("processes")), 8000), "told again once it stopped");
  assert.ok(Date.now() - stopped < 7000, `told after ${Date.now() - stopped} ms`);
  assert.deepEqual(await read(), [], "gone from the scene");
});
