import assert from "node:assert/strict";
import test from "node:test";
import { offersPr, prButton } from "../src/renderer/pages/scene/asked";

const own = (problem: string | null, version = 3) => ({ problem, pullRequest: null, version });
const failed = "没建成 PR：这条分支还没推上去";

test("a pull request that was asked for and not made can be asked again at once", () => {
  assert.deepEqual(prButton(own(null), false, undefined), { words: "提交并创建 PR", off: false, again: false });
  assert.deepEqual(prButton(own(null), true, 3), { words: "已经让它去做", off: true, again: false });
  // It failed while the press is still remembered: the button does not wait that out.
  assert.deepEqual(prButton(own(failed, 4), true, 3), { words: "再试一次", off: false, again: true });
  assert.deepEqual(prButton(own(failed), false, undefined), { words: "再试一次", off: false, again: true });
  // Just pressed, and what is read is still from before the press: not offered twice.
  assert.deepEqual(prButton(own(failed), true, 3), { words: "已经让它去做", off: true, again: false });
  // Another trouble of the Session says nothing about its pull request.
  assert.equal(prButton(own("没读到改动"), false, undefined).again, false);
  // One that is there and was not brought up to date is tried again the same way, by any of the service's ways of saying it.
  const there = (problem: string) => ({ ...own(problem), pullRequest: { number: 1, url: "u", state: "open" as const } });
  assert.deepEqual(prButton(there("PR 没更新成：推送没成功"), false, undefined), { words: "再试一次", off: false, again: true });
  assert.equal(prButton(there(failed), false, undefined).again, true);
  assert.equal(prButton(there("结束前工作目录又变了。"), false, undefined).again, false);
  // So is one whose commits got there and that was not found.
  for (const problem of ["推上去了，但 PR 可能已经关了或者合了。", "推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。"]) {
    assert.deepEqual(prButton(there(problem), false, undefined), { words: "再试一次", off: false, again: true });
    assert.deepEqual(prButton(there(problem), true, 3), { words: "已经让它去做", off: true, again: false }, "just pressed: not offered twice");
  }
  assert.equal(prButton(own("还不知道 PR 建没建：连不上 GitHub。过几分钟会再查。"), false, undefined).again, true, "nor known to be there");
});

test("the files tab keeps the button once it was asked for, though the problem is cleared and nothing is left to commit", () => {
  const session = (files: number, mode = "branch_new") => ({ mode, pullRequest: null, changes: { files, added: 0, removed: 0 } }) as never;
  assert.equal(offersPr(session(0), false, false, false), false);
  assert.equal(offersPr(session(2), false, false, false), true);
  assert.equal(offersPr(session(0), false, false, true), true, "not made: asked again");
  assert.equal(offersPr(session(0), true, true, false), true, "asked again: it says so, and does not vanish");
  assert.equal(offersPr(session(0), false, true, false), true);
  assert.equal(offersPr(session(2, "talk"), true, true, true), false);
  assert.equal(offersPr({ mode: "branch_new", pullRequest: { number: 1, url: "u", state: "open" }, changes: null } as never, true, true, true), false);
});

test("once its pull request was merged or closed, what is changed since can go into another", () => {
  const after = (state: "open" | "merged" | "closed", files: number) => ({ mode: "branch_new", pullRequest: { number: 1, url: "u", state }, changes: { files, added: 0, removed: 0 } }) as never;
  for (const state of ["merged", "closed"] as const) {
    assert.equal(offersPr(after(state, 1), false, false, false), true, state);
    assert.equal(offersPr(after(state, 0), false, true, false), false, "the press that made that one asks for nothing now");
    assert.equal(offersPr(after(state, 0), true, true, false), true, "just pressed");
  }
  assert.equal(offersPr(after("open", 1), false, false, false), false, "an open one is brought up to date elsewhere");
});
