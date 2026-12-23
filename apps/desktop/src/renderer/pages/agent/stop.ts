/** What can be done about a stop, and what is said about it. The words for why are the service's wherever it gives them. */
export type StopState = "provider" | "stuck" | "outdated" | "unreleasable" | "unpermitted" | "ready";

/** `code`: what the service answers to words said straight into the Session. Quota or login paused (`PROVIDER_HELD`) is not a thing a release ends. */
export function stopState(code: string | null, causeState: string | null, mayRelease: boolean | undefined, canRelease?: boolean | null): StopState {
  if (code === "PROVIDER_HELD") return "provider";
  // The service refuses to release over an outcome nobody knows.
  if (causeState === "unknown") return "stuck";
  if (canRelease === null) return "outdated";
  // A release is offered only on the service's word that it would do something: it may recover by itself, or that word was not read.
  if (canRelease !== true) return "unreleasable";
  return mayRelease === false ? "unpermitted" : "ready";
}

export const outdated = "服务版本旧，这里没法让它接着做，请先升级服务";

/** The line above the box. `why`: the service's sentence, or null when it gives none. */
export function stopLine(name: string, state: StopState, why: string | null, halfDone: boolean, plan: string): string {
  const stopped = why ? `${name}：${why}` : `${name}停住了。`;
  if (state === "provider") return `${why ? stopped : `${name}停住了：模型额度或登录暂停着，现在放不了。`}现在发的话先排着。`;
  if (state === "unreleasable") return `${stopped}现在发的话先排着。`;
  if (state === "outdated") return `${name}停住了。${outdated}。现在发的话先排着。`;
  if (state === "stuck") return `${stopped}上一步可能已经做了一半，核对清楚以后才能让它接着做。现在发的话先排着。`;
  if (state === "unpermitted") return `${stopped}现在发的话先排着。要统筹来点“让它接着做”。`;
  return `${stopped}${halfDone ? "上一步可能已经做了一半。" : ""}${plan}`;
}
