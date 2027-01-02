import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionReviewBrief, OwnSessionReviewer, OwnSessionReviewFinding } from "@evoloop/contracts/own-session-review";
import { diffLines } from "../src/renderer/pages/scene/diff";
import { keptPick, lookedAt, nextAfter, pickKept, pickOf, placed, prReview, spent, stageOf, whereOf, worse } from "../src/renderer/pages/scene/reviewed";

const brief = (more: Partial<OwnSessionReviewBrief> = {}): OwnSessionReviewBrief =>
  ({ id: "r1", state: "done", by: { model: "gpt", name: "GPT" }, startedAt: "2026-01-01T00:00:00Z", endedAt: null, found: 0, open: 0, changedSince: 0, ...more });
const who = (name: string, more: Partial<OwnSessionReviewer> = {}): OwnSessionReviewer => ({ model: name.toLowerCase(), name, runtime: "codex", maker: name.toLowerCase(), same: false, default: false, ...more });
const gpt = who("GPT", { default: true }), claude = who("Claude"), kimi = who("Kimi", { same: true });
const finding = (id: string, more: Partial<OwnSessionReviewFinding> = {}): OwnSessionReviewFinding => ({ id, says: id, how: null, file: "a.ts", line: 2, changed: false, skipped: false, ...more });

test("the PR tab says that it was looked at only of one that was finished, and green only where nothing changed since", () => {
  const seen = (review?: OwnSessionReviewBrief) => { const { mark, note } = prReview(review); return [mark, note]; };
  assert.deepEqual(seen(), [null, "没审"]);
  assert.deepEqual(seen(brief({ state: "waiting" })), ["now", "等 GPT 来审"]);
  assert.deepEqual(seen(brief({ state: "looking" })), ["now", "GPT 在审"]);
  // What the one before found is with it, and says nothing of this one.
  assert.deepEqual(seen(brief({ state: "failed", found: 0, open: 0 })), [null, "GPT 没审成"]);
  assert.deepEqual(seen(brief({ state: "stopped", found: 2, open: 2 })), [null, "停了，没审完"]);
  assert.deepEqual(seen(brief()), ["done", "GPT，没挑出毛病"]);
  assert.deepEqual(seen(brief({ changedSince: null })), [null, "GPT，没挑出毛病"]);
  assert.deepEqual(seen(brief({ changedSince: 2 })), [null, "审过以后，又改了 2 个文件"]);
  assert.deepEqual(seen(brief({ found: 3, open: 3 })), ["red", "GPT，挑出 3 处"]);
  assert.deepEqual(seen(brief({ found: 3, open: 1 })), ["red", "GPT，还有 1 处"]);
  assert.deepEqual(seen(brief({ found: 3, open: 0 })), ["done", "GPT，你说了都不用改"]);
  assert.equal(stageOf(brief({ state: "failed", changedSince: 4 })), "failed");
  // Whether the files are still the ones looked at cannot be told: never clear.
  assert.deepEqual([stageOf(brief({ changedSince: null })), stageOf(brief({ changedSince: null, found: 2, open: 1 }))], ["unsure", "found"]);
});

test("where reading again failed, neither what was read nor what the list says makes a review cleaner than the other does", () => {
  const seen = (read: Partial<OwnSessionReviewBrief>, listed: Partial<OwnSessionReviewBrief>) => { const { state, found, open, changedSince } = worse(brief(read), brief(listed)); return [state, found, open, changedSince]; };
  assert.deepEqual(seen({ changedSince: 3 }, { changedSince: 0 }), ["done", 0, 0, 3]);
  assert.deepEqual(seen({ changedSince: 0 }, { changedSince: 3 }), ["done", 0, 0, 3]);
  assert.deepEqual(seen({ changedSince: null }, {}), ["done", 0, 0, null]);
  assert.deepEqual(seen({ found: 2, open: 2 }, { found: 2, open: 0 }), ["done", 2, 2, 0]);
  // One that is over is the later: the counts the other carries are the previous review's.
  assert.deepEqual(seen({ state: "looking", found: 3, open: 3 }, { state: "done" }), ["done", 0, 0, 0]);
  assert.deepEqual(seen({}, { state: "looking", found: 3, open: 3, changedSince: 2 }), ["done", 0, 0, 0]);
});

test("who is asked: picked here, else picked last unless it wrote it and is no GPT, else the service's choice", () => {
  const all = [kimi, gpt, claude];
  assert.equal(pickOf(all, null, null), gpt);
  assert.equal(pickOf(all, null, "claude"), claude);
  assert.equal(pickOf(all, null, "kimi"), gpt, "picked in another Session, where it had not written it");
  const wrote = [who("gpt-6", { same: true, default: true }), who("codex/gpt-5", { same: true }), claude];
  assert.equal(pickOf(wrote, null, "codex/gpt-5"), wrote[1], "another GPT, for what a GPT wrote"); assert.equal(pickOf(wrote, null, null), wrote[0]);
  assert.equal(pickOf(all, "kimi", "claude"), kimi);
  assert.equal(pickOf(all, "gone", "gone"), gpt);
  assert.equal(pickOf([], "gpt", "gpt"), null);
});

test("who was picked last is kept; what was kept before a GPT was asked by default stands no more", () => {
  assert.equal(pickKept(keptPick("kimi-code-cn/kimi-for-coding")), "kimi-code-cn/kimi-for-coding");
  for (const text of [null, "", "kimi-code-cn/kimi-for-coding", "7", "null", "{}", '{"model":7}', '{"model":""}']) assert.equal(pickKept(text), null, String(text));
});

test("after one that was not finished: another where the fault was its own, else the same once more", () => {
  const failed = (problem: string | null, state: "failed" | "stopped" = "failed") => ({ ...brief(), state, problem }), all = [kimi, gpt, claude];
  assert.deepEqual(nextAfter(failed("GPT 的额度用完了。"), all, gpt), { who: claude, other: true });
  assert.deepEqual(nextAfter(failed("GPT 审到一半断了。"), all, gpt), { who: gpt, other: false });
  assert.deepEqual(nextAfter(failed("磁盘满了，副本放不下。"), all, claude), { who: gpt, other: false });
  assert.deepEqual(nextAfter(failed(null, "stopped"), all, claude), { who: gpt, other: false });
  // Nobody else but the one that wrote it: it is not offered as another.
  assert.deepEqual(nextAfter(failed("GPT 的额度用完了。"), [kimi, gpt], gpt), { who: gpt, other: false });
  assert.deepEqual(nextAfter(failed("GPT 审到一半断了。"), [claude], claude), { who: claude, other: true });
  // A GPT is asked for what a GPT wrote as well, before the others; where it cannot, somebody else is.
  const wrote = { ...gpt, same: true }, free = { ...kimi, same: false };
  assert.deepEqual(nextAfter({ ...failed("Claude 的额度用完了。"), by: { model: "claude", name: "Claude" } }, [free, claude, wrote], claude), { who: wrote, other: true });
  assert.deepEqual(nextAfter(failed("GPT 的额度用完了。"), [wrote, free], wrote), { who: free, other: true });
});

test("a place goes on its line only where that line is shown as it was; else to the top of its file, or over all of them", () => {
  const files = [{ path: "a.ts" }], lines = new Map([["a.ts", diffLines({ change: "update", patch: "@@ -1,2 +1,3 @@\n one\n-gone\n+two\n+three\n" })]]);
  const on = finding("on"), moved = finding("moved", { changed: true }), whole = finding("whole", { line: null }), far = finding("far", { line: 90 }), other = finding("other", { file: "b.ts" }), none = finding("none", { file: null, line: null });
  const { loose, byFile } = placed([on, moved, whole, far, other, none], files, lines);
  assert.deepEqual(loose, [other, none]);
  assert.deepEqual(byFile.get("a.ts")!.top, [moved, whole, far]);
  // Line 2 as it is now, and not the one taken out that had that number before.
  assert.deepEqual([...byFile.get("a.ts")!.at], [[3, [on]]]);
  assert.deepEqual([moved, whole, far, other, none].map(one => whereOf(one, one.file === "a.ts")), ["这行改过了", "", "第 90 行", "b.ts，第 2 行", ""]);
  assert.equal(whereOf(finding("x", { line: null, changed: true }), true), "现在读不到这个文件");
});

test("what it did is only what its engine said", () => {
  assert.equal(lookedAt({ files: 9, commands: 4 }), "读了 9 个文件，自己跑了 4 条命令");
  assert.equal(lookedAt({ files: null, commands: 0 }), "没跑命令");
  assert.equal(lookedAt({ files: null, commands: null }), "");
  assert.deepEqual([30_000, 130_000, -5000].map(ms => spent("2026-01-01T00:00:00Z", Date.parse("2026-01-01T00:00:00Z") + ms)), ["不到 1 分钟", "2 分钟", "不到 1 分钟"]);
});

test("what has gone back to the Session is said to be being changed, not to have been changed since", () => {
  const review = { id: "r", state: "done" as const, by: { model: "m", name: "GPT" }, startedAt: "", endedAt: null, found: 2, open: 2, changedSince: 3, round: 1, rest: null };
  assert.deepEqual(prReview({ ...review, fixing: true }), { mark: "now", note: "在改，改完再审" });
  assert.equal(prReview({ ...review, fixing: false }).note, "审过以后，又改了 3 个文件");
});
