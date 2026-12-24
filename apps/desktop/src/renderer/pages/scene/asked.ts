/** 提交并创建 PR, asked of the agent: remembered while the window lives, so that another tab does not offer it again. What counts is what the
 * service says, a PR or a Turn under way: with neither, a little after the press or after the last Turn seen, it can be asked again. */
import { useEffect, useRef, useState } from "react";

/** When it was pressed, or a Turn that may be the one doing it was last seen. */
const asked = new Map<string, number>();
/** For the Turn to show as running. */
const grace = 30_000;

export function useAskedForPr(sessionId: string, working: boolean): [boolean, () => void] {
  const [, draw] = useState(0);
  const was = useRef(working);
  if (asked.has(sessionId) && (working || was.current)) asked.set(sessionId, Date.now());
  was.current = working;
  let at = asked.get(sessionId);
  if (at !== undefined && !working && Date.now() - at >= grace) { asked.delete(sessionId); at = undefined; }
  useEffect(() => {
    if (at === undefined || working) return;
    const timer = setTimeout(() => draw(count => count + 1), at + grace - Date.now());
    return () => clearTimeout(timer);
  }, [at, working]);
  return [at !== undefined, () => { asked.set(sessionId, Date.now()); draw(count => count + 1); }];
}
