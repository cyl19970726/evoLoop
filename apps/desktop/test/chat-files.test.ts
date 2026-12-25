import assert from "node:assert/strict";
import test from "node:test";
import { changedIn, namedFile } from "../src/renderer/pages/agent/files";

const changed = new Set(["src/money.js", "src/a/index.js", "src/b/index.js", "说明 一.md"]);

test("words name a changed file by its whole path, or by a bare name that only one file has; a line number after it is not part of the name", () => {
  for (const [words, path] of [["src/money.js", "src/money.js"], ["money.js", "src/money.js"], ["money.js:12", "src/money.js"], ["src/a/index.js:3:5", "src/a/index.js"], ["说明 一.md", "说明 一.md"],
    ["index.js", null], ["a/index.js", null], ["nothing.js", null], ["money", null], ["src/", null], ["", null], ["money.js 里", null]] as const) assert.equal(namedFile(words, changed), path, words);
});

test("the files of a conversation are those its steps changed, under their new name when renamed; one outside the project has none", () => {
  const step = (files: unknown[]) => ({ entries: [{ kind: "message" }, { kind: "tool", files }, { kind: "tool" }] });
  const file = (path: string | null, movedTo?: string) => ({ path, kind: "update", added: 1, removed: 0, ...movedTo ? { movedTo } : {} });
  assert.deepEqual([...changedIn([step([file("a.ts"), file(null)]), step([file("old.ts", "new.ts"), file("a.ts")])] as never)].sort(), ["a.ts", "new.ts"]);
});
