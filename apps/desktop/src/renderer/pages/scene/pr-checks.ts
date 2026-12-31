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
  if (state === "merged") return shown("合了", "done", [null, "done"]);
  if (state === "closed") return shown("关了", "quiet");
  if (!checks) return shown("开着", "running", [null, null], ["没读到", ""], "unsaid");
  if (!checks.at) return shown("开着", "running", [null, null], ["没读到", ""], checks.unread ? "unread" : "not_yet");
  const n = counted(checks), conflict = checks.conflict === "conflict";
  const wrong = wrongWords(n);
  const mark: Mark = n.failed ? "red" : !n.total ? null : n.pending ? "now" : n.passed === n.total ? "done" : null;
  const note = n.failed ? `${n.total} 项，${wrong}` : !n.total ? "" : n.pending ? "在跑" : mark ? `${n.total} 项都过了` : `${n.total} 项`;
  const say = (words: string, tone: Tone, merge: Mark = null, mergeNote = "", line: PrShown["line"] = null) =>
    // Not read this time: what was read stays, and nothing is said to be going on, or to be waited for, now.
    checks.unread ? shown("没读到", "quiet", [mark === "now" ? null : mark, conflict ? "red" : null], [mark === "now" ? "" : note, conflict ? "合不进去" : ""], "unread")
      : shown(words, tone, [mark, merge], [note, mergeNote], line);
  if (conflict) return say("有冲突", "failed", "red", "合不进去");
  if (n.failed) return say(wrong, "failed");
  if (!n.total) return say("还没开始", "quiet", null, "", "none_yet");
  if (n.pending) return say("在检查", "running");
  if (mark !== "done") return say("开着", "running");
  if (checks.conflict !== "none") return say("在看冲突", "running", "now", "", "conflict_unknown");
  return settled && checks.pushed ? say("等你", "yours", "yours", "等你") : say("都过了", "done");
}
