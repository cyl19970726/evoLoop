import assert from "node:assert/strict";
import { test } from "node:test";
import { firstTab, foldersOf, openFirst, shownRange } from "../src/renderer/pages/scene/entry";

test("what is listed and counted: what is not committed, and once there is none, all of the branch", () => {
  assert.equal(shownRange(null, 3), "uncommitted");
  assert.equal(shownRange(null, undefined), "uncommitted");
  assert.equal(shownRange(null, 0), "branch");
  // What the person chose stays.
  assert.equal(shownRange("turn", 0), "turn");
});

test("the files open on the first changed one that is still there, with the folders down to it", () => {
  assert.equal(openFirst([{ path: "old.ts", change: "deleted" }, { path: "src/login/a.ts", change: "modified" }]), "src/login/a.ts");
  assert.equal(openFirst([{ path: "old.ts", change: "deleted" }]), null);
  assert.equal(openFirst(null), null);
  assert.deepEqual(foldersOf("src/login/a.ts"), ["src", "src/login"]);
  assert.deepEqual(foldersOf("a.ts"), []);
});

test("one that only looks opens on the code, the others on the changes; a tab once chosen stays", () => {
  assert.equal(firstTab("look", null), "files");
  assert.equal(firstTab("branch_new", null), "changes");
  assert.equal(firstTab("look", "changes"), "changes");
});
