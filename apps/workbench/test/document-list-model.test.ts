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

test("文档页 counts add up, a Task's reports are numbered with their results' records, and Tasks sit under their milestones", async () => {
  const { citedDocuments, countLine, documentCounts, milestoneSections, taskDocuments, taskDocumentSummary, withCitedReports } = await import("../src/features/documents/documentGroupModel.ts");
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const doc = (n: number, title: string, at: string, kind: LeaderWorkDocument["documentKind"] = "report"): LeaderWorkDocument => ({ ...lifecycle, documentId: uuid(n), title, documentKind: kind,
    dates: { ...lifecycle.dates, currentRevisionAt: at } });
  const ref = { taskId: "t1", title: "今天页", state: "in_progress" as const };
  const entries = [{ doc: doc(1, "今天页", "2026-12-07T01:00:00Z", "task"), ref: { ...ref, relations: ["content" as const] } },
    { doc: doc(2, "当前图和目标图", "2026-12-07T01:10:00Z", "spec"), ref: { ...ref, relations: ["link" as const] } }];
  const all = new Map([doc(3, "第一次验收", "2026-12-07T02:00:00Z"), doc(4, "第二次验收", "2026-12-07T03:00:00Z"), doc(5, "交付说明", "2026-12-07T01:50:00Z")].map(item => [item.documentId, item]));
  assert.deepEqual(citedDocuments(`报告文档 ${uuid(3)}@${uuid(9)} 又见 /p/x/documents/${uuid(4)}?revision=${uuid(8)}`), [
    { documentId: uuid(3), revisionId: uuid(9) }, { documentId: uuid(4), revisionId: uuid(8) }]);
  const merged = withCitedReports(entries, ref, {
    observations: [{ evidence: `报告文档 ${uuid(3)}@${uuid(9)}`, reason: "", createdAt: "2026-12-07T02:00:00Z" }, { evidence: `${uuid(4)}@${uuid(8)}`, reason: "", createdAt: "2026-12-07T03:00:00Z" }],
    deliveries: [{ technicalEvidence: `固定报告 /p/x/documents/${uuid(5)}?revision=${uuid(7)}`, reason: "", createdAt: "2026-12-07T01:50:00Z" }],
  }, all);
  assert.equal(entries.length, 2, "the read entries are not changed");
  assert.deepEqual(taskDocuments(merged).map(row => row.label), ["任务正文", "图", "第 2 次验收报告", "第 1 次验收报告", "第 1 次交付说明"]);
  assert.equal(taskDocumentSummary(merged), "5 份：正文、图、2 份验收报告、1 份交付说明");
  assert.equal(merged.find(entry => entry.doc.documentId === uuid(3))?.ref.reportRevisionId, uuid(9));

  const counts = documentCounts({ daily: [{ label: "每日复盘", doc: doc(6, "每日复盘", "2026-12-07T01:00:00Z") }, { label: "对账", doc: undefined }], attached: 5, unassigned: [doc(7, "散件", "2026-12-07T01:00:00Z")] });
  assert.equal(countLine(counts), "7 份：1 份每天读 · 5 份挂在任务下 · 1 份不属于任何任务");

  const task = (taskId: string, stageId: string | null, phase: string, taskState: string) => ({ taskId, title: taskId, phase, taskState, sessionLine: null,
    stage: stageId ? { stageId, shortName: stageId, deliverable: "", dueOn: "2026-12-10" } : null, dates: { businessChangedAt: "2026-12-07T00:00:00Z" } }) as never;
  const group = (taskId: string) => ({ task: { ...ref, taskId, relations: [] }, entries: [] });
  const milestone = (id: string, group: "working" | "achieved") => ({ stage: { id, dueOn: "2026-12-10" }, name: `里程碑${id}`, group, shortStatus: group === "working" ? "在做" : "已达成" }) as never;
  const work = new Map([task("a", "s2", "rework", "in_progress"), task("b", "s1", "running", "in_progress"), task("c", "s1", "closed", "done"), task("d", null, "unassigned", "todo")]
    .map(item => [(item as { taskId: string }).taskId, item]));
  const sections = milestoneSections([group("a"), group("b"), group("c"), group("d")], work, [milestone("s1", "working"), milestone("s2", "achieved")]);
  assert.deepEqual(sections.map(section => [section.name, section.open.map(row => `${row.tag.label}:${row.taskId}`), section.closed.map(row => row.taskId)]), [
    ["里程碑s1", ["在做:b"], ["c"]], ["里程碑s2", ["被打回:a"], []], ["不属于里程碑的任务", ["没人接:d"], []]]);
});
