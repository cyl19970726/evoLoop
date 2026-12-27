import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ServiceError, type Api } from "../src/main/api";
import { maxEventPages, maxWorkPages, readClosings, readOpenWork } from "../src/main/today";
import { resourceFits } from "../src/main/shapes";
import { computerZone, dayOf, midnightOf } from "../src/shared/day";
import { client, see, service, signedIn, tempDir } from "./fixture/setup";

const projectId = randomUUID();
/** A service that pages as the real one does, and remembers what it was asked. */
function fake(answer: (url: URL, asked: number) => unknown): { api: Api; asked: URL[] } {
  const asked: URL[] = [];
  const api = { read: async (path: string) => { const url = new URL(path, "http://service"); asked.push(url); return answer(url, asked.length); } } as unknown as Api;
  return { api, asked };
}
/** `items` in the order the service gives them: most urgent first. The IDs are random, so their order says nothing. */
const index = (items: unknown[]) => (url: URL) => {
  const offset = Number(url.searchParams.get("cursor") ?? 0), limit = Number(url.searchParams.get("limit"));
  return { items: items.slice(offset, offset + limit), nextCursor: offset + limit < items.length ? String(offset + limit) : null, total: items.length };
};
const task = (title: string, taskState = "in_progress") => ({ taskId: randomUUID(), title, owner: null, taskState, currentRevisionId: "r1", phase: "running", responsible: { kind: "unknown", id: null, label: "" },
  assignment: null, delivery: null, dependencies: [], timing: { current: { stage: "running", startedAt: "2026-01-15T01:00:00.000Z", waitingFor: { kind: "unknown", id: null } }, rounds: [] } });

test("of 300 open Tasks all are read, the most urgent ones first", async () => {
  const items = [task("最急的"), task("第二急"), ...Array.from({ length: 298 }, (_, n) => task(`第 ${n} 件`, n % 3 ? "todo" : "in_progress"))];
  const service = fake(index(items)), work = await readOpenWork(service.api, projectId);
  assert.equal(work.tasks.length, 300);
  assert.equal(work.more, false);
  assert.deepEqual(work.tasks.slice(0, 2).map(item => item.title), ["最急的", "第二急"]);
  assert.deepEqual([work.tasks[0]!.at.step, work.tasks[0]!.at.waits, work.tasks[0]!.at.since], ["做", "work", "2026-01-15T01:00:00.000Z"], "each with where it stands");
  assert.equal(service.asked.length, 3);
});

test("more open Tasks than are read at most: said, not passed off as all", async () => {
  const work = await readOpenWork(fake(index(Array.from({ length: maxWorkPages * 100 + 1 }, (_, n) => task(String(n))))).api, projectId);
  assert.deepEqual([work.tasks.length, work.more], [maxWorkPages * 100, true]);
});

test("a list that changes between two pages is read from the start again", async () => {
  const items = Array.from({ length: 250 }, (_, n) => task(String(n)));
  const changed = () => { throw new ServiceError(409, "WORK_INDEX_CHANGED", "变了"); };
  const once = await readOpenWork(fake((url, asked) => asked === 2 ? changed() : index(items)(url)).api, projectId);
  assert.deepEqual([once.tasks.length, once.more], [250, false]);
  const never = await readOpenWork(fake(url => url.searchParams.has("cursor") ? changed() : index(items)(url)).api, projectId);
  assert.deepEqual([never.tasks.length, never.more], [100, true], "what did arrive is shown, as a part");
});

/** Events of Tasks, oldest first, paged and cut at `from` as the real service does. */
const events = (items: Array<{ taskId: string; title: string; next: string; at: string; kind?: string; made?: true }>) => (url: URL) => {
  const from = url.searchParams.get("from")!, after = Number(url.searchParams.get("after") ?? 0), limit = Number(url.searchParams.get("limit"));
  const rows = items.map((item, n) => ({ seq: n + 1, at: item.at, kind: item.made ? "task.created" : "task.changed", taskId: item.taskId, next: item.next, subject: { kind: item.kind ?? "task", id: item.taskId, title: item.title } }))
    .filter(row => row.at >= from && row.seq > after);
  return { items: rows.slice(0, limit), cursor: rows.slice(0, limit).at(-1)?.seq ?? after, more: rows.length > limit };
};
const now = new Date(2026, 0, 15, 18, 0), hour = (h: number) => new Date(2026, 0, 15, h).toISOString();

test("today's finished Tasks: by the day of this computer, each once, by where it stands last", async () => {
  const [done, again, reopened, yesterday, last] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const service = fake(events([
    { taskId: yesterday, title: "昨天办完", next: "done", at: new Date(2026, 0, 14, 23, 59).toISOString() },
    { taskId: done, title: "零点刚过办完", next: "done", at: new Date(2026, 0, 15, 0, 0).toISOString() },
    { taskId: again, title: "退回又交", next: "done", at: hour(1) }, { taskId: again, title: "退回又交", next: "in_progress", at: hour(2) }, { taskId: again, title: "退回又交", next: "done", at: hour(3) },
    { taskId: reopened, title: "办完又退回", next: "done", at: hour(1) }, { taskId: reopened, title: "办完又退回", next: "in_progress", at: hour(2) },
    // Enough other events that the newest is on the third page.
    ...Array.from({ length: 1100 }, (_, n) => ({ taskId: randomUUID(), title: String(n), next: "in_progress", at: hour(4) })),
    { taskId: last, title: "刚办完", next: "done", at: hour(17) },
  ]));
  const closings = await readClosings(service.api, projectId, null, now);
  assert.deepEqual(closings.tasks.map(item => item.title), ["刚办完", "退回又交", "零点刚过办完"]);
  assert.deepEqual([closings.day, closings.more, service.asked.length], [dayOf(now, computerZone()), false, 3]);
  assert.equal(service.asked[0]!.searchParams.get("from"), midnightOf(now, computerZone()).toISOString());
});

test("what came in today is every Task made today, also one dropped or done since, each once", async () => {
  const [kept, dropped, old] = [randomUUID(), randomUUID(), randomUUID()];
  const closings = await readClosings(fake(events([
    { taskId: old, title: "昨天的", next: "todo", made: true, at: new Date(2026, 0, 14, 23, 59).toISOString() },
    { taskId: kept, title: "留着", next: "todo", made: true, at: hour(1) }, { taskId: old, title: "昨天的", next: "in_progress", at: hour(2) },
    { taskId: dropped, title: "不做了", next: "todo", made: true, at: hour(3) }, { taskId: dropped, title: "不做了", next: "cancelled", at: hour(4) },
  ])).api, projectId, null, now);
  assert.deepEqual([closings.came, closings.tasks.length], [2, 0]);
});

test("a copy kept by a client from before the steps is not taken for one that says where the work stands", () => {
  const { at, ...before } = { id: "a", title: "甲", owner: null, state: "todo", at: {} };
  assert.deepEqual([[at], [undefined]].map(([each]) => resourceFits("openWork", { tasks: [{ ...before, at: each }], more: false })), [true, false]);
  assert.deepEqual([{ came: 0 }, {}].map(more => resourceFits("closings", { day: "2026-01-15", zone: "UTC", tasks: [], more: false, ...more })), [true, false]);
});

test("open work kept by a client that worked out less of it is read again, though nothing changed since", async t => {
  const from = await service(t), app = client(t, tempDir(t)); let asked = 0;
  from.routes = (method, path) => method === "GET" && path === "/work-management/index" ? (asked += 1, { status: 200, body: { items: [], nextCursor: null, total: 0 } }) : null;
  const spaceId = await signedIn(app, from), kept = { tasks: [{ id: "a", title: "甲", owner: null, state: "todo", at: {} }], more: false }; app.opened(spaceId)!.store.putResource("openWork", "", { body: kept, version: null, stale: false });
  await see<{ tasks: unknown[] }>(app, spaceId, { name: "openWork" }).until(item => item.data?.tasks.length === 0 && item.freshness === "current"); assert.equal(asked, 1);
});

test("a day with more events than are read is said to be only a part", async () => {
  const closings = await readClosings(fake((_url, asked) => ({ items: [], cursor: asked, more: true })).api, projectId, null, now);
  assert.equal(closings.more, true);
  assert.equal(maxEventPages, 40);
});
