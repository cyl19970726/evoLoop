/** What the page of one Task reads, keeps and sends, before it is drawn. */
import assert from "node:assert/strict";
import test from "node:test";
import type { PullRequestsView } from "@evoloop/contracts/pull-requests";
import { requestHandler } from "../src/main/requests";
import { DraftBox } from "../src/renderer/data/draft";
import type { ResourceTypes } from "../src/shared/resources";
import { marksElsewhere, marksIn, onlyOf, partsSent, sentPlace, taskCheckKey, withMark, withoutMarks, withoutPart } from "../src/shared/task-check";
import { projectId, uuid } from "./fixture/service";
import { client, see, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const taskId = uuid(900), delivery = { taskId, deliveryId: uuid(901), taskRevisionId: uuid(902) }, next = { ...delivery, deliveryId: uuid(903) };

test("the Session a Task was given to: none is said as none, not as a lost connection; a Task's event reads both again", async t => {
  const from = await service(t), app = client(t, tempDir(t)), pulls: PullRequestsView = { projectId, items: [], note: "没有写明 PR 号" };
  let given: unknown = null;
  from.routes = (_, path) => path === `/tasks/${taskId}/assignment` ? { status: 200, body: given } : path === `/tasks/${taskId}/pull-requests` ? { status: 200, body: pulls } : null;
  const spaceId = await signedIn(app, from), assignment = see<ResourceTypes["taskAssignment"]>(app, spaceId, { name: "taskAssignment", id: taskId }), prs = see<PullRequestsView>(app, spaceId, { name: "taskPullRequests", id: taskId });
  assert.deepEqual((await assignment.until(item => item.data !== null)).data, { assignment: null });
  assert.equal(assignment.last!.error, null);
  await prs.until(item => item.data !== null);
  given = { taskId, state: "assigned" };
  const before = from.requests.filter(path => path.endsWith("/pull-requests")).length;
  from.emit({ kind: "object.changed", objectType: "task", objectId: taskId, revision: null, sessionId: null, seatId: null });
  await assignment.until(item => item.data?.assignment?.state === "assigned");
  await prs.until(() => from.requests.filter(path => path.endsWith("/pull-requests")).length > before);
});

test("accepting, sending back and real use go out as commands; the service's schema is asked first", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), handle = requestHandler(app, async () => undefined);
  await seeLink(app, spaceId).until(view => view.state === "online");
  const run = async (command: object) => { const reply = await handle("command.run", { spaceId, command }); return reply.ok ? (reply.value as { status: string }).status : reply.error.code; };
  const { taskRevisionId: _, ...at } = delivery;
  assert.equal(await run({ type: "observation.record", ...at, observer: "项目所有者", observerKind: "human", result: "failed", evidence: "第 2 处不对", reason: "按钮点了没反应" }), "applied");
  assert.equal(await run({ type: "task.liveUse.record", ...at, usedAt: "2026-12-23T06:00:00.000Z", where: "客户端", seen: "能用", result: "good" }), "applied");
  assert.deepEqual(from.written.map(item => (item.body as { type: string; projectId: string }).type), ["observation.record", "task.liveUse.record"]);
  assert.notEqual(await run({ type: "observation.record", ...at, result: "failed" }), "applied");
  assert.equal(await run({ type: "task.close", taskId, expectedVersion: 1, reason: "不归页面" }), "INVALID_REQUEST");
  await new Promise(done => setTimeout(done, 50));
  assert.equal(from.written.length, 2);
});

test("marks are kept by Delivery and revision, and what cannot be read is no mark", () => {
  let text = withMark("", delivery, "1", { seen: true });
  text = withMark(text, delivery, "2", { seen: false, words: "按钮点了没反应" });
  assert.deepEqual(marksIn(text, delivery), { 1: { seen: true }, 2: { seen: false, words: "按钮点了没反应" } });
  assert.deepEqual(marksIn(text, next), {});
  assert.deepEqual(marksIn(text, { ...delivery, taskRevisionId: uuid(904) }), {});
  text = withMark(text, next, "1", { seen: false, words: "" });
  assert.deepEqual(marksIn(withMark(text, delivery, "1", null), delivery), { 2: { seen: false, words: "按钮点了没反应" } });
  assert.deepEqual([marksIn(withoutMarks(text, delivery), delivery), marksIn(withoutMarks(text, delivery), next)], [{}, { 1: { seen: false, words: "" } }]);
  assert.equal(withoutMarks(withoutMarks(text, delivery), next), "", "nothing left is no draft");
  // What was marked elsewhere and never went out is known of, and can be let go without touching this one.
  assert.deepEqual([marksElsewhere(text, delivery), marksElsewhere(onlyOf(text, delivery), delivery), marksIn(onlyOf(text, delivery), delivery)], [true, false, marksIn(text, delivery)]);
  assert.equal(marksElsewhere(withMark(withoutMarks(text, next), next, sentPlace, { seen: false, words: "[]" }), delivery), false, "what went out is not called void");
  for (const strange of ["", "不是 JSON", "[1]", "null", JSON.stringify({ [`${delivery.deliveryId}:${delivery.taskRevisionId}`]: { 1: { seen: "yes" }, 2: 3 } })]) assert.deepEqual(marksIn(strange, delivery), {});
});

test("no room for all: the marks of an older Delivery go, those being made stay", () => {
  const long = "字".repeat(35_000), text = withMark(withMark("", delivery, "1", { seen: false, words: long }), next, "1", { seen: false, words: long });
  assert.deepEqual([marksIn(text, delivery), marksIn(text, next)], [{}, { 1: { seen: false, words: long } }]);
  assert.ok(text.length < 64_000);
});

test("nothing can be marked before what was kept is read: it would be lost", async () => {
  const kept = withMark("", delivery, "1", { seen: true }), answers: Array<() => void> = [];
  (globalThis as unknown as { window: unknown }).window = { evoloop: { request: (name: string) => new Promise(done => answers.push(() => done({ ok: true, value: name === "draft.read" ? { text: kept } : null }))) } };
  const box = new DraftBox("space", taskCheckKey(taskId)); let drawn = 0; box.subscribe(() => { drawn += 1; });
  assert.equal(box.kept(), undefined);
  for (const give of answers.splice(0)) give(); await new Promise(done => setImmediate(done));
  assert.equal(box.kept(), kept); assert.equal(drawn, 1);
});

test("marks are there after the client was closed, and gone with the identity", async t => {
  const from = await service(t), dir = tempDir(t), first = client(t, dir), spaceId = await signedIn(first, from), text = withMark("", delivery, "2", { seen: false, words: "不对" });
  const ask = (app: ReturnType<typeof client>, name: string, input: object) => requestHandler(app, async () => undefined)(name, input);
  assert.ok((await ask(first, "draft.write", { spaceId, key: taskCheckKey(taskId), text })).ok);
  await first.stop();
  const second = client(t, dir); await second.start();
  const reply = await ask(second, "draft.read", { spaceId, key: taskCheckKey(taskId) });
  assert.deepEqual(reply, { ok: true, value: { text } });
  const out = await ask(second, "account.logout", { spaceId, discardUnsent: false });
  assert.deepEqual(out.ok && { ...(out.value as object), others: [] }, { signedOut: false, unsent: 1, unreadable: false, others: [] });
});

test("a verdict that went out for an earlier delivery is not dropped with the marks that never did", () => {
  const of = (deliveryId: string) => ({ taskId: "t1", deliveryId, taskRevisionId: "R1" });
  let text = withMark("", of("D1"), sentPlace, { seen: false, words: "记下的" });
  text = withMark(text, of("D2"), "1", { seen: true });
  const now = of("D3");
  assert.equal(marksElsewhere(text, now), true);
  text = onlyOf(text, now);
  assert.deepEqual([partsSent(text), marksElsewhere(text, now)], [[{ part: "d1:r1", words: "记下的" }], false]);
  assert.equal(withoutPart(text, "d1:r1"), "");
});
