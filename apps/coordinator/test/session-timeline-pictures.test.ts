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
const entry = (n: number, minutes: number | null): WorkspaceEntry => ({ id: `native:thread:turn:${n}`, kind: "message", role: "assistant", phase: "unknown", body: String(n),
  clientId: null, state: "completed", turnId: "turn", nativeItemId: String(n), nativeKind: "agentMessage", author: { kind: "session", id: sessionId, label: "Agent" }, origin: null,
  occurredAt: minutes === null ? null : at(minutes), observedAt: at(0), freshness: "persisted", truncated: false });
const drawing = (name: string, minutes: number) => ({ id: name, title: name, height: 300, createdAt: at(minutes), state: "available", expiresAt: at(9999), projectId: project, sessionId, turnId: "turn" });

/** `limits`: the size of each page asked for, the last one again and again. Oldest first, as a client that puts each older page on top has it. */
async function readToTheEnd(entries: WorkspaceEntry[], drawings: ReturnType<typeof drawing>[], limits: number[], change: (cursor: string, page: number) => string = cursor => cursor) {
  const now = at(0);
  const session = { projectId: project, id: sessionId, roleId: "role", cwd: "/", authorizationScope: "project", model: null, sandbox: "danger-full-access", approvalPolicy: "never",
    state: "ready", version: 1, nativeThreadId: "thread", nativeSessionId: "native", operationId: id(3), actorId: "agent", createdAt: now, updatedAt: now } as RuntimeSessionRecord;
  const uow = { read: async (_p: string, fn: (r: unknown) => Promise<unknown>) => fn({ getRuntimeSession: async () => session, nativeInputs: { findSources: async () => new Map() },
    sessionMessages: { listSessionMessages: async () => ({ items: [], nextCursor: null }), listSessionMessageProcessing: async () => [], getSessionMessages: async () => [] } }) } as unknown as UnitOfWork;
  const observation = { snapshot: async () => ({ session: { key, target: { kind: "owned", sessionId }, title: "Session" } }) } as unknown as SessionObservationService;
  const runner = { workspaceBinding: async () => ({ nativeThreadId: "thread", nativeSessionId: "native" }),
    // Like the engine: the newest entries first, a page at a time, each page oldest first.
    workspaceHistory: async (_principal: unknown, _project: string, _session: string, options: { cursor?: string; limit: number }) => {
      const end = options.cursor ? Number(options.cursor) : entries.length, from = Math.max(0, end - options.limit);
      return { entries: entries.slice(from, end), turns: [], nextCursor: from ? String(from) : null, observedAt: now, partial: false, historyMode: "paginated", source: "timeline", limitations: [], unsupportedKinds: [] };
    },
    onWorkspaceUpdate: () => () => {}, onWorkspaceDisconnect: () => () => {}, nativeAdapter: () => ({ readWorkspaceHistory: async () => {} }), status: () => ({ available: true }) } as unknown as WorkspaceHistoryOwner;
  const pages = { forSession: async () => [...drawings].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) } as unknown as PublishedPagesService;
  const service = new SessionTimelineService({ uow, observation, runner, enrich: new TimelineEnricher({ pages }) });
  try {
    const all: WorkspaceEntry[] = [];
    let cursor: string | undefined;
    for (let count = 0; count <= entries.length; count += 1) {
      const page = await service.page(reader, project, key, { limit: limits[Math.min(count, limits.length - 1)]!, source: "native", ...cursor ? { cursor } : {} });
      all.unshift(...page.entries);
      if (!page.nextCursor) return all.map(item => item.kind === "notice" && item.page ? item.page.title : item.nativeItemId!);
      cursor = change(page.nextCursor, count);
    }
    throw new Error("it never ends");
  } finally { service.close(); }
}

const forty = Array.from({ length: 40 }, (_, n) => entry(n, n * 2));
/** Between each two entries, before the first and after the last. */
const between = Array.from({ length: 41 }, (_, n) => drawing(`d${n}`, n * 2 - 1));
const inOrder = Array.from({ length: 40 }, (_, n) => [`d${n}`, String(n)]).flat().concat("d40");

test("each drawing is there once and in its place, whatever the size of a page, read to the end of the conversation", async () => {
  for (let limit = 1; limit <= 45; limit += 1) assert.deepEqual(await readToTheEnd(forty, between, [limit]), inOrder, `${limit} a page`);
  // As the clients and the report had it: a first page of one size, the older ones of another.
  for (const first of [19, 20, 21, 25]) assert.deepEqual(await readToTheEnd(forty, between, [first, 25]), inOrder, `${first}, then 25 a page`);
});

test("a page whose entries carry no time leaves the drawings to the next one that has some; none is lost, comes twice or stands after what came later", async () => {
  // Claude says when the words that began a Turn came, and no time for what followed. With 45, the end of the conversation has no time either.
  for (const length of [40, 45]) {
    const turns = Array.from({ length }, (_, n) => entry(n, n % 10 === 9 || n === 0 ? n * 2 : null));
    for (let limit = 1; limit <= 46; limit += 1) {
      const seen = await readToTheEnd(turns, between, [limit]), what = `${length} entries, ${limit} a page`;
      assert.deepEqual(seen.filter(name => name.startsWith("d")).sort(), between.map(item => item.title).sort(), what);
      assert.deepEqual(seen.filter(name => !name.startsWith("d")), turns.map(item => item.nativeItemId), what);
      if (length === 40) for (const [n, item] of between.entries()) for (const later of [0, 9, 19, 29, 39])
        if (later * 2 > n * 2 - 1) assert.ok(seen.indexOf(item.title) < seen.indexOf(String(later)), `${what}: ${item.title} before ${later}`);
    }
  }
});

test("a drawing made in the very moment of an entry at the edge of a page is there once", async () => {
  const same = Array.from({ length: 40 }, (_, n) => drawing(`d${n}`, n * 2));
  for (let limit = 1; limit <= 45; limit += 1)
    assert.deepEqual((await readToTheEnd(forty, same, [limit])).filter(name => name.startsWith("d")), same.map(item => item.title), `${limit} a page`);
});

test("a place a client kept from before this goes on: nothing newer comes again, and from the next page on none is missing", async () => {
  const old = (cursor: string, page: number) => {
    if (page) return cursor;
    const { v, fence, position } = JSON.parse(Buffer.from(cursor, "base64url").toString()) as Record<string, unknown>;
    return Buffer.from(JSON.stringify({ v, fence, position })).toString("base64url");
  };
  // Pages of 10: the first holds entries 30 to 39, and what was drawn between 29 and 30 is what the old place does not know of.
  assert.deepEqual(await readToTheEnd(forty, between, [10], old), inOrder.filter(name => name !== "d30"));
});
