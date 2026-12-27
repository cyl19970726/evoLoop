import assert from "node:assert/strict";
import test from "node:test";
import type { Snapshot } from "../src/shared/bridge";
import { goalTitle, openCount, placesInOrder, type GoalMap } from "../src/shared/goal-map";
import { requestHandler } from "../src/main/requests";
import { whyNothing } from "../src/renderer/pages/ReadState";
import { cameFrom, samePlace, type Place } from "../src/renderer/shell/places";
import { goalMap } from "./fixture/goal-map";
import { projectId, uuid } from "./fixture/service";
import { client, see, service, signedIn, tempDir } from "./fixture/setup";

const ref = { name: "goalMap" } as const;

test("the map of goals is read, and read again when a Task, a stage, a goal or a decision changed", async t => {
  const from = await service(t), app = client(t, tempDir(t)); from.goalMap = goalMap();
  const map = see<GoalMap>(app, await signedIn(app, from), ref);
  await map.until(item => item.freshness === "current");
  assert.equal(map.last!.data!.tasks.length, 300);
  for (const event of [{ kind: "object.changed", objectType: "task" }, { kind: "object.changed", objectType: "stage" }, { kind: "object.changed", objectType: "goal" }, { kind: "decision.changed" }] as const) {
    const title = `改过：${JSON.stringify(event)}`;
    from.goalMap = { ...from.goalMap!, tasks: [{ ...from.goalMap!.tasks[0]!, title }, ...from.goalMap!.tasks.slice(1)] };
    from.emit({ ...event, objectId: uuid(1), revision: null, sessionId: null, seatId: null, taskId: null } as never);
    await map.until(item => item.data?.tasks[0]!.title === title, title);
  }
});

test("a service from before it: said as that, not as an error; once the service has it, it is there by itself", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), map = see<GoalMap>(app, spaceId, ref);
  const old = await map.until(item => item.error !== null);
  assert.equal(whyNothing(old, "任务")?.title, "服务版本旧");
  from.goalMap = goalMap(3); from.drop();
  await map.until(item => item.data?.tasks.length === 3, "the map after the service came back newer");
});

test("without permission nothing read before stays, and the page says why", async t => {
  const from = await service(t), app = client(t, tempDir(t)); from.goalMap = goalMap(3);
  const map = see<GoalMap>(app, await signedIn(app, from), ref);
  await map.until(item => item.data !== null);
  from.broken.set("/goal-map", { status: 403, code: "FORBIDDEN" });
  from.emit({ kind: "object.changed", objectType: "goal", objectId: uuid(1), revision: 1, sessionId: null, seatId: null } as never, projectId);
  const refused = await map.until(item => item.error !== null);
  assert.equal(refused.data, null);
  assert.equal(whyNothing(refused, "任务")?.title, "没有权限看任务");
});

test("why there is nothing: still being read is no reason", () => {
  const read = (more: Partial<Snapshot<unknown>>) => whyNothing({ data: null, readAt: null, freshness: "checking", error: null, ...more }, "任务")?.title;
  assert.equal(read({}), undefined);
  // That there is no connection is said at the foot of the window.
  assert.equal(read({ freshness: "saved" }), "还没读过");
  assert.equal(read({ freshness: "failed", error: { code: "UNREACHABLE", message: "" } }), "没读到");
  assert.equal(read({ freshness: "failed", error: { code: "TASK_NOT_FOUND", message: "" } }), "找不到这个任务");
});

test("the number in the sidebar: what is not finished; none when not all of it was read", () => {
  const map = goalMap(), count = (...at: string[]) => map.tasks.filter(task => at.includes(task.place)).length;
  assert.equal(openCount(map), count("waiting_you", "waiting_other", "rework", "doing", "not_started"));
  assert.equal(openCount(map), 300 - count("handed_over", "used", "cancelled"));
  assert.equal(openCount({ ...map, truncated: true }), null);
  assert.equal(count(...placesInOrder), 300, "every place is listed");
});

test("a Task opened from a Task goes back one at a time, and the sidebar marks where it all began", () => {
  const agent: Place = { kind: "agent", id: "a" }, first: Place = { kind: "task", id: "1", from: agent }, second: Place = { kind: "task", id: "2", from: first };
  assert.equal(second.from, first);
  assert.ok(samePlace(cameFrom(second), agent));
  assert.ok(!samePlace(agent, { kind: "agent", id: "b" }));
  assert.ok(samePlace({ kind: "goals" }, { kind: "goals" }));
});

test("a goal is called by its first line, without the marks of a heading", () => {
  assert.equal(goalTitle({ outcome: "\n## 半小时办完第一件事\n\n怎样算达成" }), "半小时办完第一件事");
  assert.equal(goalTitle({ outcome: "一行" }), "一行");
  assert.equal(goalTitle({ outcome: " \n" }), "");
});

test("where the person was on the canvas is there after a restart, and nobody is asked about it when signing out", async t => {
  const from = await service(t), dir = tempDir(t), first = client(t, dir), spaceId = await signedIn(first, from), text = JSON.stringify({ goal: uuid(6000), listTop: 40 });
  const ask = (app: typeof first, name: string, input: object) => requestHandler(app, async () => undefined)(name, { spaceId, ...input });
  assert.deepEqual(await ask(first, "place.read", { page: "goals" }), { ok: true, value: { text: null } });
  assert.ok((await ask(first, "place.write", { page: "goals", text })).ok);
  assert.equal((await ask(first, "place.write", { page: "somewhere", text })).ok, false);
  await first.stop();
  const again = client(t, dir); await again.start();
  assert.deepEqual(await ask(again, "place.read", { page: "goals" }), { ok: true, value: { text } });
  const out = await ask(again, "account.logout", { discardUnsent: false });
  assert.equal(out.ok && (out.value as { signedOut: boolean }).signedOut, true);
  assert.equal((await signedIn(again, from)), spaceId);
  assert.deepEqual(await ask(again, "place.read", { page: "goals" }), { ok: true, value: { text: null } });
});
