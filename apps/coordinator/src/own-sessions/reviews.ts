import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Principal } from "@evoloop/contracts";
import type { CapabilityTrialTurn, CapabilityTrialTurnResult, RuntimeProvider } from "@evoloop/contracts/runtime";
import type { OwnSessionReview, OwnSessionReviewBrief, OwnSessionReviewer, OwnSessionReviewFinding, OwnSessionReviewRequest, OwnSessionReviews, OwnSessionReviewSkipRequest } from "@evoloop/contracts/own-session-review";
import type { OwnSessionRecord, OwnSessionReviewPlace, OwnSessionReviewRecord, OwnSessionStore } from "@evoloop/contracts/own-session-store";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import { linkAbove } from "../scene/shadow.js";
import { readPlain } from "../scene/plain-files.js";
import type { OwnSessionsProject } from "./config.js";
import { git, workingState, type WorkingState } from "./git.js";
import { changedBetween, leftAt, leftCopies, makeCopy, removeCopy } from "./review-copy.js";
import { readReview, reviewAsked, REVIEW_INSTRUCTIONS } from "./review-words.js";

/**
 * Another AI looks at what an own Session changed (docs/architecture/own-sessions.md, 请另一个 AI 审): in an engine started for it alone, in a copy of the
 * Session's files, in no Session. Each time is a row; whatever is to be done next is read from there, so nothing depends on a client that is open.
 */
export interface OwnSessionReviewDeps {
  uow: UnitOfWork;
  own(principal: Principal, projectId: string, id: string): Promise<OwnSessionRecord>;
  project(projectId: string): Promise<OwnSessionsProject | null>;
  /** The engines that can look without being able to change anything but the copy. */
  engines(): readonly RuntimeProvider[];
  /** One Turn in an engine of its own, that is gone when this returns. */
  turn(runtime: RuntimeProvider, spec: Omit<CapabilityTrialTurn, "review"> & { instructions: string }): Promise<CapabilityTrialTurnResult | null>;
  /** All that are not over. */
  underWay(): Promise<OwnSessionReviewRecord[]>;
  /** Where the copies are. */
  root: string;
  canWrite(): boolean;
  now(): string;
  newId(): string;
}

const fail = (code: string, message: string): never => { throw new DomainError(code, message); };
const store = (reader: { ownSessions?: unknown }): OwnSessionStore =>
  (reader.ownSessions as OwnSessionStore | undefined) ?? fail("CAPABILITY_UNAVAILABLE", "这个实例开不了自己的会话。");
const over = (review: OwnSessionReviewRecord) => review.endedAt !== null;
/** Whose model it is: by where the engine gets it, `kimi-code-cn/…`, else by the first word of its name. */
export const makerOf = (model: { model: string; runtime: RuntimeProvider }): string =>
  model.runtime === "claude" ? "claude" : (model.model.includes("/") ? model.model.split("/", 1)[0]! : /^[a-z]+/i.exec(model.model)?.[0] ?? model.model).toLowerCase();

const AT_ONCE = 2, LOOK_MS = 20 * 60_000, BEGUN = 2;
const FAILED: Record<string, (name: string) => string> = {
  quota_exhausted: name => `${name} 的额度用完了。`, authentication_failed: name => `${name} 的登录失效了。`, rate_limited: name => `${name} 正在限流，过一会儿再审。`,
  unsupported_model: name => `这个账号用不了 ${name}。`, provider_rejected: name => `${name} 那边没有接受。`, provider_unavailable: name => `${name} 的服务连不上。`,
  connection_lost: name => `跟 ${name} 的连接断了。`, context_window_exceeded: name => `改动太长，${name} 装不下。`,
};
/** Why it came to nothing, for the owner to read. */
class NotReviewed extends Error {}

export class OwnSessionReviewService {
  private readonly running = new Map<string, { halt: AbortController; done: Promise<void> }>();
  private stopped = false; private swept: Promise<void> | null = null; private looking = false;
  constructor(private readonly deps: OwnSessionReviewDeps) {}

  private read<T>(projectId: string, action: (records: OwnSessionStore) => Promise<T>) { return this.deps.uow.read(projectId, reader => action(store(reader))); }

  // ---- what is shown ----

  /** `working`: the Session's files as they are now; null when that is not known. */
  async brief(record: OwnSessionRecord, working: Pick<WorkingState, "tree"> | null): Promise<OwnSessionReviewBrief | null> {
    if (!record.repository) return null;
    const review = await this.read(record.projectId, records => records.review(record.id));
    return review && this.shown(record, review, working);
  }
  private async shown(record: OwnSessionRecord, review: OwnSessionReviewRecord, working: Pick<WorkingState, "tree"> | null): Promise<OwnSessionReviewBrief> {
    const changed = review.tree && working ? await changedBetween(record.cwd, review.tree, working.tree) : null;
    return { id: review.id, state: review.state, by: { model: review.model, name: review.modelName }, startedAt: review.createdAt, endedAt: review.endedAt,
      found: review.findings.length, open: review.findings.filter(place => !place.skipped).length, changedSince: changed?.length ?? null };
  }
  async list(principal: Principal, projectId: string, id: string): Promise<OwnSessionReviews> {
    const record = await this.deps.own(principal, projectId, id), reviewers = await this.reviewers(record);
    const review = await this.read(projectId, records => records.review(id));
    return { review: review && await this.whole(record, review), reviewers, blocked: await this.blocked(record, reviewers) };
  }
  private async whole(record: OwnSessionRecord, review: OwnSessionReviewRecord): Promise<OwnSessionReview> {
    const working = await workingState(record.cwd).catch(() => null);
    return { ...await this.shown(record, review, working), files: review.files, commands: review.commands, untried: review.untried, problem: review.problem,
      findings: await Promise.all(review.findings.map(place => placeNow(record.cwd, place))) };
  }
  private async reviewers(record: OwnSessionRecord): Promise<OwnSessionReviewer[]> {
    const project = await this.deps.project(record.projectId), engines = this.deps.engines(), wrote = makerOf(record);
    const all = (project?.models ?? []).filter(model => engines.includes(model.runtime)).map(model => ({ model: model.model, name: model.name, runtime: model.runtime, maker: makerOf(model) }));
    const other = all.find(model => model.maker !== wrote) ?? all[0];
    return all.map(model => ({ ...model, same: model.maker === wrote, default: model === other }));
  }
  private async blocked(record: OwnSessionRecord, reviewers: readonly OwnSessionReviewer[]): Promise<string | null> {
    if (!record.repository) return "这个会话没有仓库，没有改动可审。";
    if (record.mode === "look") return "这个会话只看代码，没有改动可审。";
    if (record.state !== "open" && record.state !== "kept") return record.state === "ended" ? "这个会话已经结束了。" : "这个会话还没开好，或者正在结束。";
    if (!reviewers.length) return "没有能来审的模型。";
    const activity = await this.read(record.projectId, records => records.activity(record.sessionId));
    return activity === "working" ? "它还在干活，停下来再审。" : null;
  }

  // ---- what the owner does ----

  async start(principal: Principal, projectId: string, id: string, request: OwnSessionReviewRequest): Promise<OwnSessionReviews> {
    this.requireWrite();
    const record = await this.deps.own(principal, projectId, id), last = await this.read(projectId, records => records.review(id));
    if (last?.id !== request.operationId) {
      if (last && !over(last)) fail("INVALID_STATE", "已经在审了。");
      const reviewers = await this.reviewers(record), why = await this.blocked(record, reviewers);
      if (why) fail("INVALID_STATE", why);
      const by = (request.model === undefined ? reviewers.find(value => value.default) : reviewers.find(value => value.model === request.model)) ?? fail("INVALID_REQUEST", "这个模型不能来审。");
      const added = await this.deps.uow.transaction(projectId, tx => store(tx).addReview({ projectId, id: request.operationId, ownSessionId: id, state: "waiting", runtime: by.runtime, model: by.model,
        modelName: by.name, tree: null, attempts: 0, files: null, commands: null, findings: [], untried: [], problem: null, createdAt: this.deps.now(), endedAt: null }));
      if (!added && (await this.read(projectId, records => records.review(id)))?.id !== request.operationId) fail("INVALID_STATE", "已经在审了。");
      void this.look();
    }
    return this.list(principal, projectId, id);
  }
  /** These need no change, or do after all. Asked twice it is done once: it says how it is to be. */
  async skip(principal: Principal, projectId: string, id: string, request: OwnSessionReviewSkipRequest): Promise<OwnSessionReviews> {
    this.requireWrite();
    await this.deps.own(principal, projectId, id);
    await this.deps.uow.transaction(projectId, async tx => {
      const records = store(tx), review = await records.review(id), named = new Set(request.findings);
      if (review?.id !== request.reviewId || review.state !== "done") return fail("VERSION_CONFLICT", "这一处是上一次审的，现在有新的了。");
      if (review.findings.filter(place => named.has(place.id)).length !== named.size) fail("NOT_FOUND", "找不到这一处。");
      if (!await records.updateReview({ ...review, findings: review.findings.map(place => named.has(place.id) ? { ...place, skipped: request.skip } : place) }, true)) fail("VERSION_CONFLICT", "刚刚变过，再看一眼。");
    });
    return this.list(principal, projectId, id);
  }
  async stopReview(principal: Principal, projectId: string, id: string): Promise<OwnSessionReviews> {
    this.requireWrite();
    await this.deps.own(principal, projectId, id);
    const review = await this.read(projectId, records => records.review(id));
    if (review && !over(review)) await this.halt(review, null);
    return this.list(principal, projectId, id);
  }
  private requireWrite() { if (!this.deps.canWrite()) fail("FORBIDDEN", "服务现在不能写入，稍后再试。"); }

  // ---- the work that goes on ----

  private async halt(review: OwnSessionReviewRecord, problem: string | null): Promise<void> {
    await this.write({ ...review, state: "stopped", problem, endedAt: this.deps.now() });
    const running = this.running.get(review.id);
    running?.halt.abort(); await running?.done;
  }
  private async write(review: OwnSessionReviewRecord): Promise<boolean> {
    return this.deps.uow.transaction(review.projectId, tx => store(tx).updateReview(review));
  }
  /** Begins what waits, as far as there is room, and stops those whose Session is over. Never throws. */
  async look(): Promise<void> {
    if (this.looking || this.stopped || !this.deps.canWrite()) return;
    this.looking = true;
    try {
      // What a service that is gone left there: nothing of it is used again.
      await (this.swept ??= leftCopies(this.deps.root).then(async paths => { for (const path of paths) await removeCopy(path); }));
      for (const review of await this.deps.underWay()) {
        const record = await this.read(review.projectId, records => records.get(review.ownSessionId));
        if (!record || record.state !== "open" && record.state !== "kept") { await this.halt(review, "会话结束了，没审完。"); continue; }
        if (this.stopped || this.running.has(review.id) || this.running.size >= AT_ONCE) continue;
        const halt = new AbortController();
        this.running.set(review.id, { halt, done: this.run(record, review, halt.signal).finally(() => { this.running.delete(review.id); }) });
      }
    } catch (error) { console.warn(`Reviews of own Sessions could not be taken further: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); }
    finally { this.looking = false; }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    const all = [...this.running.values()];
    for (const one of all) one.halt.abort();
    await Promise.allSettled(all.map(one => one.done));
  }

  private async run(record: OwnSessionRecord, asked: OwnSessionReviewRecord, signal: AbortSignal): Promise<void> {
    let review: OwnSessionReviewRecord = { ...asked, attempts: asked.attempts + 1 };
    const cwd = join(this.deps.root, review.id), end = (change: Partial<OwnSessionReviewRecord>) => this.write({ ...review, ...change, endedAt: this.deps.now() });
    try {
      if (asked.attempts >= BEGUN) { await end({ state: "failed", problem: "审到一半，服务重启了两次，没审完。" }); return; }
      if (!await this.write(review)) return;
      const before = await this.read(record.projectId, records => records.reviewBefore(record.id, review.id));
      const { tree, base } = await this.copied(record, review, signal);
      review = { ...review, state: "looking", tree };
      if (signal.aborted || !await this.write(review)) return;
      const said = await this.read(record.projectId, records => records.saidByOwner(record.id));
      const skipped = before?.findings.filter(place => place.skipped) ?? [];
      const prompt = reviewAsked({ said, base, branch: record.branch, skipped,
        before: before?.tree && await git(cwd, ["cat-file", "-e", `${before.tree}^{tree}`]).then(() => true, () => false) ? { tree: before.tree, places: before.findings.filter(place => !place.skipped) } : null });
      const result = await this.deps.turn(review.runtime, { model: review.model, cwd, prompt, questionReply: "没有人能答，照你自己的判断往下做。", skills: {}, instructions: REVIEW_INSTRUCTIONS, timeoutMs: LOOK_MS, signal });
      if (signal.aborted) return;
      if (!result) throw new NotReviewed(`${review.modelName} 的引擎没开着。`);
      if (result.outcome === "refused") throw new NotReviewed(FAILED[result.failure.category]?.(review.modelName) ?? `${review.modelName} 审到一半断了。`);
      if (result.outcome === "error") {
        console.warn(`A review of an own Session was not finished: ${result.detail}`);
        throw new NotReviewed(/no answer within/.test(result.detail) ? "二十分钟还没审完，停掉了。" : `${review.modelName} 审到一半断了。`);
      }
      const answer = readReview(result.text);
      if (!answer) throw new NotReviewed(`${review.modelName} 没有照样子回，看不出它审得怎样。`);
      const findings: OwnSessionReviewPlace[] = [];
      for (const place of answer.findings) findings.push({ id: this.deps.newId(), ...place, text: await lineOf(cwd, place.file, place.line, tree), skipped: false });
      // What needs no change stays there, to be taken back.
      await end({ state: "done", files: result.looked?.files ?? null, commands: result.looked?.commands ?? null, findings: [...findings, ...skipped], untried: answer.untried });
    } catch (error) {
      // Stopped with the service: begun again after the next start.
      if (signal.aborted) return;
      if (!(error instanceof NotReviewed)) console.warn(`A review of an own Session failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`);
      await end({ state: "failed", problem: error instanceof NotReviewed ? error.message : "没审成：准备副本或者记下来的时候出错了。" }).catch(() => undefined);
    } finally { await removeCopy(cwd).catch(() => undefined); }
  }
  /** What is copied is one state of the files: when they changed meanwhile it is copied once more. */
  private async copied(record: OwnSessionRecord, review: OwnSessionReviewRecord, signal: AbortSignal): Promise<{ tree: string; base: string | null }> {
    if (!await access(record.cwd, constants.R_OK).then(() => true, () => false)) throw new NotReviewed("会话的文件夹现在读不到。");
    for (let tries = 0; tries < 3 && !signal.aborted; tries++) {
      const before = await workingState(record.cwd);
      await makeCopy(record, this.deps.root, review.id, signal);
      const after = await workingState(record.cwd);
      if (before.mark === after.mark) return { tree: after.tree, base: await leftAt(record.cwd, record.baseRef) ?? record.baseCommit };
    }
    throw new NotReviewed("它的文件一直在变，没法审。停下来再审。");
  }
}

/** The line as it was looked at; null when there is no such line, or the file is none that can be read. */
async function lineOf(root: string, file: string | null, line: number | null, tree: string): Promise<string | null> {
  if (!file || !line) return null;
  // From the tree and not from the copy: whoever looked may have changed that.
  const text = await git(root, ["show", `${tree}:${file}`], { maxBuffer: 8 * 1024 * 1024 }).catch(() => null);
  return text?.split("\n")[line - 1]?.slice(0, 500) ?? null;
}
/** Where a place stands in the file as it is now: the same words on the same line, else on the nearest one that has them. */
async function placeNow(cwd: string, { text, skipped, ...place }: OwnSessionReviewPlace): Promise<OwnSessionReviewFinding> {
  const known = { ...place, skipped, changed: false };
  if (!place.file) return known;
  const rows = await linkAbove(cwd, place.file) ? null : await readPlain(join(cwd, place.file)).then(({ bytes }) => bytes.toString("utf8").split("\n"), () => null);
  if (!rows) return { ...known, line: null, changed: true };
  if (!place.line || text === null) return known;
  const same = rows.flatMap((row, n) => row.slice(0, 500) === text ? [n + 1] : []);
  // A line with nothing in it, or a bracket, stands anywhere: it is only found where it was.
  if (same.includes(place.line)) return known;
  const nearest = text.trim().length > 3 ? same.sort((a, b) => Math.abs(a - place.line!) - Math.abs(b - place.line!))[0] : undefined;
  return nearest ? { ...known, line: nearest } : { ...known, changed: true };
}
