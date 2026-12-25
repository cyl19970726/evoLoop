// The preview tunnel for a team seat's current main Session (src/terminal/gate.ts step 6, tunnel.ts): the owner may watch what a seat's agent
// serves, through the same gate as an own Session. Each counter-example is its own test: the service's own ports when the seat works in the
// service's directory, another seat's port, a non-owner, the seat's terminal, and a main Session replaced while a preview is open.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { WebSocket } from "ws";
import { HUB_IDENTITY_HEADER } from "@evoloop/contracts";
import { checkUpgrade, type GateDeps, type SeatSessionFacts } from "../src/terminal/gate.ts";
import type { TerminalManager } from "../src/terminal/manager.ts";
import { attachTerminalUpgrades, registerTerminalRoutes } from "../src/terminal/routes.ts";
import { checkPort, type PortDeps } from "../src/terminal/tunnel.ts";

const projectId = "10000000-0000-4000-8000-000000000001", seatSessionId = "20000000-0000-4000-8000-000000000002";
const ownerToken = "o".repeat(32), memberToken = "m".repeat(32);
const identities = [{ token: ownerToken, actorId: "owner", projectIds: [projectId], permissions: ["task", "session", "management"] },
  { token: memberToken, actorId: "member", projectIds: [projectId], permissions: ["task", "session", "management"] }];
const SERVICE_PID = 900, SEAT_PID = 901, OTHER_SEAT_PID = 902, HELPER_PID = 903;
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Three directories: the service runs in one, this seat and another seat each work in their own. */
async function dirs(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "seat-preview-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = join(root, "service"), seat = join(root, "seat-a"), other = join(root, "seat-b");
  for (const d of [service, seat, other, join(seat, "web")]) await mkdir(d, { recursive: true });
  return { root, service, seat, other };
}
function gate(seat: () => SeatSessionFacts | null | Promise<SeatSessionFacts | null>, more: Partial<GateDeps> = {}): GateDeps {
  return { identities: async () => identities as never, owner: async () => "owner", settings: async () => ({ terminal: true }),
    ownSession: async () => null, seatSession: async (_p, sessionId) => sessionId === seatSessionId ? seat() : null, canWrite: () => true, ...more };
}
/** A port of this machine that echoes, and who the stand-in `lsof` says listens on it, and where. */
async function echo(t: TestContext) {
  const server = createServer(socket => socket.pipe(socket));
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  t.after(() => server.close());
  return (server.address() as { port: number }).port;
}
async function service(t: TestContext, g: GateDeps, ports: PortDeps, recheckMs = 60_000, log: (event: Record<string, unknown>) => void = () => {}) {
  const deps = { gate: g, manager: { unavailable: () => null, list: async () => [] } as unknown as TerminalManager, ports, log, recheckMs };
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => {
    const found = identities.find(i => request.headers.authorization === `Bearer ${i.token}`);
    (request as unknown as { principal: unknown }).principal = found ? { actorId: found.actorId, projectIds: found.projectIds, permissions: found.permissions } : null;
  });
  registerTerminalRoutes(app, deps);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  t.after(async () => { detach(); await app.close(); });
  return { app, base: `127.0.0.1:${(app.server.address() as { port: number }).port}` };
}
/** Opens a preview of `port` on the seat's Session: the open socket, or the HTTP status and sentence it was refused with. */
function open(base: string, port: number, token = ownerToken, sessionId = seatSessionId): Promise<{ ws: WebSocket } | { status: number; message: string }> {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://${base}/api/projects/${projectId}/sessions/${sessionId}/scene/ports/${port}/tunnel`, { headers: { authorization: `Bearer ${token}` } });
    ws.once("open", () => resolve({ ws }));
    ws.once("unexpected-response", (_q, res) => {
      let body = ""; res.on("data", chunk => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, message: JSON.parse(body).message }));
    });
  });
}
const roundTrip = (ws: WebSocket, text: string) => new Promise<string>(resolve => { ws.once("message", data => resolve(String(data))); ws.send(Buffer.from(text)); });
const closed = (ws: WebSocket) => new Promise<number>(resolve => ws.once("close", code => resolve(code)));
const portsOf = (cwds: Record<number, string>, listening: () => number[], serviceDir: string): PortDeps =>
  ({ listeners: async () => listening(), cwdOf: async pid => cwds[pid] ?? null, denied: () => new Set([4318, 5432]), service: { pid: SERVICE_PID, cwd: serviceDir } });

test("a team seat's current main Session: its own port is passed through to the owner, both ways", async t => {
  const d = await dirs(t), port = await echo(t);
  const seat: SeatSessionFacts = { seatId: "seat-a", state: "ready", cwd: d.seat };
  const { base } = await service(t, gate(() => seat), portsOf({ [SEAT_PID]: join(d.seat, "web") }, () => [SEAT_PID], d.service));
  const opened = await open(base, port);
  assert.ok("ws" in opened, `refused: ${JSON.stringify(opened)}`);
  assert.equal(await roundTrip(opened.ws, "hello seat"), "hello seat");
  opened.ws.close();
  assert.deepEqual(await open(base, port, ownerToken, "20000000-0000-4000-8000-0000000000ff"), { status: 404, message: "这不是你自己开的会话，也不是哪个席位现在的主会话" },
    "a Session no seat has as main");
  const closing = await service(t, gate(() => ({ ...seat, state: "closed" })), portsOf({ [SEAT_PID]: d.seat }, () => [SEAT_PID], d.service));
  assert.deepEqual(await open(closing.base, port), { status: 409, message: "这个席位的主会话已经关了" });
});

test("counter-example: a seat working in the directory the service runs in never reaches the service's own ports", async t => {
  const d = await dirs(t), port = await echo(t);
  // The seat set to work right where the service runs; the port is not in the denied list (an extra listener of the service, a helper's).
  const g = gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.service }));
  let listening = [SERVICE_PID];
  const ports = portsOf({ [SERVICE_PID]: d.service, [HELPER_PID]: join(d.service, "helper"), [SEAT_PID]: d.service }, () => listening, d.service);
  await mkdir(join(d.service, "helper"));
  const { base } = await service(t, g, ports);
  assert.deepEqual(await open(base, port), { status: 403, message: "这是服务自己的端口，不转" }, "the service itself, by its pid");
  for (const pid of [HELPER_PID, SEAT_PID]) {
    listening = [pid];
    const refused = await open(base, port);
    assert.ok("status" in refused && refused.status === 403 && /服务自己运行的目录/.test(refused.message), `pid ${pid} runs in the service's directory: ${JSON.stringify(refused)}`);
  }
  // The seat's directory holds the service's: what runs in the service's part is refused, the rest of the seat's directory is not.
  const holding = gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.root }));
  const wide = await service(t, holding, portsOf({ [HELPER_PID]: join(d.service, "helper"), [SEAT_PID]: d.seat }, () => listening, d.service));
  listening = [HELPER_PID];
  assert.equal((await open(wide.base, port) as { status: number }).status, 403);
  listening = [SEAT_PID];
  const passed = await open(wide.base, port);
  assert.ok("ws" in passed); passed.ws.close();
  // The same holds for a Session the owner opened, at the port check itself.
  const own = portsOf({ [SERVICE_PID]: d.service, [HELPER_PID]: d.service }, () => [HELPER_PID], d.service);
  assert.ok("status" in await checkPort(own, d.service, port));
  assert.ok("status" in await checkPort({ ...own, listeners: async () => [SERVICE_PID] }, d.root, port), "the service's pid, whatever directory it is in");
});

test("counter-example: another seat's port is not reachable through this seat's Session", async t => {
  const d = await dirs(t), port = await echo(t);
  const { base } = await service(t, gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.seat })),
    portsOf({ [OTHER_SEAT_PID]: d.other, [SEAT_PID]: d.seat }, () => [OTHER_SEAT_PID], d.service));
  const refused = await open(base, port);
  assert.ok("status" in refused && refused.status === 403 && /不是在这个会话的工作目录里起的/.test(refused.message), JSON.stringify(refused));
});

test("counter-example: only the project owner, never a web page, never through the Hub", async t => {
  const d = await dirs(t), port = await echo(t);
  const g = gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.seat }));
  const { base } = await service(t, g, portsOf({ [SEAT_PID]: d.seat }, () => [SEAT_PID], d.service));
  assert.deepEqual(await open(base, port, memberToken), { status: 403, message: "终端和预览只给项目所有者" });
  const asPage = await checkUpgrade(g, { authorization: `Bearer ${ownerToken}`, origin: "http://127.0.0.1:4318" }, "tunnel", projectId, seatSessionId);
  assert.ok("status" in asPage && asPage.status === 403);
  const viaHub = await checkUpgrade(g, { authorization: `Bearer ${ownerToken}`, [HUB_IDENTITY_HEADER]: "signed" }, "tunnel", projectId, seatSessionId);
  assert.ok("status" in viaHub && viaHub.status === 403);
  const noOwnSessions = await checkUpgrade(gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.seat }), { settings: async () => null }),
    { authorization: `Bearer ${ownerToken}` }, "tunnel", projectId, seatSessionId);
  assert.ok("status" in noOwnSessions && noOwnSessions.status === 403, "the project must still have own Sessions configured");
});

test("counter-example: the seat's terminal stays refused; only the preview takes a seat's Session", async t => {
  const d = await dirs(t);
  const g = gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.seat }));
  const upgrade = await checkUpgrade(g, { authorization: `Bearer ${ownerToken}` }, "terminal", projectId, seatSessionId);
  assert.deepEqual(upgrade, { status: 404, reason: "这不是你自己开的会话" });
  const { app } = await service(t, g, portsOf({}, () => [], d.service));
  const url = `/api/projects/${projectId}/sessions/${seatSessionId}/terminals`;
  const list = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${ownerToken}` } });
  assert.deepEqual([list.statusCode, list.json().allowed, list.json().reason], [200, false, "这不是你自己开的会话"]);
});

test("counter-example: a seat whose main Session was replaced, moved to another seat or closed is let go at the next re-check", async t => {
  const d = await dirs(t), port = await echo(t);
  let seat: SeatSessionFacts | null = { seatId: "seat-a", state: "ready", cwd: d.seat };
  const { base } = await service(t, gate(() => seat), portsOf({ [SEAT_PID]: d.seat }, () => [SEAT_PID], d.service), 50);
  const once = async (change: () => void) => {
    seat = { seatId: "seat-a", state: "ready", cwd: d.seat };
    const opened = await open(base, port);
    assert.ok("ws" in opened);
    await delay(150);
    assert.equal(opened.ws.readyState, WebSocket.OPEN, "unchanged: kept across re-checks");
    assert.equal(await roundTrip(opened.ws, "still"), "still");
    const gone = closed(opened.ws);
    change();
    return gone;
  };
  assert.equal(await once(() => { seat = null; }), 4403, "another Session took over as the seat's main Session");
  assert.equal(await once(() => { seat = { seatId: "seat-b", state: "ready", cwd: d.seat }; }), 4403, "the Session became another seat's main Session");
  assert.equal(await once(() => { seat = { seatId: "seat-a", state: "closing", cwd: d.seat }; }), 4403, "the Session is closing");
});

test("a preview whose re-check could not be made twice in a row is let go, and that is logged; one failure alone, or one made up for, is not", { timeout: 10_000 }, async t => {
  // First, so that it is done before the service is closed: that waits for its connections.
  let opened: Awaited<ReturnType<typeof open>> | undefined;
  t.after(() => { if (opened && "ws" in opened) opened.ws.terminate(); });
  const d = await dirs(t), port = await echo(t), logged: Record<string, unknown>[] = [];
  // What each re-check meets, in order; after the list, every one fails. The first look is the one made as the preview opens.
  const looks = ["", "fails", "", "fails", ""];
  let made = 0;
  const { base } = await service(t, gate(() => {
    const look = looks[made]; made += 1;
    if (look === "") return { seatId: "seat-a", state: "ready", cwd: d.seat };
    // As a file with the identities in it says it when it is broken: with a piece of what is in it.
    throw new SyntaxError(`Unexpected token in JSON: "${ownerToken}"`);
  }), portsOf({ [SEAT_PID]: d.seat }, () => [SEAT_PID], d.service), 50, event => { logged.push(event); });
  opened = await open(base, port);
  assert.ok("ws" in opened, `refused: ${JSON.stringify(opened)}`);
  // Not 4403: nobody said this preview is not the owner's any more, so the client may open it again and be looked at anew.
  assert.equal(await closed(opened.ws), 1011);
  assert.equal(made, looks.length + 2, "kept through a failure the next re-check made up for");
  assert.deepEqual(logged.filter(event => event.event !== "tunnel.open"),
    [{ event: "tunnel.recheck.failed", projectId, sessionId: seatSessionId, port, actorId: "owner", error: "SyntaxError" }], "what kind of failure, and nothing of what was read");
});

test("a re-check slower than the time between two is waited for: two under way at once are not two in a row", { timeout: 10_000 }, async t => {
  let opened: Awaited<ReturnType<typeof open>> | undefined;
  t.after(() => { if (opened && "ws" in opened) opened.ws.terminate(); });
  const d = await dirs(t), port = await echo(t), logged: Record<string, unknown>[] = [];
  let made = 0, atOnce = 0, most = 0;
  const { base } = await service(t, gate(async () => {
    const look = made; made += 1; atOnce += 1; most = Math.max(most, atOnce);
    try {
      // The opening and every second one answer at once; those between take three turns, and then fail.
      if (look % 2 === 1) { await delay(70); throw new Error("slow, and then no answer"); }
      return { seatId: "seat-a", state: "ready", cwd: d.seat };
    } finally { atOnce -= 1; }
  }), portsOf({ [SEAT_PID]: d.seat }, () => [SEAT_PID], d.service), 20, event => { logged.push(event); });
  opened = await open(base, port); assert.ok("ws" in opened, `refused: ${JSON.stringify(opened)}`);
  while (made < 8) await delay(20);
  assert.equal(most, 1); assert.equal(opened.ws.readyState, WebSocket.OPEN); assert.deepEqual(logged.filter(event => event.event !== "tunnel.open"), []);
});

test("a port nobody listens on any more is said as what it is to whoever opened it: that page's service stopped", async t => {
  const d = await dirs(t), port = await echo(t);
  const { base } = await service(t, gate(() => ({ seatId: "seat-a", state: "ready", cwd: d.seat })), portsOf({}, () => [], d.service));
  assert.deepEqual(await open(base, port), { status: 404, message: `这个网页服务停了（${port} 端口）` });
});
