// The reading column's rules (agent-chat canvas row 6): tabs, the line's limits and snaps, what a reply gives, the quote a message carries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeTab, closedReader, dragOutcome, newestFirst, openItem, readerLimits, readerWidth, replyArtifacts, withMode, withQuote } from "../src/features/sessions/readerModel.ts";
import { documentKey, documentLink, textKey, type ReaderItem } from "../src/shared/ui/readerContext.ts";

const projectId = "p-1";
const doc = "11111111-2222-4333-8444-555555555555";
const rev = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const output = (n: number): ReaderItem => ({ kind: "output", key: `o${n}`, title: `o${n}`, text: String(n) });

test("opening a thing makes it the tab on show, once; closing hands the place to its neighbour", () => {
  let state = openItem(closedReader, output(1));
  assert.equal(state.mode, "split", "opening from 对话 shows the column beside it");
  state = openItem(state, output(2));
  state = openItem(state, { ...output(1), title: "again" });
  assert.deepEqual(state.tabs.map(tab => tab.key), ["o1", "o2"], "the same thing twice is one tab in its place");
  assert.equal(state.tabs[0]!.title, "again", "with the newer content");
  assert.equal(state.active, "o1");
  assert.equal(openItem(withMode(state, "read"), output(3)).mode, "read", "reading alone stays alone");
  state = closeTab(state, "o1");
  assert.equal(state.active, "o2");
  state = closeTab(state, "o2");
  assert.equal(state.active, null, "with none left the column shows what it gave");
  assert.equal(state.mode, "split");
});

test("the line keeps 420 for the conversation and 360 for the column, and snaps past either end", () => {
  assert.equal(readerWidth(1328, null), 664, "half by default");
  assert.equal(readerWidth(1328, 200), readerLimits.reader);
  assert.equal(readerWidth(1328, 1200), 1328 - readerLimits.chat);
  assert.deepEqual(dragOutcome(1328, 700), { mode: "split", width: 700 });
  assert.deepEqual(dragOutcome(1328, 1328 - 420 + 30), { mode: "split", width: 1328 - 420 }, "a little past the end holds at the end");
  assert.deepEqual(dragOutcome(1328, 1328 - 420 + 60), { mode: "read", width: null }, "far past it, the column alone");
  assert.deepEqual(dragOutcome(1328, 330), { mode: "split", width: 360 }, "a little past the narrowest holds at it");
  assert.deepEqual(dragOutcome(1328, 200), { mode: "chat", width: null }, "far past the column's narrowest, the conversation alone");
});

test("a reply gives the documents of this project it links to and its html pages", () => {
  const page = "<title>对账页</title><p>550</p>";
  const body = [`规则在 [下单规则](/p/${projectId}/documents/${doc})，`, `旧版 http://host/p/${projectId}/documents/${doc}?revision=${rev}，`,
    `别的项目 [x](/p/other/documents/${doc})，引用 ${doc}@${rev}。`, "", "```html", page, "```", "", "```js", "1", "```"].join("\n");
  const found = replyArtifacts(body, projectId);
  assert.deepEqual(found.map(item => item.kind === "document" ? `${item.title}:${item.revisionId ?? "-"}` : `${item.kind}:${item.title}`),
    ["下单规则:-", `文档:${rev}`, "html:对账页"], "another project's link is not opened here; the same revision once");
  assert.equal(found[2]!.key, textKey("html", page));
  assert.deepEqual(documentLink(`/p/${projectId}/documents/${doc.toUpperCase()}`, projectId), { documentId: doc, revisionId: null });
  assert.equal(documentLink(`/p/${projectId}/tasks/${doc}`, projectId), null);
  assert.equal(documentKey(doc, rev), `document:${doc}@${rev}`);
});

test("what it gave is newest first and once", () => {
  const items = [{ item: output(1), at: "2026-12-15T01:00:00Z", kind: "output" as const }, { item: output(2), at: "2026-12-15T03:00:00Z", kind: "output" as const },
    { item: output(1), at: "2026-12-15T04:00:00Z", kind: "output" as const }];
  assert.deepEqual(newestFirst(items).map(entry => `${entry.item.key}@${entry.at.slice(11, 13)}`), ["o1@04", "o2@03"]);
});

test("a quote rides on top of the message as a Markdown quote with where it came from", () => {
  assert.equal(withQuote("改成 30 分钟", null), "改成 30 分钟");
  assert.equal(withQuote("改成 30 分钟", { source: "下单规则 · 撤单和退款", text: "提交后 10 分钟内可以撤\n超过要退款" }),
    "> 引用自 下单规则 · 撤单和退款\n> 提交后 10 分钟内可以撤\n> 超过要退款\n\n改成 30 分钟");
});
