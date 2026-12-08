import assert from "node:assert/strict";
import { test } from "node:test";
import type { Document, DocumentDetail, DocumentRevision } from "@evoloop/contracts";
import {
  coverageText, documentReturnPlace, emptyListText, kindFilters, kindText, listConditionsFrom, listQuery, markdownSource, originRunSummary, publicationText, readingStanding, referenceText,
} from "../src/features/documents/documentPresentation.ts";
import { returnText } from "../src/shared/returnLink.ts";
import type { Original } from "../src/shared/ui/OriginalDocumentReader.tsx";
import {
  initialListState, isFiltered, loadMoreTarget, nextListState, pageSize, pagesFor,
} from "../src/features/documents/documentListState.ts";

const projectId = "11111111-1111-4111-8111-111111111111";
const revision = (id: string): DocumentRevision => ({ projectId, documentId: "doc", id, body: "正文", format: "markdown",
  mediaType: "text/markdown", originalName: "a.md", payloadRef: null, entrypoint: null, assetsManifest: [], contentHash: "a".repeat(64),
  author: "writer", createdAt: "2026-11-01T00:00:00.000Z", previousRevisionId: null, reason: "修订" });
const detail = (current: string, adopted: string | null): Pick<DocumentDetail, "current" | "adopted"> =>
  ({ current: revision(current), adopted: adopted ? revision(adopted) : null });
const document = (patch: Partial<Document>): Document => ({ projectId, id: "doc-a", title: "方案", version: 1, currentRevisionId: "r2",
  adoptedRevisionId: "r2", kind: "spec", status: "published", ...patch });

test("the reader always knows which version is on screen and whether a newer one exists", () => {
  assert.deepEqual(readingStanding("r2", detail("r2", "r2")), { label: "当前版 · 已发布", historical: false, note: null });
  const unpublished = readingStanding("r2", detail("r2", "r1"));
  assert.equal(unpublished.label, "当前版 · 尚未发布");
  assert.equal(unpublished.historical, false);
  assert.match(unpublished.note ?? "", /已发布的是较早一版/);
  assert.equal(readingStanding("r2", detail("r2", null)).note, null, "a never published document has nothing older to warn about");
  const published = readingStanding("r1", detail("r2", "r1"));
  assert.equal(published.label, "已发布版 · 不是当前版");
  assert.equal(published.historical, true);
  const historical = readingStanding("r0", detail("r2", "r1"));
  assert.equal(historical.label, "固定历史版");
  assert.equal(historical.historical, true);
  assert.match(historical.note ?? "", /当前版已更新/);
  for (const standing of [unpublished, published, historical]) assert.doesNotMatch(`${standing.label}${standing.note}`, /r[0-9]/, "no raw revision IDs in reading text");
});

test("list words keep lifecycle, publication and references apart", () => {
  assert.equal(publicationText(document({ status: "draft" })), "尚未发布");
  assert.equal(publicationText(document({ adoptedRevisionId: null })), "尚未发布");
  assert.equal(publicationText(document({})), "当前与发布版一致");
  assert.equal(publicationText(document({ adoptedRevisionId: "r1" })), "有未发布的修订");
  assert.equal(referenceText(["link", "basis"]), "固定依据");
  assert.equal(referenceText(["content"]), "任务正文");
  assert.equal(referenceText(["delivery", "origin"]), "交付物", "the Task that delivered a report shows as its deliverer, not \"no Task references it\"");
  assert.equal(referenceText(["origin"]), "产出的文档");
  assert.equal(referenceText(["basis", "delivery"]), "交付物");
  assert.equal(referenceText(["link"]), "已关联");
  assert.equal(kindText(null), "未分类");
  assert.equal(kindText("report"), "报告");
});

test("the source run is said in words; its identifier is not in the text", () => {
  const time = (iso: string) => `「${iso.slice(0, 10)}」`;
  assert.equal(originRunSummary({ createdAt: "2026-10-25T00:00:00.000Z", state: "running" }, false, time), "由一次运行产生 · 开始于 「2026-10-25」 · 运行中");
  assert.equal(originRunSummary({ createdAt: "2026-10-25T00:00:00.000Z", state: "something_new" }, false, time), "由一次运行产生 · 开始于 「2026-10-25」 · 状态未识别");
  assert.equal(originRunSummary(null, true, time), "由一次登记的运行产生 · 正在核对");
  assert.equal(originRunSummary(undefined, false, time), "由一次登记的运行产生 · 未能核实");
});

test("the return link names where it goes back to", () => {
  const label = (path: string, name?: string) => returnText(documentReturnPlace(path, projectId).place, name);
  assert.equal(label(`/p/${projectId}/documents`), "返回文档列表");
  assert.equal(label(`/p/${projectId}/tasks/${projectId}?tab=runtime`, "任务甲"), "返回任务：任务甲", "the task's name, read by the link");
  assert.equal(label(`/p/${projectId}/tasks/${projectId}?tab=runtime`), "返回任务");
  assert.equal(label(`/p/${projectId}/sessions?session=owned:${projectId}&tab=results`), "返回智能体");
  assert.equal(label(`/p/${projectId}/runtime?session=owned:${projectId}`), "返回智能体", "an older agent link opens the conversation");
  assert.equal(label(`/p/${projectId}/runtime?session=${projectId}`), "返回运行与接入");
  assert.equal(label(`/p/${projectId}/runtime`), "返回运行与接入");
  assert.equal(label(`/p/${projectId}/work`), "返回任务列表");
  assert.equal(label(`/p/${projectId}/overview`), "返回今天");
  assert.equal(documentReturnPlace("/", projectId).href, `/p/${projectId}/documents`, "outside the project: back to the list");
});

test("the coverage line says what was read and the empty list says why it is empty", () => {
  assert.equal(coverageText({ loaded: 50, matched: 50, filtered: false, more: true }), "已载入 50 项 · 后续页面未读");
  assert.equal(coverageText({ loaded: 12, matched: 12, filtered: false, more: false }), "已载入 12 项 · 已读完");
  assert.match(emptyListText({ filtered: true }).reason, /全部文档/);
  assert.equal(emptyListText({ filtered: false }).title, "还没有过程文档");
});

test("another type, status or search starts from the first page again; loading more past a range is by hand", () => {
  assert.equal(isFiltered(initialListState), false);
  const searching = nextListState({ ...initialListState, target: 150 }, { query: "方案" });
  assert.equal(searching.target, pageSize, "a search is a new list");
  assert.equal(isFiltered(searching), true);
  assert.equal(nextListState({ ...searching, target: 150 }, { query: "方案 " }).target, 150, "trailing space is the same search");
  assert.equal(nextListState({ ...initialListState, target: 150 }, { kind: "brief" }).target, pageSize);
  assert.equal(nextListState({ ...initialListState, target: 150 }, { lastOpened: "a" }).target, 150);
  assert.equal(loadMoreTarget({ target: pageSize }, 50), 100);
  assert.equal(loadMoreTarget({ target: 500 }, 120), 550);
  assert.equal(pagesFor({ target: 1 }), 1);
});

test("the list conditions round-trip through the address: only non-defaults are written, unknown values fall back", () => {
  assert.equal(listQuery({ query: "", kind: "all", status: "active" }), "");
  assert.equal(listQuery({ query: " 每日 ", kind: "brief", status: "draft" }), "kind=brief&status=draft&q=%E6%AF%8F%E6%97%A5");
  assert.deepEqual(listConditionsFrom("kind=delivery_report&status=all&q=%E6%AF%8F%E6%97%A5"), { kind: "delivery_report", status: "all", query: "每日", byTime: false, named: true });
  assert.deepEqual(listConditionsFrom("kind=nope&status=nope"), { kind: "all", status: "active", query: "", byTime: false, named: true });
  assert.deepEqual(listConditionsFrom(""), { kind: "all", status: "active", query: "", byTime: false, named: false });
  // 按时间查看 is part of the address, so a refresh, back and a shared link keep the chosen view.
  assert.equal(listQuery({ query: "", kind: "all", status: "active", byTime: true }), "view=time");
  assert.deepEqual(listConditionsFrom("view=time"), { kind: "all", status: "active", query: "", byTime: true, named: true });
  assert.deepEqual(kindFilters.map(([, label]) => label), ["简报", "复盘", "交付报告", "任务正文", "规范", "讨论", "问题", "其他报告"]);
  assert.equal(kindText("brief"), "简报");
});

test("Markdown kept only as its original is read from the original, and each way that read can fail is kept apart", () => {
  const stored = { ...revision("r3"), body: null, payloadRef: "blob-r3" };
  const original = (patch: object) => ({ revision: stored, ...patch }) as Original;
  assert.deepEqual(markdownSource("内联正文", { error: null }), { state: "ready", text: "内联正文" }, "an inline body needs no original");
  assert.deepEqual(markdownSource(null, { data: undefined, error: null }), { state: "reading" });
  assert.deepEqual(markdownSource(null, { data: original({ status: "available", body: "# 上传的正文\n\n## 第一节", assets: [] }), error: null }),
    { state: "ready", text: "# 上传的正文\n\n## 第一节" });
  const failure = new Error("连接中断");
  assert.deepEqual(markdownSource(null, { data: undefined, error: failure }), { state: "failed", error: failure });
  assert.deepEqual(markdownSource(null, { data: original({ status: "available", body: "上次读到的原件", assets: [] }), error: failure }),
    { state: "ready", text: "上次读到的原件" }, "an original already read stays when a later read fails");
  assert.deepEqual(markdownSource(null, { data: original({ status: "unavailable", reason: "hash mismatch" }), error: null }),
    { state: "unavailable", reason: "hash mismatch" });
});
