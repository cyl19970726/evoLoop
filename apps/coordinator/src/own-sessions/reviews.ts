import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Principal } from "@evoloop/contracts";
import type { CapabilityTrialTurn, CapabilityTrialTurnResult, RuntimeProvider } from "@evoloop/contracts/runtime";
import { ownSessionReviewGpt, type OwnSessionReview, type OwnSessionReviewBrief, type OwnSessionReviewer, type OwnSessionReviewFinding, type OwnSessionReviewFixRequest, type OwnSessionReviewRequest, type OwnSessionReviewRest, type OwnSessionReviews, type OwnSessionReviewSkipRequest, type OwnSessionReviewSteps, type OwnSessionReviewStepWhole } from "@evoloop/contracts/own-session-review";
import type { OwnSessionRecord, OwnSessionReviewPlace, OwnSessionReviewRecord, OwnSessionStore } from "@evoloop/contracts/own-session-store";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import { linkAbove } from "../scene/shadow.js";
import { readPlain } from "../scene/plain-files.js";
import type { OwnSessionsProject } from "./config.js";
import { git, workingState, type WorkingState } from "./git.js";
import { changedBetween, leftAt, leftCopies, makeCopy, NotWhole, removeCopy, withMain } from "./review-copy.js";
import { answersSince, endOf, mayStillSay, wouldGoOn, type Along } from "./said-for-owner.js";
import { ReviewSteps } from "./review-steps.js";
import { fixAsked, kept, leftSaid, readReview, reviewAsked, REVIEW_INSTRUCTIONS, rowsLike } from "./review-words.js";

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
  turn(runtime: RuntimeProvider, spec: Omit<CapabilityTrialTurn, "review"> & Required<NonNullable<CapabilityTrialTurn["review"]>>): Promise<CapabilityTrialTurnResult | null>;
  /**
   * What is said in the Session, by its owner's press: nothing the second time with the same ID. `along.write` is saved with the words or neither is;
   * those said `later` than the press let go of nothing the owner stopped since.
   */
  say(principal: Principal, record: OwnSessionRecord, messageId: string, text: string, along: Along): Promise<void>;
  principal(record: OwnSessionRecord): Promise<Principal | null>;
  /** What became of such words: `lost`: never said; `over`: their Turn is. */
  asked(record: OwnSessionRecord, messageId: string): Promise<"waiting" | "over" | "lost">;
  /** Nothing is under way in the Session and nothing waits to be, its helpers included. */
  rests(record: OwnSessionRecord): Promise<boolean>;
  /** All that are not over, and those after which something comes. */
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

const ROUNDS = 3, AT_ONCE = 2, LOOK_MS = 20 * 60_000, BEGUN = 2;
const FAILED: Record<string, (name: string) => string> = {
  quota_exhausted: name => `${name} 的额度用完了。`, authentication_failed: name => `${name} 的登录失效了。`, rate_limited: name => `${name} 正在限流，过一会儿再审。`,
  unsupported_model: name => `这个账号用不了 ${name}。`, provider_rejected: name => `${name} 那边没有接受。`, provider_unavailable: name => `${name} 的服务连不上。`,
  connection_lost: name => `跟 ${name} 的连接断了。`, context_window_exceeded: name => `改动太长，${name} 装不下。`,
};
const FRESH = { tree: null, attempts: 0, files: null, commands: null, findings: [], untried: [], problem: null, endedAt: null, fix: null, rest: null, stepsKept: true };
/** The main line, by what this computer knows of it; null for a Session that works on a branch that was there, as long as that is all that is known to be its start. */
const mainOf = ({ baseRef, branch }: OwnSessionRecord): string | null => branch && [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].includes(baseRef ?? "") ? null : baseRef;
/** Why it came to nothing, for the owner to read. */
class NotReviewed extends Error {}
/** Not said, and why it goes no further; null: that was decided elsewhere. */
class NotSaid extends Error { constructor(readonly rest: OwnSessionReviewRest | null) { super("a Session is not told"); } }

export class OwnSessionReviewService {
  private readonly running = new Map<string, { halt: AbortController; done: Promise<void> }>();
  private stopped = false; private swept = false; private looking = false;
  constructor(private readonly deps: OwnSessionReviewDeps) {}

  private read<T>(projectId: string, action: (records: OwnSessionStore) => Promise<T>) { return this.deps.uow.read(projectId, reader => action(store(reader))); }

  // ---- what is shown ----

  /** `working`: the Session's files as they are now; null when that is not known. */
  async brief(record: OwnSessionRecord, working: Pick<WorkingState, "tree"> | null): Promise<OwnSessionReviewBrief | null> {
    if (!record.repository) return null;
    const [review, before] = await this.latest(record.projectId, record.id);
    return review && this.shown(record, review, review.state === "done" ? review : before, working);
  }
  /** The last one; and, when that is not done, the last that was: what it found still stands. */
  private latest(projectId: string, id: string): Promise<[OwnSessionReviewRecord | null, OwnSessionReviewRecord | null]> {
    return this.read(projectId, async records => { const review = await records.review(id); return [review, review && review.state !== "done" ? await records.reviewBefore(id, review.id) : null]; });
  }
  /** `done`: the one whose findings count. */
  private async shown(record: OwnSessionRecord, review: OwnSessionReviewRecord, done: OwnSessionReviewRecord | null, working: Pick<WorkingState, "tree"> | null): Promise<OwnSessionReviewBrief> {
    const changed = done?.tree && working ? done.tree === working.tree ? [] : await changedBetween(record.cwd, await withMain(record.cwd, done.tree, done.createdAt, mainOf(record)), working.tree) : null, findings = done?.findings ?? [];
    return { id: review.id, state: review.state, by: { model: review.model, name: review.modelName }, startedAt: review.createdAt, endedAt: review.endedAt,
      found: findings.length, open: findings.filter(place => !place.skipped).length, changedSince: changed?.length ?? null,
      round: review.round, fixing: done?.fix?.state === "asked" || review.byItself && !over(review), rest: done?.rest ?? null };
  }
  async list(principal: Principal, projectId: string, id: string): Promise<OwnSessionReviews> {
    const record = await this.deps.own(principal, projectId, id), reviewers = await this.reviewers(record);
    const [review, before] = await this.latest(projectId, id), working = review && await workingState(record.cwd).catch(() => null);
    const [past, rounds] = review ? await this.read(projectId, async records => [await records.reviewsDone(id), await records.reviewRounds(id)] as const) : [[], []];
    return { past, rounds, review: review && await this.whole(record, review, working), before: before && await this.whole(record, before, working), reviewers, blocked: await this.blocked(record, reviewers) };
  }
  /** One of all there were. */
  async one(principal: Principal, projectId: string, id: string, reviewId: string): Promise<OwnSessionReview> {
    const { record, review } = await this.its(principal, projectId, id, reviewId);
    return this.whole(record, review, await workingState(record.cwd).catch(() => null));
  }
  async steps(principal: Principal, projectId: string, id: string, reviewId: string, after: number): Promise<OwnSessionReviewSteps> {
    // Asked before they are read: what is written after that is there the next time.
    const working = this.running.has(reviewId), { review } = await this.its(principal, projectId, id, reviewId);
    const { steps, cursor } = await this.read(projectId, records => records.reviewSteps(reviewId, after));
    return { reviewId, state: review.state, kept: review.stepsKept, steps, cursor: String(cursor), more: review.stepsKept && (working || !over(review)) };
  }
  async step(principal: Principal, projectId: string, id: string, reviewId: string, n: number): Promise<OwnSessionReviewStepWhole> {
    await this.its(principal, projectId, id, reviewId);
    const found = await this.read(projectId, records => records.reviewStep(reviewId, n));
    if (found?.step.kind !== "entry") return fail("NOT_FOUND", "找不到这一步。");
    return { n, entry: { ...found.step.entry, ...found.detail } as OwnSessionReviewStepWhole["entry"] };
  }
  private async its(principal: Principal, projectId: string, id: string, reviewId: string) {
    const record = await this.deps.own(principal, projectId, id), review = await this.read(projectId, records => records.reviewById(reviewId));
    return review?.ownSessionId === id ? { record, review } : fail("NOT_FOUND", "找不到这一次审。");
  }
  private async whole(record: OwnSessionRecord, review: OwnSessionReviewRecord, working: Pick<WorkingState, "tree"> | null): Promise<OwnSessionReview> {
    return { ...await this.shown(record, review, review, working), files: review.files, commands: review.commands, untried: review.untried, problem: review.problem,
      findings: await Promise.all(review.findings.map(place => placeNow(record.cwd, place))) };
  }
  private async reviewers(record: OwnSessionRecord): Promise<OwnSessionReviewer[]> {
    const project = await this.deps.project(record.projectId), engines = this.deps.engines(), wrote = makerOf(record);
    const all = (project?.models ?? []).filter(model => engines.includes(model.runtime)).map(model => ({ model: model.model, name: model.name, runtime: model.runtime, maker: makerOf(model) }));
    const asked = all.find(({ model }) => ownSessionReviewGpt(model)) ?? all.find(model => model.maker !== wrote) ?? all[0];
    return all.map(model => ({ ...model, same: model.maker === wrote, default: model === asked }));
  }
  private async blocked(record: OwnSessionRecord, reviewers: readonly OwnSessionReviewer[]): Promise<string | null> {
    if (!record.repository) return "这个会话没有仓库，没有改动可审。";
    if (record.mode === "look") return "这个会话只看代码，没有改动可审。";
    if (record.state !== "open" && record.state !== "kept") return record.state === "ended" ? "这个会话已经结束了。" : "这个会话还没开好，或者正在结束。";
    if (!this.deps.engines().length) return "这台电脑还没装好审的时候用的笼子。";
    if (!reviewers.length) return "没有能来审的模型。";
    const activity = await this.read(record.projectId, records => records.activity(record.sessionId));
    return activity === "working" ? "它还在干活，停下来再审。" : null;
  }

  // ---- what the owner does ----

  async start(principal: Principal, projectId: string, id: string, request: OwnSessionReviewRequest): Promise<OwnSessionReviews> {
    this.requireWrite();
    const record = await this.deps.own(principal, projectId, id), [last, again] = await this.read(projectId, async records => [await records.review(id), await records.reviewById(request.operationId)] as const);
    if (again && (again.ownSessionId !== id || request.model !== undefined && request.model !== again.model)) fail("OPERATION_REUSED", "这个操作编号已经用过了。");
    if (!again) {
      if (last && !over(last)) fail("INVALID_STATE", "已经在审了。");
      const reviewers = await this.reviewers(record), why = await this.blocked(record, reviewers);
      if (why) fail("INVALID_STATE", why);
      const by = (request.model === undefined ? reviewers.find(value => value.default) : reviewers.find(value => value.model === request.model)) ?? fail("INVALID_REQUEST", "这个模型不能来审。");
      const added = await this.deps.uow.transaction(projectId, async tx => { await this.goNoFurther(store(tx), id, null); return store(tx).addReview({ projectId, id: request.operationId, ownSessionId: id, state: "waiting", runtime: by.runtime, model: by.model,
        modelName: by.name, round: 1, byItself: false, ...FRESH, createdAt: this.deps.now() }); });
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
      const records = store(tx), named = new Set(request.findings), review = await this.standing(records, id, request.reviewId, named);
      if (!await records.updateReview({ ...review, findings: review.findings.map(place => named.has(place.id) ? { ...place, skipped: request.skip } : place) }, true)) fail("VERSION_CONFLICT", "刚刚变过，再看一眼。");
    });
    return this.list(principal, projectId, id);
  }
  /** The one whose findings stand, when it is this. The one under way was told what needs no change when it began. */
  private async standing(records: OwnSessionStore, id: string, reviewId: string, named: ReadonlySet<string>): Promise<OwnSessionReviewRecord> {
    const last = await records.review(id), review = last && over(last) && last.state !== "done" ? await records.reviewBefore(id, last.id) : last;
    if (review?.id !== reviewId || review.state !== "done") return fail("VERSION_CONFLICT", "这一处是上一次审的，现在有新的了。");
    if (review.findings.filter(place => named.has(place.id)).length !== named.size) fail("NOT_FOUND", "找不到这一处。");
    return review;
  }
  /** These go back to the Session. All of them: it is looked at again once that has changed something, and so on (`follow`). */
  async fix(principal: Principal, projectId: string, id: string, request: OwnSessionReviewFixRequest): Promise<OwnSessionReviews> {
    this.requireWrite();
    const record = await this.deps.own(principal, projectId, id), named = new Set(request.findings ?? []), all = request.findings === undefined, { operationId } = request;
    // Pressed twice, it is said once.
    if (await this.deps.asked(record, operationId) !== "lost") return this.list(principal, projectId, id);
    if (record.state !== "open") fail("INVALID_STATE", record.state === "kept" ? "这个会话先留着了，接回来再让它改。" : "这个会话现在不能接着干。");
    const wanted = ({ findings }: OwnSessionReviewRecord) => findings.filter(place => !place.skipped && (all || named.has(place.id)));
    const places = wanted(await this.read(projectId, records => this.standing(records, id, request.reviewId, named))), tree = all ? (await workingState(record.cwd)).tree : null;
    if (!places.length) fail("INVALID_STATE", "没有要改的。");
    await this.deps.say(principal, record, operationId, await this.words(record, places, all ? 2 : null), { later: false, write: async tx => {
      const records = store(tx), review = await this.standing(records, id, request.reviewId, named);
      if (review.fix?.state === "asked") fail("INVALID_STATE", "已经让它改了，改完会自动再审。");
      if (all && await records.activity(record.sessionId) === "working") fail("INVALID_STATE", "它还在干活，停下来再让它改。");
      if (!await wouldGoOn(tx, principal, record.sessionId)) fail("INVALID_STATE", "它停住了，先放行，再让它改。");
      if (wanted(review).map(place => place.id).join() !== places.map(place => place.id).join() ||
        !await records.updateReview({ ...review, findings: marked(review.findings, places), ...all ? { fix: { messageId: operationId, state: "asked" as const, round: 2, tree }, rest: null } : {} }, true)) fail("VERSION_CONFLICT", "刚刚变过，再看一眼。");
    } });
    return this.list(principal, projectId, id);
  }
  private async words(record: OwnSessionRecord, places: readonly OwnSessionReviewPlace[], round: number | null) { return fixAsked(await Promise.all(places.map(place => placeNow(record.cwd, place))), round); }
  /** What was to come after the findings that stand does not. */
  private async goNoFurther(records: OwnSessionStore, id: string, rest: OwnSessionReviewRest | null): Promise<void> {
    const last = await records.review(id), review = last && last.state !== "done" ? await records.reviewBefore(id, last.id) : last;
    if (review?.fix?.state === "asked") await records.updateReview({ ...review, fix: { ...review.fix, state: "over" }, rest }, true);
  }
  /** What it was looked at for was changed since, for another reason: whoever looked last looks at that as well. Nobody looked: nor does anybody now. */
  async again(records: OwnSessionStore, record: OwnSessionRecord): Promise<void> {
    const last = await records.review(record.id), done = last?.state === "done" ? last : last && over(last) ? await records.reviewBefore(record.id, last.id) : null;
    if (!done || done.fix?.state === "asked" || !this.deps.engines().includes(done.runtime)) return;
    await records.addReview({ projectId: record.projectId, id: this.deps.newId(), ownSessionId: record.id, state: "waiting", runtime: done.runtime, model: done.model, modelName: done.modelName,
      round: 1, byItself: false, ...FRESH, createdAt: this.deps.now() });
  }
  async stopReview(principal: Principal, projectId: string, id: string): Promise<OwnSessionReviews> {
    this.requireWrite();
    await this.deps.own(principal, projectId, id);
    // One may end, and the next begin, between looking and stopping.
    for (;;) {
      const under = await this.deps.uow.transaction(projectId, async tx => {
        const review = await store(tx).review(id);
        if (review && !over(review)) return review;
        await this.goNoFurther(store(tx), id, "stopped"); return null;
      });
      if (!under || await this.halt(under, null)) break;
    }
    return this.list(principal, projectId, id);
  }
  private requireWrite() { if (!this.deps.canWrite()) fail("FORBIDDEN", "服务现在不能写入，稍后再试。"); }

  // ---- the work that goes on ----

  private async halt(review: OwnSessionReviewRecord, problem: string | null): Promise<boolean> {
    const stopped = await this.write({ ...review, state: "stopped", problem, endedAt: this.deps.now() });
    const running = this.running.get(review.id);
    if (stopped) running?.halt.abort();
    await running?.done;
    // One the service was started again in the middle of, and that did not begin again.
    if (stopped && !running) await this.noneRuns(review);
    return stopped;
  }
  /** Never throws: what it did is not worth what it found. */
  private async noneRuns({ projectId, id }: OwnSessionReviewRecord): Promise<void> {
    await this.deps.uow.transaction(projectId, tx => store(tx).endReviewSteps(projectId, id)).catch(error => { console.warn(`The steps of a review could not be ended: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`); });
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
      if (!this.swept) { this.swept = true; for (const path of await leftCopies(this.deps.root)) await removeCopy(path).catch(notRemoved); }
      for (const review of await this.deps.underWay()) {
        const record = await this.read(review.projectId, records => records.get(review.ownSessionId));
        if (over(review)) {
          await this.follow(record, review).catch(error => { console.warn(`What a review of an own Session found could not be taken further: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); });
          continue;
        }
        if (!record || record.state !== "open" && record.state !== "kept") { await this.halt(review, "会话结束了，没审完。"); continue; }
        if (this.stopped || this.running.has(review.id) || this.running.size >= AT_ONCE) continue;
        const halt = new AbortController();
        this.running.set(review.id, { halt, done: this.run(record, review, halt.signal).finally(() => { this.running.delete(review.id); }) });
      }
    } catch (error) { console.warn(`Reviews of own Sessions could not be taken further: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`); }
    finally { this.looking = false; }
  }
  /** What it found went back to the Session. Once that is done: is there anything new to look at? */
  private async follow(record: OwnSessionRecord | null, review: OwnSessionReviewRecord): Promise<void> {
    const { messageId, round, tree } = review.fix!;
    const rest = (rest: OwnSessionReviewRest | null, left?: ReadonlyMap<number, string>) => this.deps.uow.transaction(review.projectId, async tx => {
      const now = await store(tx).reviewById(review.id);
      if (now?.fix?.state === "asked" && now.fix.messageId === messageId) await store(tx).updateReview({ ...now, findings: left ? answered(now.findings, left) : now.findings, fix: { ...now.fix, state: "over" }, rest }, true);
    });
    if (!record || record.state !== "open") { await rest(null); return; }
    const asked = await this.deps.asked(record, messageId);
    if (asked === "lost") {
      // What is still there after a look the service began by itself: only now does it go back, unless its owner stopped the Session meanwhile.
      const principal = await this.deps.principal(record), places = review.findings.filter(place => !place.skipped);
      if (!places.length) { await rest(null); return; }
      if (!principal) return;
      try {
        await this.deps.say(principal, record, messageId, await this.words(record, places, round), { later: true, write: async tx => {
          const records = store(tx), now = await records.reviewById(review.id);
          if (now?.fix?.state !== "asked" || now.fix.messageId !== messageId) throw new NotSaid(null);
          const may = await mayStillSay(tx, record, review.createdAt); if (may !== "yes") throw new NotSaid(may === "stopped" ? may : null);
          if (!await records.updateReview({ ...now, findings: marked(now.findings, places) }, true)) throw new NotSaid(null);
        } });
      } catch (error) {
        if (error instanceof NotSaid) { if (error.rest) await rest(error.rest); return; }
        // Nothing makes the seat take them later.
        if (error instanceof DomainError && this.deps.canWrite()) await rest("failed");
        throw error;
      }
      return;
    }
    if (asked === "waiting") return;
    const end = await this.deps.uow.read(review.projectId, reader => endOf(reader, record, messageId, review.endedAt!));
    if (end !== "done") { await rest(end); return; }
    if (!await this.deps.rests(record)) return;
    const left = leftSaid(await this.deps.uow.read(review.projectId, reader => answersSince(reader, record, messageId, review.endedAt!)));
    if ((await workingState(record.cwd)).tree === tree) { await rest("unchanged", left); return; }
    await this.deps.uow.transaction(review.projectId, async tx => {
      const records = store(tx), now = await records.reviewById(review.id);
      if (now?.fix?.state !== "asked" || now.fix.messageId !== messageId) return;
      await records.updateReview({ ...now, findings: answered(now.findings, left), fix: { ...now.fix, state: "over" } }, true);
      await records.addReview({ projectId: review.projectId, id: this.deps.newId(), ownSessionId: review.ownSessionId, state: "waiting", runtime: review.runtime, model: review.model, modelName: review.modelName,
        round, byItself: true, ...FRESH, createdAt: this.deps.now() });
    });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    const all = [...this.running.values()];
    for (const one of all) one.halt.abort();
    await Promise.allSettled(all.map(one => one.done));
  }

  private async run(record: OwnSessionRecord, asked: OwnSessionReviewRecord, signal: AbortSignal): Promise<void> {
    let review: OwnSessionReviewRecord = { ...asked, attempts: asked.attempts + 1 };
    let cwd = join(this.deps.root, review.id), steps: ReviewSteps | null = null; const end = (change: Partial<OwnSessionReviewRecord>) => this.write({ ...review, ...change, endedAt: this.deps.now() });
    try {
      if (asked.attempts) await this.noneRuns(review);
      if (asked.attempts >= BEGUN) { await end({ state: "failed", problem: "审到一半，服务重启了两次，没审完。" }); return; }
      if (!await this.write(review)) return;
      const before = await this.read(record.projectId, records => records.reviewBefore(record.id, review.id));
      const { tree, base, copy } = await this.copied(record, review, signal);
      cwd = copy;
      review = { ...review, state: "looking", tree };
      if (signal.aborted || !await this.write(review)) return;
      const said = await this.read(record.projectId, records => records.saidByOwner(record.id));
      const skipped = before?.findings.filter(place => place.skipped) ?? [];
      const last = before?.tree && await git(record.cwd, ["cat-file", "-e", `${before.tree}^{tree}`]).then(() => true, () => false) ? { tree: await withMain(record.cwd, before.tree, before.createdAt, mainOf(record)), places: before.findings.filter(place => !place.skipped) } : null;
      const prompt = reviewAsked({ said, base, branch: record.branch, tree, skipped, before: last });
      // One that was asked for before steps were kept says that there are none, also when it is this service that does it.
      const kept = steps = !review.stepsKept ? null : new ReviewSteps(rows => this.deps.uow.transaction(record.projectId, tx => store(tx).writeReviewSteps(record.projectId, review.id, rows)), cwd, await this.read(record.projectId, records => records.reviewStepsSoFar(review.id)), this.deps.now());
      const result = await this.deps.turn(review.runtime, { model: review.model, cwd, prompt, questionReply: "没有人能答，照你自己的判断往下做。", skills: {}, instructions: REVIEW_INSTRUCTIONS, step: (entry, more) => { kept?.see(entry, more); }, timeoutMs: LOOK_MS, signal });
      if (signal.aborted) return;
      if (!result) throw new NotReviewed(`${review.modelName} 的引擎没开着。`);
      if (result.outcome === "refused") throw new NotReviewed(FAILED[result.failure.category]?.(review.modelName) ?? `${review.modelName} 审到一半断了。`);
      if (result.outcome === "error") {
        console.warn(`A review of an own Session was not finished: ${result.detail}`);
        throw new NotReviewed(/no answer within/.test(result.detail) ? "二十分钟还没审完，停掉了。" : `${review.modelName} 审到一半断了。`);
      }
      const answer = readReview(result.text);
      if (!answer) throw new NotReviewed(`${review.modelName} 没有照样子回，看不出它审得怎样。`);
      // Before it is over: whoever reads it then reads all of them, and nothing goes to one that is missing.
      await kept?.end();
      const findings: OwnSessionReviewPlace[] = [];
      for (const { before: which, ran, ...place } of answer.findings) {
        // The same place as last time: why it was left then is why it is still there.
        const left = which ? last?.places[which - 1]?.left : undefined;
        findings.push({ id: this.deps.newId(), ...place, text: await lineOf(record.cwd, place.file, place.line, tree), skipped: false, step: kept?.stepOf({ ran, tried: place.how !== null, file: place.file, line: place.line }) ?? null, ...left ? { left } : {} });
      }
      // What needs no change stays there, to be taken back; the step that showed it is of the review before.
      // What the owner asked for once goes on: what is still there goes back again, until it was looked at three times.
      const again = review.byItself && findings.length > 0, more = again && review.round < ROUNDS;
      await end({ state: "done", ...more ? { fix: { messageId: this.deps.newId(), state: "asked" as const, round: review.round + 1, tree } } : again ? { rest: "limit" as const } : {}, files: result.looked?.files || null, commands: result.looked?.commands ?? null, findings: [...findings, ...skipped.map(place => ({ ...place, step: null }))], untried: answer.untried });
    } catch (error) {
      // Stopped with the service: begun again after the next start.
      if (signal.aborted) return;
      if (!(error instanceof NotReviewed)) console.warn(`A review of an own Session failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`);
      await end({ state: "failed", problem: error instanceof NotReviewed ? error.message : "没审成：准备副本或者记下来的时候出错了。" }).catch(() => undefined);
    } finally {
      if (steps) { await steps.end(); await this.noneRuns(review); }
      await removeCopy(cwd).catch(notRemoved);
    }
  }
  /** What is copied is one state of the files: when they changed meanwhile it is copied once more. */
  private async copied(record: OwnSessionRecord, review: OwnSessionReviewRecord, signal: AbortSignal): Promise<{ tree: string; base: string | null; copy: string }> {
    if (!await access(record.cwd, constants.R_OK).then(() => true, () => false)) throw new NotReviewed("会话的文件夹现在读不到。");
    for (let tries = 0; tries < 3 && !signal.aborted; tries++) {
      const before = await workingState(record.cwd);
      const { cwd: copy } = await makeCopy(record, this.deps.root, review.id, signal).catch(async (error: unknown) => {
        // A file that went away while it was copied is no fault of the disk.
        if (error instanceof NotWhole && (error.message === "no room" || before.mark === (await workingState(record.cwd)).mark)) throw new NotReviewed(error.message === "no room" ? "磁盘满了，副本放不下。" : "有文件复制不过来，没法照原样审。");
        if (error instanceof NotWhole) return { cwd: null };
        throw error;
      });
      const after = await workingState(record.cwd);
      if (copy && before.mark === after.mark) return { tree: after.tree, copy, base: await leftAt(record.cwd, record.baseRef) ?? record.baseCommit };
    }
    throw new NotReviewed("它的文件一直在变，没法审。停下来再审。");
  }
}

/** `sent`: as they are numbered in the words. Asked for once more, why it was left before is over. */
const marked = (findings: readonly OwnSessionReviewPlace[], sent: readonly OwnSessionReviewPlace[]) => findings.map(({ number: _, ...place }) => {
  const at = sent.findIndex(one => one.id === place.id) + 1; if (!at) return place;
  const { left: __, ...rest } = place; return { ...rest, sent: true, number: at };
});
/** With what the Session said of those it was asked to change, and nothing where it said nothing. */
const answered = (findings: readonly OwnSessionReviewPlace[], said: ReadonlyMap<number, string>) => findings.map(place => {
  const left = place.number && said.get(place.number); return left ? { ...place, left } : place;
});
const notRemoved = (error: unknown) => { console.warn(`A copy an own Session was looked at in could not be taken away: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`); };
/**
 * The line as it was looked at; null when there is no such line, or the file is none that can be read. Read where the Session is, and not in the copy: whoever
 * looked wrote that one's git directory, and git started there by the service would do what it says, outside the cage.
 */
async function lineOf(root: string, file: string | null, line: number | null, tree: string): Promise<string | null> {
  if (!file || !line) return null;
  const text = await git(root, ["show", `${tree}:${file}`], { maxBuffer: 8 * 1024 * 1024 }).catch(() => null);
  const row = text?.split("\n")[line - 1];
  return row === undefined ? null : kept(row, 500);
}
/** Where a place stands in the file as it is now: the same words on the same line, else on the nearest one that has them. */
async function placeNow(cwd: string, { text, skipped, number: _, ...place }: OwnSessionReviewPlace): Promise<OwnSessionReviewFinding> {
  const known = { ...place, skipped, sent: !!place.sent, changed: false };
  if (!place.file) return known;
  const rows = await linkAbove(cwd, place.file) ? null : await readPlain(join(cwd, place.file)).then(({ bytes }) => bytes.toString("utf8").split("\n"), () => null);
  if (!rows) return { ...known, line: null, changed: true };
  if (!place.line || text === null) return known;
  const same = rowsLike(rows, text, 500);
  // A line with nothing in it, or a bracket, stands anywhere: it is only found where it was.
  if (same.includes(place.line)) return known;
  const nearest = text.trim().length > 3 ? same.sort((a, b) => Math.abs(a - place.line!) - Math.abs(b - place.line!))[0] : undefined;
  return nearest ? { ...known, line: nearest } : { ...known, changed: true };
}
