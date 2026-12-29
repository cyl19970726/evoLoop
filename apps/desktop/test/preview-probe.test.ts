/** Whether a port answers with a web page (main/preview-probe.ts): asked of real servers on this machine. */
import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import { connect, createServer as createRaw, type AddressInfo, type Server as RawServer, type Socket } from "node:net";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { answersPage } from "../src/main/preview-probe";

async function listening(t: TestContext, server: Server | RawServer): Promise<number> {
  const open = new Set<Socket>();
  // The asking side hangs up on what is not a page: a reset here is that.
  server.on("connection", (socket: Socket) => { open.add(socket); socket.on("error", () => undefined); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { for (const socket of open) socket.destroy(); server.close(); });
  return (server.address() as AddressInfo).port;
}
const web = (t: TestContext, answer: RequestListener) => listening(t, createServer(answer));
const probe = (port: number, path = "/", ms = 5_000) => answersPage(async () => {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  return socket;
}, port, path, ms);
const send = (status: number, headers: Record<string, string>): RequestListener => (_, answer) => { answer.writeHead(status, headers).end("<p>"); };

test("a page is one", async t => {
  const asked: Array<[string | undefined, string | undefined]> = [];
  const port = await web(t, (request, answer) => { asked.push([request.url, request.headers.host]); answer.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<p>"); });
  assert.equal(await probe(port, "/shop?x=1#/cart"), true);
  assert.deepEqual(asked, [["/shop?x=1", `localhost:${port}`]]);
});

test("an API, a missing page and a database are not", async t => {
  assert.equal(await probe(await web(t, send(200, { "content-type": "application/json" }))), false);
  assert.equal(await probe(await web(t, send(404, { "content-type": "text/html" }))), false);
  // Something that speaks first and is not HTTP at all.
  assert.equal(await probe(await listening(t, createRaw(socket => { socket.end("5.7.0 mysql_native_password"); }))), false);
  // Something that takes the connection and says nothing: not waited for.
  assert.equal(await probe(await listening(t, createRaw(() => undefined)), "/", 200), false);
});

test("its own redirects are followed, one elsewhere is not", async t => {
  const port = await web(t, (request, answer) => {
    if (request.url === "/") answer.writeHead(302, { location: "/home" }).end();
    else answer.writeHead(200, { "content-type": "text/html" }).end("<p>");
  });
  assert.equal(await probe(port), true);
  assert.equal(await probe(await web(t, send(302, { location: "http://example.com/" }))), false);
  assert.equal(await probe(await web(t, send(302, { location: "/again" }))), false);
});

test("a connection that comes after the time is up is hung up", async () => {
  const late = new PassThrough();
  assert.equal(await answersPage(() => new Promise(done => setTimeout(() => done(late), 100)), 3000, "/", 20), false);
  await new Promise(done => setTimeout(done, 200));
  assert.equal(late.destroyed, true);
});

test("a tunnel that cannot be opened is no page", async () => {
  assert.equal(await answersPage(() => Promise.reject(new Error("refused")), 3000, "/"), false);
});
