import { execFile } from "node:child_process";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { PULL_REQUEST_LIMITS, pullRequestNumberOf, type PullRequestCheck, type PullRequestSnapshot, type PullRequestSource, type PullRequestStatus, type PullRequestsView } from "@evoloop/contracts/pull-requests";
import type { PgPullRequests } from "@evoloop/adapter-postgres/chat-media";

const run = (file: string, args: string[], cwd: string, timeout = 20_000): Promise<string> => new Promise((resolve, reject) => {
  execFile(file, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } },
    (error, stdout, stderr) => error ? reject(new Error((stderr || error.message).toString().trim().slice(0, 300))) : resolve(stdout.toString()));
});
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
const str = (v: unknown): string => typeof v === "string" ? v : "";

/** Maps one `statusCheckRollup` entry of `gh pr view --json` (a check run or a commit status) to a check. */
export function checkOf(raw: unknown): PullRequestCheck {
  const c = obj(raw);
  if (c.__typename === "StatusContext" || "context" in c) {
    const state = str(c.state).toUpperCase();
    return { name: str(c.context) || "status", detailsUrl: str(c.targetUrl) || null,
      status: state === "SUCCESS" ? "success" : state === "FAILURE" || state === "ERROR" ? "failure" : "pending" };
  }
  const status = str(c.status).toUpperCase(), conclusion = str(c.conclusion).toUpperCase();
  const mapped = status !== "COMPLETED" ? "pending" : conclusion === "SUCCESS" ? "success" : conclusion === "SKIPPED" || conclusion === "NEUTRAL" ? "skipped" :
    conclusion === "CANCELLED" ? "cancelled" : "failure";
  return { name: str(c.name) || "check", detailsUrl: str(c.detailsUrl) || null, status: mapped };
}
/** What `gh pr view --json` says of a pull request, without the logs of its failed checks. */
export function snapshotOf(number: number, raw: unknown): PullRequestSnapshot {
  const j = obj(raw), state = str(j.state).toUpperCase();
  return { number, title: str(j.title), url: str(j.url), state: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open", mergedAt: str(j.mergedAt) || null,
    headBranch: str(j.headRefName), baseBranch: str(j.baseRefName), headSha: str(j.headRefOid),
    commitCount: Array.isArray(j.commits) ? j.commits.length : 0, checks: (Array.isArray(j.statusCheckRollup) ? j.statusCheckRollup : []).map(checkOf) };
}
export function tailLines(text: string): string[] {
  let lines = text.split("\n").map(l => l.replace(/\u001b\[[0-9;]*m/g, "").replace(/^\S+\t\S+\t\S+\s/, "").trimEnd().slice(0, PULL_REQUEST_LIMITS.lineChars)).filter(Boolean).slice(-PULL_REQUEST_LIMITS.logLines);
  while (lines.join("\n").length > PULL_REQUEST_LIMITS.logBytes && lines.length > 1) lines = lines.slice(1);
  return lines;
}

/** Reads a PR with the `gh` CLI inside the project's repository directory; only the coordinator runs it, with a fixed argument list. */
export class GhPullRequestSource implements PullRequestSource {
  async read(repoRoot: string, number: number): Promise<PullRequestSnapshot> {
    const out = await run("gh", ["pr", "view", String(number), "--json", "number,title,url,state,mergedAt,headRefName,baseRefName,headRefOid,commits,statusCheckRollup"], repoRoot);
    const j = obj(JSON.parse(out));
    const snapshot = snapshotOf(number, j), { checks } = snapshot;
    // Log tails only for failed checks, from at most three distinct runs.
    const seen = new Set<string>();
    for (const check of checks) {
      if (check.status !== "failure" || seen.size >= 3) continue;
      const id = /\/actions\/runs\/(\d+)/.exec(check.detailsUrl ?? "")?.[1];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      try { check.logTail = tailLines(await run("gh", ["run", "view", id, "--log-failed"], repoRoot, 30_000)); } catch { /* the check is still reported without a log */ }
    }
    return snapshot;
  }
}

export interface PullRequestServiceDeps {
  store: PgPullRequests; source: PullRequestSource; now?: () => number;
  /** False: nothing read could be kept, so the last snapshot is given, and said to be old. */
  canWrite: () => boolean;
  /** Repository directories registered for the project (first one is read). */
  roots: (projectId: string) => string[];
  /** `repositories` was wrong when the service started: what is registered is not known, which is not "nothing is". */
  repositoriesClosed?: boolean;
  /** Throws unless the principal may read this Task. */
  mayReadTask: (principal: Principal, projectId: string, taskId: string) => Promise<unknown>;
}
/** At most this many `gh` reads run at once, and at most this many wait; a busier moment answers with the last snapshot instead of queueing without end. */
const MAX_READS = 2, MAX_WAITING = 20;
export class PullRequestService {
  private readonly inflight = new Map<string, Promise<PullRequestStatus>>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly deps: PullRequestServiceDeps) {}
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_READS) {
      if (this.waiting.length >= MAX_WAITING) throw new DomainError("PR_STATUS_BUSY", "读 PR 状态的请求太多，稍后再试");
      await new Promise<void>(resolve => this.waiting.push(resolve));
    } else this.running++;
    try { return await fn(); } finally { const next = this.waiting.shift(); if (next) next(); else this.running--; }
  }
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** The status of one PR; a snapshot younger than the freshness window is returned as is, an older one is read again (one read at a time). */
  async status(projectId: string, number: number, force = false): Promise<PullRequestStatus> {
    const key = `${projectId}:${number}`;
    const stored = await this.deps.store.get(projectId, number);
    const age = stored ? this.now() - Date.parse(stored.fetchedAt) : Infinity;
    const window = stored?.snapshot && stored.snapshot.state !== "open" ? PULL_REQUEST_LIMITS.terminalFreshMs : PULL_REQUEST_LIMITS.freshMs;
    if (stored && !force && age < window) return { number, snapshot: stored.snapshot, fetchedAt: stored.fetchedAt, stale: !!stored.error, error: stored.error };
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.refresh(projectId, number).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }
  private async refresh(projectId: string, number: number): Promise<PullRequestStatus> {
    const root = this.deps.roots(projectId)[0];
    const before = await this.deps.store.get(projectId, number);
    if (!root) {
      const error = this.deps.repositoriesClosed ? "配置里 repositories 这一段写错了，读不到 PR 状态；改好以后重启服务再看" : "这个项目没有登记仓库，读不到 PR 状态";
      return { number, snapshot: before?.snapshot ?? null, fetchedAt: before?.fetchedAt ?? new Date(this.now()).toISOString(), stale: true, error };
    }
    if (!this.deps.canWrite())
      return { number, snapshot: before?.snapshot ?? null, fetchedAt: before?.fetchedAt ?? new Date(this.now()).toISOString(), stale: true, error: "这个服务现在不能写，没有去读新的 PR 状态" };
    try {
      const snapshot = await this.slot(() => this.deps.source.read(root, number));
      await this.deps.store.saveSnapshot(projectId, number, snapshot);
      return { number, snapshot, fetchedAt: new Date(this.now()).toISOString(), stale: false, error: null };
    } catch (e) {
      if (e instanceof DomainError && e.code === "PR_STATUS_BUSY")
        return { number, snapshot: before?.snapshot ?? null, fetchedAt: before?.fetchedAt ?? new Date(this.now()).toISOString(), stale: true, error: e.message };
      const error = `读取 PR #${number} 失败：${e instanceof Error ? e.message : String(e)}`;
      await this.deps.store.saveError(projectId, number, error);
      const after = await this.deps.store.get(projectId, number);
      return { number, snapshot: after?.snapshot ?? null, fetchedAt: after?.fetchedAt ?? new Date(this.now()).toISOString(), stale: true, error };
    }
  }
  private async view(projectId: string, refs: string[], noneNote: string): Promise<PullRequestsView> {
    const numbers = [...new Set(refs.map(pullRequestNumberOf).filter((n): n is number => n !== null))].slice(0, 10);
    const items = await Promise.all(numbers.map(n => this.status(projectId, n)));
    return { projectId, items, note: numbers.length ? null : noneNote };
  }
  async forTask(principal: Principal, projectId: string, taskId: string): Promise<PullRequestsView> {
    await this.deps.mayReadTask(principal, projectId, taskId);
    return this.view(projectId, await this.deps.store.refsForTask(projectId, taskId), "这个任务的交付里没有写明 PR 号（…/pull/N）");
  }
  async forSession(principal: Principal, projectId: string, sessionId: string): Promise<PullRequestsView> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "读取这个 Session 相关的 PR 需要它的 Session 权限");
    return this.view(projectId, await this.deps.store.refsForSession(projectId, sessionId), "这个 Session 做过的任务的交付里没有写明 PR 号（…/pull/N）");
  }
  /** One pull request by number: only a number some delivery of the project names. Any other number answers NOT_FOUND without asking the host or storing a row. */
  async one(principal: Principal, projectId: string, number: number): Promise<PullRequestStatus> {
    if (!hasPermission(principal, projectId, "task"))
      throw new DomainError("FORBIDDEN", "读取 PR 状态需要任务权限");
    const known = new Set((await this.deps.store.refsForProject(projectId)).map(pullRequestNumberOf).filter((n): n is number => n !== null));
    if (!known.has(number)) throw new DomainError("NOT_FOUND", `这个项目的交付里没有写明 PR #${number}`);
    return this.status(projectId, number);
  }
}
