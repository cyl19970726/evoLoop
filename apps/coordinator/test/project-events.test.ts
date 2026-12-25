import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import test from "node:test";
import Fastify from "fastify";
import { ZodError } from "zod";
import type { AuthConfig } from "@evoloop/contracts";
import type { ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { WorkspaceRuntimeUpdate } from "@evoloop/contracts/session-timeline";
import type { ProjectEventPage, ProjectEventRow } from "@evoloop/adapter-postgres/project-events";
import { authenticate } from "../src/auth.ts";
import { ProjectEventHub } from "../src/project-events/hub.ts";
import { LIVE_TEXT_CHARS, LiveChatFeed } from "../src/project-events/live.ts";
import { registerProjectEventRoutes } from "../src/project-events/routes.ts";
import type { SceneChanged } from "../src/scene/service.ts";
import { writerLock } from "./writer-lock.ts";

const projectId = randomUUID(), sessionId = randomUUID(), at = "2026-12-23T00:00:00.000Z";
const entry = (actorId: string, over: Record<string, unknown> = {}) => ({ actorId, token: actorId,
  identityKind: "agent", projectIds: [projectId], permissions: ["task", "session"], decisions: false, ...over });
const goal = (seq: number): ProjectEventRow => ({ event: { kind: "object.changed", seq, at, objectType: "goal", objectId: randomUUID(), revision: 1, sessionId: null, seatId: null }, audience: null });
const request = (seq: number, audience: string[]): ProjectEventRow => ({ event: { kind: "decision.changed", seq, at, decisionType: "decision_request", objectId: randomUUID(), revision: 1, state: "open", sessionId: null, seatId: null }, audience });

class Source {
  updates = new Set<(event: WorkspaceRuntimeUpdate) => void>(); breaks = new Set<(reason: string) => void>();
  onWorkspaceUpdate(listener: (event: WorkspaceRuntimeUpdate) => void) { this.updates.add(listener); return () => { this.updates.delete(listener); }; }
  onWorkspaceDisconnect(listener: (reason: string) => void) { this.breaks.add(listener); return () => { this.breaks.delete(listener); }; }
  send(update: Record<string, unknown>) { for (const l of this.updates) l({ projectId, sessionId, threadId: "t", turnId: "turn", observedAt: at, ...update } as never); }
  item(id: string, over: Record<string, unknown> = {}) {
    this.send({ kind: "entry", entry: { id, turnId: "turn", nativeItemId: id, nativeKind: "agentMessage", author: { kind: "session", id: sessionId, label: "Agent" }, origin: null, occurredAt: at, observedAt: at,
      freshness: "live", truncated: false, kind: "message", role: "assistant", phase: "final_answer", body: "", clientId: null, state: "running", ...over } });
  }
  text(id: string, delta: string) { this.send({ kind: "text-delta", itemId: id, delta }); }
}
async function start(over: { rows?: ProjectEventRow[]; floor?: number; maxBufferedBytes?: number; drainMs?: number; beatMs?: number; writer?: ReturnType<typeof writerLock> } = {}) {
  const state = { rows: over.rows ?? [], seats: [] as Array<[string, string]>, floor: over.floor ?? 0, heads: 0, reads: 0, admitting: Promise.resolve(), looking: Promise.resolve(), credentials: [entry("full"), entry("plain", { permissions: ["task"] }),
    entry("owner", { identityKind: "human", permissions: ["task"], decisions: true }), entry("scoped", { sessionIds: [randomUUID()] })] as unknown as AuthConfig };
  const headOf = () => Math.max(state.floor, state.rows.at(-1)?.event.seq ?? 0);
  const reads = {
    head: async () => { state.heads++; await state.looking; return headOf(); },
    seats: async () => new Map(state.seats),
    read: async (_p: string, after: number, limit: number): Promise<ProjectEventPage> => {
      state.reads++;
      const head = headOf(), reset = after < state.floor ? "expired" as const : after > head ? "ahead" as const : null;
      if (reset) return { rows: [], cursor: head, head, reset, more: false };
      const found = state.rows.filter(r => r.event.seq > after), rows = found.slice(0, limit);
      return { rows, cursor: rows.at(-1)?.event.seq ?? after, head, reset: null, more: found.length > limit };
    },
  };
  const scenes = new Set<(event: SceneChanged) => void>(), scene = { listeners: scenes, subscribe: (l: (event: SceneChanged) => void) => { scenes.add(l); return () => { scenes.delete(l); }; } };
  const startup = structuredClone(state.credentials), source = new Source(), live = new LiveChatFeed(source, 15), hub = new ProjectEventHub(reads, 15);
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => error instanceof ZodError ? reply.code(400).send({ code: "INVALID_INPUT" }) : reply.send(error)); // as server.ts does
  app.decorateRequest("principal", null); app.decorateRequest("workerIdentity", null);
  app.addHook("onRequest", async (req, reply) => {
    const principal = authenticate(req.headers.authorization, startup);
    if (!principal) return reply.code(401).send({ code: "UNAUTHENTICATED" });
    req.principal = req.headers["x-hub"] ? { ...principal, origin: "hub" } as never : principal;
  });
  registerProjectEventRoutes(app, { service: { getProject: async () => { await state.admitting; return {}; } }, reads, hub, live, scene, readCredentials: async () => { if (!state.credentials) throw new Error("half-written file"); return state.credentials; },
    beatMs: over.beatMs ?? 40, recheckMs: 25, ...(over.writer ? { writer: over.writer } : {}), ...(over.maxBufferedBytes ? { maxBufferedBytes: over.maxBufferedBytes } : {}), ...(over.drainMs ? { drainMs: over.drainMs } : {}) });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const port = (app.server.address() as AddressInfo).port, path = `/api/projects/${projectId}/events/stream`;
  return { app, state, source, hub, live, scene, port, path, url: `http://127.0.0.1:${port}${path}` };
}
type Service = Awaited<ReturnType<typeof start>>;
/** A client that keeps every frame; `until` waits for one. */
async function open(service: Service, token: string, query = "", headers: Record<string, string> = {}) {
  const abort = new AbortController();
  const response = await fetch(service.url + query, { headers: { authorization: `Bearer ${token}`, ...headers }, signal: abort.signal });
  const frames: Array<ProjectStreamFrame & { id: string | null }> = []; let ended = false;
  void (async () => {
    let text = "";
    try {
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
          const block = text.slice(0, end), data = /^data: (.*)$/m.exec(block)![1]!, frame = JSON.parse(data) as ProjectStreamFrame;
          assert.equal(/^event: (.*)$/m.exec(block)![1], frame.kind);
          frames.push({ ...frame, id: /^id: (.*)$/m.exec(block)?.[1] ?? null });
        }
      }
    } catch { /* aborted */ } finally { ended = true; }
  })();
  const until = async (found: () => unknown, what = String(found)) => {
    for (const deadline = Date.now() + 2000; !found(); await new Promise(r => setTimeout(r, 5))) if (Date.now() > deadline) throw new Error(`waited 2 s for ${what}; got ${JSON.stringify(frames).slice(0, 1500)}`);
  };
  const of = <K extends ProjectStreamFrame["kind"]>(kind: K) => frames.filter(f => f.kind === kind) as Array<Extract<ProjectStreamFrame, { kind: K }> & { id: string | null }>;
  const kinds = () => frames.filter(f => f.kind !== "beat").map(f => f.kind);
  if (response.status === 200) await until(() => of("ready").length || ended, "ready");
  return { status: response.status, response, frames, of, kinds, until, seqs: () => frames.flatMap(f => "seq" in f ? [(f as StoredProjectEvent).seq] : []), close: () => abort.abort(), ended: () => ended };
}

test("resume: missed events, then ready, then live ones, each once and in order; Last-Event-ID wins over after", async () => {
  const s = await start({ rows: Array.from({ length: 450 }, (_, i) => goal(i + 1)) });
  try {
    const c = await open(s, "full", "?after=3");
    assert.deepEqual(c.seqs(), Array.from({ length: 447 }, (_, i) => i + 4), "three pages");
    assert.equal(c.of("ready")[0]!.head, 450); assert.equal(c.of("ready")[0]!.id, "450");
    s.state.rows.push(goal(451), goal(455));
    await c.until(() => c.seqs().at(-1) === 455);
    assert.deepEqual(c.seqs().slice(-3), [450, 451, 455]);
    assert.equal((await open(s, "full", "?after=3", { "last-event-id": "450" })).seqs()[0], 451);
    assert.deepEqual((await open(s, "full")).seqs(), [], "without a position nothing old is sent");
  } finally { await s.app.close(); }
});

test("a position that is too old or ahead of the service gets reset, then ready", async () => {
  const s = await start({ rows: [goal(8), goal(9)], floor: 5 });
  try {
    for (const [query, reason] of [["?after=4", "expired"], ["?after=10", "ahead"]] as const) {
      const c = await open(s, "full", query);
      assert.deepEqual(c.kinds(), ["reset", "ready"]); assert.equal(c.of("reset")[0]!.reason, reason); assert.equal(c.of("reset")[0]!.head, 9);
      s.state.rows.push(goal(s.state.rows.at(-1)!.event.seq + 1)); await c.until(() => c.seqs().length === 1);
      s.state.rows.pop(); await c.until(() => c.of("reset").length === 2, "the running stream sees the seq go back too");
      c.close();
    }
  } finally { await s.app.close(); }
});

test("decisions reach only who may see them; the position moves on for the others", async () => {
  const s = await start({ rows: [goal(1)] });
  try {
    const [plain, owner, full] = [await open(s, "plain", "?after=1"), await open(s, "owner", "?after=1"), await open(s, "full", "?after=1")];
    s.state.rows.push(request(2, ["full", "someone"]));
    await owner.until(() => owner.of("decision.changed").length); await full.until(() => full.of("decision.changed").length);
    await plain.until(() => plain.of("beat").some(b => b.head === 2));
    assert.equal(plain.of("decision.changed").length, 0);
    assert.ok(!JSON.stringify(owner.frames).includes("someone"), "the event does not say who else may see it");
    s.state.rows.push({ event: { kind: "decision.changed", seq: 3, at, decisionType: "session_question", objectId: randomUUID(), revision: 1, state: "pending", sessionId, seatId: null }, audience: null }, goal(4),
      { event: { kind: "object.changed", seq: 5, at, objectType: "direct_input", objectId: randomUUID(), revision: 1, sessionId, seatId: null }, audience: null }, goal(6));
    await full.until(() => full.seqs().includes(6)); await plain.until(() => plain.seqs().includes(6));
    assert.deepEqual([full.seqs(), plain.seqs()], [[2, 3, 4, 5, 6], [4, 6]]);
    const scoped = await open(s, "scoped", "?after=2");
    assert.deepEqual(scoped.seqs(), [4, 6], "a question and a direct input of a Session it may not open are left out");
  } finally { await s.app.close(); }
});

test("chat: text with offsets for who may open the Session, nothing at all for who may not", async () => {
  const s = await start();
  try {
    s.source.item("early"); s.source.text("early", "already ");
    const full = await open(s, "full"), plain = await open(s, "plain"), scoped = await open(s, "scoped");
    assert.deepEqual([full, plain, scoped].map(c => c.of("ready")[0]!.chat), [true, false, true]);
    await full.until(() => full.of("chat.item").length === 1);
    s.source.text("early", "said"); s.source.text("early", " and"); s.source.text("early", " more");
    const shown = () => full.of("chat.delta").reduce((text, d) => { assert.equal(d.offset, text.length); return text + d.text; }, (full.of("chat.item")[0]!.entry as { body: string }).body);
    await full.until(() => shown() === "already said and more");
    s.source.item("tool", { kind: "tool", nativeKind: "commandExecution", name: "Command", summary: "Command", state: "completed", durationMs: 1, exitCode: 0, detailAvailable: true, detailReason: null, preview: "ls", detail: { input: "secret input" } });
    s.source.item("mine", { role: "input", body: "a person's words" });
    s.source.item("early", { body: "already said and more", state: "completed" });
    await full.until(() => full.of("chat.item").length === 3);
    assert.ok(!JSON.stringify(full.frames).includes("secret input")); assert.ok(!JSON.stringify(full.frames).includes("a person's words"));
    assert.ok(full.frames.filter(f => f.kind.startsWith("chat.")).every(f => f.id === null), "chat frames move no position");
    for (const l of s.source.breaks) l("gone");
    await full.until(() => full.of("chat.reset").length === 1);
    for (const c of [plain, scoped]) assert.deepEqual(c.kinds(), ["ready"]);
  } finally { await s.app.close(); }
});

test("a change of a Session's scene goes only to who may open that Session, and stops with the connection", async () => {
  const s = await start();
  try {
    const full = await open(s, "full"), plain = await open(s, "plain"), scoped = await open(s, "scoped");
    for (const send of [...s.scene.listeners]) { send({ projectId: randomUUID(), sessionId, what: ["files"] }); send({ projectId, sessionId, what: ["changes", "files"] }); }
    await full.until(() => full.of("scene.changed").length === 1);
    const { at: _at, ...frame } = full.of("scene.changed")[0]!;
    assert.deepEqual(frame, { kind: "scene.changed", sessionId, sessionKey: `owned:${sessionId}`, seatId: null, what: ["changes", "files"], id: null });
    for (const c of [plain, scoped]) { const beats = c.of("beat").length; await c.until(() => c.of("beat").length > beats + 1); assert.deepEqual(c.kinds(), ["ready"]); }
    for (const c of [full, plain, scoped]) c.close();
    await full.until(() => s.scene.listeners.size === 0);
  } finally { await s.app.close(); }
});

test("chat frames name the seat of the Session, and follow a change of the seat's Session", async () => {
  const s = await start();
  const seatId = randomUUID(), elsewhere = randomUUID();
  s.state.seats = [[sessionId, seatId]];
  try {
    const c = await open(s, "full");
    s.source.item("first"); s.source.text("first", "hello");
    await c.until(() => c.of("chat.delta").length, "the first delta");
    assert.deepEqual([...c.of("chat.item"), ...c.of("chat.delta")].map(frame => frame.seatId), [seatId, seatId]);
    // The seat moves to another Session: the event that says so reloads the map.
    s.state.seats = [[elsewhere, seatId]];
    s.state.rows.push({ event: { kind: "object.changed", seq: 1, at, objectType: "seat", objectId: seatId, revision: null, sessionId: elsewhere, seatId }, audience: null });
    await c.until(() => c.of("object.changed").length, "the seat event");
    s.source.text("first", " again");
    await c.until(() => c.of("chat.delta").length === 2, "the second delta");
    assert.equal(c.of("chat.delta")[1]!.seatId, null);
  } finally { await s.app.close(); }
});

test("live text: cut at the timeline's limit, no hole after the cut, and a finished answer never shrinks", () => {
  const source = new Source(), feed = new LiveChatFeed(source, 0), got: Array<{ kind: string; offset?: number; text?: string; entry?: { body: string; truncated: boolean } }> = [];
  feed.subscribe(event => got.push(event as never));
  source.item("a"); source.text("a", "x".repeat(LIVE_TEXT_CHARS - 1)); source.text("a", "yz"); source.text("a", "more");
  const [running] = feed.running(projectId);
  assert.equal((running!.entry as { body: string }).body.length, LIVE_TEXT_CHARS); assert.equal(running!.entry.truncated, true);
  assert.equal(got.at(-1)!.kind, "item", "the cut is told with the whole entry, and nothing follows it");
  assert.deepEqual([got.at(-1)!.entry!.body.length, got.at(-1)!.entry!.truncated], [LIVE_TEXT_CHARS, true]);
  source.item("b"); source.text("b", "one "); source.send({ kind: "text-delta", itemId: "b", delta: "two", truncated: true }); source.text("b", "lost");
  assert.deepEqual([got.at(-1)!.kind, got.at(-1)!.entry!.body, got.at(-1)!.entry!.truncated], ["item", "one two", true], "a piece the runtime cut is told too");
  source.item("b", { body: "one two and the rest", state: "completed" });
  source.item("a", { body: "x".repeat(4096), truncated: true, state: "completed" });
  assert.equal(got.at(-1)!.entry!.body.length, LIVE_TEXT_CHARS);
  assert.deepEqual(feed.running(projectId), []);
  source.item("r", { kind: "reasoning", nativeKind: "reasoning", source: "none", readable: false, unavailableReason: null });
  source.send({ kind: "reasoning-delta", itemId: "r", delta: "raw", source: "raw" });
  source.send({ kind: "reasoning-delta", itemId: "r", delta: "sum", source: "summary" });
  source.send({ kind: "reasoning-delta", itemId: "r", delta: "raw", source: "raw" });
  assert.equal(got.at(-1)!.entry!.body, "sum", "a summary replaces raw thinking, never the other way round");
  source.send({ kind: "turn", turn: { id: "turn", state: "completed" } });
  assert.deepEqual(feed.running(projectId), [], "a finished Turn leaves nothing running");
  feed.close(); assert.equal(source.updates.size + source.breaks.size, 0);
});

test("a permission taken away ends the stream; a credential file that cannot be read does not", async () => {
  const s = await start();
  try {
    const all = await Promise.all(["full", "plain", "owner"].map(t => open(s, t)));
    s.state.credentials = null as never; await new Promise(r => setTimeout(r, 80));
    assert.ok(all.every(c => !c.ended()));
    s.state.credentials = [entry("full", { permissions: ["task"] }), entry("owner", { projectIds: [randomUUID()], identityKind: "human", permissions: ["task"], decisions: true })] as never;
    for (const c of all) await c.until(() => c.ended());
    assert.deepEqual(all.map(c => [c.of("closed")[0]!.code, c.of("closed")[0]!.retry]), [["PERMISSIONS_CHANGED", true], ["UNAUTHENTICATED", false], ["FORBIDDEN", false]]);
    assert.equal((await open(s, "plain")).status, 401, "it is not let in again");
    assert.equal((await open(s, "full")).of("ready")[0]!.chat, false, "it comes back with what it still has");
  } finally { await s.app.close(); }
});

test("refusals: a Hub identity, no token, a bad position", async () => {
  const s = await start();
  try {
    assert.equal((await open(s, "full", "", { "x-hub": "1" })).status, 501);
    assert.equal((await open(s, "nobody")).status, 401);
    for (const bad of ["?after=-1", "?after=x", "?after=1.5", "?after=", "?after=%20", "?after=1e3"]) assert.equal((await open(s, "full", bad)).status, 400, bad);
    assert.equal(s.hub.activeProjects(), 0);
  } finally { await s.app.close(); }
});

test("the database is read once per interval for all connections, and not at all when nobody is connected", async () => {
  const s = await start();
  try {
    await new Promise(r => setTimeout(r, 60)); assert.equal(s.state.heads + s.state.reads, 0);
    const clients = await Promise.all(Array.from({ length: 10 }, () => open(s, "full")));
    assert.equal(s.hub.activeProjects(), 1);
    s.state.rows.push(goal(1)); for (const c of clients) await c.until(() => c.seqs().length === 1);
    assert.equal(s.state.reads, 1, "one page read for ten connections");
    for (const c of clients) c.close();
    for (const end = Date.now() + 2000; s.hub.activeProjects() && Date.now() < end;) await new Promise(r => setTimeout(r, 5));
    const before = s.state.heads; await new Promise(r => setTimeout(r, 60));
    assert.equal(s.state.heads, before); assert.equal(s.hub.activeProjects(), 0);
  } finally { await s.app.close(); }
});

/** Sends the request and returns the socket without waiting for an answer. */
const knock = async (s: Service, query = "") => {
  const socket = connect(s.port, "127.0.0.1"); await once(socket, "connect");
  socket.write(`GET ${s.path}${query} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer full\r\n\r\n`);
  return socket;
};
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("a client that hangs up during the handshake leaves no connection, no loop and no query behind", async () => {
  for (const step of ["admitting", "looking"] as const) {
    const s = await start();
    try {
      let open = () => {};
      s.state[step] = new Promise<void>(resolve => { open = resolve; });
      const socket = await knock(s); await pause(40);
      socket.destroy(); await pause(40);
      open(); await pause(60);
      assert.equal(s.hub.activeProjects(), 0, step);
      const before = s.state.heads; await pause(80); assert.equal(s.state.heads, before, step);
    } finally { await s.app.close(); }
  }
});

test("a service that stops ends a handshake too, with an answer that says to come back", async () => {
  const s = await start();
  let open = () => {};
  s.state.admitting = new Promise<void>(resolve => { open = resolve; });
  const socket = await knock(s); let text = ""; socket.on("data", chunk => { text += chunk; }); await pause(40);
  const at = Date.now(), closing = s.app.close();
  await once(socket, "end", { signal: AbortSignal.timeout(1000) }); await closing;
  assert.ok(Date.now() - at < 1000); assert.match(text, /^HTTP\/1\.1 503 /); assert.match(text, /RESULT_UNCONFIRMED/);
  open(); await pause(30); assert.equal(s.hub.activeProjects(), 0);
});

/**
 * The next client's network takes nothing until `open` is called. The bytes are held in the service, before the system's socket buffers: how much
 * those swallow differs by system (about 0.9 MB on macOS, several on Linux), and a backlog that fits in them is, for the service, delivered.
 */
const holdNextClient = (s: Service) => {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  s.app.server.once("connection", socket => {
    for (const name of ["_write", "_writev"] as const) {
      const send = (socket[name] as (...args: unknown[]) => void).bind(socket);
      socket[name] = ((...args: unknown[]) => { void gate.then(() => send(...args)); }) as never;
    }
  });
  return open;
};

test("catching up: what is written meanwhile arrives once and in order", async () => {
  const s = await start({ rows: Array.from({ length: 2000 }, (_, i) => goal(i + 1)) });
  try {
    const open = holdNextClient(s), socket = await knock(s, "?after=0"); let text = ""; socket.on("data", chunk => { text += chunk; });
    await pause(60); assert.ok(s.state.reads < 10, "it waits for the client instead of reading all ten pages");
    for (let i = 0; i < 10; i++) { s.state.rows.push(goal(s.state.rows.length + 1)); await pause(10); }
    open();
    for (const end = Date.now() + 5000; !text.includes("event: ready") && Date.now() < end;) await pause(5);
    const seqs = [...text.matchAll(/^id: (\d+)\nevent: object/gm)].map(m => Number(m[1]));
    assert.deepEqual(seqs, Array.from({ length: 2010 }, (_, i) => i + 1)); socket.destroy();
  } finally { await s.app.close(); }
});

test("a client that leaves what it missed unread is cut off, and its loop goes although it still holds the socket", async () => {
  const s = await start({ rows: Array.from({ length: 2000 }, (_, i) => goal(i + 1)), drainMs: 100 });
  try {
    const open = holdNextClient(s), stuck = await knock(s, "?after=0"); let rest = ""; stuck.on("data", chunk => { rest += chunk; });
    await pause(40); assert.equal(s.hub.activeProjects(), 1); assert.equal(rest, "");
    for (const end = Date.now() + 2000; s.hub.activeProjects() && Date.now() < end;) await pause(5);
    assert.equal(s.hub.activeProjects(), 0); assert.equal(stuck.destroyed, false);
    open(); await once(stuck, "end", { signal: AbortSignal.timeout(5000) });
    assert.match(rest, /"code":"SLOW_CONSUMER","retry":true/); assert.ok(!rest.includes("event: ready"));
  } finally { await s.app.close(); }
});

test("a client that does not read is cut off; stopping the service ends every stream at once", async () => {
  const s = await start({ maxBufferedBytes: 64 * 1024 });
  try {
    const letGo = holdNextClient(s), socket = await knock(s); let text = ""; socket.on("data", chunk => { text += chunk; });
    const reader = await open(s, "full"); assert.equal(reader.status, 200);
    for (let i = 0; i < 20; i++) { s.source.item("big", { body: "x".repeat(16_000) }); await new Promise(r => setTimeout(r, 1)); }
    letGo();
    await once(socket, "end", { signal: AbortSignal.timeout(5000) });
    assert.match(text, /"code":"SLOW_CONSUMER","retry":true/); assert.equal(reader.ended(), false, "the others stay");
    const stopping = Date.now(); await s.app.close();
    assert.ok(Date.now() - stopping < 1000); await reader.until(() => reader.ended());
    assert.equal(reader.of("closed")[0]!.code, "SHUTTING_DOWN");
  } finally { await s.app.close(); }
});

test("whether the service can be written to: said when ready, with every beat, and at once when it changes", async () => {
  const writer = writerLock(), s = await start({ writer, beatMs: 60_000 });
  try {
    const first = await open(s, "full"), said = (c: typeof first) => [...c.of("ready"), ...c.of("beat")].map(f => f.writable); assert.deepEqual(said(first), [true]);
    writer.lose(); await first.until(() => said(first).length === 2); assert.deepEqual(said(first), [true, false]);
    const second = await open(s, "plain"); assert.deepEqual(said(second), [false], "one that connects meanwhile is told when it is ready");
    writer.back(); await second.until(() => said(second).length === 2); await first.until(() => said(first).length === 3); assert.deepEqual([said(first), said(second)], [[true, false, true], [false, true]]);
  } finally { await s.app.close(); }
  assert.equal(writer.listening, 0, "nothing is left listening");
  const usual = await start({ writer: writerLock() }); try { const c = await open(usual, "full"); await c.until(() => c.of("beat").length); assert.equal(c.of("beat")[0]!.writable, true); } finally { await usual.app.close(); }
});
