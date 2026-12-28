/** What a person points at goes at the head of their words and is read back; anything that is not exactly that stays as it was typed. */
import assert from "node:assert/strict";
import test from "node:test";
import { fitted, pointedLimits, readPointed, writePointed, type Pointed } from "../src/shared/pointed";

const at: Pointed = { kind: "file", label: "LoginPage.tsx，第 18–20 行", where: ["src/login/LoginPage.tsx", "第 18–20 行"], quote: "if (!result.ok) {\n  setError('登录失败')\n}" };

test("written and read back, the words and the place are the same", () => {
  const cases: Array<[Pointed, string]> = [[at, "写清是密码错了，还是网络不通"], [{ ...at, quote: "" }, "看这里"], [{ ...at, where: [], quote: "\n" }, "两行\n\n的话"],
    [{ ...at, quote: "> 引过的\n【指着的到此】\n位置：x" }, "【指着·文件】再来"]];
  for (const [pointed, words] of cases) {
    assert.deepEqual(readPointed(writePointed(pointed, words)), { pointed, words });
  }
  // As a message arrives, its ends trimmed: there is nothing at them that trimming would take.
  const sent = writePointed(at, "说一句");
  assert.equal(sent.trim(), sent);
});

test("words that only look like it are left as they are", () => {
  for (const typed of ["看一下这个", "【指着·文件】LoginPage.tsx\n然后就没有下文了", "【指着·别的】x\n【指着的到此】\n话", "前面还有话\n【指着·文件】x\n【指着的到此】\n话",
    "【指着·文件】x\n位置：a\n混进来一行\n【指着的到此】\n话", "【指着·文件】x\n【指着的到此】\n", `【指着·文件】${"长".repeat(pointedLimits.label + 1)}\n【指着的到此】\n话`]) {
    assert.equal(readPointed(typed), null, typed);
  }
});

test("too long a label or selection is cut, says so, and still reads back", () => {
  const long = fitted({ ...at, label: "很".repeat(100), where: ["a\nb"], quote: "x".repeat(pointedLimits.quote + 500) });
  assert.equal(long.label.length, pointedLimits.label);
  assert.equal(long.quote.length, pointedLimits.quote);
  assert.ok(long.quote.endsWith("…（后面的没有带上）"));
  assert.deepEqual(long.where, ["a b"]);
  assert.deepEqual(fitted(long), long);
  assert.deepEqual(readPointed(writePointed(long, "这段")), { pointed: long, words: "这段" });
});

test("a command in the list keeps its tabs, so what is picked of its output is still known as that command's", () => {
  const picked: Pointed = { kind: "terminal", label: "cat > a.css <<E\tx\tE的输出，1 行", where: ["cat > a.css <<E\tx\tE"], quote: "x" };
  assert.deepEqual(fitted(picked), picked);
});

test("a sentence pointed at in the conversation is written with who said it and when, and reads back to the letter", () => {
  const said: Pointed = { kind: "said", label: "开发甲：登录页的容器高度用了", where: ["06:55"], quote: "登录页的容器高度用了 100vh。" };
  const written = writePointed(said, "改成别的");
  assert.equal(written, "【指着·对话】开发甲：登录页的容器高度用了\n位置：06:55\n> 登录页的容器高度用了 100vh。\n【指着的到此】\n改成别的");
  assert.deepEqual(readPointed(written), { pointed: said, words: "改成别的" });
  // No time known: no line for it.
  const unknown = { ...said, where: [] };
  assert.doesNotMatch(writePointed(unknown, "话"), /位置：/);
  assert.deepEqual(readPointed(writePointed(unknown, "话")), { pointed: unknown, words: "话" });
});

test("the four places there were before are written as they were", () => {
  for (const [kind, word] of [["preview", "预览"], ["changes", "改动"], ["terminal", "终端"], ["file", "文件"]] as const)
    assert.equal(writePointed({ kind, label: "甲", where: ["乙"], quote: "丙" }, "丁"), `【指着·${word}】甲\n位置：乙\n> 丙\n【指着的到此】\n丁`);
});
