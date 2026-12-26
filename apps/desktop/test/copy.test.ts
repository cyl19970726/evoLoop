/** What "复制" puts on the clipboard (two readings of what is drawn), and what "问这句" carries of a sentence. */
import assert from "node:assert/strict";
import test from "node:test";
import { asHtml, asText, cleaned, type Part } from "../src/renderer/pages/agent/copy";
import { saidPointed } from "../src/renderer/pages/agent/quoting";

const el = (tag: string, children: Part[], attrs: Record<string, string> = {}): Part => ({ tag, attrs, children });

/** The way an answer is drawn: classes everywhere, a span around the words of a line, a button that copies a block of code. */
const drawn: Part[] = [el("div", [
  el("h2", [el("span", ["标题"])], { class: "text-body" }),
  el("p", [el("span", ["这是", el("strong", ["粗"]), "体和", el("code", ["a<b"], { class: "rounded-sm" }), el("br", []), "第二行"])]),
  el("ul", [el("li", [el("span", ["一"])]), el("li", [el("span", ["二"]), el("ul", [el("li", ["里面"])])])], { class: "flex" }),
  el("ol", [el("li", ["三"])], { start: "3" }),
  el("div", [el("table", [el("thead", [el("tr", [el("th", ["名"]), el("th", ["数"])])]), el("tbody", [el("tr", [el("td", ["甲"]), el("td", ["2"])])])])], { class: "overflow-x-auto" }),
  el("figure", [el("figcaption", [el("span", ["ts"]), el("button", ["复制"])]), el("pre", [el("code", ["const x = 1;\n  y()"])])]),
  el("p", [
    el("button", [el("svg", []), "money.js"]), " ",
    el("a", ["链接"], { href: "https://example.com/a", class: "text-primary" }),
    el("a", ["坏的"], { href: "javascript:alert(1)" }),
    el("img", [], { src: "blob:app/123", alt: "截图" }),
  ]),
  el("span", ["（打不开）"], { role: "alert" }),
  el("span", ["只给读屏"], { class: "sr-only" }),
  el("span", ["装饰"], { "aria-hidden": "true" }),
], { class: "flex min-w-0 flex-col", "data-words": "" })];

test("the formatted copy keeps headings, bold, lists, tables and code, and nothing of the page around them", () => {
  assert.equal(asHtml(cleaned(drawn)), [
    "<h2>标题</h2>",
    "<p>这是<strong>粗</strong>体和<code>a&lt;b</code><br>第二行</p>",
    "<ul><li>一</li><li>二<ul><li>里面</li></ul></li></ul>",
    "<ol start=\"3\"><li>三</li></ol>",
    "<table><thead><tr><th>名</th><th>数</th></tr></thead><tbody><tr><td>甲</td><td>2</td></tr></tbody></table>",
    "<pre><code>const x = 1;\n  y()</code></pre>",
    "<p>money.js <a href=\"https://example.com/a\">链接</a>坏的截图</p>",
  ].join(""));
});

test("the plain copy is clean words: no marks, the lists and tables still readable, code as written", () => {
  assert.equal(asText(cleaned(drawn)), [
    "标题",
    "这是粗体和a<b\n第二行",
    "• 一\n• 二\n  • 里面",
    "3. 三",
    "名\t数\n甲\t2",
    "const x = 1;\n  y()",
    "money.js 链接坏的截图",
  ].join("\n\n"));
});

test("a picture from elsewhere stays a picture; one kept on this computer is only its name", () => {
  const web = [el("p", [el("img", [], { src: "https://example.com/x.png", alt: "图" })])];
  assert.equal(asHtml(cleaned(web)), "<p><img src=\"https://example.com/x.png\" alt=\"图\"></p>");
  assert.equal(asHtml(cleaned([el("img", [], { src: "data:image/png;base64,AAAA", alt: "图" })])), "图");
});

test("quotation marks and ampersands are written as such", () => {
  assert.equal(asHtml(cleaned([el("a", ["A & \"B\""], { href: "https://example.com/?a=1&b=\"2\"" })])), "<a href=\"https://example.com/?a=1&amp;b=&quot;2&quot;\">A &amp; \"B\"</a>");
});

test("a piece cut out of a sentence reads as the words it has", () => {
  assert.equal(asText(cleaned(["半句话"])), "半句话");
  assert.equal(asText(cleaned([el("li", ["一项"]), el("li", ["两项"])])), "• 一项\n• 两项");
});

test("a sentence pointed at is called by who said it and how it begins, with when if it is known", () => {
  assert.deepEqual(saidPointed("开发甲", "06:55", "\n登录页的容器高度用了 100vh。\n第二行\n\n"),
    { kind: "said", label: "开发甲：登录页的容器高度用了 100vh。", where: ["06:55"], quote: "登录页的容器高度用了 100vh。\n第二行" });
  assert.deepEqual(saidPointed("你", null, "很长的一句话，长到超过二十个字就要从中间截断掉后面的部分"),
    { kind: "said", label: "你：很长的一句话，长到超过二十个字就要从中间…", where: [], quote: "很长的一句话，长到超过二十个字就要从中间截断掉后面的部分" });
  // The first line's own indentation is kept: it may be code.
  assert.equal(saidPointed("它", null, "    return 1;").quote, "    return 1;");
  assert.equal(saidPointed("它", null, "    return 1;").label, "它：return 1;");
});
