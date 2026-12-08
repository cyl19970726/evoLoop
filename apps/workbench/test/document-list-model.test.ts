import assert from "node:assert/strict";
import { test } from "node:test";
import type { Document } from "@evoloop/contracts";
import type { LeaderWorkDocument } from "@evoloop/contracts/work-index";
import { readDocumentGroups } from "../src/features/documents/documentGroupModel.ts";
import { documentLifecycleMatches, validDocumentPage } from "../src/features/documents/documentListModel.ts";
import { pagedItems } from "../src/shared/projectList.ts";

const document: Document = { projectId: "project-a", id: "document-a", title: "原件", version: 2,
  currentRevisionId: "revision-2", adoptedRevisionId: "revision-1", kind: "report", status: "published" };
const lifecycle: LeaderWorkDocument = { kind: "document", documentId: document.id, version: 2, title: document.title,
  documentKind: "report", status: "published", currentRevisionId: "revision-2", adoptedRevisionId: "revision-1",
  nextAction: "核对使用", dates: { createdAt: "2026-10-01", currentRevisionAt: "2026-10-02", adoptedAt: "2026-10-01",
    changedAt: "2026-10-02", observedAt: "2026-10-02" }, references: [], actionKey: "review" };

test("Document paging rejects cross-project and repeating-cursor responses", () => {
  assert.throws(() => validDocumentPage({ items: [{ ...document, projectId: "project-b" }], nextCursor: null }, "project-a"), /当前项目/);
  assert.throws(() => validDocumentPage({ items: [document], nextCursor: "same" }, "project-a", "same"), /游标重复/);
  assert.doesNotThrow(() => validDocumentPage({ items: [document], nextCursor: "next" }, "project-a", "current"));
});

test("Document pagination lists each ID once, in the order first seen", () => {
  const items = pagedItems([{ items: [document] }, { items: [{ ...document, title: "重复" }, { ...document, id: "document-b" }] }],
    (item: Document) => item.id);
  assert.deepEqual(items.map(item => item.id), ["document-a", "document-b"]);
  assert.equal(items[0]?.title, "重复", "a later page's copy of the same document is the newer one");
});

test("lifecycle text is shown only for the exact Document version and publication state", () => {
  assert.equal(documentLifecycleMatches(document, lifecycle), true);
  assert.equal(documentLifecycleMatches(document, { ...lifecycle, version: 3 }), false);
  assert.equal(documentLifecycleMatches(document, { ...lifecycle, adoptedRevisionId: "revision-2" }), false);
  assert.equal(documentLifecycleMatches(document, { ...lifecycle, documentId: "document-b" }), false);
});

test("directory waits for all pages, selects the current daily result, and lists open tasks first within their milestone", async () => {
  const stage = { id: "release", title: "试用" };
  const ref = { taskId: "closed", title: "A", state: "done", stage, relations: ["content"] } as const;
  const issue: LeaderWorkDocument = { ...lifecycle, documentId: "task-body", title: "Leader 每日排程对账", documentKind: "task",
    references: [{ ...ref, relations: ["content"] }] };
  const daily = { ...lifecycle, documentId: "result", title: "Leader 编制评估（接入后）" };
  const older = { ...daily, documentId: "prior", dates: { ...daily.dates, currentRevisionAt: "2026-09-01" } };
  const evidence: LeaderWorkDocument = { ...lifecycle, references: [{ ...ref, relations: ["basis"] },
    { taskId: "open", title: "B", state: "in_progress", stage, relations: ["observation"] }] };
  const page = { items: [issue, older], nextCursor: "next", total: 4, counts: {}, changeSequence: 2, observedAt: "2026-10-02", partial: false };
  const groups = await readDocumentGroups(async cursor => cursor ? { ...page, items: [daily, evidence], nextCursor: null } : page);
  assert.equal(groups.daily[1]?.doc?.documentId, "result");
  assert.deepEqual(groups.stages[0]?.tasks.map(group => [group.task.taskId, group.entries.length]), [["open", 1], ["closed", 2]]);
  assert.deepEqual(groups.unassigned.map(doc => doc.documentId), ["prior"]);
  await assert.rejects(readDocumentGroups(async cursor => cursor ? { ...page, changeSequence: 3 } : page), /目录已变化/);
});
