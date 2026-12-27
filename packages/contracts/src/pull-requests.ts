export type PullRequestState = "open" | "merged" | "closed";
export type PullRequestCheckStatus = "pending" | "success" | "failure" | "skipped" | "cancelled";
export interface PullRequestCheck { name: string; status: PullRequestCheckStatus; detailsUrl: string | null; logTail?: string[] }
export interface PullRequestSnapshot {
  number: number; title: string; url: string; state: PullRequestState;
  /** When it was merged (UTC); null: it is not, or it was read before this was kept. */
  mergedAt: string | null;
  headBranch: string; baseBranch: string; headSha: string; commitCount: number; checks: PullRequestCheck[];
}
export interface PullRequestStatus {
  number: number; snapshot: PullRequestSnapshot | null;
  fetchedAt: string;
  /** True when the last read failed and `snapshot` is the previous one (or none). */
  stale: boolean; error: string | null;
}
/** The repository host behind PR status; the coordinator supplies a real reader, tests supply a fake. */
export interface PullRequestSource {
  read(repoRoot: string, number: number): Promise<PullRequestSnapshot>;
}
export const PULL_REQUEST_LIMITS = { freshMs: 15_000, terminalFreshMs: 10 * 60_000, logLines: 40, lineChars: 300, logBytes: 8 * 1024 } as const;
/** The PR number a Delivery artifact names (`…/pull/483`, `…/pull/483/files` or `#483`), or null. */
export function pullRequestNumberOf(artifactRef: string): number | null {
  const match = /\/pull\/(\d{1,9})(?:[/?#]|$)/.exec(artifactRef) ?? /^#(\d{1,9})$/.exec(artifactRef.trim());
  return match ? Number(match[1]) : null;
}
export interface PullRequestsView { projectId: string; items: PullRequestStatus[]; note: string | null }
