import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import { TaskFollowUpSummary } from "../src/features/workflow/TaskFollowUpSummary.tsx";
import { QueryObserver } from "@tanstack/react-query";
import { ApiError } from "../src/shared/api.ts";
import { createQueryClient, projectQueryOptions } from "../src/shared/query.ts";
import { attentionAccess, followUpHeadMatches, taskAttentionKey } from "../src/features/workflow/taskAttentionRead.ts";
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
  // The reader's name for the duty (shared/readerNames.ts, DEC-068), not the stored session name.
  assert.match(html, /功能开发 · 验收/);
  assert.match(html, /<time [^>]*datetime="2026-11-10T05:45:00.000Z"/i);
  assert.match(html, /已核对 &lt;b&gt;版本&lt;\/b&gt; 与说明/);
  assert.match(html, /查看跟进安排/);
  assert.doesNotMatch(html, /dev-check|artifact:full-reference|仅在跟进历史中显示|<form|<button|<input/);
});

test("a checked action with no wait or appointment does not derive either from its author or update time", () => {
  const html = render({ decision: "checked", waitingOn: null, nextCheckAt: null });
  assert.match(html, /未指定/);
  assert.match(html, /未定/);
  assert.match(html, /最新跟进/);
  assert.match(html, /<time [^>]*datetime="2026-11-10T03:00:00.000Z"/i);
  assert.equal(html.match(/<time /g)?.length, 1);
  assert.doesNotMatch(html, /author|2026-11-10T05:45/);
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
  // The stored name 项目负责人 reads 统筹 (DEC-068), the label itself, so it is said once.
  assert.match(known, /等待方<\/span> 统筹</);
  assert.doesNotMatch(known, /统筹 · 统筹|项目负责人/);
  assert.doesNotMatch(known, /\bleader\b/);
  const unknown = render({ waitingOn: { kind: "leader", id: "absent-leader-id" } });
  assert.match(unknown, /统筹/);
  assert.doesNotMatch(unknown, /absent-leader-id|项目负责人/);
});

test("a dated follow-up shows progress after the opening line, using the reader's text rules throughout", t => {
  installNameFixture(t);
  const html = render({ actionTaken: "已做例行检查。\n**第二轮**仍有两处排版待改。由 dev-check 核对。" +
    " [报告](https://example.test/record) task:" + followUp.taskId + " 9b832abd" });
  assert.match(html, /已做例行检查。 第二轮仍有两处排版待改。由功能开发 · 验收核对。 报告/);
  assert.doesNotMatch(html, /example.test|dev-check|71000001|9b832abd|\*\*/);
  assert.equal(html.match(/<time /g)?.length, 2);
});

test("a bounded action stops between graphemes and marks only a clipped preview", () => {
  const exact = "甲".repeat(119) + "👩🏽‍💻";
  assert.ok(render({ actionTaken: exact }).includes(exact));
  assert.doesNotMatch(render({ actionTaken: exact }), /…/);
  const long = render({ actionTaken: exact + "余下说明" });
  assert.match(long, /👩🏽‍💻…/);
  assert.doesNotMatch(long, /余下说明|�/);
  const redacted = render({ actionTaken: "https://example.test/record" });
  assert.match(redacted, /详见跟进安排/);
  assert.doesNotMatch(redacted, /example.test/);
});

test("a partial history can confirm the current record but cannot substitute a different head", () => {
  const current = { ...followUp, version: 137 };
  const history = Array.from({ length: 100 }, (_, i) => ({ ...current, version: current.version - i }));
  assert.ok(followUpHeadMatches(current, history));
  assert.ok(followUpHeadMatches(current, [current, { ...followUp, taskRevisionId: "earlier-revision" }]));
  assert.equal(followUpHeadMatches(current, [current, { ...followUp, taskId: "another-task" }]), false);
  assert.ok(followUpHeadMatches(current, []));
  assert.ok(followUpHeadMatches(null, []));
  assert.equal(followUpHeadMatches(null, history), false);
  for (const patch of [
    { taskId: "another-task" }, { taskRevisionId: "another-revision" }, { version: 138 }, { version: 136 },
    { updatedAt: "2026-11-10T03:03:00.000Z" },
  ]) {
    assert.equal(followUpHeadMatches(current, [{ ...current, ...patch }, current]), false);
  }
});

test("a denied attention key forgets its old answer across subsequent failures until an authorized reread", async () => {
  for (const denial of [401, 403]) {
    const client = createQueryClient();
    const key = taskAttentionKey(followUp.taskId, followUp.taskRevisionId);
    let status = 200, version = 1;
    const read = async () => {
      if (status !== 200) throw new ApiError(status, "fixture");
      return { ...followUp, version };
    };
    const options = projectQueryOptions("project", key, () => attentionAccess(read()), { retry: false });
    const first = new QueryObserver(client, options);
    assert.equal((await first.refetch()).data?.version, 1);
    status = denial;
    assert.equal((await first.refetch()).data, null);
    first.destroy();
    const next = new QueryObserver(client, options);
    for (status of [500, 404]) {
      const failed = await next.refetch();
      assert.ok(failed.isError);
      assert.equal(failed.data, null);
      assert.equal(client.getQueryData(options.queryKey), null);
    }
    status = 200;
    version = 2;
    assert.equal((await next.refetch()).data?.version, 2);
    status = 500;
    const failed = await next.refetch();
    assert.ok(failed.isError);
    assert.equal(failed.data?.version, 2, "only the newly authorized answer may be shown as stale");
    next.destroy();
    client.clear();
  }
});
