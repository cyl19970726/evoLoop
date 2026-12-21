import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import Fastify from "fastify";
import type { SchedEvent, SchedEventsPage, WorkBoardMessageQueueAtCutoff, WorkBoardMetrics, WorkBoardRecoveryEpisode } from "@evoloop/contracts/work-board";
import { SchedEventHub } from "../src/work-board/hub.ts";
import { registerWorkBoardRoutes } from "../src/work-board/routes.ts";

const projectId = randomUUID();
const event = (seq: number): SchedEvent => ({ seq, at: new Date(Date.UTC(2026, 10, 12, 0, 0, seq)).toISOString(), category: "task", kind: "task.queued", from: "leader", to: null,
  sessionId: null, taskId: null, subject: { kind: "queue_entry", id: randomUUID(), title: null, link: null }, prior: null, next: "queued" });

/** A scripted event table: seqs 1..head, with a purge floor. Counts the reads the routes and the hub make. */
function fixture(initial: { head: number; floor?: number; makeEvent?: (seq: number) => SchedEvent; recovery?: WorkBoardRecoveryEpisode[] }) {
  const state = { head: initial.head, floor: initial.floor ?? 0, reads: 0, heads: 0 };
  const reads = {
    board: async () => { throw new Error("not used"); },
    waitingMessages: async (_p: string, _cutoff: string): Promise<WorkBoardMessageQueueAtCutoff> =>
      ({ waitingAtEnd: 0, longestWaitingAtEnd: null, awaitingSenderDispositionAtEnd: 0, withoutQueueExitAtEnd: { count: 0, longest: null } }),
    firstProcessedMessages: async (_p: string, _from: string, through: string): Promise<NonNullable<WorkBoardMetrics["messageQueueWait"]["firstProcessedInWindow"]>> =>
      ({ observedThrough: through, count: 0, queuedInWindow: 0, queuedBeforeWindow: 0, missingEnqueue: 0, cancelledBeforeProcessing: 0, longest: null }),
    recovery: async () => ({ episodes: initial.recovery ?? [], truncated: false }),
    recoveryDecision: async (_p: string, id: string) => initial.recovery?.find(e => e.recovery?.id === id)?.recovery ?? null,
    events: async (_p: string, query: { after?: number; limit: number; from?: string; to?: string; category?: string }): Promise<SchedEventsPage> => {
      state.reads++;
      const after = query.after ?? 0;
      if (!query.from && !query.to && query.after !== undefined && (query.after < state.floor || query.after > state.head)) return { items: [], cursor: state.head, head: state.head, resetRequired: true, more: false };
      if (query.from || query.to || query.category) {
        const matches = Array.from({ length: Math.max(0, state.head - after) }, (_, i) => (initial.makeEvent ?? event)(after + i + 1))
          .filter(row => (!query.from || Date.parse(row.at) >= Date.parse(query.from))
            && (!query.to || Date.parse(row.at) < Date.parse(query.to))
            && (!query.category || row.category === query.category));
        const items = matches.slice(0, query.limit);
        return { items, cursor: items.at(-1)?.seq ?? after, head: state.head, resetRequired: false, more: matches.length > query.limit };
      }
      const items = Array.from({ length: Math.max(0, Math.min(query.limit, state.head - after)) }, (_, i) => (initial.makeEvent ?? event)(after + i + 1));
      return { items, cursor: items.at(-1)?.seq ?? after, head: state.head, resetRequired: false, more: after + items.length < state.head };
    },
  };
  const hub = new SchedEventHub({ head: async () => { state.heads++; return state.head; }, read: (p, after, limit) => reads.events(p, { after, limit }) }, 20);
  return { state, reads, hub };
}
async function build(f: ReturnType<typeof fixture>, permitted = true) {
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = { actorId: "reader", projectIds: [projectId], permissions: [] } as never; });
  app.setErrorHandler((error, _request, reply) => { reply.code(403).send({ code: error.message }); });
  registerWorkBoardRoutes(app, { service: { getProject: async () => { if (!permitted) throw new Error("FORBIDDEN"); } }, reads: f.reads, hub: f.hub, keepAliveMs: 50 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api/projects/${projectId}/work-board` };
}

test("tail read by cursor: in order, paged, and resetRequired when retention passed the cursor or the cursor is ahead of the head", async () => {
  const f = fixture({ head: 10, floor: 4 });
  const { app, base } = await build(f);
  try {
    const first = await (await fetch(`${base}/events?after=4&limit=3`)).json() as SchedEventsPage;
    assert.deepEqual(first.items.map(e => e.seq), [5, 6, 7]); assert.equal(first.more, true); assert.equal(first.cursor, 7);
    const rest = await (await fetch(`${base}/events?after=${first.cursor}&limit=100`)).json() as SchedEventsPage;
    assert.deepEqual(rest.items.map(e => e.seq), [8, 9, 10]); assert.equal(rest.more, false);
    const purged = await (await fetch(`${base}/events?after=2`)).json() as SchedEventsPage;
    assert.equal(purged.resetRequired, true); assert.equal(purged.head, 10); assert.deepEqual(purged.items, []);
    assert.equal(((await (await fetch(`${base}/events?after=99`)).json()) as SchedEventsPage).resetRequired, true);
    for (const bad of ["after=x", "limit=0", "limit=501", "wait=31", "category=other"]) assert.equal((await fetch(`${base}/events?${bad}`)).ok, false, bad);
  } finally { await app.close(); }
});

test("no read permission: nothing is returned", async () => {
  const f = fixture({ head: 3 });
  const { app, base } = await build(f, false);
  try {
    for (const path of ["/events", "/metrics", `/recovery-decisions/${randomUUID()}`, ""]) assert.equal((await fetch(`${base}${path}`)).status, 403, path);
    assert.equal(f.state.reads, 0);
  } finally { await app.close(); }
});

test("work metrics clips recovery evidence and counts distinct Sessions at each moment", async t => {
  const time = (s: number) => new Date(Date.UTC(2026, 10, 12, 0, 0, s)).toISOString();
  const episode = (sessionId: string, start: number | null, end: number | null, seq: number): WorkBoardRecoveryEpisode => {
    const id = randomUUID(), causeId = randomUUID();
    return { sessionId, roleTitle: null, causeId,
      start: start === null ? null : { kind: "event", seq, at: time(start) },
      recovery: end === null ? null : { id, sessionId, causeId, at: time(end), kind: "resume",
        actorId: "reviewer", link: `/api/projects/${projectId}/work-board/recovery-decisions/${id}` } };
  };
  const a = episode("a", 5, 25, 1), duplicate = episode("a", 15, 22, 2);
  const b = episode("b", 19, 25, 3), c = episode("c", 25, null, 4), missing = episode("d", null, 29, 5);
  const f = fixture({ head: 0, recovery: [a, duplicate, b, c, missing] });
  const { app, base } = await build(f);
  t.after(() => app.close());
  const { recoveryBlocking: result } = await (await fetch(`${base}/metrics?from=${time(10)}&to=${time(35)}`)).json() as WorkBoardMetrics;
  assert.deepEqual(result.sessions.map(({ sessionId, blockedSeconds }) => [sessionId, blockedSeconds]), [["a", 15], ["b", 6], ["c", 10]]);
  assert.equal(result.sessionSeconds, 31);
  assert.equal(result.unionSeconds, 25);
  assert.equal(result.peakSessions, 2);
  assert.deepEqual(result.longest, { from: time(10), to: time(35), seconds: 25, sessionIds: ["a", "b", "c"] });
  assert.deepEqual(result.intervals.find(row => row.sessionId === "c"), {
    ...c, from: time(25), to: time(35), seconds: 10, waitingAtEnd: true,
  });
  assert.deepEqual(result.missingStarts, [missing]);
  assert.deepEqual(result.missingEnds, []);
  assert.deepEqual(await (await fetch(new URL(a.recovery!.link, base))).json(), a.recovery);
});

test("work metrics exposes the confirmed close endpoint and an unknown close time separately", async t => {
  const time = (s: number) => new Date(Date.UTC(2026, 10, 12, 0, 0, s)).toISOString();
  const closed = (sessionId: string, at: string | null): WorkBoardRecoveryEpisode => ({
    sessionId, roleTitle: null, causeId: randomUUID(), start: { kind: "event", at: time(5), seq: 1 }, recovery: null,
    closure: { at, operationId: at ? randomUUID() : null, eventId: null,
      link: `/api/projects/${projectId}/runtime/sessions/${sessionId}`,
      eventsLink: `/api/projects/${projectId}/runtime/sessions/${sessionId}/events` },
  });
  const prior = closed("prior", time(8)), ended = closed("ended", time(18)), unknown = closed("unknown", null);
  const f = fixture({ head: 0, recovery: [prior, ended, unknown] });
  const { app, base } = await build(f);
  t.after(() => app.close());
  const { recoveryBlocking } = await (await fetch(`${base}/metrics?from=${time(10)}&to=${time(30)}`)).json() as WorkBoardMetrics;
  assert.deepEqual(recoveryBlocking.intervals, [{ ...ended, from: time(10), to: time(18), seconds: 8, waitingAtEnd: false }]);
  assert.deepEqual(recoveryBlocking.missingEnds, [unknown]);
  assert.deepEqual([recoveryBlocking.sessionSeconds, recoveryBlocking.unionSeconds, recoveryBlocking.peakSessions], [8, 8, 1]);
});

test("work metrics follows event pages and its message references open the original events", async t => {
  const send = (seq: number) => {
    const row = event(seq);
    if (seq !== 499 && seq !== 503) return row;
    const enqueued = seq === 499;
    const at = enqueued ? "2026-11-12T00:01:00.001Z" : "2026-11-12T00:10:53.961Z";
    return { ...row, at, category: "message" as const, kind: enqueued ? "message.queued" : "message.processing",
      prior: enqueued ? null : "queued", next: enqueued ? "queued" : "processing",
      subject: { kind: "message" as const, id: "same-message", title: "internal title", link: "/internal" } };
  };
  const f = fixture({ head: 505, makeEvent: send });
  const { app, base } = await build(f);
  t.after(() => app.close());
  const res = await fetch(`${base}/metrics?from=2026-11-12T00:00:00Z&to=2026-11-12T01:00:00Z`);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.doesNotMatch(raw, /internal|same-message/);
  const result = JSON.parse(raw) as WorkBoardMetrics;
  assert.equal(result.from, "2026-11-12T00:00:00Z");
  assert.equal(result.to, "2026-11-12T01:00:00Z");
  assert.equal(result.events, 505);
  assert.equal(f.state.reads, 2);
  assert.equal(result.messageQueueWait.count, 1);
  const longest = result.messageQueueWait.longest;
  assert.ok(longest);
  assert.equal(longest.waitSeconds, 593.960);
  for (const ref of [longest.queued, longest.processing]) {
    const original = await (await fetch(`${base}/events?after=${ref.seq - 1}&limit=1`)).json() as SchedEventsPage;
    assert.deepEqual(original.items, [send(ref.seq)]);
    assert.equal(original.items[0]?.at, ref.at);
  }
});

test("work metrics exposes recipient and sender waits separately from the original queue event", async t => {
  const f = fixture({ head: 1, makeEvent: seq => ({
    ...event(seq), at: "2026-11-12T00:00:01.125Z", category: "message", kind: "message.queued",
    subject: { kind: "message", id: "private-carry-in", title: null, link: "/internal" },
  }) });
  const queued = { seq: 1, at: "2026-11-12T00:00:01.125Z" };
  const cutoffAt = "2026-11-12T00:00:40.000Z";
  let observedCutoff: string | undefined;
  const from = "2026-11-12T00:00:10Z";
  const firstProcessed = { observedThrough: cutoffAt, count: 1, queuedInWindow: 0, queuedBeforeWindow: 0, missingEnqueue: 1,
    cancelledBeforeProcessing: 0, longest: null };
  const reads = {
    ...f.reads,
    waitingMessages: async (_p: string, cutoff: string) => {
      observedCutoff = cutoff;
      return { waitingAtEnd: 0, longestWaitingAtEnd: null, awaitingSenderDispositionAtEnd: 1,
        withoutQueueExitAtEnd: { count: 1, longest: { waitSeconds: 38.875, queued, cutoffAt: cutoff } } };
    },
    firstProcessedMessages: async (p: string, start: string, through: string) => {
      assert.deepEqual([p, start, through], [projectId, from, cutoffAt]);
      return firstProcessed;
    },
  };
  const { app, base } = await build({ ...f, reads });
  t.after(() => app.close());
  const response = await fetch(`${base}/metrics?from=${from}&to=${cutoffAt}`);
  const raw = await response.text();
  assert.doesNotMatch(raw, /private-carry-in|internal/);
  const result = JSON.parse(raw) as WorkBoardMetrics;
  assert.equal(result.events, 0);
  assert.equal(result.messageQueueWait.longestWaitingAtEnd, null);
  assert.equal(result.messageQueueWait.waitingAtEnd, 0);
  assert.equal(result.messageQueueWait.awaitingSenderDispositionAtEnd, 1);
  assert.deepEqual(result.messageQueueWait.withoutQueueExitAtEnd, { count: 1, longest: { waitSeconds: 38.875, queued, cutoffAt } });
  assert.equal(result.messageQueueWait.count, 0);
  assert.deepEqual(result.messageQueueWait.firstProcessedInWindow, firstProcessed);
  assert.equal(observedCutoff, cutoffAt);
  const original = await (await fetch(`${base}/events?after=${queued.seq - 1}&limit=1&category=message`)).json() as SchedEventsPage;
  assert.deepEqual({ seq: original.items[0]?.seq, at: original.items[0]?.at }, queued);
});

test("long poll returns at once with news, waits on the shared hub without its own query, and wakes for a new event", async () => {
  const f = fixture({ head: 5 });
  const { app, base } = await build(f);
  try {
    assert.equal(((await (await fetch(`${base}/events?after=3&wait=5`)).json()) as SchedEventsPage).items.length, 2, "news: no waiting");
    const readsBefore = f.state.reads;
    const waiting = fetch(`${base}/events?after=5&wait=5`).then(r => r.json() as Promise<SchedEventsPage>);
    await new Promise(r => setTimeout(r, 120));
    assert.equal(f.state.reads, readsBefore + 1, "one read to find nothing; the wait itself reads nothing for this request");
    assert.equal(f.hub.subscribers(projectId), 1);
    f.state.head = 6;
    const page = await waiting;
    assert.deepEqual(page.items.map(e => e.seq), [6]);
    assert.equal(f.hub.subscribers(projectId), 0, "nobody waiting: the loop is gone");
  } finally { await app.close(); }
});

/** Reads an event stream until `until` returns true or the time is up; returns the raw frames. */
async function frames(url: string, headers: Record<string, string>, until: (text: string) => boolean, ms = 3000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const response = await fetch(url, { headers, signal: controller.signal });
  assert.equal(response.headers.get("content-type")?.startsWith("text/event-stream"), true);
  let text = "";
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) { text += Buffer.from(chunk).toString("utf8"); if (until(text)) break; }
  } catch { /* aborted */ } finally { clearTimeout(timer); controller.abort(); }
  return text;
}

test("stream: Last-Event-ID resumes without loss or repeat, new events arrive in order, and a gap answers reset", async () => {
  const f = fixture({ head: 8, floor: 2 });
  const { app, base } = await build(f);
  try {
    const seqs = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
    setTimeout(() => { f.state.head = 10; }, 150);
    const text = await frames(`${base}/stream`, { "last-event-id": "5" }, t => seqs(t).includes(10));
    assert.deepEqual(seqs(text), [6, 7, 8, 9, 10], "resumed after 5: no loss, no repeat, then the live ones");
    assert.match(text, /event: ready/);
    const gap = await frames(`${base}/stream?after=1`, {}, t => /event: reset/.test(t));
    assert.match(gap, /event: reset\ndata: \{"resetRequired":true,"head":10\}/);
    assert.equal(seqs(gap).length, 0);
    const heartbeat = await frames(`${base}/stream?after=10`, {}, t => t.includes(": keep-alive"));
    assert.match(heartbeat, /: keep-alive/);
  } finally { await app.close(); }
  void once;
});

test("with no stream open the hub is idle: no timer, no head lookups", async () => {
  const f = fixture({ head: 3 });
  const { app, base } = await build(f);
  try {
    await fetch(`${base}/events?after=0`);
    const heads = f.state.heads;
    await new Promise(r => setTimeout(r, 120));
    assert.equal(f.state.heads, heads); assert.equal(f.hub.activeProjects(), 0);
  } finally { await app.close(); }
});

test("defect 52eb5ecf: a browser reconnect resends the original ?after URL with Last-Event-ID; the header wins, so no event repeats", async () => {
  const f = fixture({ head: 9, floor: 0 });
  const { app, base } = await build(f);
  try {
    const seqs = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
    const first = await frames(`${base}/stream?after=2`, {}, t => seqs(t).includes(9));
    assert.deepEqual(seqs(first), [3, 4, 5, 6, 7, 8, 9], "the first open starts after the snapshot's eventSeq");
    const again = await frames(`${base}/stream?after=2`, { "last-event-id": "6" }, t => seqs(t).includes(9));
    assert.deepEqual(seqs(again), [7, 8, 9], "reconnect: the same URL with Last-Event-ID 6 continues at 7, not at 3 again");
  } finally { await app.close(); }
});

test("defect 52eb5ecf: two subscribers arriving together at a project without a loop share one loop; both keep receiving, one timer, none leaks", async () => {
  let head = 5, headCalls = 0;
  const hub = new SchedEventHub({ head: async () => { headCalls++; await new Promise(r => setTimeout(r, 30)); return head; },
    read: async (_p, after): Promise<SchedEventsPage> => ({ items: [event(after + 1)], cursor: after + 1, head, resetRequired: false, more: false }) }, 10);
  const a: number[] = [], b: number[] = [];
  const [offA, offB] = await Promise.all([hub.subscribe(projectId, { onEvents: i => a.push(...i.map(e => e.seq)), onReset: () => undefined }),
    hub.subscribe(projectId, { onEvents: i => b.push(...i.map(e => e.seq)), onReset: () => undefined })]);
  assert.equal(headCalls, 1, "one first read of the head for both");
  assert.equal(hub.activeProjects(), 1); assert.equal(hub.subscribers(projectId), 2);
  head = 6; await new Promise(r => setTimeout(r, 80));
  assert.deepEqual([a, b], [[6], [6]], "both receive the event");
  offA(); assert.equal(hub.subscribers(projectId), 1);
  head = 7; await new Promise(r => setTimeout(r, 80));
  assert.deepEqual(b, [6, 7], "the remaining one is still served");
  offB(); assert.equal(hub.activeProjects(), 0, "the last one leaving removes the loop and its timer");
  // A failing first read leaves nothing behind and the next subscriber can start again.
  let fail = true;
  const broken = new SchedEventHub({ head: async () => { if (fail) throw new Error("db down"); return 1; }, read: async () => ({ items: [], cursor: 1, head: 1, resetRequired: false, more: false }) }, 10);
  await assert.rejects(broken.subscribe(projectId, { onEvents: () => undefined, onReset: () => undefined }), /db down/);
  assert.equal(broken.activeProjects(), 0);
  fail = false; const off = await broken.subscribe(projectId, { onEvents: () => undefined, onReset: () => undefined });
  assert.equal(broken.activeProjects(), 1); off();
});

// A real browser: EventSource opens `stream?after=<eventSeq>`, the server drops the connection, EventSource reconnects by itself to the same
// URL with Last-Event-ID. Opt-in like the other browser checks (EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE).
const playwright = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
test("browser EventSource: a dropped connection reconnects with Last-Event-ID — no repeat, no gap", { skip: !playwright && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE" }, async t => {
  const { pathToFileURL } = await import("node:url");
  const { chromium } = (await import(pathToFileURL(playwright!).href)).default;
  const f = fixture({ head: 5, floor: 0 });
  const { app, base } = await build(f);
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(async () => { await browser.close(); app.server.closeAllConnections(); await app.close(); });
  const page = await browser.newPage();
  await page.goto(`${base}/events?limit=1`);   // same origin as the stream
  await page.evaluate(String.raw`(() => {
    window.__seen = []; window.__opens = 0;
    const source = new EventSource(location.pathname.replace(/\/events$/, "/stream") + "?after=0");
    source.addEventListener("open", () => { window.__opens++; });
    source.addEventListener("sched", e => window.__seen.push(Number(e.lastEventId)));
  })()`);
  const seen = async () => await page.evaluate("window.__seen") as number[];
  for (let i = 0; i < 40 && (await seen()).length < 5; i++) await page.waitForTimeout(100);
  assert.deepEqual(await seen(), [1, 2, 3, 4, 5]);
  f.state.head = 8;
  app.server.closeAllConnections();            // the drop: the browser must reconnect by itself
  for (let i = 0; i < 100 && (await seen()).length < 8; i++) await page.waitForTimeout(100);
  assert.deepEqual(await seen(), [1, 2, 3, 4, 5, 6, 7, 8], "after the automatic reconnect: 6, 7, 8 once each — not 1, 2, 3 again");
  assert.ok(await page.evaluate("window.__opens") as number >= 2, "the connection was really reopened");
});
