/** 提交并创建 PR, asked of the agent: remembered while the window lives, so that another tab does not offer it again. What counts is what the
 * service says, a PR, a Turn under way, or that no PR was made: with none of them, a little after the press or after the last Turn seen, it can
 * be asked again. */
import { useEffect, useRef, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";

/** The Sessions whose commit was last asked for in order to end them: what did not get through is then gone on with from the box, not said again. */
export const committedToEnd = new Set<string>();
/** When it was pressed, or a Turn that may be the one doing it was last seen. */
const asked = new Map<string, number>();
/** What the Session was at when it was pressed: a failure read at that version is from before the press. */
const pressedAt = new Map<string, number>();
/** For the Turn to show as running. */
const grace = 30_000;
/** Every place on the page that shows the button: a press in one is seen in all. */
const shown = new Set<() => void>();

/**
 * What the button says. A pull request that was not made, or one that is there and was not brought up to date, is told only by the service's
 * words for it (own-sessions, `没建成 PR：…`, `PR 没更新成：…`, `还不知道 PR …` while GitHub does not answer, and `推上去了，但…` for one that was not found after the push); then it can be
 * pressed again at once, though the files are all committed and the last press is still remembered.
 */
export function prButton(own: Pick<OwnSession, "problem" | "version">, sent: boolean, pressed: number | undefined): { words: string; off: boolean; again: boolean } {
  const again = /^(没建成 PR|PR 没更新成|推上去了|还不知道 PR)/.test(own.problem ?? "") && !(sent && own.version === pressed);
  return again ? { words: "再试一次", off: false, again } : sent ? { words: "已经让它去做", off: true, again } : { words: "提交并创建 PR", off: false, again };
}

/**
 * Whether it is offered beside what is there: not with one open; with something to commit; once it was asked for here, so that the button does
 * not vanish while nothing says yet what became of it; or to ask again for one that was not made. After one was merged or closed, only a press
 * that still stands (`sent`) counts: an earlier one was for that.
 */
export const offersPr = (own: Pick<OwnSession, "mode" | "pullRequest" | "changes">, sent: boolean, pressed: boolean, again: boolean): boolean =>
  own.pullRequest?.state !== "open" && (own.mode === "branch_new" || own.mode === "branch_existing") && (!!own.changes?.files || sent || again || (pressed && !own.pullRequest));

/** Whether it was asked for and still stands as asked; how to ask; and, once it was ever asked here, the version the Session was at then. */
export function useAskedForPr(sessionId: string, working: boolean): [boolean, (version: number) => void, number | undefined] {
  const [, draw] = useState(0);
  const was = useRef(working);
  if (asked.has(sessionId) && (working || was.current)) asked.set(sessionId, Date.now());
  was.current = working;
  let at = asked.get(sessionId);
  if (at !== undefined && !working && Date.now() - at >= grace) { asked.delete(sessionId); at = undefined; }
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
  return [at !== undefined, version => { committedToEnd.delete(sessionId); asked.set(sessionId, Date.now()); pressedAt.set(sessionId, version); shown.forEach(redraw => redraw()); }, pressedAt.get(sessionId)];
}
