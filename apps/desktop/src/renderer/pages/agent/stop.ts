/** What can be done about a stop, and what is said about it. The words for why are the service's wherever it gives them. */
import type { StopState } from "../../../shared/waiting";
export { stopState, type StopState } from "../../../shared/waiting";

export const outdated = "服务版本旧，这里没法让它接着做，请先升级服务";

/** The line above the box. `why`: the service's sentence, or null when it gives none. */
export function stopLine(name: string, state: StopState, why: string | null, halfDone: boolean, plan: string): string {
  // Their own stop: the card above names who stopped it, so this says only what to do.
  if (state === "words") return `说一句就接着做${plan}。`;
  // The service's sentence may begin with the agent already: "它停住了" is not said after its name a second time.
  const stopped = !why ? `${name}停住了。` : why.startsWith("它") ? name + why.slice(1) : name === "它" ? why : `${name}：${why}`;
  if (state === "provider") return `${why ? stopped : `${name}停住了：模型额度或登录暂停着，现在放不了。`}现在发的话先排着。`;
  if (state === "unreleasable") return `${stopped}现在发的话先排着。`;
  if (state === "outdated") return `${name}停住了。${outdated}。现在发的话先排着。`;
  if (state === "stuck") return `${stopped}上一步可能已经做了一半，核对清楚以后才能让它接着做。现在发的话先排着。`;
  if (state === "unpermitted") return `${stopped}现在发的话先排着。要统筹来点“让它接着做”。`;
  return `${stopped}${halfDone ? "上一步可能已经做了一半。" : ""}${plan}`;
}
