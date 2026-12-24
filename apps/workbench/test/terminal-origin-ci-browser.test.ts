// A real browser cannot reach the owner's terminal or preview tunnel (docs/architecture/terminal-and-preview.md): a page served from
// localhost, and one from another name resolved to this machine (a rebound domain), each open a WebSocket to the terminal and to the
// tunnel; every attempt is refused before the upgrade, and nothing reaches the terminal. The service checks no Host: the Origin a browser
// always sends, and the Bearer header it cannot set, are what keep pages out. The coordinator's own routes, a stand-in pseudo-terminal.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import type { GateDeps } from "../../coordinator/src/terminal/gate.ts";
import { TerminalManager } from "../../coordinator/src/terminal/manager.ts";
import { attachTerminalUpgrades, registerTerminalRoutes } from "../../coordinator/src/terminal/routes.ts";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const skip = !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const projectId = "33000001-0000-4000-8000-000000000001", sessionId = "33000002-0000-4000-8000-000000000001", token = "o".repeat(32);

test("a web page, from localhost or from another name, never reaches a terminal or a tunnel", { skip }, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const cwd = await mkdtemp(join(tmpdir(), "term-browser-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // The coordinator's terminal routes, the owner allowed, a stand-in pseudo-terminal that counts what it is sent.
  const written: string[] = [];
  const manager = new TerminalManager({
    pty: () => ({ spawn: (() => ({ pid: 1, process: "sh", onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }),
      write: (data: string) => { written.push(data); }, resize() {}, kill() {} })) as never }),
    store: { claim: async row => ({ record: { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] }, created: true }),
      started: async () => {}, snapshot: async () => {}, close: async () => {}, forSession: async () => [], leftOpen: async () => [] },
    host: "test", env: {}, now: () => new Date().toISOString(), ids: () => "33000003-0000-4000-8000-000000000001",
    listProcesses: async () => [], endProcesses: async () => 0, stillAllowed: async () => null, onError: error => { throw error; } });
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
  const upgrades: Array<{ origin: string | undefined; status: number }> = [];
  const app = Fastify();
  app.decorateRequest("principal", null);
  registerTerminalRoutes(app, { gate, manager, ports: { listeners: async () => [process.pid], cwdOf: async () => cwd, denied: () => new Set() }, log: () => {} });
  await app.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => app.close());
  // Note each refusal's status as it leaves: the browser itself only sees the socket close.
  app.server.prependListener("upgrade", (request, socket) => {
    const origin = request.headers.origin;
    const end = socket.end.bind(socket);
    socket.end = ((chunk: unknown, ...rest: unknown[]) => { upgrades.push({ origin, status: Number(/^HTTP\/1\.1 (\d{3})/.exec(String(chunk))?.[1] ?? 0) }); return end(chunk as never, ...(rest as [])); }) as typeof socket.end;
  });
  const detach = attachTerminalUpgrades(app.server, { gate, manager, ports: { listeners: async () => [process.pid], cwdOf: async () => cwd, denied: () => new Set() }, log: () => {} });
  t.after(detach);
  const servicePort = (app.server.address() as { port: number }).port;
  const terminal = await manager.open(projectId, sessionId, "owner", cwd, { operationId: "33000004-0000-4000-8000-000000000001", cols: 80, rows: 24 });
  // A page that tries the terminal (with the token as a subprotocol, the only thing a page could add) and the tunnel.
  const page = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<!doctype html><title>page</title>"); });
  await new Promise<void>(resolve => page.listen(0, "127.0.0.1", resolve));
  t.after(() => page.close());
  const pagePort = (page.address() as { port: number }).port;
  const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP rebound.test 127.0.0.1"],
    executablePath: (process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined) });
  t.after(() => browser.close());
  const base = `ws://127.0.0.1:${servicePort}/api/projects/${projectId}/sessions/${sessionId}`;
  for (const from of [`http://localhost:${pagePort}/`, `http://rebound.test:${pagePort}/`]) {
    const tab = await browser.newPage();
    await tab.goto(from);
    const outcomes = await tab.evaluate(async (urls: string[]) => Promise.all(urls.map(url => new Promise<string>(resolve => {
      let ws: WebSocket;
      try { ws = url.endsWith("/io") ? new WebSocket(url, ["bearer", "oooooooooooooooooooooooooooooooo"]) : new WebSocket(url); } catch (error) { resolve(`threw ${String(error)}`); return; }
      ws.onopen = () => { ws.send("echo from-the-page\r"); resolve("opened"); };
      ws.onclose = event => resolve(`closed ${event.code}`);
    }))), [`${base}/terminals/${terminal.id}/io`, `${base}/scene/ports/${pagePort}/tunnel`]);
    assert.deepEqual(outcomes, ["closed 1006", "closed 1006"], `from ${from}: never opened`);
    await tab.close();
  }
  assert.deepEqual(upgrades.map(u => [u.origin?.replace(/:\d+$/, ""), u.status]), [
    ["http://localhost", 403], ["http://localhost", 403], ["http://rebound.test", 403], ["http://rebound.test", 403],
  ], "every attempt carried its page's Origin and was refused before the upgrade");
  assert.deepEqual(written, [], "nothing a page sent reached the terminal");
});
