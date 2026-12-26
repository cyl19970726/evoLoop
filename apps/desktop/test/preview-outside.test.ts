/** What the preview shows, opened in the person's own browser: which page it is, and when it is not. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import type { PreviewHost, PreviewPage } from "../src/main/preview-host";
import { listensHere } from "../src/main/preview-outside";
import { requestHandler } from "../src/main/requests";
import { client, service, signedIn, tempDir } from "./fixture/setup";
import { uuid } from "./fixture/service";
import { accept } from "./fixture/websocket";

const session = uuid(800), other = uuid(801);
const notHere = "这个服务不在这台电脑上，没法在你的浏览器里打开。";

/** A development server on this computer, on one of its two addresses only. */
async function server(t: TestContext, host = "127.0.0.1"): Promise<number> {
  const made = createServer((_request, response) => response.end("ok"));
  await new Promise<void>((done, failed) => { made.once("error", failed); made.listen(0, host, done); });
  t.after(() => { made.closeAllConnections(); made.close(); });
  return (made.address() as { port: number }).port;
}
/** A port nothing listens on: one that was free a moment ago. */
async function nobody(): Promise<number> {
  const made = createServer();
  await new Promise<void>(done => made.listen(0, "127.0.0.1", done));
  const { port } = made.address() as { port: number };
  await new Promise(done => made.close(done));
  return port;
}

/** The client signed in; the service gives the ports in `given`. `page` is what the view has on show, moved by the test. */
async function scene(t: TestContext, given: number[]) {
  const from = await service(t), asked: number[] = [], opened: string[] = [], shown: { page: PreviewPage | null } = { page: null };
  from.upgrade = (incoming, socket) => {
    const port = Number(/\/scene\/ports\/(\d+)\/tunnel$/.exec(incoming.url!)?.[1]);
    asked.push(port);
    if (given.includes(port)) return void accept(incoming, socket);
    const body = JSON.stringify({ code: "FORBIDDEN", message: "这个端口不是这个会话起的。" });
    socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  const host = { page: () => shown.page, drop: () => undefined } as unknown as PreviewHost;
  const dir = tempDir(t), app = client(t, dir, undefined, { preview: host }), spaceId = await signedIn(app, from);
  const engine = app.opened(spaceId)!.engine;
  for (let turn = 0; engine.link.view.state !== "online"; turn++) { assert.ok(turn < 200); await new Promise(next => setTimeout(next, 25)); }
  const handle = requestHandler(app, async () => { throw new Error("a link of a page's, not the preview's"); }, async url => { opened.push(url); });
  const press = async (agreed: boolean, sessionId = session, more: object = {}) => {
    const reply = await handle("preview.outside", { spaceId, sessionId, agreed, ...more });
    return reply.ok ? reply.value : reply.error.message;
  };
  return { app, spaceId, from, asked, opened, shown, press, handle };
}

test("the first time a session is asked, then opened; after that it is opened at once, and another session is asked again", async t => {
  const port = await server(t), { shown, press, opened, app, spaceId } = await scene(t, [port]);
  shown.page = { secure: false, port, path: "/退款?页=1#末" };
  assert.equal(await press(false), "ask");
  // Not opened: the next time it is asked again.
  assert.equal(await press(false), "ask");
  assert.equal(opened.length, 0);
  assert.equal(await press(true), "opened");
  assert.deepEqual(opened, [new URL(`http://localhost:${port}/退款?页=1#末`).href]);
  shown.page = { secure: true, port, path: "//example.com/a" };
  assert.equal(await press(false), "opened");
  // As the page on show came, and whatever its path looks like, on this computer.
  assert.equal(opened[1], `https://localhost:${port}//example.com/a`);
  assert.equal(await press(false, other), "ask");
  // Kept with the session, not in the memory of this run.
  const again = requestHandler(app, async () => {}, async url => { opened.push(url); });
  assert.deepEqual(await again("preview.outside", { spaceId, sessionId: session, agreed: false }), { ok: true, value: "opened" });
});

test("where the answer cannot be written down, as on a full disk, it still opens the page, and is asked for again the next time", async t => {
  const port = await server(t), { shown, press, opened, app, spaceId } = await scene(t, [port]);
  app.opened(spaceId)!.store.setPlace = () => undefined;
  shown.page = { secure: false, port, path: "/" };
  assert.equal(await press(false), "ask");
  assert.equal(await press(true), "opened");
  assert.deepEqual(opened, [`http://localhost:${port}/`]);
  assert.equal(await press(false), "ask");
});

test("while the question stands the page may move itself: what is opened is the one that was pressed on", async t => {
  const port = await server(t), second = await server(t), { shown, press, opened } = await scene(t, [port, second]);
  shown.page = { secure: false, port, path: "/refunds" };
  assert.equal(await press(false), "ask");
  shown.page = { secure: false, port: second, path: "/elsewhere" };
  assert.equal(await press(true), "opened");
  assert.deepEqual(opened, [`http://localhost:${port}/refunds`]);
  // One answer, one page.
  shown.page = null;
  assert.notEqual(await press(true), "opened");
  assert.equal(opened.length, 1);
});

test("a page that moved itself to the service's own port is not opened there, though something listens", async t => {
  const port = await server(t), { shown, press, opened, from, asked } = await scene(t, [port]);
  const own = Number(new URL(from.origin).port);
  shown.page = { secure: false, port, path: "/" };
  await press(false); await press(true);
  assert.equal(opened.length, 1);
  // It did not come, or is still on its way: there is no page to open.
  shown.page = null;
  assert.equal(await press(false), "这一页还没打开。");
  // Even were it taken for loaded: the service is asked for the port each time, and does not give its own.
  shown.page = { secure: false, port: own, path: "/" };
  assert.ok(await listensHere(own));
  assert.equal(await press(false), "这个端口不是这个会话起的。");
  assert.equal(asked.at(-1), own);
  assert.equal(opened.length, 1);
});

test("a server that listens on ::1 alone is found here, and opened by the name that leads to it", async t => {
  const port = await server(t, "::1"), { shown, press, opened } = await scene(t, [port]);
  shown.page = { secure: false, port, path: "/" };
  assert.equal(await press(false), "ask");
  assert.equal(await press(true), "opened");
  assert.deepEqual(opened, [`http://localhost:${port}/`]);
});

test("a port the service gives and nobody has here is another computer's: said, and not opened", async t => {
  const port = await nobody(), { shown, press, opened } = await scene(t, [port]);
  shown.page = { secure: false, port, path: "/" };
  assert.equal(await press(false), notHere);
  assert.equal(await press(true), "这一页还没打开。");
  assert.deepEqual(opened, []);
});

test("the page names no address, and an http link to this computer still leads nowhere", async t => {
  const port = await server(t), { shown, press, opened, handle } = await scene(t, [port]);
  shown.page = { secure: false, port, path: "/" };
  for (const more of [{ url: "http://localhost:1/" }, { port: 1 }, { path: "/x" }]) assert.equal(await press(false, session, more), "页面发来的请求不对。");
  for (const url of [`http://localhost:${port}/`, `http://127.0.0.1:${port}/`, `http://[::1]:${port}/`])
    assert.deepEqual(await handle("external.open", { url }), { ok: false, error: { code: "INVALID_REQUEST", message: "页面发来的请求不对。" } });
  assert.deepEqual(opened, []);
});

test("a service of another address opens nothing here, though the same port has a server on this computer", async t => {
  const port = await server(t), { app, spaceId, shown, press, opened, asked } = await scene(t, [port]);
  shown.page = { secure: false, port, path: "/" };
  app.opened(spaceId)!.info.origin = "https://team.example.com";
  assert.equal(await press(false), notHere);
  assert.deepEqual([opened, asked], [[], []]);
});
