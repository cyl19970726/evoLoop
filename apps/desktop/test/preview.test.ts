/** The preview's way out: a proxy of its own on this computer, and a tunnel of the service for the development server's port. */
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { connect, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { isLocalName, isPrivate, startProxy, type PreviewProxy } from "../src/main/preview-proxy";
import { noPreview, typing } from "../src/shared/preview";
import { duplexOver, Refused } from "../src/main/tunnel";
import type { PreviewHost } from "../src/main/preview-host";
import { requestHandler } from "../src/main/requests";
import { client, service, signedIn, tempDir } from "./fixture/setup";
import { uuid } from "./fixture/service";
import { accept } from "./fixture/websocket";

const session = uuid(800);

/** A development server, and the service that passes its port through to this session alone. */
async function scene(t: TestContext) {
  const asked: Array<{ path: string; host: string | undefined; proxy: boolean; body: string }> = [];
  /** What the answer without an end has put out, and the connections of the ones that are still open. */
  const flood = { sent: 0 }, open: Socket[] = [];
  const dev = createServer((incoming, response) => {
    if (incoming.url === "/flood") {
      const piece = Buffer.alloc(1 << 20, 120);
      response.writeHead(200);
      const more = () => { while (flood.sent < 200 << 20 && !response.destroyed) { flood.sent += piece.length; if (!response.write(piece)) return void response.once("drain", more); } response.end(); };
      return more();
    }
    if (incoming.url === "/half") { open.push(incoming.socket); response.writeHead(200, { "content-length": "100" }); return void response.write("half"); }
    if (incoming.url === "/policed") return void response.writeHead(200, { "content-security-policy": "default-src 'self'" }).end();
    if (incoming.url === "/odd") return void incoming.socket.end("HTTP/1.1 099 Odd\r\ncontent-length: 0\r\n\r\n");
    let body = "";
    incoming.on("data", chunk => { body += chunk; });
    incoming.on("end", () => {
      asked.push({ path: incoming.url!, host: incoming.headers.host, proxy: Object.keys(incoming.headers).some(name => name.startsWith("proxy-")), body });
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(incoming.url === "/big" ? "字".repeat(100_000) : `答 ${incoming.url}`);
    });
  });
  dev.on("upgrade", (_incoming, socket) => { open.push(socket as Socket); socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n"); });
  await new Promise<void>(done => dev.listen(0, "127.0.0.1", done));
  t.after(() => { dev.closeAllConnections(); dev.close(); });
  const port = (dev.address() as { port: number }).port;
  const from = await service(t), tunnels: Array<{ path: string; authorization: string | undefined; origin: string | undefined }> = [];
  from.upgrade = (incoming, socket) => {
    tunnels.push({ path: incoming.url!, authorization: incoming.headers.authorization, origin: incoming.headers.origin });
    if (!incoming.url!.endsWith(`/sessions/${session}/scene/ports/${port}/tunnel`)) return void socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    const side = accept(incoming, socket), to = connect(port, "127.0.0.1");
    side.onData(bytes => to.write(bytes));
    side.onClose(() => to.destroy());
    to.on("data", bytes => { if (!side.send(bytes)) { to.pause(); side.onDrain(() => to.resume()); } });
    to.on("end", () => side.close());
    to.on("error", () => side.close());
  };
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), refused: string[] = [];
  const engine = app.opened(spaceId)!.engine;
  for (let turn = 0; engine.link.view.state !== "online"; turn++) { assert.ok(turn < 200); await new Promise(next => setTimeout(next, 25)); }
  const proxy = await startProxy({ tunnel: to => engine.openTunnel(session, to), refused: message => refused.push(message), resolve: async () => "192.168.0.7" });
  t.after(() => proxy.close());
  return { port, proxy, tunnels, asked, refused, flood, open, dev };
}

const password = (proxy: PreviewProxy) => `Basic ${Buffer.from(`${proxy.user}:${proxy.password}`).toString("base64")}`;
const through = (proxy: PreviewProxy, url: string, headers: Record<string, string> = { "proxy-authorization": password(proxy) }, body?: string) =>
  new Promise<{ status: number; text: string }>((done, failed) => {
    const out = request({ host: "127.0.0.1", port: proxy.port, path: url, method: body === undefined ? "GET" : "POST", headers: { host: new URL(url).host, ...headers } }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; });
      response.on("end", () => done({ status: response.statusCode!, text }));
    });
    out.on("error", failed);
    out.end(body);
  });
const joined = (proxy: PreviewProxy, to: string, authorization = password(proxy)) => new Promise<string>((done, failed) => {
  const socket = connect(proxy.port, "127.0.0.1");
  let text = "";
  socket.setEncoding("utf8");
  socket.on("connect", () => socket.write(`CONNECT ${to} HTTP/1.1\r\nhost: ${to}\r\nproxy-authorization: ${authorization}\r\n\r\n`));
  socket.on("data", chunk => {
    const first = !text.includes("\r\n\r\n");
    text += chunk;
    if (first && text.startsWith("HTTP/1.1 200")) socket.write(`GET /socket HTTP/1.1\r\nhost: ${to}\r\nconnection: close\r\n\r\n`);
  });
  socket.on("end", () => done(text));
  socket.on("close", () => done(text));
  socket.on("error", failed);
});

test("the development server is reached over the session's own tunnel, which carries the token and nothing else does", async t => {
  const { port, proxy, tunnels, asked } = await scene(t);
  assert.deepEqual(await through(proxy, `http://localhost:${port}/a?b=1`), { status: 200, text: "答 /a?b=1" });
  assert.equal((await through(proxy, `http://127.0.0.1:${port}/big`)).text, "字".repeat(100_000));
  assert.equal((await through(proxy, `http://localhost:${port}/form`, undefined, "名字=甲")).text, "答 /form");
  assert.deepEqual(asked.map(item => [item.path, item.proxy, item.body]), [["/a?b=1", false, ""], ["/big", false, ""], ["/form", false, "名字=甲"]]);
  assert.equal(asked[0]!.host, `localhost:${port}`);
  // One tunnel is kept and used again.
  assert.equal(tunnels.length, 1);
  assert.match(tunnels[0]!.authorization!, /^Bearer ./);
  assert.equal(tunnels[0]!.origin, undefined);
  // A WebSocket of the page's, or https of its own machine, asks to be connected.
  assert.match(await joined(proxy, `localhost:${port}`), /答 \/socket/);
});

test("the files of the working directory are asked for over a way of the service's own", async t => {
  const { port, proxy, tunnels } = await scene(t);
  await through(proxy, "http://page.localhost/index.html");
  assert.ok(tunnels[0]!.path.endsWith(`/sessions/${session}/scene/page/tunnel`), tunnels[0]!.path);
  // With a port it is a name of this computer like any other: a server that names its sites by it is reached as before.
  assert.equal((await through(proxy, `http://page.localhost:${port}/`)).status, 200);
  assert.ok(tunnels[1]!.path.endsWith(`/scene/ports/${port}/tunnel`), tunnels[1]!.path);
});

test("without the password nothing is done, and another port, another machine or plain http outside are refused", async t => {
  const { port, proxy, tunnels, asked, refused } = await scene(t);
  for (const headers of [{} as Record<string, string>, { "proxy-authorization": "Basic cHJldmlldzpubw==" }]) assert.equal((await through(proxy, `http://localhost:${port}/`, headers)).status, 407);
  assert.match(await joined(proxy, `localhost:${port}`, "Basic no"), /^HTTP\/1\.1 407/);
  assert.equal(tunnels.length, 0);
  const other = await through(proxy, `http://localhost:${port + 1}/`);
  assert.equal(other.status, 502);
  assert.match(other.text, /不是这个会话起的/);
  assert.equal((await through(proxy, "http://example.com/")).status, 502);
  assert.match(await joined(proxy, "example.com:80"), /^HTTP\/1\.1 502/);
  // A name outside that leads into this network is not followed there.
  assert.match(await joined(proxy, "inner.example.com:443"), /^HTTP\/1\.1 502/);
  assert.match(await joined(proxy, "10.0.0.1:443"), /^HTTP\/1\.1 502/);
  assert.equal(asked.length, 0);
  assert.equal(refused.length, 2);
});

test("a page keeps what its server said of it, and nothing is added that would make it behave otherwise than in a browser", async t => {
  const { port, proxy } = await scene(t);
  const policies = await new Promise<string[]>((done, failed) => {
    const out = request({ host: "127.0.0.1", port: proxy.port, path: `http://localhost:${port}/policed`, headers: { host: `localhost:${port}`, "proxy-authorization": password(proxy) } },
      response => { response.resume(); done(response.headersDistinct["content-security-policy"]!); });
    out.on("error", failed);
    out.end();
  });
  assert.deepEqual(policies, ["default-src 'self'"]);
});

test("an answer that nobody reads holds the server back instead of filling this application", async t => {
  const { port, proxy, flood } = await scene(t);
  const out = request({ host: "127.0.0.1", port: proxy.port, path: `http://localhost:${port}/flood`, headers: { host: `localhost:${port}`, "proxy-authorization": password(proxy) } }, response => response.pause());
  out.on("error", () => {});
  out.end();
  t.after(() => out.destroy());
  await new Promise(next => setTimeout(next, 1500));
  assert.ok(flood.sent > 0 && flood.sent < 64 << 20, `${flood.sent >> 20} MB taken from the server`);
});

/** Whether it came about within a while. */
const within = (work: Promise<unknown>, ms = 3000) => Promise.race([work.then(() => true), new Promise<boolean>(done => setTimeout(() => done(false), ms).unref())]);

test("when the server goes away the page is told: an answer half given ends, and so does a WebSocket", async t => {
  const { port, proxy, open } = await scene(t);
  const half = new Promise<void>(done => {
    const out = request({ host: "127.0.0.1", port: proxy.port, path: `http://localhost:${port}/half`, headers: { host: `localhost:${port}`, "proxy-authorization": password(proxy) } }, response => {
      response.once("data", () => open.shift()!.destroy());
      response.on("error", () => {});
      response.on("close", done);
    });
    out.on("error", () => done());
    out.end();
  });
  assert.ok(await within(half), "the half answer is still waited for");
  const socket = connect(proxy.port, "127.0.0.1");
  t.after(() => socket.destroy());
  let text = "", cut = false;
  const gone = new Promise<void>(done => { socket.on("end", done); socket.on("close", () => done()); socket.on("error", () => done()); });
  socket.on("data", chunk => {
    text += chunk;
    if (cut) return;
    if (text.includes("101 Switching")) { cut = true; open.shift()!.destroy(); }
    else if (text.endsWith("Connection Established\r\n\r\n")) socket.write(`GET /hmr HTTP/1.1\r\nhost: localhost:${port}\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n`);
  });
  socket.on("connect", () => socket.write(`CONNECT localhost:${port} HTTP/1.1\r\nhost: localhost:${port}\r\nproxy-authorization: ${password(proxy)}\r\n\r\n`));
  assert.ok(await within(gone), "the WebSocket is still open");
});

test("a connection the server closed while nothing was asked is not used again", async t => {
  const { port, proxy, refused, dev } = await scene(t);
  // Several at once, so that several connections are kept.
  await Promise.all(["/1", "/2", "/3", "/4"].map(path => through(proxy, `http://localhost:${port}${path}`)));
  // What a development server does after a few seconds of quiet.
  dev.closeIdleConnections();
  await new Promise(next => setTimeout(next, 300));
  // A request with a body is not sent a second time: it has to get a live connection at once.
  assert.deepEqual(await through(proxy, `http://localhost:${port}/later`, undefined, "甲"), { status: 200, text: "答 /later" });
  assert.equal((await through(proxy, `http://localhost:${port}/again`)).status, 200);
  assert.deepEqual(refused, []);
});

test("an answer that cannot be passed on is a page that says so, and nothing else happens", async t => {
  const { port, proxy, refused } = await scene(t);
  assert.equal((await through(proxy, `http://localhost:${port}/odd`)).status, 502);
  assert.equal((await through(proxy, `http://localhost:${port}/next`)).status, 200);
  assert.equal(refused.length, 1);
});

test("which names are this machine's, and which addresses stay inside", () => {
  for (const name of ["localhost", "a.localhost", "127.0.0.1", "127.8.0.1", "[::1]", "0.0.0.0", "LOCALHOST."]) assert.ok(isLocalName(name), name);
  for (const name of ["127.example.com", "localhost.example.com", "10.0.0.1", "example.com"]) assert.ok(!isLocalName(name), name);
  for (const address of ["127.0.0.1", "10.1.2.3", "100.100.1.1", "172.20.0.1", "192.168.1.1", "169.254.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:192.168.0.1", "64:ff9b::7f00:1", "64:ff9b::c0a8:1", "2002:7f00:1::", "2002:a00:1::5"]) assert.ok(isPrivate(address), address);
  for (const address of ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) assert.ok(!isPrivate(address), address);
});

test("what a page asks of the preview reaches the view, as checked, and leaving a project takes its views with it", async t => {
  const calls: unknown[][] = [], from = await service(t);
  const host = new Proxy({}, { get: (_target, name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return name === "watch" ? () => undefined : name === "still" || name === "at" ? Promise.resolve(null) : undefined; } }) as PreviewHost;
  const app = client(t, tempDir(t), undefined, { preview: host }), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  const of = { spaceId, sessionId: session }, rect = { x: 10, y: 20, width: 390, height: 600 };
  assert.deepEqual(await ask("preview.show", { ...of, port: 5173, rect, width: 390 }), { ok: true, value: null });
  assert.deepEqual(await ask("preview.go", { ...of, port: 5173, path: "/登录?x=1" }), { ok: true, value: null });
  assert.deepEqual(await ask("preview.at", { ...of, x: 5, y: 6 }), { ok: true, value: null });
  for (const bad of [["preview.go", { ...of, port: 5173, path: "http://example.com/" }], ["preview.go", { ...of, port: 5173, path: "/a\\b" }], ["preview.show", { ...of, port: 65_536, rect, width: null }]] as const)
    assert.equal((await ask(bad[0], bad[1]) as { ok: boolean }).ok, false);
  assert.deepEqual(calls, [["show", spaceId, session, { port: 5173, rect, width: 390 }], ["go", spaceId, session, { port: 5173, path: "/登录?x=1" }], ["at", spaceId, session, { x: 5, y: 6 }]]);
  await app.logout(spaceId, true);
  assert.deepEqual(calls.at(-1), ["drop", spaceId]);
});

test("a tunnel that is refused is told in the service's words, and one taken back is said to be over", async t => {
  const from = await service(t), answers: Array<"refuse" | "take"> = ["refuse", "take"];
  const why = { code: "NOT_FOUND", message: "这不是你自己开的会话，也不是哪个席位现在的主会话" };
  from.upgrade = (incoming, socket) => {
    if (answers.shift() === "refuse") {
      const body = JSON.stringify(why);
      return void socket.end(`HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    }
    accept(incoming, socket).close(4403);
  };
  let over = 0;
  const open = () => duplexOver(new WebSocket(from.origin.replace(/^http/, "ws") + "/tunnel"), () => over++);
  await assert.rejects(open(), (error: Error) => error instanceof Refused && error.message === why.message);
  assert.equal(over, 1);
  const stream = await open();
  stream.resume();
  await new Promise(done => stream.once("close", done));
  assert.equal(over, 2);
});

test("a key pressed in the view is typing, a click or scrolling is not, and a session starts with none", () => {
  assert.deepEqual(["keyDown", "rawKeyDown", "mouseDown", "mouseWheel", "keyUp"].map(typing), [true, true, false, false, false]);
  assert.equal(noPreview.typedAt, null);
});
