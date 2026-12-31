/** What the PR tab says of the pull request's checks and of its conflicts (canvas board 146). What the service has not said is not guessed at. */
import type { OwnSession, OwnSessionChecks } from "@evoloop/contracts/own-sessions";

type Item = OwnSessionChecks["items"][number];
/** Cancelled is not passed; skipped is. */
export const failed = (item: Item): boolean => item.status === "failure" || item.status === "cancelled";
export const passed = (item: Item): boolean => item.status === "success" || item.status === "skipped";

export interface Counted {
  total: number; failed: number; pending: number;
  /** There may be more of those than were listed. */
  atLeast: boolean;
  /** Null: not known, for some of the ones that are not listed may be others. */
  passed: number | null;
}
/** The service lists the worst first and only counts what it leaves out: once one that passed is listed, all it left out passed too. */
export function counted({ items, more }: Pick<OwnSessionChecks, "items" | "more">): Counted {
  const rest = more > 0 && !(items.length && passed(items.at(-1)!)), good = items.filter(passed).length;
  return { total: items.length + more, failed: items.filter(failed).length, pending: items.filter(item => item.status === "pending").length,
    atLeast: rest && items.every(failed), passed: rest ? null : good + more };
}

/** The line of a log that says what failed, where one stands out: the list of the failed tests, else the first that reads as an error. -1: none does, and the end of it is what there is to see. */
export function tellingLine(lines: readonly string[]): number {
  const named = lines.findLastIndex(line => /^\W*failing tests:\s*$/i.test(line));
  if (named >= 0) return named;
  // That a step ended with an exit code says nothing of why.
  return lines.findIndex(line => /\b\w*Error(\s\[\w+\])?:|\berror TS\d+|^\s*(error\b|not ok\b|FAIL\b|red: |[✖✕×]\s)/.test(line) && !line.includes("Process completed with exit code"));
}

/** How many did not pass, in the words every place says it in. */
export const wrongWords = (n: Counted): string => `${n.atLeast ? "至少 " : ""}${n.failed} 项没过`;

/** null: not come to, or not known. */
export type Mark = "done" | "now" | "red" | "yours" | null;
export type Tone = "running" | "yours" | "done" | "failed" | "quiet";
export interface PrShown {
  words: string; tone: Tone;
  /** 检查, 合进主线. */
  marks: [Mark, Mark];
  notes: [string, string];
  /** What stands in a line of its own: nothing begun; whether it conflicts still being worked out; not read, or never read since the service was started. */
  line: "none_yet" | "conflict_unknown" | "unread" | "not_yet" | "unsaid" | null;
}

/**
 * `settled`: all that was committed is on the pull request, nothing is left uncommitted and nobody is at work on it.
 * Without that, all passed with no conflict is said as just that, not as the person's turn: a merge would leave
 * something behind.
 */
export function prShown(state: "open" | "merged" | "closed", checks: OwnSession["checks"], settled: boolean): PrShown {
  const shown = (words: string, tone: Tone, marks: PrShown["marks"] = [null, null], notes: PrShown["notes"] = ["", ""], line: PrShown["line"] = null): PrShown => ({ words, tone, marks, notes, line });
  if (state === "merged") {
    // As read when it was found merged, and nothing is asked after that: said only of what was settled by then.
    const n = checks?.at && !checks.unread ? counted(checks) : null;
    const mark: Mark = !n ? null : n.failed ? "red" : n.total && n.passed === n.total ? "done" : null;
    return shown("合了", "done", [mark, "done"], [!mark ? "" : mark === "red" ? `${n!.total} 项，${wrongWords(n!)}` : `${n!.total} 项都过了`, ""]);
  }
  if (state === "closed") return shown("关了", "quiet");
  if (!checks) return shown("开着", "running", [null, null], ["没读到", ""], "unsaid");
  if (!checks.at) return shown("开着", "running", [null, null], ["没读到", ""], checks.unread ? "unread" : "not_yet");
  const n = counted(checks), conflict = checks.conflict === "conflict";
  const wrong = wrongWords(n);
  const mark: Mark = n.failed ? "red" : !n.total ? null : n.pending ? "now" : n.passed === n.total ? "done" : null;
  const note = n.failed ? `${n.total} 项，${wrong}` : !n.total ? "" : n.pending ? "在跑" : mark ? `${n.total} 项都过了` : `${n.total} 项`;
  // A draft is not merged whatever else stands: 合进主线 says so under an empty ring, and 草稿 takes the place of the words that read
  // as on the way there. What is wrong is still said first, and a conflict is what that station tells of.
  const draft = checks.draft && !conflict;
  const say = (words: string, tone: Tone, merge: Mark = null, mergeNote = "", line: PrShown["line"] = null) => {
    // Not read this time: what was read stays, and nothing is said to be going on, or to be waited for, now.
    if (checks.unread) return shown("没读到", "quiet", [mark === "now" ? null : mark, conflict ? "red" : null], [mark === "now" ? "" : note, conflict ? "合不进去" : draft ? "还是草稿" : ""], "unread");
    if (!draft) return shown(words, tone, [mark, merge], [note, mergeNote], line);
    return shown(tone === "failed" ? words : "草稿", tone === "failed" ? tone : "quiet", [mark, null], [note, "还是草稿"], line);
  };
  if (conflict) return say("有冲突", "failed", "red", "合不进去");
  if (n.failed) return say(wrong, "failed");
  if (!n.total) return say("还没开始", "quiet", null, "", "none_yet");
  if (n.pending) return say("在检查", "running");
  if (mark !== "done") return say("开着", "running");
  if (checks.conflict !== "none") return say("在看冲突", "running", "now", "", "conflict_unknown");
  return settled && checks.pushed ? say("等你", "yours", "yours", "等你") : say("都过了", "done");
}

/** Why a Session asked to put its pull request right goes no further by itself, in the words said of it. */
const fixRest = { unchanged: "它没推新的", stopped: "停下了，没再往下修", failed: "改到一半断了", limit: "检查跑了三遍还没过，你来定", gone: "没再往下修",
  unseen: "推上去 15 分钟了，检查没开始" } as const;

/** What was asked of the Session about what is wrong with its pull request, and what can be asked now (board 146). */
export interface FixShown {
  /** Said on a line of its own, with what goes with it; `going`: something still comes by itself, and can be stopped. */
  words: string | null; under: string | null; going: boolean;
  /** It is at it and has pushed nothing yet: that is how the pull request stands, whatever GitHub says of the commit before. */
  changing: boolean;
  /** It came to nothing more by itself and something is still wrong: the owner's turn. */
  yours: boolean;
  /** What can be had put right, and why not now. */
  offer: "checks" | "conflict" | null; still: string | null;
}
/** Null: nothing of it here, which is also so with a service that cannot do it: it gives no such field. `stopping`: 停下 was pressed here, and it is still at the one. */
export function fixShown(own: OwnSession, stopping = false): FixShown | null {
  const fix = own.pullRequestFix, checks = own.checks;
  if (fix === undefined || own.pullRequest?.state !== "open" || own.state === "ended") return null;
  const conflict = checks?.conflict === "conflict", read = checks?.at ? counted(checks) : null, wrong = read?.failed ?? 0, going = !!fix && fix.state !== "over";
  // It may push before its Turn is over: the service then says of which commit, and that one is waited for like any pushed one.
  const changing = going && fix.state === "changing" && !fix.head;
  let words: string | null = null;
  if (changing) words = fix.what === "conflict" ? "在解决冲突" : "在修，修完推上去再检查";
  // The third run is the last: nothing is sent to it again after that.
  else if (going && fix.what === "conflict") words = conflict ? fix.round < 3 ? "还有冲突，它停下来就再发给它" : "还有冲突"
    : checks?.conflict === "none" && !checks.unread && checks.head === fix.head ? null : "推上去了，在看还有没有冲突";
  // What GitHub has said of that commit since is not waited for any more. All passed: the service looks once more before it says so.
  else if (going) words = !read || checks!.head !== fix.head || !read.total || read.pending ? "推上去了，在等检查" : wrong ? fix.round < 3 ? "还没过，它停下来就再发给它" : "还没过" : null;
  else if (stopping && fix?.rest === "stopped") words = "这一遍做完就停";
  // Why it stopped is said while what it was about is still so; that no check began, while none has.
  else if (fix?.rest && (fix.rest === "unseen" ? !read?.total : fix.what === "conflict" ? conflict : wrong > 0)) {
    words = fix.rest === "limit" && fix.what === "conflict" ? "解决了三遍还有冲突，你来定" : fixRest[fix.rest];
  }
  return { words, going, changing, yours: !going && fix?.rest === "limit" && words !== null, under: going && words && fix.what === "checks" ? `检查第 ${fix.round} 遍，最多 3 遍` : null,
    offer: going || !checks?.at || checks.unread ? null : conflict ? "conflict" : wrong ? "checks" : null,
    still: own.state === "kept" ? "这个会话先留着了，接回来再让它修。" : own.state !== "open" ? "这个会话现在不能接着干。" : own.activity === "working" ? "它还在干活，停下来再让它修。" : null };
}
