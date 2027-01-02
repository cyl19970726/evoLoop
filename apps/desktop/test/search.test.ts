import assert from "node:assert/strict";
import { test } from "node:test";
import { jumpResultLimit } from "@evoloop/contracts/object-jump";
import { requestHandler } from "../src/main/requests";
import { appendRows, findRows, searchPattern, type SearchRow } from "../src/renderer/shell/searchRows";
import { client, seeLink, service, signedIn, tempDir, token } from "./fixture/setup";
import { otherProjectId, projectId, uuid } from "./fixture/service";

test("search ranks names, treats punctuation literally, and puts new server matches below those shown", () => {
  const row = (kind: SearchRow["target"]["kind"], n: number, title: string, first?: string): SearchRow =>
    ({ target: { kind, id: uuid(n) }, title, first });
  const first = row("session", 1, "旧记录", "核对 A[1] 的输出"), task = row("task", 2, "重试 a[1]"), doc = row("document", 3, "写下 A[1]"),
    agent = row("agent", 4, "A[1] 检查员"), session = row("session", 5, "A[1] 运行安排", "也说到了 A[1]"),
    other = row("session", 6, "复盘 A1");
  const local = findRows([first, doc, agent, task, session, other], searchPattern("a[1]"));
  assert.deepEqual(local, [session, task, doc, agent, first]);
  const later = row("task", 7, "A[1] 后续");
  assert.deepEqual(appendRows(local, [task, later, later]), [...local, later]);
});

test("the desktop searches the selected project's title API, and keeps a five-item history and titles in its own copy", async t => {
  const from = await service(t), dir = tempDir(t);
  from.tokens.get(token)!.projectIds.push(otherProjectId);
  from.routes = (_method, path) => path === "/jump/titles" ? { status: 200, body: { matches: [], counts: { task: 0, document: 0 } } } : null;
  const made = client(t, dir), first = await signedIn(made, from);
  await seeLink(made, first).until(link => link.state === "online");
  const firstCopy = made.opened(first)!.store, handle = requestHandler(made, async () => undefined);
  for (let n = 1; n <= 7; n++) await handle("search.visit", { spaceId: first, target: { kind: "task", id: uuid(n) } });
  await handle("search.visit", { spaceId: first, target: { kind: "task", id: uuid(4) } });
  const readAt = "2026-12-26T01:00:00.000Z";
  firstCopy.putResource("task", uuid(4), { body: { task: { title: "本机任务", content: "文内文字", state: "done" } }, version: 1, stale: false, readAt });
  firstCopy.putResource("document", uuid(8), { body: { document: { title: "本机文档", status: "published" }, current: { createdAt: "2026-12-26T02:00:00Z" } }, version: 1, stale: false });

  const found = await handle("search.titles", { spaceId: first, query: " R&D + 检查 " });
  assert.equal(found.ok, true);
  assert.ok(from.requests.includes(`/api/projects/${projectId}/jump/titles?q=R%26D+%2B+%E6%A3%80%E6%9F%A5`));
  assert.equal((await handle("search.titles", { spaceId: first, query: " " })).ok, false);
  const other = made.view().spaces.find(space => space.projectId === otherProjectId)!.id;
  await made.select(other);
  await seeLink(made, other).until(link => link.state === "online");
  assert.deepEqual(await handle("search.cached", { spaceId: other }), { ok: true, value: { recent: [], tasks: [], documents: [] } });
  assert.equal((await handle("search.titles", { spaceId: other, query: "别的" })).ok, true);
  assert.equal(from.requests.filter(path => path.startsWith(`/api/projects/${otherProjectId}/jump/titles`)).length, 1);

  made.stop();
  const away = client(t, dir, undefined, { network: () => false });
  await away.start();
  const offline = requestHandler(away, async () => undefined);
  assert.deepEqual(await offline("search.cached", { spaceId: first }), {
    ok: true, value: { recent: [4, 7, 6, 5, 3].map(n => ({ kind: "task", id: uuid(n) })),
      tasks: [{ id: uuid(4), title: "本机任务", state: "done", readAt }],
      documents: [{ id: uuid(8), title: "本机文档", status: "published", updatedAt: "2026-12-26T02:00:00Z" }] },
  });
  const before = from.requests.filter(path => path.includes("/jump/titles")).length;
  const skipped = await offline("search.titles", { spaceId: first, query: "本机" });
  assert.equal(!skipped.ok && skipped.error.code, "OFFLINE");
  assert.equal(from.requests.filter(path => path.includes("/jump/titles")).length, before);
});

test("one malformed title result is dropped before it reaches the search window", async t => {
  const from = await service(t), made = client(t, tempDir(t));
  const task = { kind: "task", id: uuid(70), title: "检查任务", state: "in_progress" };
  const document = { kind: "document", id: uuid(71), title: "检查记录" };
  const matches = [{ ...task, href: "/t", closedAt: null }, null, { kind: "task", id: uuid(72), title: "  ", state: "done" },
    { kind: "task", id: uuid(73), title: "未知状态", state: "unknown" }, { ...document, href: "/d", documentKind: null, published: true }];
  const counts = { task: 1, document: 1 };
  let body: unknown = { matches, counts };
  from.routes = (_method, path) => path === "/jump/titles" ? { status: 200, body } : null;
  const spaceId = await signedIn(made, from);
  await seeLink(made, spaceId).until(link => link.state === "online");
  const handle = requestHandler(made, async () => undefined);
  const reply = await handle("search.titles", { spaceId, query: "检查" });
  assert.deepEqual(reply, { ok: true, value: { matches: [task, document], counts } });

  const fullPage = Array.from({ length: jumpResultLimit - 1 }, (_, index) => ({ ...task, id: uuid(80 + index) }));
  body = { matches: [...fullPage, null] };
  assert.deepEqual(await handle("search.titles", { spaceId, query: "检查" }), { ok: true,
    value: { matches: fullPage, counts: { task: null, document: null }, possiblyCapped: ["task"] } });
});

test("a whole malformed title response is a failed service read, even if it has a matches array", async t => {
  const from = await service(t), made = client(t, tempDir(t));
  let body: unknown = { matches: [null], counts: { task: 1, document: 0 } };
  from.routes = (_method, path) => path === "/jump/titles" ? { status: 200, body } : null;
  const spaceId = await signedIn(made, from);
  await seeLink(made, spaceId).until(link => link.state === "online");
  const handle = requestHandler(made, async () => undefined);
  for (const value of [body, { matches: null }]) {
    body = value;
    const reply = await handle("search.titles", { spaceId, query: "检查" });
    assert.equal(!reply.ok && reply.error.code, "SERVICE_SHAPE");
  }
});
