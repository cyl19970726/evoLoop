import { stripVTControlCharacters } from "node:util";
import { shownText } from "@evoloop/adapter-codex-app-server";
import type { OwnSessionCheckLog, OwnSessionChecks } from "@evoloop/contracts/own-sessions";
import type { PullRequestCheckStatus } from "@evoloop/contracts/pull-requests";
import type { PullRequestNow } from "./git.js";

const ORDER: readonly PullRequestCheckStatus[] = ["failure", "cancelled", "pending", "success", "skipped"];
/** Read with every list of Sessions: more than these are only counted, the worst never among them. */
const LISTED = 60, NAMED = 200, ADDRESS = 500;
/** Merged ones are asked for no more, so nothing says when one may be forgotten: of so many the last are known. */
const MERGED = 500;
const none: OwnSessionChecks = { at: null, head: null, items: [], more: 0, conflict: "unknown" };

const read = (now: Pick<PullRequestNow, "headRefOid" | "mergeable" | "doneAt"> & Partial<Pick<PullRequestNow, "isDraft">> & { latest: NonNullable<PullRequestNow["latest"]> }, at: string): OwnSessionChecks => {
  const all = now.latest.map(({ name, status, detailsUrl }) => ({ name: name.slice(0, NAMED), status, detailsUrl: detailsUrl && detailsUrl.length <= ADDRESS && /^https?:\/\//.test(detailsUrl) ? detailsUrl : null }))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return { at, head: now.headRefOid, items: all.slice(0, LISTED), more: Math.max(0, all.length - LISTED), conflict: now.mergeable === null ? "unknown" : now.mergeable ? "none" : "conflict", ...now.doneAt ? { doneAt: now.doneAt } : {}, ...now.isDraft ? { draft: true as const } : {} };
};

/** What GitHub says of the open pull requests of own Sessions, and said of the merged ones (docs/architecture/own-sessions.md, 检查和冲突), as it was told last, by Session. */
export class PullRequestChecks {
  private readonly told = new Map<string, { number: number; checks: OwnSessionChecks; base: string | null }>();
  /** Beside the others: one that was merged may still be on record as open for a while, and nothing that is done for an open one may go by this. */
  private readonly mergedWith = new Map<string, { number: number; checks: OwnSessionChecks }>();

  /** What is shown of this one. One that was not asked yet says so. */
  shown(key: string, number: number): OwnSessionChecks { const known = this.told.get(key); return known?.number === number ? known.checks : none; }
  /** The branch it goes into; null until GitHub said so. */
  base(key: string, number: number): string | null { const known = this.told.get(key); return known?.number === number ? known.base : null; }
  /** Says whether anything but the time is new. No checks because this login may not see them is no answer to what they say. */
  heard(key: string, number: number, now: Pick<PullRequestNow, "headRefOid" | "mergeable" | "latest" | "doneAt" | "base"> & Partial<Pick<PullRequestNow, "isDraft">>, at: string): boolean {
    if (!now.latest) return this.unread(key, number);
    return this.put(key, number, read({ ...now, latest: now.latest }, at), now.base || null);
  }
  /** GitHub says that it was merged: what it was merged with. Not where this login may not see the checks. */
  heardMerged(key: string, number: number, now: Pick<PullRequestNow, "headRefOid" | "mergeable" | "latest" | "doneAt">, at: string): void {
    if (!now.latest) return;
    this.mergedWith.delete(key); this.mergedWith.set(key, { number, checks: read({ ...now, latest: now.latest, isDraft: false }, at) });
    if (this.mergedWith.size > MERGED) this.mergedWith.delete(this.mergedWith.keys().next().value!);
  }
  /** What it was merged with. Null where that was not read, or was read by a service that ran before this one. */
  merged(key: string, number: number): OwnSessionChecks | null { const known = this.mergedWith.get(key); return known?.number === number ? known.checks : null; }
  /** GitHub did not answer: what was said stands, with the time it was said. */
  unread(key: string, number: number): boolean { return this.put(key, number, { ...this.shown(key, number), unread: true }); }
  keys(): Iterable<string> { return this.told.keys(); }
  keepOnly(seen: ReadonlySet<string>): void { for (const key of this.told.keys()) if (!seen.has(key)) this.told.delete(key); }

  private put(key: string, number: number, checks: OwnSessionChecks, base = this.base(key, number)): boolean {
    const what = (value: OwnSessionChecks) => JSON.stringify({ ...value, at: value.at !== null }), before = what(this.shown(key, number));
    this.told.set(key, { number, checks, base });
    return what(checks) !== before;
  }
}

const LOG_LINES = 100, LINE = 500, WHOLE = 8 * 1024 * 1024;
/**
 * What is worth reading of a log: the lines before the step that failed said so. After that GitHub only cleans up, in dozens of lines. Where the tests said
 * which of them failed, and that is further up, from there on: a run that goes on after them buries it. Where nothing failed, the last lines. Without the
 * time before each line, without colours, and without what looks like a key.
 */
export function endOfLog(text: string): OwnSessionCheckLog {
  const all = text.slice(-WHOLE).replace(/^\uFEFF/, "").split(/\r?\n/).map(line => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, ""));
  while (all.length && !all.at(-1)!.trim()) all.pop();
  const ended = all.findLastIndex(line => line.startsWith("##[error]Process completed with exit code")), failed = ended >= 0 ? ended : all.findLastIndex(line => line.startsWith("##[error]"));
  const last = failed >= 0 ? failed + 1 : all.length, named = failed >= 0 ? all.slice(0, last).findLastIndex(line => /^\W*failing tests:\s*$/i.test(stripVTControlCharacters(line.slice(0, 100)))) : -1;
  const start = named >= 0 ? Math.min(named, Math.max(0, last - LOG_LINES)) : Math.max(0, last - LOG_LINES);
  return { cut: start > 0 || text.length > WHOLE, lines: all.slice(start, Math.min(last, start + LOG_LINES)).map(line => {
    const plain = shownText(line, Infinity).trimEnd().replace(/^##\[(error|warning)\]/, "$1: ").replace(/^##\[(?:group|endgroup|section|command|debug)\]/, "");
    return plain.length > LINE ? `${plain.slice(0, LINE)}…` : plain;
  }) };
}
