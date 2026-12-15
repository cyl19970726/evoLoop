// 对话与确认 step 1 (drawing boards TodayStates, ChatAsk, ChatDone): the facts a request card shows as labelled tiles, a reply's ```html
// block as its own part, a link to a file marked as a card, and the sandboxed document a page is previewed in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { labelledFacts, splitAdvice, suggestedAnswer } from "../src/shared/decisions/advice.ts";
import { maxHtmlPage, splitMarkdown } from "../src/shared/ui/markdownContent.ts";
import { pageDocument, pageTitle } from "../src/shared/ui/HtmlPage.tsx";

test("a fact that starts with a short label and a colon is a tile; any other fact stays a line", () => {
  assert.deepEqual(labelledFacts(["对象：首轮 12 份样本", "影响: 验收要用大约 2 小时", "检查说明已固定。", "这是一句没有标签，但很长很长的话：后面还有"]), {
    tiles: [{ label: "对象", value: "首轮 12 份样本" }, { label: "影响", value: "验收要用大约 2 小时" }],
    lines: ["检查说明已固定。", "这是一句没有标签，但很长很长的话：后面还有"],
  });
  assert.deepEqual(labelledFacts(["：空标签", "标签："]), { tiles: [], lines: ["：空标签", "标签："] }, "a label needs a value, and a value a label");
});

test("the advice is taken out of the facts and names the main option", () => {
  const { facts, advice } = splitAdvice(["影响：所有人", "建议：按我的方案。"], "");
  assert.deepEqual(facts, ["影响：所有人"]);
  assert.equal(suggestedAnswer(advice, ["按我的方案", "全部显示"]), "按我的方案");
});

test("a reply's ```html block is a page part, kept as written; elsewhere it stays code", () => {
  const source = "看效果：\n\n```html\n<title>预览</title><p>a &amp; b</p>\n```\n\n完。";
  const parts = splitMarkdown(source, { htmlPages: true });
  const page = parts.find(part => part.kind === "page");
  assert.equal(page?.value, "<title>预览</title><p>a &amp; b</p>\n");
  assert.equal(parts.filter(part => part.kind === "html").length, 2, "the text before and after stays prose");
  assert.equal(splitMarkdown(source).some(part => part.kind === "page"), false, "only an agent's reply shows a page");
  const big = `\`\`\`html\n${"x".repeat(maxHtmlPage + 1)}\n\`\`\``;
  assert.equal(splitMarkdown(big, { htmlPages: true }).some(part => part.kind === "page"), false, "a page too large to show stays code");
});

test("a link to a file is marked as a small card with its type and its title as the one line", () => {
  const html = splitMarkdown("在 [对比.png](https://files.example.com/a/%E5%AF%B9%E6%AF%94.png \"改前改后\") 和 [文档](https://example.com/docs)。", { htmlPages: true })
    .map(part => part.value).join("");
  assert.match(html, /<a href="https:\/\/files\.example\.com\/a\/%E5%AF%B9%E6%AF%94\.png" title="改前改后" class="file-card [^"]*" data-ext="PNG" data-note="改前改后">对比\.png<\/a>/);
  assert.doesNotMatch(html.slice(html.indexOf("example.com/docs")), /file-card/, "a page link is an ordinary link");
});

test("the preview document allows no request, no script and no form", () => {
  const doc = pageDocument("<p>hi</p>");
  assert.match(doc, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'">/);
  assert.ok(doc.endsWith("<p>hi</p>"));
  assert.equal(pageTitle("<title> 列设置 </title><h1>别的</h1>"), "列设置");
  assert.equal(pageTitle("<h1>标题</h1>"), "标题");
  assert.equal(pageTitle("<p>none</p>"), "网页");
});
