// Publishing a document stops every task in progress that holds it as a basis until someone reviews the change (core document.publish). The
// form says so before, naming them, and the page still names them after; a list that was not read whole is never taken for an empty one.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DocumentDetail, DocumentTaskReference } from "@evoloop/contracts";
import { DocumentRevise } from "../src/features/documents/DocumentRevise.tsx";
import { PublishStops, stoppedByPublishing } from "../src/features/documents/PublishStops.tsx";
import type { MutationContext } from "../src/shared/command/index.ts";
import { projectQueryOptions } from "../src/shared/query.ts";

// The suite runs from the repository root, where JSX compiles to React.createElement; some of the pages drawn here do not import React.
(globalThis as { React?: unknown }).React = React;

const projectId = "10000001-0000-4000-8000-000000000001";
const documentId = "10000009-0000-4000-8000-000000000009";
const reference = (id: string, title: string, state: string, relation: string) => ({ projectId, id, title, state, relations: [relation], owner: null }) as unknown as DocumentTaskReference;
const tasks = [reference("t1", "照旧版做的任务", "in_progress", "basis"), reference("t2", "做完了的任务", "done", "basis"),
  reference("t3", "只是链到它的任务", "in_progress", "link")];
const revision = (id: string) => ({ id, documentId, format: "markdown", body: "正文", revisionNumber: 2, reason: "改了" });
const detail = { document: { projectId, id: documentId, title: "规格", kind: "spec", status: "published", version: 3, adoptedRevisionId: "r1" },
  current: revision("r2"), adopted: revision("r1") } as unknown as DocumentDetail;
const context: MutationContext = { token: "", projectId, principal: { actorId: "reader", projectIds: [projectId], permissions: ["document"], decisions: true },
  blocked: false, onAttempt: () => true, onKnown: () => {}, onChanged: () => {} };

function form(read?: { tasks: DocumentTaskReference[]; partial: boolean }): string {
  const client = new QueryClient();
  if (read) client.setQueryData(projectQueryOptions(projectId, ["document", documentId, "tasks"], async () => read).queryKey, read);
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
    React.createElement(DocumentRevise, { context, detail, checking: false, failed: false })));
}

test("only the tasks in progress that hold this document as a basis are stopped", () => {
  assert.deepEqual(stoppedByPublishing(tasks).map(task => task.id), ["t1"]);
});

test("the publish form names the tasks it will stop", () => {
  const html = form({ tasks, partial: false });
  assert.match(html, /发布以后，这 1 件进行中的任务会停下等复核/u);
  assert.match(html, /照旧版做的任务/u);
  assert.doesNotMatch(html, /做完了的任务|只是链到它的任务/u);
  assert.doesNotMatch(form({ tasks: tasks.slice(1), partial: false }), /复核/u, "nothing to warn about, nothing said");
});

test("a list that was not read, or not whole, is not an empty one", () => {
  assert.match(form(), /还在读引用它的任务/u);
  assert.match(form({ tasks: [], partial: true }), /引用它的任务没读全：发布可能让进行中的任务停下等复核/u);
});

test("after publishing, the stopped tasks are named with a way to them", () => {
  const after = (published: number, read = tasks) => renderToStaticMarkup(React.createElement(PublishStops,
    { projectId, from: null as never, read: { tasks: read, partial: false }, failed: false, published }));
  assert.match(after(1), /这次发布让 1 件进行中的任务停下等复核/u);
  assert.match(after(1), /href="[^"]*t1[^"]*"/u);
  assert.equal(after(0), "");
  assert.match(after(2, []), /这次发布让 2 件进行中的任务停下等复核/u, "the service's count stands when the list does not name them");
  assert.doesNotMatch(after(2), /<a /u, "a list that does not add up to the count is not offered as those tasks");
});
