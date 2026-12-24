/** Terminals: what is typed and printed goes over one connection of the service's, which is made again when it is lost. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect, createServer as listen, type AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { Api } from "../src/main/api";
import { Terminals } from "../src/main/terminals";
import { requestHandler } from "../src/main/requests";
import type { TerminalPush } from "../src/shared/terminal";
import { client, Seen, service, signedIn, tempDir } from "./fixture/setup";
import { projectId, uuid } from "./fixture/service";
import { accept, type ServerSide } from "./fixture/websocket";

const session = uuid(800), terminal = uuid(900);
const entry = { id: terminal, sessionId: session, title: "终端", state: "open", exitCode: null, command: null, commandExit: null, cols: 80, rows: 24, attached: false, createdAt: "2026-12-23T06:00:00.000Z", closedAt: null };
const settle = (ms = 150) => new Promise(done => setTimeout(done, ms));

async function scene(t: TestContext) {
  const from = await service(t), made: Array<{ side: ServerSide; typed: Buffer[]; said: unknown[] }> = [], seenHeaders: Array<{ authorization?: string; origin?: string }> = [];
  let listed = [entry], waiting: Array<() => void> = [];
  from.upgrade = (incoming, socket) => {
    if (incoming.url !== `/api/projects/${projectId}/sessions/${session}/terminals/${terminal}/io`) return void socket.end("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n");
    seenHeaders.push({ authorization: incoming.headers.authorization, origin: incoming.headers.origin });
    const side = accept(incoming, socket), one = { side, typed: [] as Buffer[], said: [] as unknown[] };
    side.onData(bytes => one.typed.push(bytes));
    side.onText(words => one.said.push(words));
    made.push(one);
    for (const done of waiting.splice(0)) done();
  };
  from.routes = (method, path, body) => {
    const base = `/sessions/${session}/terminals`;
    if (method === "GET" && path === base) return { status: 200, body: { items: listed, allowed: true, reason: null } };
    if (method === "POST" && path === base) return { status: 200, body: { ...entry, command: body!.command ?? null } };
    if (method === "DELETE" && path === `${base}/${terminal}`) return { status: 200, body: { closed: true } };
    return null;
  };
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  const engine = app.opened(spaceId)!.engine;
  for (let turn = 0; engine.link.view.state !== "online"; turn++) { assert.ok(turn < 200); await settle(25); }
  const connection = async (n: number) => { while (made.length < n) await new Promise<void>(done => waiting.push(done)); return made[n - 1]!; };
  const watch = () => new Seen<TerminalPush>(send => app.watch({ kind: "terminal", spaceId, sessionId: session, id: terminal }, send));
  const of = { spaceId, sessionId: session, id: terminal };
  return { from, app, spaceId, ask, of, made, connection, watch, seenHeaders, list: (items: typeof listed) => { listed = items; } };
}
const states = (seen: Seen<TerminalPush>) => seen.all.flatMap(push => push.kind === "state" ? [push.state] : push.kind === "reset" ? ["reset"] : []);
const printed = (seen: Seen<TerminalPush>) => Buffer.concat(seen.all.flatMap(push => push.kind === "data" ? [Buffer.from(push.bytes)] : [])).toString();
const state = (name: string) => (push: TerminalPush) => push.kind === "state" && push.state === name;

test("what is printed reaches the page in order, what is typed reaches the shell in small pieces, and the size is told as soon as it can be", async t => {
  const { ask, of, connection, watch, seenHeaders } = await scene(t);
  const seen = watch();
  assert.deepEqual(await ask("terminal.resize", { ...of, cols: 120, rows: 30 }), { ok: true, value: null });
  const one = await connection(1);
  // Typed before there is a shell to hear it: not kept for later.
  const early = watch();
  early.leave();
  assert.deepEqual(await ask("terminal.input", { ...of, data: "too soon\n" }), { ok: false, error: { code: "NOT_SENT", message: "刚才打的没送到。" } });
  one.side.say({ type: "ready", replayed: 6 });
  // What was kept and what is new can come in one piece: they are told apart by the count.
  one.side.send(Buffer.from("旧的新的"));
  for (let line = 0; line < 50; line++) one.side.send(Buffer.from(`行 ${line}\r\n`));
  await seen.until(() => printed(seen).includes("行 49"));
  assert.ok(printed(seen).startsWith("旧的新的行 0\r\n"));
  const data = seen.all.flatMap(push => push.kind === "data" ? [push] : []);
  assert.equal(Buffer.concat(data.filter(push => push.replayed).map(push => Buffer.from(push.bytes))).toString(), "旧的");
  assert.equal(data[0]!.replayed, true);
  assert.ok(seen.all.filter(push => push.kind === "data").length < 10);
  assert.deepEqual(states(seen), ["connecting", "reset", "open"]);
  await ask("terminal.input", { ...of, data: "字".repeat(100_000) });
  await ask("terminal.resize", { ...of, cols: 90, rows: 20 });
  await settle();
  assert.equal(Buffer.concat(one.typed).toString(), "字".repeat(100_000));
  assert.ok(one.typed.length > 4 && one.typed.every(part => part.length <= 64 * 1024));
  assert.deepEqual(one.said, [{ type: "resize", cols: 120, rows: 30 }, { type: "resize", cols: 90, rows: 20 }]);
  assert.match(seenHeaders[0]!.authorization!, /^Bearer ./);
  assert.equal(seenHeaders[0]!.origin, undefined);
  seen.leave();
});

test("a lost connection is made again and starts the screen over; one taken over is not taken back, and a terminal that is gone is not asked for", async t => {
  const { connection, watch, made, list } = await scene(t);
  const seen = watch();
  const one = await connection(1);
  one.side.say({ type: "ready", replayed: 0 });
  await seen.until(state("open"));
  // Fell behind: at once.
  one.side.close(4408);
  const two = await connection(2);
  two.side.say({ type: "ready", replayed: 0 });
  await seen.until(push => push.kind === "state" && push.state === "open" && states(seen).filter(item => item === "reset").length === 2);
  assert.ok(!states(seen).includes("lost"));
  // The network: after a while, having asked whether it is still there.
  two.side.close(1011);
  const three = await connection(3);
  assert.ok(states(seen).includes("lost"));
  three.side.say({ type: "ready", replayed: 0 });
  await seen.until(state("open"));
  three.side.close(4409);
  await seen.until(state("elsewhere"));
  await settle(700);
  assert.equal(made.length, 3);
  seen.leave();

  const again = watch();
  (await connection(4)).side.close(1011);
  list([]);
  await again.until(state("exited"));
  await settle(700);
  assert.equal(made.length, 4);
  again.leave();
});

test("how the shell ended is said, and leaving lets go of the connection without closing the terminal", async t => {
  const { from, ask, of, spaceId, app, connection, watch, made } = await scene(t);
  const seen = watch(), one = await connection(1);
  let gone = 0;
  one.side.onClose(() => gone++);
  one.side.say({ type: "ready", replayed: 0 });
  one.side.say({ type: "exit", code: 3, signal: null });
  await seen.until(state("exited"));
  assert.deepEqual(seen.last, { kind: "state", state: "exited", code: 3 });
  await ask("terminal.input", { ...of, data: "x" });
  seen.leave();
  await settle();
  assert.equal(gone, 1);
  assert.equal(one.typed.length, 0);
  assert.ok(!from.requests.some(path => path.includes(`terminals/${terminal}`) && !path.endsWith("/io")));
  // Signing out lets go of what is still looked at.
  watch();
  const two = await connection(2);
  two.side.onClose(() => gone++);
  await app.logout(spaceId, true);
  await settle(700);
  assert.equal(gone, 2);
  assert.equal(made.length, 2);
});

test("listing, opening and closing go to the service as they are asked", async t => {
  const { from, ask, of } = await scene(t);
  const { id: _id, ...at } = of;
  assert.deepEqual(await ask("terminal.list", at), { ok: true, value: { items: [entry], allowed: true, reason: null } });
  const open = { operationId: uuid(901), cols: 80, rows: 24, command: "npm test" };
  assert.deepEqual(await ask("terminal.open", { ...at, open }), { ok: true, value: { ...entry, command: "npm test" } });
  assert.deepEqual(await ask("terminal.close", of), { ok: true, value: null });
  for (const bad of [{ ...open, command: "a\nb" }, { ...open, cols: 0 }]) assert.equal((await ask("terminal.open", { ...at, open: bad }) as { ok: boolean }).ok, false);
  assert.ok(from.requests.some(path => path.endsWith(`/sessions/${session}/terminals/${terminal}`)));
});

/**
 * What stands between this computer and the service. `silence` is a network that drops without a word: nothing gets through either way, and nobody
 * is told. What had been written by then is held, as the system holds it on the sending computer: it arrives when the network is back if the
 * connection was closed the ordinary way or not at all, and is thrown away only if it was reset.
 */
async function between(t: TestContext, to: number) {
  let silent = false;
  const passing: Array<() => void> = [], open = new Set<{ destroy(): void }>();
  const server = listen(near => {
    if (silent) return void near.destroy();
    const far = connect(to, "127.0.0.1"), held: Buffer[] = [], back: Buffer[] = [];
    let reset = false, ended = false;
    open.add(near); open.add(far);
    near.on("data", chunk => silent ? held.push(chunk) : far.write(chunk));
    far.on("data", chunk => silent ? back.push(chunk) : near.write(chunk));
    near.on("error", () => { reset = true; if (!silent) far.destroy(); });
    near.on("end", () => { ended = true; if (!silent) far.end(); });
    far.on("error", () => near.destroy());
    far.on("end", () => near.end());
    passing.push(() => {
      if (reset) return void far.destroy();
      if (held.length) far.write(Buffer.concat(held.splice(0)));
      if (back.length && !near.destroyed) near.write(Buffer.concat(back.splice(0)));
      if (ended) far.end();
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { for (const socket of open) socket.destroy(); server.close(); });
  return { port: (server.address() as AddressInfo).port, silence: () => { silent = true; }, restore: () => { silent = false; for (const pass of passing.splice(0)) pass(); } };
}

test("what was typed while the network dropped without a word never runs: the connection is asked after, reset with what had not left, and the person is told", async t => {
  const typed: Buffer[] = [], sides: ServerSide[] = [];
  const server = createServer();
  server.on("upgrade", (incoming, socket) => {
    const side = accept(incoming, socket);
    sides.push(side);
    side.onData(bytes => typed.push(bytes));
    side.say({ type: "ready", replayed: 0 });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const network = await between(t, (server.address() as AddressInfo).port);
  const api = new Api({ fetch, origin: `http://127.0.0.1:${network.port}`, token: "secret" });
  const pushes: TerminalPush[] = [];
  const terminals = new Terminals({ socket: () => api.socket("/io"), list: async () => null, beatMs: 100, answerMs: 150 });
  t.after(() => terminals.stop());
  terminals.watch(session, terminal, push => pushes.push(push));
  while (!pushes.some(state("open"))) await settle(20);
  const first = await terminals.input(session, terminal, "ls\r");
  await settle(50);

  network.silence();
  // Before anybody can know: letters are written to the connection; a line with Enter waits to hear from it, and what is typed behind it waits too.
  const letters = terminals.input(session, terminal, "deploy --now");
  const enter = terminals.input(session, terminal, "\r");
  const behind = terminals.input(session, terminal, "rm -r build\r");
  const answers = await Promise.all([letters, enter, behind]);
  // The network stays away long past the point where the connection is given up.
  await settle(1500);
  const after = await terminals.input(session, terminal, "deploy\r");
  network.restore();
  await settle(1000);
  assert.equal(Buffer.concat(typed).toString(), "ls\r", "nothing typed into the silence arrives when the network is back");
  assert.deepEqual([first, ...answers, after], [true, true, false, false, false]);
  assert.ok(pushes.some(state("lost")));
  assert.ok(pushes.some(push => push.kind === "unsent"));
});

test("the computer waking drops the connection at once; why the service closed one, how its command ended and what still runs in it are passed on", async t => {
  const { app, ask, of, connection, watch, from } = await scene(t);
  const before = from.routes!;
  from.routes = (method, path, body) => method === "GET" && path === `/sessions/${session}/terminals/${terminal}/running`
    ? { status: 200, body: { items: [{ pid: 4, name: "vite" }] } } : before(method, path, body);
  assert.deepEqual(await ask("terminal.running", of), { ok: true, value: { items: [{ pid: 4, name: "vite" }] } });
  const seen = watch(), one = await connection(1);
  let gone = 0;
  one.side.onClose(() => gone++);
  one.side.say({ type: "ready", replayed: 0 });
  await seen.until(state("open"));
  app.woke();
  await seen.until(state("lost"));
  const two = await connection(2);
  await settle(50);
  assert.equal(gone, 1);
  two.side.say({ type: "ready", replayed: 0 });
  two.side.say({ type: "commandExit", code: 2 });
  two.side.say({ type: "closed", reason: "会话结束了。" });
  await seen.until(state("exited"));
  assert.ok(seen.all.some(push => push.kind === "command" && push.code === 2));
  assert.deepEqual(seen.last, { kind: "state", state: "exited", reason: "会话结束了。" });
  seen.leave();
});
