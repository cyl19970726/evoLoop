import assert from "node:assert/strict";
import { test } from "node:test";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { groupList, laterWait } from "../src/shared/taskGroups.ts";

const now = Date.parse("2026-12-08T12:00:00+08:00");
const item = (taskId: string, phase: string, more: object = {}) => ({ taskId, phase, taskState: "in_progress", ...more }) as unknown as LeaderWorkTask;

test("the task list adds 约好以后再看 for a follow-up Task, a next check ahead or a start time ahead; a return is never later", () => {
  const followed = item("f", "awaiting_acceptance", { reader: { kind: "followed", nextTask: { state: "done" }, nextCheckAt: null } });
  assert.deepEqual(laterWait(followed, {}, now), { at: null, reason: "follow-up" });
  assert.deepEqual(laterWait(item("c", "unassigned"), { nextCheckAt: "2026-12-10T20:00:00+08:00" }, now), { at: "2026-12-10T20:00:00+08:00", reason: "check" });
  assert.equal(laterWait(item("p", "unassigned"), { nextCheckAt: "2026-12-08T11:00:00+08:00" }, now), null, "a check already past is not later");
  assert.equal(laterWait(item("s", "ready"), { executeAt: "2026-12-09T08:00:00+08:00" }, now), null, "only a Task nobody has begun waits for its start");
  assert.deepEqual(laterWait(item("s", "ready", { taskState: "todo" }), { executeAt: "2026-12-09T08:00:00+08:00" }, now)?.reason, "start");
  assert.equal(laterWait(item("r", "rework", { reader: { kind: "followed", nextTask: { state: "open" } } }), { nextCheckAt: "2026-12-10T00:00:00Z" }, now), null);
});

test("the list's groups keep 今天's order and put later work last", () => {
  const rows = [
    { item: item("a", "unassigned"), later: null }, { item: item("b", "awaiting_acceptance"), later: { at: null } },
    { item: item("c", "rework"), later: null }, { item: item("d", "awaiting_acceptance"), later: null }, { item: item("e", "ready"), later: null },
  ];
  assert.deepEqual(groupList(rows).map(({ group, rows: members }) => [group, members.map(row => row.item.taskId)]),
    [["rework", ["c"]], ["acceptance", ["d"]], ["unassigned", ["a"]], ["other", ["e"]], ["later", ["b"]]]);
});
