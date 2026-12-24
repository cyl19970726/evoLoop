/** 提交并创建 PR, asked of the agent: remembered while the window lives, so that another tab does not offer it again. */
import { useState } from "react";

/** `before`: pressed while a Turn ran, which is not the one that will do it. */
type Phase = "before" | "waiting" | "running";
const asked = new Map<string, Phase>();

export function useAskedForPr(sessionId: string, working: boolean): [boolean, () => void] {
  const [, draw] = useState(0);
  const phase = asked.get(sessionId);
  // Forgotten once the Turn that came of it is over: without a PR by then it can be asked again.
  if (phase === "before" && !working) asked.set(sessionId, "waiting");
  else if (phase === "waiting" && working) asked.set(sessionId, "running");
  else if (phase === "running" && !working) asked.delete(sessionId);
  return [asked.has(sessionId), () => { asked.set(sessionId, working ? "before" : "waiting"); draw(count => count + 1); }];
}
