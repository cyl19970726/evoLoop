import assert from "node:assert/strict";
import test from "node:test";
import { pullRequestUrl } from "../src/pull-request.js";

const pr = "https://github.com/owner/repo/pull/12";
const commit = "0123456789abcdef0123456789abcdef01234567";

test("GitHub file, changes and commit views identify their containing PR", () => {
  for (const view of ["files", "changes", "commits"]) {
    for (const path of [view, view + "/" + commit]) {
      assert.equal(pullRequestUrl(pr + "/" + path + "?diff=split#diff-abcdR1"), pr, path);
    }
  }
});

test("unrecognized views and incomplete commit paths cannot identify a PR", () => {
  for (const path of ["unknown", "files/main", "changes/" + commit.slice(1), "commits/" + commit + "0", "files/" + commit + "/extra"]) {
    assert.equal(pullRequestUrl(pr + "/" + path), null, path);
  }
});
