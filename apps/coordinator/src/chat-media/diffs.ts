import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import type { RuntimeEvent } from "@evoloop/contracts/runtime";
import { TURN_DIFF_LIMITS, type TurnDiffChange, type TurnDiffFile, type TurnDiffRead, type TurnDiffSummary } from "@evoloop/contracts/turn-diffs";
import type { PgTurnDiffs } from "@evoloop/adapter-postgres/chat-media";

/**
 * Splits one aggregated unified diff into files and counts added/removed lines over the FULL text before anything is cut, so the counts
 * stay right when a patch is dropped for size. Handles `diff --git` blocks and plain `---`/`+++` blocks.
 */
export function parseTurnDiff(diff: string): { summary: TurnDiffSummary; files: TurnDiffFile[] } {
  const lines = diff.split("\n");
  type Block = { path: string; change: TurnDiffChange; added: number; removed: number; lines: string[]; inHunk: boolean };
  const blocks: Block[] = [];
  let cur: Block | null = null;
  const open = (path: string): Block => { const b: Block = { path, change: "update", added: 0, removed: 0, lines: [], inHunk: false }; blocks.push(b); return b; };
  const cleanPath = (p: string) => p.replace(/^"|"$/g, "").replace(/^[ab]\//, "");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const git = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
    if (git) { cur = open(git[2]!); cur.lines.push(line); continue; }
    // A plain (non-git) file header: `---`, `+++`, then a hunk. Inside a hunk a removed line such as `-- x` never has that shape.
    if ((!cur || cur.inHunk) && line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") && lines[i + 2]?.startsWith("@@")) {
      const from = cleanPath(line.slice(4).split("\t")[0]!), to = cleanPath(lines[i + 1]!.slice(4).split("\t")[0]!);
      cur = open(to === "/dev/null" ? from : to);
      if (from === "/dev/null") cur.change = "add"; else if (to === "/dev/null") cur.change = "delete";
      cur.lines.push(line);
      continue;
    }
    if (!cur) continue;
    const b = cur;
    if (!b.inHunk) {
      if (line.startsWith("new file mode") || line.startsWith("--- /dev/null")) b.change = "add";
      else if (line.startsWith("deleted file mode") || line.startsWith("+++ /dev/null")) b.change = "delete";
      else if (line.startsWith("rename from") || line.startsWith("similarity index")) { if (b.change === "update") b.change = "rename"; }
      else if (line.startsWith("@@")) b.inHunk = true;
      b.lines.push(line);
      continue;
    }
    if (line.startsWith("@@")) { b.lines.push(line); continue; }
    if (line.startsWith("+")) b.added++; else if (line.startsWith("-")) b.removed++;
    b.lines.push(line);
  }
  let total = 0, truncated = blocks.length > TURN_DIFF_LIMITS.files;
  const files: TurnDiffFile[] = [];
  for (const b of blocks.slice(0, TURN_DIFF_LIMITS.files)) {
    const patch = b.lines.join("\n").replace(/\n+$/, "");
    const size = Buffer.byteLength(patch);
    const keep = size <= TURN_DIFF_LIMITS.patchBytes && total + size <= TURN_DIFF_LIMITS.turnBytes;
    if (keep) total += size; else truncated = true;
    files.push({ path: b.path, change: b.change, added: b.added, removed: b.removed, patch: keep ? patch : null, patchTruncated: !keep });
  }
  const all = blocks.reduce((n, b) => ({ a: n.a + b.added, r: n.r + b.removed }), { a: 0, r: 0 });
  return { summary: { filesChanged: blocks.length, added: all.a, removed: all.r, truncated }, files };
}

interface Pending { diff: string; timer: ReturnType<typeof setTimeout> | null }
const FLUSH_MS = 1500;
export class TurnDiffService {
  private readonly pending = new Map<string, Pending & { projectId: string; sessionId: string; turnId: string }>();
  private inflight = Promise.resolve();
  constructor(private readonly deps: { store: PgTurnDiffs; uow: UnitOfWork; log?: (message: string) => void; flushMs?: number }) {}

  /** Diffs of Sessions closed longer than `closedDays` ago are removed; the timeline then shows those Turns without a change summary. */
  async sweep(closedDays: number): Promise<number> { return this.deps.store.expire(closedDays); }

  onRuntimeEvent(event: RuntimeEvent): void {
    if (!event.projectId || !event.sessionId) return;
    const projectId = event.projectId, sessionId = event.sessionId;
    const params = event.params && typeof event.params === "object" ? event.params as Record<string, unknown> : {};
    const turnId = event.turnId ?? (typeof params.turnId === "string" ? params.turnId : null);
    if (!turnId) return;
    const key = `${projectId}:${sessionId}:${turnId}`;
    if (event.method === "turn/diff/updated" && typeof params.diff === "string") {
      const old = this.pending.get(key);
      const entry = { projectId, sessionId, turnId, diff: params.diff, timer: old?.timer ?? null };
      if (!entry.timer) entry.timer = setTimeout(() => this.flush(key, false), this.deps.flushMs ?? FLUSH_MS);
      this.pending.set(key, entry);
    } else if (event.method === "turn/completed") {
      this.flush(key, true);
    }
  }
  private flush(key: string, complete: boolean): void {
    const p = this.pending.get(key);
    if (p?.timer) clearTimeout(p.timer);
    this.pending.delete(key);
    const [projectId, sessionId, turnId] = key.split(":") as [string, string, string];
    this.inflight = this.inflight.then(async () => {
      if (p) {
        const { summary, files } = parseTurnDiff(p.diff);
        await this.deps.store.save(projectId, sessionId, turnId, summary, files, complete);
      } else if (complete) await this.deps.store.markComplete(projectId, sessionId, turnId);
    }).catch(error => this.deps.log?.(`turn diff save failed: ${error instanceof Error ? error.message : String(error)}`));
  }
  /** Tests: everything seen so far is written. */
  async idle(): Promise<void> { for (const key of [...this.pending.keys()]) this.flush(key, false); await this.inflight; }
  close(): void { for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer); this.pending.clear(); }

  async read(principal: Principal, projectId: string, sessionId: string, turnId: string): Promise<TurnDiffRead> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "读取每轮改动需要这个 Session 的 Session 权限");
    const session = await this.deps.uow.read(projectId, r => r.getRuntimeSession(sessionId));
    if (!session || session.projectId !== projectId) throw new DomainError("NOT_FOUND", "Session 不存在");
    const diff = await this.deps.store.get(projectId, sessionId, turnId);
    if (diff) return { available: true, diff };
    return { available: false, reason: session.runtimeProvider === "claude"
      ? "Claude 运行时没有提供每轮改动的记录，这里不用文件状态去推测。"
      : "这一轮没有记录到改动：它没有改文件，或改动发生在开始记录之前。" };
  }
  async summaries(projectId: string, sessionId: string, turnIds: string[]) { return this.deps.store.summaries(projectId, sessionId, turnIds); }
}
