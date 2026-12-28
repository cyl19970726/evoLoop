/** 读一篇 (canvas board 45): what stands beside it, and what goes with words said about it. */
import assert from "node:assert/strict";
import test from "node:test";
import { aboutDocument, sameKind, takenWith, type DocRow, type DocShelf } from "../src/shared/docs";
import { pointedKinds, readPointed, writePointed } from "../src/shared/pointed";

const row = (id: string, more: Partial<DocRow> = {}): DocRow => ({ id, title: id, kind: "spec", status: "published", revisionId: `r-${id}`, adoptedRevisionId: null, updatedAt: null, reportDay: null, ...more });
const shelf: DocShelf = { tabs: { daily: [row("d1", { reportDay: "2026-12-22" }), row("d2", { reportDay: "2026-12-21" })], spec: [row("s1")], review: [], report: [], talk: [], manual: [], other: [] }, more: ["daily"], anyReport: false };

test("beside an opened document stand the ones of its own tab, and nothing where it is on none", () => {
  assert.deepEqual(sameKind(shelf, "d2"), { tab: "daily", name: "日报", rows: shelf.tabs.daily, more: true });
  assert.deepEqual(sameKind(shelf, "s1"), { tab: "spec", name: "方案", rows: shelf.tabs.spec, more: false });
  assert.equal(sameKind(shelf, "a delivery report"), null);
});

test("words about a document say which one and which revision, with the marked words, the way every pointed place is said", () => {
  const pointed = aboutDocument({ id: "doc-1", title: "12 月 23 日日报" }, "rev-2", { words: "那张单子等了 16 小时，\n是因为没人认领。", revisionId: "rev-2" });
  const content = writePointed(pointed, "别的群有没有同样的情况？");
  assert.equal(content, "【指着·文档】12 月 23 日日报\n位置：文档 doc-1，版本 rev-2\n> 那张单子等了 16 小时，\n> 是因为没人认领。\n【指着的到此】\n别的群有没有同样的情况？");
  assert.deepEqual(readPointed(content), { pointed, words: "别的群有没有同样的情况？" });
  assert.equal(pointedKinds.doc, "文档");
  assert.equal(writePointed(aboutDocument({ id: "doc-1", title: "日报" }, "rev-2", null), "整篇看过了"), "【指着·文档】日报\n位置：文档 doc-1，版本 rev-2\n【指着的到此】\n整篇看过了");
});

test("words marked in one revision and sent after another came say the one they were marked in", () => {
  const content = writePointed(aboutDocument({ id: "doc-1", title: "日报" }, "rev-b", { words: "等了 16 小时", revisionId: "rev-a" }), "这里不对");
  assert.match(content, /位置：文档 doc-1，版本 rev-a\n> 等了 16 小时\n/);
  assert.doesNotMatch(content, /rev-b/);
});

test("变成任务 adds its sentence to what is already written, once", () => {
  assert.equal(takenWith("", "把这段变成任务。"), "把这段变成任务。");
  assert.equal(takenWith("这个要紧 ", "把这段变成任务。"), "这个要紧\n把这段变成任务。");
  assert.equal(takenWith("把这段变成任务。今天就要", "把这段变成任务。"), "把这段变成任务。今天就要");
});
