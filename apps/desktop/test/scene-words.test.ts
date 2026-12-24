import assert from "node:assert/strict";
import test from "node:test";
import { columns, diffLines, findPlace } from "../src/renderer/pages/scene/diff";
import { highlightLimits, languageOf, toLines, tooBig } from "../src/renderer/pages/scene/highlight";
import { plain } from "../src/renderer/pages/scene/plain";
import { pointedFromDiff, pointedFromElement, pointedFromFile, pointedFromTerminal, samePointed } from "../src/renderer/pages/scene/pointed";

const patch = "diff --git a/a.sql b/a.sql\nindex 1..2 100644\n--- a/a.sql\n+++ b/a.sql\n@@ -20,3 +20,3 @@ .login {\n same\n--- a comment that looks like a header\n+++ another\n@@ -41 +41 @@\n-x\n+y\n\\ No newline at end of file\n";

test("a patch is rows with the numbers of both sides, and only what precedes the first hunk is a header", () => {
  const { lines } = diffLines({ change: "update", patch });
  assert.deepEqual(lines.map(line => [line.kind, line.old, line.now, line.text]), [
    ["hunk", null, null, "@@ -20,3 +20,3 @@ .login {"],
    ["same", 20, 20, "same"],
    ["del", 21, null, "-- a comment that looks like a header"],
    ["add", null, 21, "++ another"],
    ["hunk", null, null, "@@ -41 +41 @@"],
    ["del", 41, null, "x"],
    ["add", null, 41, "y"],
    ["meta", null, null, "\\ No newline at end of file"],
  ]);
});

test("files without hunks: bare content, binary, a rename only, nothing brought", () => {
  assert.deepEqual(diffLines({ change: "add", patch: "one\n+two\n" }).lines.map(line => [line.kind, line.now, line.text]), [["add", 1, "one"], ["add", 2, "+two"]]);
  assert.deepEqual(diffLines({ change: "delete", patch: "-one\n-two\n" }).lines.map(line => [line.kind, line.old, line.text]), [["del", 1, "one"], ["del", 2, "two"]]);
  assert.deepEqual(diffLines({ change: "add", patch: "" }).lines, []);
  assert.deepEqual(diffLines({ change: "add", patch: "diff --git a/i.png b/i.png\nnew file mode 100644\nBinary files /dev/null and b/i.png differ\n" }), { lines: [], binary: true });
  assert.deepEqual(diffLines({ change: "rename", patch: "diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n" }), { lines: [], binary: false });
  assert.deepEqual(diffLines({ change: "update", patch: null }), { lines: [], binary: false });
});

test("the row at the top is found again after lines were written above it, else its file, else the same place", () => {
  const row = (group: string, text: string, number: number | null) => ({ group, kind: "add", text, number });
  const before = row("a", "}", 30);
  assert.equal(findPlace(before, [row("a", "}", 3), row("b", "}", 30), row("a", "new", 29), row("a", "}", 34)], 0), 3);
  assert.equal(findPlace(before, [row("b", "x", 1), row("a", "other", 2)], 0), 1);
  assert.equal(findPlace(before, [row("b", "x", 1), row("b", "y", 2)], 9), 1);
  assert.equal(findPlace(before, [], 9), 0);
});

test("wide characters and tabs take more columns", () => {
  assert.equal(columns("ab"), 2);
  assert.equal(columns("中文ab"), 6);
  assert.equal(columns("\ta"), 5);
});

test("what goes with words about changed lines says the file, both numberings where a line was removed, and which changes were looked at", () => {
  const { lines } = diffLines({ change: "update", patch });
  assert.deepEqual(pointedFromDiff("src/login/a.sql", lines.slice(1, 4), "turn"), {
    kind: "changes", label: "a.sql，第 20–21 行",
    where: ["src/login/a.sql", "改后第 20–21 行", "改前第 20–21 行", "看的是：本轮改动"],
    quote: " same\n--- a comment that looks like a header\n+++ another",
  });
  assert.deepEqual(pointedFromDiff("a.sql", [lines[5]!], "branch").where, ["a.sql", "改前第 41 行", "看的是：这条分支的"]);
  assert.equal(pointedFromDiff("a.sql", [lines[5]!], "branch").label, "a.sql，改前第 41 行");
});

test("lines of a file, of a terminal, and an element of the page", () => {
  assert.deepEqual(pointedFromFile("src/LoginPage.tsx", 18, ["if (x) {", "}"]), { kind: "file", label: "LoginPage.tsx，第 18–19 行", where: ["src/LoginPage.tsx", "第 18–19 行"], quote: "if (x) {\n}" });
  assert.equal(pointedFromTerminal("检查", "a\nb\nc\n\n").label, "检查的输出，3 行");
  const element = pointedFromElement("localhost:5173/login", 390, { selector: "form.login > button.primary", text: "  登录\n ", rect: { x: 0, y: 0, width: 342.4, height: 44 } });
  assert.deepEqual(element, { kind: "preview", label: "button.primary", where: ["localhost:5173/login", "画面宽 390", "元素 form.login > button.primary", "大小 342 × 44"], quote: "登录" });
  assert.ok(samePointed(element, { ...element, where: [...element.where] }));
  assert.ok(!samePointed(element, { ...element, quote: "注册" }));
  assert.ok(!samePointed(element, null));
});

test("a long name is cut and not the line numbers, and long words say how much is missing", () => {
  const long = pointedFromFile(`${"n".repeat(90)}.ts`, 1, ["a"]);
  assert.equal(long.label.length, 60);
  assert.ok(long.label.endsWith(".ts，第 1 行"));
  const big = pointedFromFile("a.ts", 1, Array.from({ length: 500 }, (_, i) => `line ${i} ${"x".repeat(30)}`));
  assert.ok(big.quote.length <= 4000);
  assert.ok(big.quote.endsWith("…（太长，一共 500 行，只带了前面的）"));
  const one = pointedFromFile("a.ts", 1, ["y".repeat(9000)]);
  assert.ok(one.quote.length <= 4000 && one.quote.startsWith("yyy"));
});

test("highlighted HTML becomes lines of words and class names, a span open across lines carried on", () => {
  assert.deepEqual(toLines('<span class="hljs-keyword">const</span> a = <span class="hljs-string">&#x27;x\ny&lt;&#x27;</span>;'), [
    [{ text: "const", cls: "hljs-keyword" }, { text: " a = ", cls: null }, { text: "'x", cls: "hljs-string" }],
    [{ text: "y<'", cls: "hljs-string" }, { text: ";", cls: null }],
  ]);
  assert.equal(languageOf("a/b/c.test.TSX"), "typescript");
  assert.equal(languageOf("Makefile"), null);
  assert.ok(tooBig("x".repeat(highlightLimits.chars + 1)));
  assert.ok(tooBig("x".repeat(highlightLimits.line + 1)));
  assert.ok(tooBig("\n".repeat(highlightLimits.lines)));
  assert.ok(!tooBig("small\nfile\n"));
});

test("a line written over itself shows what a terminal would be left with", () => {
  assert.deepEqual(plain("Downloading 10%\rDownloading 55%\rDownloading 100%\nok\r\n"), ["Downloading 100%", "ok"]);
  // A shorter line over a longer one leaves its end, unless it was erased.
  assert.deepEqual(plain("abcdef\rxy"), ["xycdef"]);
  assert.deepEqual(plain("Resolving packages\r\u001b[KDone\n⠋ building\u001b[2K\u001b[1Gbuilt"), ["Done", "built"]);
  assert.deepEqual(plain("kept\r"), ["kept"]);
  assert.deepEqual(plain("\u001b[32m✓\u001b[0m passed\r\n"), ["✓ passed"]);
});
