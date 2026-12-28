// A page an own Session made, looked at without a server of its own (src/scene/page-files.ts), over the real upgrade (src/terminal/routes.ts):
// WS …/scene/page/tunnel, plain HTTP inside. What must never come out is each asked for on its own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { Agent, request, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import Fastify from "fastify";
import { WebSocket, createWebSocketStream } from "ws";
import { WorkflowService } from "@evoloop/core";
import { buildServer } from "../src/server.ts";
import type { GateDeps, OwnSessionFacts } from "../src/terminal/gate.ts";
import type { TerminalManager } from "../src/terminal/manager.ts";
import { attachTerminalUpgrades, MAX_TUNNELS, type TerminalRouteDeps } from "../src/terminal/routes.ts";

const projectId = "10000000-0000-4000-8000-000000000001", sessionId = "20000000-0000-4000-8000-000000000002", seatSessionId = "20000000-0000-4000-8000-000000000003";
const ownerToken = "o".repeat(32), memberToken = "m".repeat(32);
const identities = [{ token: ownerToken, actorId: "owner", projectIds: [projectId], permissions: ["task", "session"] },
  { token: memberToken, actorId: "member", projectIds: [projectId], permissions: ["task", "session"] }];

/** `work`: the Session's working directory, a repository; `root`: what is around it. */
async function place(t: TestContext, repository = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "page-files-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, "work"); await mkdir(work);
  const put = async (path: string, text: string | Buffer = path) => { await mkdir(join(work, path, ".."), { recursive: true }); await writeFile(join(work, path), text); };
  if (repository) execFileSync("git", ["init", "-q", work]);
  await writeFile(join(root, "outside.txt"), "outside");
  return { root, work, put };
}
function terminals(session: () => OwnSessionFacts | null, more: Partial<TerminalRouteDeps> = {}) {
  const gate: GateDeps = { identities: async () => identities as never, owner: async () => "owner", settings: async () => ({ terminal: false }),
    ownSession: async (_p, id) => id === sessionId ? session() : null, seatSession: async (_p, id) => id === seatSessionId ? { seatId: "seat", state: "ready", cwd: tmpdir() } : null, canWrite: () => true };
  const log: Record<string, unknown>[] = [];
  return { log, deps: { gate, manager: {} as TerminalManager, log: event => log.push(event),
    ports: { listeners: async () => { throw new Error("no port is looked at for a page"); }, cwdOf: async () => null, denied: () => new Set() }, ...more } satisfies TerminalRouteDeps };
}
async function service(t: TestContext, session: () => OwnSessionFacts | null, more: Partial<TerminalRouteDeps> = {}) {
  const { deps, log } = terminals(session, more), app = Fastify();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  const sockets = new Set<Socket>(); app.server.on("connection", socket => sockets.add(socket));
  t.after(async () => { detach(); for (const socket of sockets) socket.destroy(); await app.close(); });
  return { base: `127.0.0.1:${(app.server.address() as { port: number }).port}`, log };
}
type Opened = { ws: WebSocket } | { status: number; message: string };
function open(t: TestContext, base: string, { id = sessionId, what = "page", headers = { authorization: `Bearer ${ownerToken}` } }: { id?: string; what?: string; headers?: Record<string, string> } = {}): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/api/projects/${projectId}/sessions/${id}/scene/${what}/tunnel`, { headers });
    t.after(() => ws.terminate());
    ws.once("open", () => resolve({ ws })); ws.on("error", reject);
    ws.once("unexpected-response", (_q, res) => { let body = ""; res.on("data", chunk => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, message: JSON.parse(body).message })); });
  });
}
interface Got { status: number; headers: IncomingHttpHeaders; body: Buffer; text: string }
/** As the client does it: a port of its own passed on, one WebSocket per connection. The path goes out as it is written here: nothing tidies a `..` away. */
async function browser(t: TestContext, base: string) {
  const all: WebSocket[] = [], agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const relay = createServer(socket => {
    socket.on("error", () => {});
    void open(t, base).then(opened => {
      assert.ok("ws" in opened, JSON.stringify(opened)); all.push(opened.ws);
      const stream = createWebSocketStream(opened.ws); pipeline(socket, stream, () => {}); pipeline(stream, socket, () => {});
    });
  });
  await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
  t.after(() => { agent.destroy(); relay.close(); });
  const { port } = relay.address() as { port: number };
  const ask = (path: string, method = "GET") => new Promise<IncomingMessage>((resolve, reject) => { request({ agent, path, method, host: "127.0.0.1", port }, resolve).on("error", reject).end(); });
  const get = async (path: string, method = "GET"): Promise<Got> => {
    const res = await ask(path, method), chunks: Buffer[] = []; for await (const chunk of res) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks); return { status: res.statusCode!, headers: res.headers, body, text: body.toString("utf8") };
  };
  return { ask, get, all };
}
const own = (cwd: string, more: Partial<OwnSessionFacts> = {}) => (): OwnSessionFacts => ({ state: "open", ownerActorId: "owner", cwd, ...more });
const nothing = async (b: { get(path: string): Promise<Got> }, paths: string[]) => {
  const words = new Set<string>();
  for (const path of paths) { const got = await b.get(path); assert.equal(got.status, 404, `${path}: ${got.status} ${got.text.slice(0, 80)}`); words.add(got.text); }
  assert.equal(words.size, 1, "why it is not given is not told");
};

test("a page and what it asks for: the files as they are now, over one connection", async t => {
  const p = await place(t); await p.put("index.html", "<h1>一</h1>"); await p.put("web/关于 我.html", "about"); await p.put("web/a.css", "a{}"); await p.put("web/a.js", "1"); await p.put("empty.txt", "");
  const { base, log } = await service(t, own(p.work)), b = await browser(t, base);
  const first = await b.get("/index.html");
  assert.deepEqual([first.status, first.text, first.headers["content-type"], first.headers["cache-control"], first.headers["content-length"], first.headers["x-content-type-options"]],
    [200, "<h1>一</h1>", "text/html; charset=utf-8", "no-store", "12", "nosniff"]);
  await p.put("index.html", "<h1>二</h1>");
  assert.equal((await b.get("/index.html?v=1")).text, "<h1>二</h1>", "what changed is there the next time, whatever comes after the question mark");
  assert.equal((await b.get(`/web/${encodeURIComponent("关于 我.html")}`)).text, "about");
  assert.equal((await b.get("/web/a.css")).headers["content-type"], "text/css; charset=utf-8");
  assert.match((await b.get("/web/a.js")).headers["content-type"]!, /^text\/javascript/);
  const head = await b.get("/index.html", "HEAD"); assert.deepEqual([head.status, head.headers["content-length"], head.body.length], [200, "12", 0]);
  const empty = await b.get("/empty.txt"); assert.deepEqual([empty.status, empty.body.length], [200, 0]);
  assert.equal(b.all.length, 1);
  assert.deepEqual(log.map(event => [event.event, event.sessionId, event.actorId]), [["page.open", sessionId, "owner"]]);
});

test("a directory gives its index.html and is never listed", async t => {
  const p = await place(t); await p.put("index.html", "top"); await p.put("web/index.html", "web"); await p.put("bare/a.txt");
  const b = await browser(t, (await service(t, own(p.work))).base);
  assert.equal((await b.get("/")).text, "top"); assert.equal((await b.get("/web/")).text, "web");
  const moved = await b.get("/web"); assert.deepEqual([moved.status, moved.headers.location], [302, "/web/"], "so that what the page names next to it is found");
  await nothing(b, ["/bare/", "/index.html/"]);
});

test("nothing outside the working directory: .., however it is written", async t => {
  const p = await place(t); await p.put("web/a.txt");
  const b = await browser(t, (await service(t, own(p.work))).base);
  await nothing(b, ["/../outside.txt", "/web/../../outside.txt", "/%2e%2e/outside.txt", "/%2E%2E%2Foutside.txt", "/..%2foutside.txt", "/web/..%2f..%2foutside.txt", "/%252e%252e/outside.txt", "/..%5coutside.txt",
    `/${encodeURIComponent(join(p.root, "outside.txt"))}`, `/${join(p.root, "outside.txt")}`, "/./web/a.txt", "//web/a.txt", "/web//a.txt", "/web/a.txt%00.html", "/%zz", "/web/../web/a.txt", "/nothing.html"]);
});

test("a link is followed only to what would be given anyway", async t => {
  const p = await place(t); await p.put("web/a.txt", "a"); await p.put(".env", "secret"); await p.put(".gitignore", "dist/\n"); await p.put("dist/x.js"); await mkdir(join(p.root, "work-other"));
  await writeFile(join(p.root, "work-other", "b.txt"), "next door"); await mkdir(join(p.work, "linked"));
  for (const [name, to] of [["out.txt", "../outside.txt"], ["up", ".."], ["other", join(p.root, "work-other")], ["env.txt", ".env"], ["repo", ".git"], ["built", "dist"], ["round", "round"], ["linked/index.html", "../../outside.txt"], ["in.txt", "web/a.txt"]] as const) await symlink(to, join(p.work, name));
  const b = await browser(t, (await service(t, own(p.work))).base);
  await nothing(b, ["/out.txt", "/up/outside.txt", "/up", "/other/b.txt", "/env.txt", "/repo/config", "/built/x.js", "/round", "/linked/"]);
  assert.equal((await b.get("/in.txt")).text, "a");
});

test("not .git, not what begins with a dot, not what git ignores, in a repository inside as well", async t => {
  const p = await place(t); await p.put(".env", "secret"); await p.put("web/.hidden/a.txt"); await p.put(".gitignore", "node_modules/\n*.secret\nvendor/\n"); await p.put("node_modules/x/index.js"); await p.put("web/a.secret");
  await p.put("vendor/lib/a.txt"); await p.put("inner/.gitignore", "own.txt\n"); await p.put("inner/own.txt"); await p.put("inner/seen.txt", "seen"); await p.put("inner/b.secret"); await p.put("web/kept.txt", "kept");
  for (const inside of ["vendor/lib", "inner"]) execFileSync("git", ["init", "-q", join(p.work, inside)]);
  await writeFile(join(p.work, "inner/.git/info/exclude"), "private.txt\n"); await p.put("inner/private.txt");
  const b = await browser(t, (await service(t, own(p.work))).base);
  await nothing(b, ["/.env", "/%2eenv", "/.git/config", "/.git/", "/.gitignore", "/web/.hidden/a.txt", "/node_modules/x/index.js", "/node_modules", "/node_modules/x/", "/web/a.secret", "/vendor/lib/a.txt", "/inner/own.txt", "/inner/private.txt", "/inner/.git/config"]);
  assert.equal((await b.get("/web/kept.txt")).text, "kept"); assert.equal((await b.get("/inner/seen.txt")).text, "seen");
});

test("a working directory that is no repository has nothing ignored; one whose repository cannot be read gives nothing", async t => {
  const p = await place(t, false); await p.put("index.html", "top"); await p.put(".env");
  const b = await browser(t, (await service(t, own(p.work))).base);
  assert.equal((await b.get("/")).text, "top"); await nothing(b, ["/.env"]);
  await p.put(".git", "gitdir: /nonexistent/worktrees/gone\n");
  assert.equal((await b.get("/index.html")).status, 500, "what it ignores is not known");
});

test("only GET and HEAD; 20 MB at most; what is not known is a download; what is no file is not opened", async t => {
  const p = await place(t); await p.put("a.txt"); await p.put("tool.bin", "x"); await p.put("just.txt", ""); await p.put("over.txt", "");
  await truncate(join(p.work, "just.txt"), 20 * 1024 * 1024); await truncate(join(p.work, "over.txt"), 20 * 1024 * 1024 + 1);
  execFileSync("mkfifo", [join(p.work, "pipe.txt")]);
  const b = await browser(t, (await service(t, own(p.work))).base);
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) { const got = await b.get("/a.txt", method); assert.deepEqual([got.status, got.headers.allow], [405, "GET, HEAD"], method); }
  assert.equal((await b.get("/just.txt")).body.length, 20 * 1024 * 1024); assert.equal((await b.get("/over.txt")).status, 413);
  const unknown = await b.get("/tool.bin"); assert.deepEqual([unknown.headers["content-type"], unknown.headers["content-disposition"]], ["application/octet-stream", "attachment"]);
  await nothing(b, ["/pipe.txt"]);
});

test("a file cut short while it is being given breaks off: it is not waited for, nor taken for whole", async t => {
  const p = await place(t); await p.put("big.txt", Buffer.alloc(16 * 1024 * 1024, "a"));
  const b = await browser(t, (await service(t, own(p.work))).base), res = await b.ask("/big.txt");
  await delay(100); await truncate(join(p.work, "big.txt"), 10);
  await assert.rejects(async () => { for await (const _ of res) { /* read on */ } });
});

test("who may connect: the owner, to a Session they opened, while it is open", async t => {
  const p = await place(t); await p.put("index.html");
  const { base } = await service(t, own(p.work));
  assert.deepEqual(await open(t, base, { headers: {} }), { status: 401, message: "需要有效的本机访问令牌" });
  assert.deepEqual(await open(t, base, { headers: { authorization: `Bearer ${memberToken}` } }), { status: 403, message: "终端和预览只给项目所有者" });
  assert.equal((await open(t, base, { headers: { authorization: `Bearer ${ownerToken}`, origin: "http://127.0.0.1" } }) as { status: number }).status, 403, "no web page");
  assert.deepEqual(await open(t, base, { id: seatSessionId }), { status: 404, message: "这不是你自己开的会话" }, "a team seat's Session has ports only");
  assert.deepEqual(await open(t, (await service(t, own(p.work, { ownerActorId: "somebody" }))).base), { status: 403, message: "这个会话不是你开的" });
  assert.deepEqual(await open(t, (await service(t, own(p.work, { state: "closed" }))).base), { status: 409, message: "这个会话现在不是开着的" });
  assert.deepEqual(await open(t, (await service(t, own(join(p.root, "gone")))).base), { status: 404, message: "这个会话的工作目录不在了" });
});

test("a Session that ends takes its pages with it, and so many connections are the most", async t => {
  const p = await place(t); await p.put("index.html", "top"); let state = "open";
  const { base } = await service(t, () => own(p.work, { state })(), { recheckMs: 40 }), b = await browser(t, base);
  assert.equal((await b.get("/")).text, "top");
  const more = await Promise.all(Array.from({ length: MAX_TUNNELS }, () => open(t, base)));
  assert.deepEqual(more.filter(one => "status" in one).map(one => (one as { status: number }).status), [409]);
  const closed = new Promise<number>(resolve => b.all[0]!.once("close", resolve)); state = "closed";
  assert.equal(await closed, 4403);
});

test("the service stops though a page is being looked at", async t => {
  const p = await place(t); await p.put("index.html");
  const app = await buildServer({ credentials: identities as never, service: new WorkflowService({} as never), terminals: terminals(own(p.work)).deps });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const opened = await open(t, `127.0.0.1:${(app.server.address() as { port: number }).port}`); assert.ok("ws" in opened, JSON.stringify(opened));
  const over = new Promise(resolve => opened.ws.once("close", resolve));
  assert.equal(await Promise.race([app.close().then(() => "stopped"), delay(5000, "still waiting", { ref: false })]), "stopped"); await over;
});
