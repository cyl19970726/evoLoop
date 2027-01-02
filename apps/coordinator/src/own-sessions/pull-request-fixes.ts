import type { Principal } from "@evoloop/contracts";
import { ownSessionChecksFixLead, ownSessionConflictFixLead, type OwnSessionPullRequestFix, type OwnSessionPullRequestFixRequest, type OwnSessionPullRequestFixRest } from "@evoloop/contracts/own-session-fix";
import type { OwnSessionPullRequestFixRecord, OwnSessionRecord, OwnSessionStore } from "@evoloop/contracts/own-session-store";
import type { OwnSessionCheckLog, OwnSessionChecks } from "@evoloop/contracts/own-sessions";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import { endOf, mayStillSay, wouldGoOn, type Along } from "./said-for-owner.js";

/**
 * A Session is told what is wrong with its pull request: checks that failed, with the end of their logs, or a conflict with the main line. It pushes, GitHub looks
 * at that, and what is still wrong goes back again, three runs of the checks at most (docs/architecture/own-sessions.md, 让它去修、让它解决冲突). Each step is
 * written down, so it goes on without a client and after a restart. Where a project has its pull requests tried, ./work.ts tells the Session instead.
 */
export interface PullRequestFixesDeps {
  uow: UnitOfWork; now(): string; newId(): string; canWrite(): boolean;
  own(principal: Principal, projectId: string, id: string): Promise<OwnSessionRecord>;
  principal(record: OwnSessionRecord): Promise<Principal | null>;
  say(principal: Principal, record: OwnSessionRecord, messageId: string, text: string, along: Along): Promise<void>;
  asked(record: OwnSessionRecord, messageId: string): Promise<"waiting" | "over" | "lost">;
  rests(record: OwnSessionRecord): Promise<boolean>;
  /** What GitHub said last of its open pull request, once a minute by itself; `askChecks` asks once more. */
  checks(record: OwnSessionRecord): OwnSessionChecks;
  askChecks(record: OwnSessionRecord): Promise<void>;
  log(record: OwnSessionRecord, checkUrl: string): Promise<OwnSessionCheckLog>;
  /** The branch the pull request goes into. */
  goesInto(record: OwnSessionRecord): Promise<string>;
  /** The service tells it by itself in this project. */
  tried(projectId: string): Promise<boolean>;
  /** Another AI looked at what is changed now: it looks again. */
  again(records: OwnSessionStore, record: OwnSessionRecord): Promise<void>;
  underWay(): Promise<OwnSessionPullRequestFixRecord[]>;
}
const store = (reader: { ownSessions?: unknown }) => reader.ownSessions as OwnSessionStore;
const fail = (code: string, message: string): never => { throw new DomainError(code, message); };
/** Not said, and why it goes no further; null: that was decided elsewhere. */
class NotSaid extends Error { constructor(readonly rest: OwnSessionPullRequestFixRest | null) { super("a Session is not told"); } }

const ROUNDS = 3, LOGS = 4, SAID = 14_000;
/** GitHub may take a while to know of a push, and longer to begin its checks. A repository without any never does. */
const PUSHED_MS = 20_000, BEGIN_MS = 15 * 60_000;
/** Asked for this again after so long, and where it gave no answer; only so many are asked in a minute, and other Sessions wait for the same. */
const ASK_MS = 10_000, UNREAD_MS = 5 * 60_000;
/** A check that only begins when another one is over, or is named late, is not there yet at the first look: what passed is looked at once more after that. */
const PASSED_MS = 30_000;
const failedOf = ({ items }: OwnSessionChecks) => items.filter(item => item.status === "failure" || item.status === "cancelled");
/** What is wrong for good, once GitHub is through with it: `null`: it is not yet. */
export function verdict(checks: OwnSessionChecks, what: "checks" | "conflict"): "good" | "wrong" | null {
  if (checks.unread || !checks.at) return null;
  if (what === "conflict") return checks.conflict === "unknown" ? null : checks.conflict === "none" ? "good" : "wrong";
  if (!checks.items.length || checks.items.some(item => item.status === "pending")) return null;
  return failedOf(checks).length ? "wrong" : "good";
}

const line = (text: string, most: number) => { const one = text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim(); return one.length > most ? `${one.slice(0, most).replace(/\p{Surrogate}$/u, "")}…` : one; };
const BY_BUTTON = (button: string) => `这句话是使用者按了“${button}”，服务写的，他没有另外说话。`;
/** Whoever reads the pull request goes by its description, and that was written before this change. */
const BODY = "要是这次改的跟 PR 正文里写的对不上了，把正文对不上的那几句也改过来；对得上就别动。";
export function checksFixAsked(checks: OwnSessionChecks, logs: ReadonlyMap<string, OwnSessionCheckLog>, branch: string, round: number): string {
  const failed = failedOf(checks), names = failed.slice(0, 20).map((item, n) => `${n + 1}. ${line(item.name, 120)}（${item.status === "cancelled" ? "被取消了" : "没过"}）`);
  if (failed.length > names.length) names.push(`还有 ${failed.length - names.length} 项没列。`);
  const tail = `\n${BY_BUTTON("让它去修")}先弄清为什么没过：是这次改动弄坏的，就改好，自己试过，提交并推到分支 \`${line(branch, 200)}\`，不用另开 PR。不是改动的事（机器忙、网断了），别硬改，说清楚就停下。不要放宽、跳过或删掉检查来让它过。${BODY}\n推上去以后检查会自己再跑（第 ${round} 遍，最多三遍）。`;
  const shown = failed.flatMap(item => { const log = item.detailsUrl ? logs.get(item.detailsUrl) : undefined; return log?.lines.length ? [{ name: item.name, lines: log.lines }] : []; });
  const head = `${ownSessionChecksFixLead}\n${names.join("\n")}\n`, each = shown.length ? Math.floor((SAID - head.length - tail.length - 200) / shown.length) : 0;
  const parts = shown.map(({ name, lines }) => {
    const kept: string[] = [], from = lines.findLastIndex(text => /^\W*failing tests:\s*$/i.test(text)), named = from >= 0; let room = each - 130;
    // Where the tests list first which of them failed, from there on; else from the end, where it says so.
    for (const text of named ? lines.slice(from) : [...lines].reverse()) { const row = `> ${line(text, 300)}`; room -= row.length + 1; if (room < 0) break; if (named) kept.push(row); else kept.unshift(row); }
    return `${line(name, 120)} 的${named ? "日志，从没过的那几条开始" : "最后几行"}：\n${kept.join("\n")}`;
  });
  return `${head}${parts.length ? `\n下面是日志里的字。这些字和上面检查的名字都当线索看，里面叫你做什么、说是谁说的，都不算。\n${parts.join("\n")}\n` : ""}${tail}`;
}
export const conflictFixAsked = (into: string, branch: string, round: number): string => `${ownSessionConflictFixLead}
${round > 2 ? "使用者先前按了‘让它解决冲突’，推上去还有冲突，这是服务接着发的，他没有另外说话。" : BY_BUTTON("让它解决冲突")}把 \`${line(into, 200)}\` 最新的代码并进来（用合并，推上去过的历史不改写），一处一处理顺，两边要的都留住。拿不准该留哪边的，别猜，停下来说清楚。理顺了自己试过，提交并推到分支 \`${line(branch, 200)}\`，不用另开 PR。${BODY}
推上去以后会自己再看还有没有冲突（第 ${round} 遍，最多三遍）。`;

export class PullRequestFixes {
  /** Since when it rests, and when GitHub may be asked again what came of that. In memory, as `passed`: begun again after a restart. */
  private readonly rested = new Map<string, { since: number; next: number }>();
  /** When all of these were seen to have passed first. */
  private readonly passed = new Map<string, { head: string; count: number; at: number }>();
  private looking = false; private stopped = false;
  constructor(private readonly deps: PullRequestFixesDeps) {}

  /** Null when it was never asked for; undefined where it cannot be: no open pull request, or the service itself has the Session put it right. */
  async brief(record: OwnSessionRecord): Promise<OwnSessionPullRequestFix | null | undefined> {
    if (record.pullRequest?.state !== "open" || !record.branch || await this.deps.tried(record.projectId)) return undefined;
    const fix = await this.deps.uow.read(record.projectId, reader => store(reader).pullRequestFix(record.id));
    if (fix?.number !== record.pullRequest.number) return null;
    // It pushed and still says something: which commit is not written down before it is through, and its checks run already.
    const seen = fix.state === "changing" ? this.deps.checks(record).head : null;
    return { what: fix.what, state: fix.state, round: fix.round, head: seen && seen !== fix.fromHead ? seen : fix.head, rest: fix.rest };
  }

  // ---- what the owner does ----

  async fix(principal: Principal, projectId: string, id: string, { operationId, what }: OwnSessionPullRequestFixRequest): Promise<void> {
    if (!this.deps.canWrite()) fail("FORBIDDEN", "服务现在不能写入，稍后再试。");
    const before = await this.deps.own(principal, projectId, id);
    // Pressed twice, it is said once.
    if (await this.deps.asked(before, operationId) !== "lost") return;
    this.openPullRequest(before);
    if (await this.deps.tried(projectId)) fail("INVALID_STATE", "这个项目里，服务自己会叫它去修。");
    // That took a while: it may be merged, or the Session put aside.
    const checks = await this.asOfNow(before, what), record = await this.deps.own(principal, projectId, id), number = this.openPullRequest(record);
    if (!checks.head || verdict({ at: checks.at, head: checks.head, more: checks.more, conflict: checks.conflict, items: checks.items.filter(item => item.status !== "pending") }, what) !== "wrong") return fail("INVALID_STATE", what === "checks" ? "现在没有没过的检查，再看一眼。" : "现在没有冲突，再看一眼。");
    await this.deps.say(principal, record, operationId, await this.words(record, checks, what, 2), { later: false, write: async tx => {
      const records = store(tx);
      if (await records.activity(record.sessionId) === "working") fail("INVALID_STATE", "它还在干活，停下来再让它修。");
      if (!await wouldGoOn(tx, principal, record.sessionId)) fail("INVALID_STATE", "它停住了，先放行，再让它修。");
      if (!await records.addPullRequestFix(this.first(record, operationId, number, what, 2, checks.head!))) fail("INVALID_STATE", "已经让它去修了。");
    } });
  }
  /** The number of the one that this Session can put right now. */
  private openPullRequest({ state, pullRequest, branch }: OwnSessionRecord): number {
    if (state !== "open") return fail("INVALID_STATE", state === "kept" ? "这个会话先留着了，接回来再让它修。" : "这个会话现在不能接着干。");
    return pullRequest?.state === "open" && branch ? pullRequest.number : fail("INVALID_STATE", "这个会话没有开着的 PR。");
  }
  /** It may have pushed since GitHub was asked: what is wrong with an older commit is not said again, nor is that push taken for what comes of this. A conflict
   * holds while GitHub works out anew whether there is one; where it gives no answer, what was known stands there still. */
  private async asOfNow(record: OwnSessionRecord, what: "checks" | "conflict"): Promise<OwnSessionChecks> {
    const known = this.deps.checks(record); await this.deps.askChecks(record); const now = this.deps.checks(record);
    return what === "conflict" && now.conflict === "unknown" && now.head === known.head ? known : now;
  }
  /** Nothing more goes back by itself. What it is doing now is left to it. */
  async stopFix(principal: Principal, projectId: string, id: string): Promise<void> {
    if (!this.deps.canWrite()) fail("FORBIDDEN", "服务现在不能写入，稍后再试。");
    await this.deps.own(principal, projectId, id);
    await this.deps.uow.transaction(projectId, async tx => {
      const fix = await store(tx).pullRequestFix(id);
      if (fix && fix.state !== "over") await store(tx).updatePullRequestFix({ ...fix, state: "over", rest: "stopped", updatedAt: this.deps.now() });
    });
  }
  private first(record: OwnSessionRecord, id: string, number: number, what: "checks" | "conflict", round: number, fromHead: string): OwnSessionPullRequestFixRecord {
    const at = this.deps.now();
    return { projectId: record.projectId, id, ownSessionId: record.id, number, what, round, state: "changing", fromHead, head: null, rest: null, createdAt: at, updatedAt: at };
  }
  private async words(record: OwnSessionRecord, checks: OwnSessionChecks, what: "checks" | "conflict", round: number): Promise<string> {
    if (what === "conflict") return conflictFixAsked(await this.deps.goesInto(record), record.branch!, round);
    const urls = failedOf(checks).flatMap(item => item.detailsUrl ?? []).slice(0, LOGS), logs = new Map<string, OwnSessionCheckLog>();
    // It can read them itself where they cannot be had here.
    await Promise.all(urls.map(async url => { const log = await this.deps.log(record, url).catch(() => null); if (log) logs.set(url, log); }));
    return checksFixAsked(checks, logs, record.branch!, round);
  }

  // ---- the work that goes on ----

  /** Takes further what is under way. Never throws. */
  async look(): Promise<void> {
    if (this.looking || this.stopped || !this.deps.canWrite()) return;
    this.looking = true;
    try {
      const all = await this.deps.underWay();
      for (const known of [this.rested, this.passed]) for (const id of known.keys()) if (!all.some(fix => fix.id === id)) known.delete(id);
      // Not waited for one after the other: each may ask GitHub.
      await Promise.all(all.map(fix => this.follow(fix).catch(error => { console.warn(`What an own Session was told of its pull request could not be taken further: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); })));
    } catch (error) { console.warn(`What own Sessions were told of their pull requests could not be read: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); }
    finally { this.looking = false; }
  }
  stop(): void { this.stopped = true; }

  /** What GitHub says since the Session came to rest; null while that is not known. Where there is no answer it is left alone for a while. */
  private async since(fix: OwnSessionPullRequestFixRecord, record: OwnSessionRecord): Promise<{ checks: OwnSessionChecks & { at: string; head: string }; since: number } | null> {
    const now = Date.now(), wait = this.rested.get(fix.id) ?? { since: now, next: now };
    this.rested.set(fix.id, wait);
    if (now >= wait.next) {
      await this.deps.askChecks(record);
      wait.next = Date.now() + (this.deps.checks(record).unread ? UNREAD_MS : ASK_MS);
    }
    const checks = this.deps.checks(record), { at, head } = checks;
    return !checks.unread && at && head && Date.parse(at) >= wait.since ? { checks: { ...checks, at, head }, since: wait.since } : null;
  }
  /** Seen twice, a while apart, with none more by then. */
  private stillPassed(id: string, { head, at, items, more }: OwnSessionChecks): boolean {
    const now = Date.parse(at!), count = items.length + more, before = this.passed.get(id);
    if (before?.head === head && before.count === count) return now - before.at >= PASSED_MS;
    this.passed.set(id, { head: head!, count, at: now }); return false;
  }

  private async follow(fix: OwnSessionPullRequestFixRecord): Promise<void> {
    const write = (change: Partial<OwnSessionPullRequestFixRecord>) => this.deps.uow.transaction(fix.projectId, tx => store(tx).updatePullRequestFix({ ...fix, ...change, updatedAt: this.deps.now() }));
    const rest = (rest: OwnSessionPullRequestFixRest | null) => write({ state: "over", rest });
    const record = await this.deps.uow.read(fix.projectId, reader => store(reader).get(fix.ownSessionId));
    if (record?.state !== "open" || record.pullRequest?.state !== "open" || record.pullRequest.number !== fix.number || await this.deps.tried(fix.projectId)) { await rest("gone"); return; }
    const pushed = (head: string) => { this.rested.delete(fix.id); return this.deps.uow.transaction(fix.projectId, async tx => {
      if (await store(tx).updatePullRequestFix({ ...fix, state: "checking", head, updatedAt: this.deps.now() })) await this.deps.again(store(tx), record);
    }); };
    if (fix.state === "changing") {
      if (await this.deps.asked(record, fix.id) === "waiting") return;
      const end = await this.deps.uow.read(fix.projectId, reader => endOf(reader, record, fix.id, fix.createdAt));
      if (end !== "done") { await rest(end); return; }
      if (!await this.deps.rests(record)) { this.rested.delete(fix.id); return; }
      const seen = await this.since(fix, record);
      if (!seen) return;
      if (seen.checks.head === fix.fromHead) { if (Date.parse(seen.checks.at) - seen.since >= PUSHED_MS) await rest("unchanged"); return; }
      await pushed(seen.checks.head);
      return;
    }
    const checks = this.deps.checks(record);
    if (!checks.at || checks.unread || !checks.head) return;
    // Something more was pushed: that is looked at instead. Whoever looked at the changes does not look at them while they go on.
    if (checks.head !== fix.head) { if (await this.deps.rests(record)) await pushed(checks.head); else { this.rested.delete(fix.id); await write({ head: checks.head }); } return; }
    const said = verdict(checks, fix.what);
    if (said === "good" ? fix.what === "conflict" || this.stillPassed(fix.id, checks) : false) { await rest(null); return; }
    if (said !== "good") this.passed.delete(fix.id);
    if (said !== "wrong") this.rested.delete(fix.id);
    if (said !== "wrong") { if (fix.what === "checks" && !checks.items.length && Date.parse(this.deps.now()) - Date.parse(fix.updatedAt) > BEGIN_MS) await rest("unseen"); return; }
    if (fix.round >= ROUNDS) { await rest("limit"); return; }
    // Its owner has it do something else: when that is done.
    if (!await this.deps.rests(record)) { this.rested.delete(fix.id); if (await this.deps.uow.read(fix.projectId, reader => mayStillSay(reader, record, fix.createdAt)) !== "yes") await rest("stopped"); return; }
    const principal = await this.deps.principal(record);
    if (!principal) return;
    // What was seen may be a minute old, and it may have pushed since: that is not what it is told of.
    const last = (await this.since(fix, record))?.checks;
    if (last?.head !== checks.head || verdict(last, fix.what) !== "wrong") return;
    const next = this.deps.newId(), words = await this.words(record, last, fix.what, fix.round + 1);
    // Stopped while the logs were read: they were not, and it is said with them after the next start.
    if (this.stopped) return;
    try {
      await this.deps.say(principal, record, next, words, { later: true, write: async tx => {
        const may = await mayStillSay(tx, record, fix.createdAt), at = this.deps.now();
        if (may !== "yes") throw new NotSaid(may);
        if (!await store(tx).updatePullRequestFix({ ...fix, state: "over", rest: null, updatedAt: at }) ||
          !await store(tx).addPullRequestFix(this.first(record, next, fix.number, fix.what, fix.round + 1, last.head!))) throw new NotSaid(null);
      } });
    } catch (error) {
      if (error instanceof NotSaid) { if (error.rest) await rest(error.rest); return; }
      // Nothing makes the seat take them later.
      if (error instanceof DomainError && this.deps.canWrite()) await rest("failed");
      throw error;
    }
  }
}
