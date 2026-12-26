import assert from "node:assert/strict";
import test from "node:test";
import type { Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import type { UnitOfWork } from "@evoloop/contracts/ports";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { SessionObservationService } from "@evoloop/core/session-observation";
import { TimelineEnricher } from "../src/chat-media/enrich.js";
import type { PublishedPagesService } from "../src/chat-media/pages.js";
import { SessionTimelineService, type WorkspaceHistoryOwner } from "../src/session-timeline/index.js";

// What an agent drew is no item of its native record: it is put among the record's entries by its time, page by page. Read to the end, each
// drawing is there once, whatever the size of a page, also one that was made between two pages.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const project = id(1), sessionId = id(2), key = `owned:${sessionId}`, begin = Date.parse("2026-12-23T00:00:00.000Z");
const reader: Principal = { actorId: "reader", projectIds: [project], permissions: ["session"] };
/** Minutes after the conversation began. */
const at = (minutes: number) => new Date(begin + minutes * 60_000).toISOString();
const entry = (n: number, minutes: number | null, turnId = "turn"): WorkspaceEntry => ({ id: `native:thread:${turnId}:${n}`, kind: "message", role: "assistant", phase: "unknown",
  body: String(n), clientId: null, state: "completed", turnId, nativeItemId: String(n), nativeKind: "agentMessage", author: { kind: "session", id: sessionId, label: "Agent" }, origin: null,
  occurredAt: minutes === null ? null : at(minutes), observedAt: at(0), freshness: "persisted", truncated: false });
const drawing = (name: string, minutes: number) => ({ id: name, title: name, height: 300, createdAt: at(minutes), state: "available", expiresAt: at(9999), projectId: project, sessionId, turnId: null });
type Drawing = ReturnType<typeof drawing>;
/** What the engine has and what was drawn. A test may add to both between two readings. */
interface Talk { entries: WorkspaceEntry[]; drawings: Drawing[]; turns?: Array<{ id: string; startedAt: string }>; fails?: boolean }
/** Claude says when the words that began a Turn came, and no time for what followed: entry n came at minute n. `begins`: the entries that began one. */
const claude = (length: number, begins: number[], drawings: Drawing[]) => {
  const talk = { entries: [] as WorkspaceEntry[], drawings, turns: [] as Array<{ id: string; startedAt: string }> };
  const add = (count: number) => {
    for (let n = talk.entries.length; count > 0; n += 1, count -= 1) {
      if (begins.includes(n)) talk.turns.push({ id: `turn-${n}`, startedAt: at(n) });
      talk.entries.push(entry(n, begins.includes(n) ? n : null, talk.turns.at(-1)!.id));
    }
  };
  add(length);
  return { ...talk, add };
};

function open(talk: Talk, fromTheEnd = false) {
  const now = at(0);
  const session = { projectId: project, id: sessionId, roleId: "role", cwd: "/", authorizationScope: "project", model: null, sandbox: "danger-full-access", approvalPolicy: "never",
    state: "ready", version: 1, nativeThreadId: "thread", nativeSessionId: "native", operationId: id(3), actorId: "agent", createdAt: now, updatedAt: now } as RuntimeSessionRecord;
  const uow = { read: async (_p: string, fn: (r: unknown) => Promise<unknown>) => fn({ getRuntimeSession: async () => session, nativeInputs: { findSources: async () => new Map() },
    sessionMessages: { listSessionMessages: async () => ({ items: [], nextCursor: null }), listSessionMessageProcessing: async () => [], getSessionMessages: async () => [] } }) } as unknown as UnitOfWork;
  const observation = { snapshot: async () => ({ session: { key, target: { kind: "owned", sessionId }, title: "Session" } }) } as unknown as SessionObservationService;
  const runner = { workspaceBinding: async () => ({ nativeThreadId: "thread", nativeSessionId: "native" }),
    // Like the engines: the newest entries first, a page at a time, each page oldest first. Codex keeps its place, Claude counts it from the end.
    workspaceHistory: async (_principal: unknown, _project: string, _session: string, options: { cursor?: string; limit: number }) => {
      const { entries } = talk, place = Number(options.cursor ?? (fromTheEnd ? 0 : entries.length)), end = fromTheEnd ? entries.length - place : place;
      const from = Math.max(0, end - options.limit), shown = entries.slice(from, end);
      return { entries: shown, turns: (talk.turns ?? []).filter(turn => shown.some(item => item.turnId === turn.id)).map(turn => ({ ...turn, state: "completed", completedAt: null, origin: null })),
        nextCursor: from ? String(fromTheEnd ? entries.length - from : from) : null, observedAt: now, partial: false, historyMode: "paginated", source: "timeline", limitations: [], unsupportedKinds: [] };
    },
    onWorkspaceUpdate: () => () => {}, onWorkspaceDisconnect: () => () => {}, nativeAdapter: () => ({ readWorkspaceHistory: async () => {} }), status: () => ({ available: true }) } as unknown as WorkspaceHistoryOwner;
  const pages = { forSession: async () => { if (talk.fails) throw new Error("the store is away"); return [...talk.drawings].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); } };
  const service = new SessionTimelineService({ uow, observation, runner, enrich: new TimelineEnricher({ pages: pages as unknown as PublishedPagesService }) });
  /** One page: what it has, by name, and the place of the next older one. */
  const read = async (limit: number, cursor?: string) => {
    const page = await service.page(reader, project, key, { limit, source: "native", ...cursor ? { cursor } : {} });
    return { names: page.entries.map(item => item.kind === "notice" && item.page ? item.page.title : item.nativeItemId!), next: page.nextCursor ?? undefined };
  };
  return { read, close: () => service.close() };
}
const drawn = (names: string[]) => names.filter(name => name.startsWith("d"));
const said = (names: string[]) => names.filter(name => !name.startsWith("d"));

/** `limits`: the size of each page asked for, the last one again and again. Oldest first, as a client that puts each older page on top has it. */
async function readToTheEnd(talk: Talk, limits: number[], change: (cursor: string, page: number) => string = cursor => cursor, fromTheEnd = false) {
  const { read, close } = open(talk, fromTheEnd);
  try {
    const all: string[] = [];
    let cursor: string | undefined;
    for (let count = 0; count <= talk.entries.length; count += 1) {
      const page = await read(limits[Math.min(count, limits.length - 1)]!, cursor);
      all.unshift(...page.names);
      if (!page.next) return all;
      cursor = change(page.next, count);
    }
    throw new Error("it never ends");
  } finally { close(); }
}
/** The place as it was given out before this. */
const before = (cursor: string, page: number, given?: unknown) => {
  if (page) return cursor;
  const { v, fence, position } = JSON.parse(Buffer.from(cursor, "base64url").toString()) as Record<string, unknown>;
  return Buffer.from(JSON.stringify({ v, fence, position, given })).toString("base64url");
};

const forty = Array.from({ length: 40 }, (_, n) => entry(n, n * 2));
/** Between each two entries, before the first and after the last. */
const between = Array.from({ length: 41 }, (_, n) => drawing(`d${n}`, n * 2 - 1));
const inOrder = Array.from({ length: 40 }, (_, n) => [`d${n}`, String(n)]).flat().concat("d40");

test("each drawing is there once and in its place, whatever the size of a page, read to the end of the conversation", async () => {
  for (let limit = 1; limit <= 45; limit += 1) assert.deepEqual(await readToTheEnd({ entries: forty, drawings: between }, [limit]), inOrder, `${limit} a page`);
  // As the clients and the report had it: a first page of one size, the older ones of another.
  for (const first of [19, 20, 21, 25]) assert.deepEqual(await readToTheEnd({ entries: forty, drawings: between }, [first, 25]), inOrder, `${first}, then 25 a page`);
});

test("where only the words that began a Turn have a time, each drawing is there once, after those words and before the next ones", async () => {
  // With 45, the end of the conversation has no time either.
  const begins = [0, 9, 19, 29, 39], drawings = Array.from({ length: 41 }, (_, n) => drawing(`d${n}`, n - 0.5));
  for (const length of [40, 45]) for (let limit = 1; limit <= 46; limit += 1) {
    const talk = claude(length, begins, drawings), seen = await readToTheEnd(talk, [limit], undefined, true), what = `${length} entries, ${limit} a page`;
    assert.deepEqual(drawn(seen).sort(), drawings.map(item => item.title).sort(), what);
    assert.deepEqual(said(seen), talk.entries.map(item => item.nativeItemId), what);
    for (const [n, item] of drawings.entries()) for (const words of begins)
      assert.equal(seen.indexOf(item.title) < seen.indexOf(String(words)), n <= words, `${what}: ${item.title} and the words ${words}`);
  }
});

test("a page that nobody can date leaves the drawings to the next one that has a time; none is lost or comes twice", async () => {
  for (const length of [40, 45]) for (let limit = 1; limit <= 46; limit += 1) {
    const entries = Array.from({ length }, (_, n) => entry(n, n % 10 === 9 || n === 0 ? n * 2 : null)), seen = await readToTheEnd({ entries, drawings: between }, [limit]);
    assert.deepEqual(drawn(seen).sort(), between.map(item => item.title).sort(), `${length} entries, ${limit} a page`);
    assert.deepEqual(said(seen), entries.map(item => item.nativeItemId), `${length} entries, ${limit} a page`);
    // Where the end has a time, each is on its side of all words that have one.
    if (length === 40) for (const [n, item] of between.entries()) for (const words of [0, 9, 19, 29, 39])
      assert.equal(seen.indexOf(item.title) < seen.indexOf(String(words)), n <= words, `${limit} a page: ${item.title} and the words ${words}`);
  }
});

test("a drawing made in the very moment of an entry at the edge of a page is there once", async () => {
  const same = Array.from({ length: 40 }, (_, n) => drawing(`d${n}`, n * 2));
  for (let limit = 1; limit <= 45; limit += 1)
    assert.deepEqual(drawn(await readToTheEnd({ entries: forty, drawings: same }, [limit])), same.map(item => item.title), `${limit} a page`);
});

test("an older page never brings a drawing that the end of the conversation had, read then or later", async () => {
  // A client puts what it does not know before the first thing in a page that it knows: a whole page of old words would go to where the drawing is.
  for (let steps = 60; steps <= 180; steps += 1) {
    const talk = claude(126, [0, 121], [drawing("d-first", 30.5), drawing("d-end", 120.5)]), { read, close } = open(talk, true);
    try {
      const first = await read(50), ends = new Set(drawn(first.names)), older: string[] = [];
      talk.add(steps - 5);
      for (const name of drawn((await read(50)).names)) ends.add(name);
      for (let cursor = first.next; cursor;) { const page = await read(50, cursor); older.push(...page.names); cursor = page.next; }
      assert.deepEqual(drawn(older).filter(name => ends.has(name)), [], `${steps} steps later`);
      assert.deepEqual([...drawn(older), ...ends].sort(), ["d-end", "d-first"], `${steps} steps later`);
    } finally { close(); }
  }
});

test("what was drawn while nobody was reading is in the pages from the end up to what is known", async () => {
  // Read up to entry 60; the Turn went on to 110 and drew, and another one began: a client reads page by page until one has words it
  // knows. A drawing does not count: it stands before the next words that have a time, however many came after the page that first had it.
  for (let more = 1; more <= 120; more += 1) for (const minute of [61.5, 90.5, 109.5]) {
    const talk = claude(111 + more, [0, 111], [drawing("d", minute)]), { read, close } = open(talk, true);
    try {
      const seen: string[] = [];
      for (let cursor: string | undefined; ;) {
        const page = await read(50, cursor);
        seen.push(...page.names); cursor = page.next;
        if (!cursor || said(page.names).some(name => Number(name) <= 60)) break;
      }
      assert.deepEqual(drawn(seen), ["d"], `${more} after, drawn at ${minute}`);
    } finally { close(); }
  }
});

test("what was drawn after the first page was read comes with the older page that by then has the words around it", async () => {
  // The place is counted from the end: with 71 more it names what was said since. Drawn at 115, between the words 110 and 120.
  const talk = claude(100, [0, 60, 90, 110, 120, 150], [drawing("d-old", 70.5)]), { read, close } = open(talk, true);
  try {
    const first = await read(50);
    assert.deepEqual(drawn(first.names), ["d-old"]);
    talk.add(71); talk.drawings.push(drawing("d-new", 115.5), drawing("d-newest", 160.5));
    // The clock of this test is years behind the conversation's: the place says when the first page was read.
    const place = JSON.parse(Buffer.from(first.next!, "base64url").toString()) as { given: { at: number } };
    place.given.at = Date.parse(at(100));
    const older = await read(50, Buffer.from(JSON.stringify(place)).toString("base64url"));
    assert.deepEqual([said(older.names)[0], said(older.names).at(-1)], ["71", "120"]);
    assert.deepEqual(drawn(older.names), ["d-new"], "and neither the one that was given nor the one the end has");
    assert.deepEqual(drawn((await read(50)).names), ["d-newest"]);
  } finally { close(); }
});

test("what could not be read for the newest page comes when that page is read again, and never with an older one", async () => {
  // With an older one it would be there twice, and the words before it would go to where the client has it by then.
  const talk: Talk = { entries: forty, drawings: between, fails: true }, { read, close } = open(talk);
  try {
    const first = await read(10);
    assert.deepEqual(drawn(first.names), []);
    talk.fails = false;
    const again = await read(10), older = await read(10, first.next);
    assert.deepEqual(drawn(again.names), between.slice(31).map(item => item.title));
    assert.deepEqual(drawn(older.names), between.slice(21, 31).map(item => item.title));
    // An older page is read once: what it could not have comes with the next.
    talk.fails = true; const third = await read(10, older.next); talk.fails = false;
    assert.deepEqual([drawn(third.names), drawn((await read(10, third.next)).names)], [[], between.slice(0, 21).map(item => item.title)]);
  } finally { close(); }
});

test("a place a client kept from before this goes on: nothing newer comes again, and once a page has a time none is missing", async () => {
  // Pages of 10: the first holds entries 30 to 39, and what was drawn between 29 and 30 is what the old place does not know of.
  for (const given of [undefined, null, "x", { from: "1" }])
    assert.deepEqual(await readToTheEnd({ entries: forty, drawings: between }, [10], (cursor, page) => before(cursor, page, given)), inOrder.filter(name => name !== "d30"));
  // Of the Turn it is in the middle of, it does not know what the first page had.
  const talk = claude(40, [0, 9, 19, 29, 39], Array.from({ length: 41 }, (_, n) => drawing(`d${n}`, n - 0.5))), seen = await readToTheEnd(talk, [15], before, true);
  assert.deepEqual(said(seen), talk.entries.map(item => item.nativeItemId));
  assert.deepEqual(drawn(seen).filter((name, index, all) => all.indexOf(name) !== index), []);
});
