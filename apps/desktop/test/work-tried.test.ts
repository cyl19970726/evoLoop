import assert from "node:assert/strict";
import test from "node:test";
import type { Facts } from "../src/renderer/pages/task/model";
import { triedOf } from "../src/renderer/pages/scene/tried";

const at = (minute: number) => `2026-01-01T08:${String(minute).padStart(2, "0")}:00.000Z`;

test("items written and no numbered line in what counts as done: each is not tried yet, and nothing breaks", () => {
  const detail = { task: { id: "t", state: "in_progress", currentRevisionId: "rev" }, revision: { id: "rev", acceptance: "" },
    proposal: { acceptanceItems: [{ how: "打开", expect: "打得开" }, { how: "关掉", expect: "关得上" }] },
    deliveries: [{ id: "d", taskRevisionId: "rev", technicalResult: "passed", createdAt: at(1) }],
    observations: [{ id: "o", deliveryId: "d", observer: "tester", createdAt: at(2), conditionReview: { results: [{ number: 1, condition: "打开", result: "failed", reason: "打不开" }] } }],
    closures: [] } as unknown as Facts;
  assert.deepEqual(triedOf(detail, null).rows.map(row => [row.how, row.marks, row.words]), [["打开", ["untried"], "应该看到：打得开"], ["关掉", ["untried"], "应该看到：关得上"]]);
});
