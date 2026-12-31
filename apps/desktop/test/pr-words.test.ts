import assert from "node:assert/strict";
import { test } from "node:test";
import { notOpened } from "../src/renderer/pages/agent/prWords";

test("a pull request that is not there is told apart: not opened, not brought up to date, or not known yet", () => {
  const failed = (what: "open" | "update", known: boolean) => notOpened({ what, known, reason: "not_logged_in", says: "会话里没登录 GitHub。" });
  assert.deepEqual([failed("open", true), failed("update", true), failed("open", false), failed("update", false), notOpened(undefined)],
    ["没开成 PR", "PR 没更新成", "还不知道 PR 开成没有", "还不知道 PR 更新没有", null]);
});
