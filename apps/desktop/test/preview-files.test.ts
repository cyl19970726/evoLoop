// Web files with no server: which one is shown after a Turn (session/opening.ts), how the preview's server of files is addressed (scene/address.ts)
// and reached (main/preview-proxy.ts).
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { startProxy } from "../src/main/preview-proxy";
import { fileShown, filePath, readAddress } from "../src/renderer/pages/scene/address";
import { firstLook, look, take, webFile } from "../src/renderer/pages/session/opening";
import { alreadyThere, FILES, filesHost, noPreview } from "../src/shared/preview";

test("the file the reply links to is shown; with no link the one written last, an index.html first where several were written", () => {
  assert.equal(webFile(["index.html", "about.html"], ["about.html"]), "about.html");
  assert.equal(webFile(["a.html"], ["a.html", "old/b.html"]), "old/b.html", "the last one said");
  assert.equal(webFile(["a.html", "site/index.html", "site/deep/index.html", "b.html"], []), "site/index.html");
  assert.equal(webFile(["a.html", "b.htm"], []), "b.htm");
  assert.equal(webFile(["cart.css", "notes.md"], ["index.html"]), null, "the Turn wrote no page");
  assert.equal(webFile(["index.html"], ["notes.md"]), "index.html", "a link to another kind of file says nothing");
});

test("a page shown from the files is not in the way of a server that appears, nor is a server gone to earlier in the way of a file", () => {
  const begun = () => firstLook({ turn: { id: "t1", startedAt: "2026-01-01T00:00:00Z", over: false }, services: [], replies: [] });
  const page = { port: FILES, path: "/index.html" }, server = { port: 3000, path: "/" };
  const watched = begun();
  assert.equal(take(watched, "file", page, false), "open");
  assert.equal(take(watched, "file", { port: FILES, path: "/about.html" }, false), null, "once in a Turn");
  assert.equal(take(watched, "service", server, false), "open");
  for (const from of ["service", "reply"] as const) {
    const after = begun();
    take(after, from, server, false);
    // Asked for only once nothing listed answers: the server of earlier is gone.
    assert.equal(take(after, "file", page, false), "open", from);
  }
  assert.equal(take(begun(), "file", page, true), "mark", "somebody is at something else");
  const turned = begun();
  look(turned, { turn: { id: "t2", startedAt: "2026-01-01T00:01:00Z", over: false }, services: [], replies: [] });
  assert.equal(take(turned, "file", page, false), "open", "a new Turn begins afresh");
});

test("a file that is shown is already there whatever place in it was gone to; a server's path is another one", () => {
  const at = (port: number, path: string) => ({ ...noPreview, port, path });
  assert.equal(alreadyThere(at(FILES, "/index.html#cart"), FILES, "/index.html"), true);
  assert.equal(alreadyThere(at(FILES, "/index.html?tab=2"), FILES, "/index.html"), true);
  assert.equal(alreadyThere(at(FILES, "/a.html"), FILES, "/index.html"), false);
  assert.equal(alreadyThere(at(3000, "/shop#cart"), 3000, "/shop"), false);
});

test("a file's address is its path, written and read back as the engine writes it", () => {
  assert.equal(filePath("index.html"), "/index.html");
  assert.equal(filePath("web/关于 我们.html"), "/web/%E5%85%B3%E4%BA%8E%20%E6%88%91%E4%BB%AC.html");
  assert.equal(filePath("a#b?c%.html"), "/a%23b%3Fc%25.html");
  assert.equal(fileShown(filePath("web/关于 我们.html")), "web/关于 我们.html");
  assert.equal(fileShown("/index.html?x=1#top"), "index.html");
});

test("in the box, while a file is shown, a name is a file and a port is still a port", () => {
  assert.deepEqual(readAddress("about.html", FILES), { port: FILES, path: "/about.html" });
  assert.deepEqual(readAddress("web/index.html", FILES), { port: FILES, path: "/web/index.html" });
  assert.deepEqual(readAddress("/web/index.html", FILES), { port: FILES, path: "/web/index.html" });
  assert.deepEqual(readAddress("localhost:3000/", FILES), { port: 3000, path: "/" });
  assert.deepEqual(readAddress("3000", FILES), { port: 3000, path: "/" });
  assert.deepEqual(readAddress(":3000/shop", FILES), { port: 3000, path: "/shop" });
  assert.equal(readAddress("https://example.com/", FILES), null, "another machine's, as ever");
  assert.equal(readAddress("about.html", 3000), null, "with a server shown it reads as before");
});

test("the files are reached over a way of their own, by their name alone", async t => {
  const server = createServer((incoming, response) => response.end(`${incoming.headers.host} ${incoming.url}`));
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const asked: number[] = [];
  const proxy = await startProxy({ tunnel: async port => {
    asked.push(port);
    const socket = connect((server.address() as { port: number }).port, "127.0.0.1");
    await new Promise<void>(done => socket.once("connect", done));
    return socket;
  } });
  t.after(() => proxy.close());
  const authorization = `Basic ${Buffer.from(`${proxy.user}:${proxy.password}`).toString("base64")}`;
  const through = (url: string) => new Promise<string>((done, failed) => {
    const out = request({ host: "127.0.0.1", port: proxy.port, path: url, headers: { host: new URL(url).host, "proxy-authorization": authorization } }, response => {
      let text = ""; response.setEncoding("utf8"); response.on("data", part => { text += part; }); response.on("end", () => done(text));
    });
    out.on("error", failed); out.end();
  });
  assert.equal(await through(`http://${filesHost}/web/index.html`), `${filesHost} /web/index.html`);
  assert.equal(await through("http://localhost/"), "localhost /", "port 80 of the machine is another thing");
  assert.equal(await through(`http://${filesHost}/about.html`), `${filesHost} /about.html`);
  assert.deepEqual(asked, [FILES, 80]);
  // Nothing but plain requests: a way opened to that name leads nowhere.
  const joined = await new Promise<string>((done, failed) => {
    const socket = connect(proxy.port, "127.0.0.1");
    let text = ""; socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`CONNECT ${filesHost}:80 HTTP/1.1\r\nhost: ${filesHost}:80\r\nproxy-authorization: ${authorization}\r\n\r\n`));
    socket.on("data", part => { text += part; socket.destroy(); done(text); });
    socket.on("error", failed);
  });
  assert.match(joined, /^HTTP\/1\.1 502 /);
  assert.deepEqual(asked, [FILES, 80]);
});
