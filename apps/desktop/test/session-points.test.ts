import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSegment } from "../src/shared/bridge";
import { isWordsKept, carriedKey } from "../src/shared/draft-keys";
import { writePointed } from "../src/shared/pointed";
import { points } from "../src/renderer/pages/session/points";

const message = (role: "input" | "assistant", body: string, state = "completed") => ({ kind: "message", role, body, state }) as never;
const said = (...entries: never[]) => [{ entries }] as unknown as ChatSegment[];
const end = "代码从那边现在的样子起，没提交的也在。\n\n先看明白，说一下你打算怎么接着做，我说了再动手。";

test("a Session that goes on begins with the first words said there and the last reply, and asks to be told before anything is done", () => {
  const first = writePointed({ kind: "file", label: "a.ts", where: [], quote: "" }, "把导出改对");
  assert.equal(points("导出", said(message("input", first), message("assistant", "先看"), message("input", "再快点"), message("assistant", "改好了"), message("assistant", "正在写", "running")), true),
    `接着“导出”这个会话做。\n\n我在那边说的第一句：\n把导出改对\n\n那边最后一次回话：\n改好了\n\n${end}`);
});

test("what was not read is not passed off: without the start there is no first line, and a long reply is cut", () => {
  const long = "字".repeat(700);
  assert.equal(points("导出", said(message("input", "很后面的一句"), message("assistant", long)), false), `接着“导出”这个会话做。\n\n那边最后一次回话：\n${"字".repeat(600)}…\n\n${end}`);
  assert.equal(points("导出", [], true), `接着“导出”这个会话做。\n\n${end}`);
});

test("what was asked for of a Session to go on is not the person's words: signing out does not count it", () => {
  assert.equal(isWordsKept(carriedKey("session")), false);
});
