import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import { TaskFollowUpSummary } from "../src/features/workflow/TaskFollowUpSummary.tsx";
import { installNameFixture } from "./helpers/member-names.ts";

Object.assign(globalThis, { React });
const followUp: TaskAttentionFollowUp = {
  taskId: "71000001-0000-4000-8000-000000000001", taskRevisionId: "71000002-0000-4000-8000-000000000002",
  version: 1, decision: "waiting", waitingOn: { kind: "consumer", id: "dev-check" },
  actionTaken: "已核对 <b>版本</b> 与说明", evidenceRef: "artifact:full-reference",
  nextCheckAt: "2026-11-10T05:45:00.000Z", updatedAt: "2026-11-10T03:00:00.000Z",
  releaseHandoff: null, publication: null, actorId: "author", reason: "仅在跟进历史中显示",
};
const render = (patch: Partial<TaskAttentionFollowUp> = {}) => renderToStaticMarkup(React.createElement(TaskFollowUpSummary, {
  followUp: { ...followUp, ...patch }, href: "/tasks/detail?section=attention", onOpen() {},
}));

test("the follow-up summary uses the membership label and the check time, with no form or raw evidence", t => {
  installNameFixture(t);
  const html = render();
  assert.match(html, /独立验收会话/);
  assert.match(html, /<time [^>]*datetime="2026-11-10T05:45:00.000Z"/i);
  assert.match(html, /已核对 &lt;b&gt;版本&lt;\/b&gt; 与说明/);
  assert.match(html, /查看跟进安排/);
  assert.doesNotMatch(html, /dev-check|artifact:full-reference|仅在跟进历史中显示|<form|<button|<input/);
});

test("a checked action with no wait or appointment does not derive either from its author or update time", () => {
  const html = render({ decision: "checked", waitingOn: null, nextCheckAt: null });
  assert.match(html, /未指定/);
  assert.match(html, /未定/);
  assert.doesNotMatch(html, /<time|author|2026-11-10/);
});

test("a predecessor is a task, not a member, and an unknown session never exposes its identifier", () => {
  for (const [kind, label] of [["task", "前置任务"], ["session", "智能体"]] as const) {
    const html = render({ waitingOn: { kind, id: followUp.taskId } });
    assert.ok(html.includes(label));
    assert.ok(!html.includes(followUp.taskId));
  }
});

test("the recorded leader is named only when this project's directory resolves the identity", t => {
  installNameFixture(t);
  const known = render({ waitingOn: { kind: "leader", id: "leader" } });
  assert.match(known, /统筹 · 项目负责人/);
  assert.doesNotMatch(known, /\bleader\b/);
  const unknown = render({ waitingOn: { kind: "leader", id: "absent-leader-id" } });
  assert.match(unknown, /统筹/);
  assert.doesNotMatch(unknown, /absent-leader-id|项目负责人/);
});

test("the short action keeps only the first sentence, without splitting an astral code point at the limit", () => {
  const sentence = render({ actionTaken: "已核对第一版。后续记录只留在原文。\n另一条说明。" });
  assert.match(sentence, /已核对第一版/);
  assert.doesNotMatch(sentence, /后续记录|另一条说明/);
  const long = render({ actionTaken: "甲".repeat(79) + "🟦乙" });
  assert.match(long, /🟦…/);
  assert.doesNotMatch(long, /乙|�/);
});
