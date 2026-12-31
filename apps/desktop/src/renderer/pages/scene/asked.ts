/** 提交并创建 PR, asked of the agent: remembered while the window lives, so that another tab does not offer it again. What counts is what the
 * service says, a PR, a Turn under way, or that no PR was made: with none of them, a little after the press or after the last Turn seen, it can
 * be asked again. */
import { useEffect, useRef, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";

/** The Sessions whose commit was last asked for in order to end them: what did not get through is then gone on with from the box, not said again. */
export const committedToEnd = new Set<string>();
/** When it was pressed, or a Turn that may be the one doing it was last seen. */
const asked = new Map<string, number>();
/** What the Session was at when it was pressed: a failure read at that version is from before the press. And whether a pull request was open
 * then: it is not by being there that such a press is known to be over. */
const pressedAt = new Map<string, { version: number; open: boolean }>();
/** For the Turn to show as running. */
const grace = 30_000;
/** Every place on the page that shows the button: a press in one is seen in all. */
const shown = new Set<() => void>();

/** The service's words for a pull request that was not made, or not brought up to date, or not found. */
const failed = /^(没建成 PR|PR 没更新成|推上去了|还不知道 PR)/;
/** All it says of one after being asked: those, and that it is there with files left beside it. */
const spoken = /^(没建成 PR|PR 没更新成|推上去了|还不知道 PR|PR 开好了)/;

/**
 * What the button says. A pull request that was not made, or one that is there and was not brought up to date, is told only by the service's
 * words for it (own-sessions, `没建成 PR：…`, `PR 没更新成：…`, `还不知道 PR …` while GitHub does not answer, and `推上去了，但…` for one that was not found after the push); then it can be
 * pressed again at once, though the files are all committed and the last press is still remembered.
 */
export function prButton(own: Pick<OwnSession, "problem" | "version">, sent: boolean, pressed: number | undefined): { words: string; off: boolean; again: boolean } {
  const again = failed.test(own.problem ?? "") && !(sent && own.version === pressed);
  return again ? { words: "再试", off: false, again } : sent ? { words: "已经让它去做", off: true, again } : { words: "提交并创建 PR", off: false, again };
}

/**
 * Whether it is offered beside what is there: not with one open; with something to commit; once it was asked for here, so that the button does
 * not vanish while nothing says yet what became of it; or to ask again for one that was not made. After one was merged or closed, only a press
 * that still stands (`sent`) counts: an earlier one was for that.
 */
export const offersPr = (own: Pick<OwnSession, "mode" | "pullRequest" | "changes">, sent: boolean, pressed: boolean, again: boolean): boolean =>
  own.pullRequest?.state !== "open" && (own.mode === "branch_new" || own.mode === "branch_existing") && (!!own.changes?.files || sent || again || (pressed && !own.pullRequest));

/** Commits made here that the open pull request does not have, where the service says so (`checks.unpushed`; a service from before gives no such field). Not while
 * the Session works or is putting something right: what it has just committed it may be about to push. Nor where its working directory cannot be read: nothing
 * could push from there. */
export const unpushedOf = (own: Pick<OwnSession, "activity" | "pullRequest" | "checks" | "changes" | "pullRequestFix">): boolean =>
  own.activity !== "working" && own.pullRequest?.state === "open" && !!own.changes && !(own.pullRequestFix && own.pullRequestFix.state !== "over")
    && !!(own.checks as { unpushed?: true } | null | undefined)?.unpushed;

/** What the foot of 改动 says of the pull request once one was asked for: being made, not made or not brought up to date, all in it, or
 * files that are not. Null before that, and after one was merged or closed: there is only the button then. */
export type Request =
  | { at: "opening" }
  /** `stale`: one is there without what was to go into it. */
  | { at: "not_done"; unknown: boolean; stale: boolean; words: string }
  | { at: "in" }
  /** All is committed, and not all of that is on it. */
  | { at: "unpushed" }
  | { at: "changed"; files: number; left: boolean };

export function requestAt(own: Pick<OwnSession, "mode" | "pullRequest" | "changes" | "problem" | "activity" | "checks" | "pullRequestFix">, sent: boolean, again: boolean): Request | null {
  if (own.mode !== "branch_new" && own.mode !== "branch_existing") return null;
  const problem = own.problem ?? "", open = own.pullRequest?.state === "open";
  // Pushed and then changed, with the pull request there: news of the files, not of something that failed.
  if (again && !(open && problem.startsWith("推上去了，但后来又改了"))) return { at: "not_done", unknown: problem.startsWith("还不知道"), stale: problem.startsWith("PR 没更新成"), words: problem.replace(/^(没建成 PR|PR 没更新成)：/, "") };
  if (sent) return { at: "opening" };
  if (!open || !own.changes) return null;
  return own.changes.files ? { at: "changed", files: own.changes.files, left: problem.startsWith("PR 开好了") } : unpushedOf(own) ? { at: "unpushed" } : { at: "in" };
}

/** What is read of the Session to tell whether a press is over. */
type Seen = Pick<OwnSession, "activity" | "pullRequest" | "changes" | "problem" | "version">;
/**
 * The press is over, and what is at work afterwards is something else: the service has said since how it went; or, where no pull request was open
 * at the press, one is there with nothing left to commit. With one open at the press nothing tells that it was brought up to date, so it stands
 * until the grace is over.
 */
const over = (own: Seen, press: { version: number; open: boolean }): boolean => own.activity !== "working" && own.version !== press.version
  && (spoken.test(own.problem ?? "") || !press.open && own.pullRequest?.state === "open" && own.changes?.files === 0);

/** Whether it was asked for and still stands as asked; how to ask; and, once it was ever asked here, the version the Session was at then. */
export function useAskedForPr(sessionId: string, own: Seen | null | undefined): [boolean, (at: Seen) => void, number | undefined] {
  const [, draw] = useState(0);
  const working = own?.activity === "working";
  const was = useRef(working);
  if (asked.has(sessionId) && (working || was.current)) asked.set(sessionId, Date.now());
  was.current = working;
  let at = asked.get(sessionId);
  const press = pressedAt.get(sessionId);
  if (at !== undefined && !working && (Date.now() - at >= grace || !!own && !!press && over(own, press))) { asked.delete(sessionId); at = undefined; }
  useEffect(() => {
    const redraw = () => draw(count => count + 1);
    shown.add(redraw);
    return () => { shown.delete(redraw); };
  }, []);
  useEffect(() => {
    if (at === undefined || working) return;
    const timer = setTimeout(() => draw(count => count + 1), at + grace - Date.now());
    return () => clearTimeout(timer);
  }, [at, working]);
  return [at !== undefined, seen => { committedToEnd.delete(sessionId); asked.set(sessionId, Date.now()); pressedAt.set(sessionId, { version: seen.version, open: seen.pullRequest?.state === "open" }); shown.forEach(redraw => redraw()); }, pressedAt.get(sessionId)?.version];
}
