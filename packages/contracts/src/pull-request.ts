/** Canonical PR address used by fixed deliveries and by the standalone merge gate. */
export function pullRequestUrl(ref: string): string | null {
  const address = ref.trim().split(/[?#]/, 1)[0]!;
  const match = /^(https?:\/\/[\w.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*)(?:\/(?:files|changes|commits)(?:\/[0-9a-f]{40})?)?\/?$/i.exec(address);
  if (!match || !URL.canParse(match[1]!)) return null;
  const parsed = new URL(match[1]!);
  if (!/^\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/i.test(parsed.pathname)) return null;
  return parsed.href.toLowerCase();
}

export function pullRequestBinding(deliveries: readonly {artifactRef: string; artifactRevision: string; technicalResult?: string}[]) {
  const urls = new Set<string>();
  let unresolved = false;
  for (const delivery of deliveries) {
    const url = pullRequestUrl(delivery.artifactRef);
    if (url) {
      urls.add(url);
    } else if (delivery.technicalResult === "passed") {
      unresolved = true;
    }
  }
  const problem = urls.size > 1 ? "历史交付指向不同的仓库或 PR，须核对任务绑定。" :
    unresolved ? "历史交付缺少可核对的仓库或 PR 地址，须核对任务绑定。" : null;
  return {url: urls.values().next().value ?? null, conflict: urls.size > 1, problem};
}
