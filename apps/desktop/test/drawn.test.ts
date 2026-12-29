import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceRecord, WorkspaceState } from "@evoloop/contracts/session-timeline";
import { drawn } from "../src/renderer/pages/agent/drawn";

const zone = "Asia/Shanghai", now = Date.parse("2026-01-02T04:00:00Z");
const words = (over: Partial<WorkspaceRecord>, turn: WorkspaceState | null = "completed", at: string | null = zone, offline = false) => drawn({ state: "completed", ...over }, turn, offline, at, now);
const unsure = { words: "画图：不知道画成没有", look: "plain" };
const media: WorkspaceRecord["media"] = [{ mediaId: "m", kind: "image", state: "stored", name: "a.png", width: 1, height: 1 }] as unknown as WorkspaceRecord["media"];

test("a picture that came off says so; one that did not never does, and says why", () => {
  assert.deepEqual(words({}), { words: "画了一张图", look: "plain" });
  const limit = (resetsAt: string | null) => ({ state: "failed" as const, drawFailure: { reason: "usage_limit" as const, resetsAt } });
  assert.deepEqual(words(limit("2026-01-02T07:30:00.000Z")), { words: "没画成：画图的额度用完了，15:30 恢复", look: "failed" });
  assert.equal(words(limit("2026-01-03T07:30:00.000Z")).words, "没画成：画图的额度用完了，1月3日 15:30 恢复");
  assert.equal(words(limit(null)).words, "没画成：画图的额度用完了");
  // The project's zone is not known yet: no time rather than a wrong one.
  assert.equal(words(limit("2026-01-02T07:30:00.000Z"), "completed", null).words, "没画成：画图的额度用完了");
  for (const over of [{ state: "failed" as const }, { state: "failed" as const, drawFailure: { reason: "unreported" as const, resetsAt: null } }])
    assert.deepEqual(words(over), { words: "没画成：画图的服务没说原因", look: "failed" });
});

test("one still being drawn says that only while its Turn is known to go on, and that it did not come off only once the Turn is known to have stopped", () => {
  assert.deepEqual(words({ state: "running" }, "running"), { words: "正在画图", look: "running" });
  for (const over of ["failed", "interrupted", "declined"] as const)
    assert.deepEqual(words({ state: "running" }, over), { words: "没画成：还没画完，这一轮就停了", look: "failed" }, over);
  // A Turn that got done waited for its picture: how that came out was missed.
  for (const unread of ["completed", "unknown", "pending", null] as const) assert.deepEqual(words({ state: "running" }, unread), unsure, String(unread));
  // No connection: nothing is said to be going on.
  assert.deepEqual(words({ state: "running" }, "running", zone, true), unsure);
});

test("where the record says nothing, a picture beside it says it; without one it is not claimed", () => {
  assert.equal(words({ state: "unknown", media }).words, "画了一张图");
  assert.deepEqual(words({ state: "unknown" }), unsure);
  assert.equal(words({ state: "running", media }, "interrupted").words, "画了一张图", "it is there, whatever the record says");
});
