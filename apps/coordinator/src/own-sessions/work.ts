import { createHash, randomUUID } from "node:crypto";
import { hasPermission, type CommandResult, type Principal, type TaskState } from "@evoloop/contracts";
import { ownSessionIsDoingIt, type OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionPullRequest, OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import { pullRequestUrl } from "@evoloop/contracts";
import { sendsBack } from "@evoloop/core";
import { RESUBMIT_REJECTED_CODE } from "@evoloop/core/resubmission-guard";
import type { OwnSessionsProject } from "./config.js";
import type { PullRequestDetails } from "./git.js";
import { EVERYTHING_SAID, PULL_REQUEST_FORMAT, pageFiles, readPullRequestWords, taskContent, type PullRequestWords } from "./pull-request-words.js";

/**
 * From a pull request of an own Session to a Task somebody else tries (docs/architecture/own-sessions.md §7): registered when the
 * pull request is there, handed in when its checks passed, and then the usual way of a Task whose consumer is a named agent. Only for a
 * project that names who tries (`acceptorActorId`); without it nothing here runs.
 *
 * Each look reads what is there and does the one step that is missing, so a restart in between costs nothing. Every step is an
 * ordinary command under an identity of the project: the Leader's registers and starts, the Session's hands in.
 */
export interface PullRequestWorkDeps {
  uow: Pick<UnitOfWork, "read" | "transaction">;
  execute(principal: Principal, command: Record<string, unknown> & { type: string; projectId: string; operationId: string }): Promise<CommandResult>;
  principal(projectId: string, actorId: string): Promise<Principal | null>;
  /** The Leader's identity, from the project's Leader notices; null when there is none. */
  leader(projectId: string): Promise<string | null>;
  /** The one the project belongs to: nothing is registered, started or cancelled in their name. */
  owner(projectId: string): Promise<string | null>;
  /** The one `say` and `tellLeader` speak as, from the project's Leader notices; null when there is none. */
  speaker(projectId: string): Promise<string | null>;
  /** Why work cannot be given to the one who tries it, in plain words; null when it can. */
  unreachable(projectId: string, actorId: string): Promise<string | null>;
  /** How many registered mirrors of the project are of this repository (`host/owner/name`): whether it was merged is read in exactly one. */
  mirrors(projectId: string, repository: string): Promise<number>;
  /** Says something in the Session as the service, never as its owner. */
  say(projectId: string, sessionId: string, words: string, messageId: string, operationId: string): Promise<{ ok: boolean; reason?: string }>;
  /** True once it was told, or can never be. */
  tellLeader(projectId: string, about: string, words: string): Promise<boolean>;
  onlyMainAdded(repository: string, defaultBranch: string, number: number, from: string, to: string, merged: string | null): Promise<boolean>;
  now(): string;
}

/** A stable UUID, so that doing a step again after a restart is the same operation. */
const fixedId = (...parts: string[]) => {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
/** The same pull request is the same Task, whichever Session it was opened from. */
export const pullRequestTaskId = (projectId: string, url: string) => fixedId("own-pr-task", projectId, pullRequestUrl(url) ?? url);

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
/** An answer to what was asked for is not waited for any longer than this. */
const ANSWER_MS = 30 * MINUTE;
/** A refused step is tried again after 5 min, 10, 20 … at most 6 h; what lost against another writer, at the next look. */
const PASSING = new Set(["VERSION_CONFLICT", "TASK_BUSY"]);
const wait = (count: number) => Math.min(5 * MINUTE * 2 ** (count - 1), 360 * MINUTE);
/** Sent back this often, it needs another approach and not another try. */
export const TRIES = 3;
export const CLOSED_REASON = "PR 没合就关了，服务代办取消。", REOPENED_REASON = "PR 又打开了，服务代办重开。";

interface Handed {
  id: string; head: string; at: string;
  /** For the Task as it is now: one that was changed or reopened since asks to be handed in again. */
  current: boolean;
  answer: "none" | "right" | "back" | "unseen"; answeredAt: string | null;
}
interface TaskNow {
  id: string;
  /** Registered here, and so taken further here. Another Task that delivered the same pull request is only shown. */
  ours: boolean;
  /** It closes only once it was really used, so that closed says it was. */
  untilUsed: boolean;
  state: TaskState; version: number; revisionId: string;
  /** Why it is in the state it is in, as whoever put it there wrote it. */
  reason: string;
  /** Handed in since the Leader last sent it back to the start, oldest first. */
  round: Handed[];
}
interface Trouble { step: "not_registered" | "leader"; why: string }
interface Seen {
  pr: PullRequestDetails | null;
  /** The commit whose checks were all seen passed, and with how many: a check that begins later is not missed. */
  passed: { head: string; checks: number; times: number } | null;
  /** The last commit handed in and the present one, and whether only the main line came in between. */
  same: { from: string; to: string; only: boolean } | null;
  trouble: Trouble | null;
  /** The commit that was sent back before and is not taken again as it is. */
  refusedHead: string | null;
  /** When what was asked for was asked first, and when its Turn was first seen over. */
  askedAt: number | null; answeredAt: number | null;
  shown: string | null; shownAt: string | null;
}
type Checks = "running" | "failed" | "passed";
interface Look { record: OwnSessionRecord; project: OwnSessionsProject; pr: PullRequestDetails; seen: Seen; url: string; startedAt: number; trouble: Trouble | null;
  /** What the Leader has to hear of a refusal was said. */
  told: boolean }

const checksOf = (pr: PullRequestDetails): Checks => pr.checks.some(check => check.status === "failure" || check.status === "cancelled") ? "failed"
  : !pr.checks.length || pr.checks.some(check => check.status === "pending") ? "running" : "passed";
const failedNames = (pr: PullRequestDetails) => {
  const names = [...new Set(pr.checks.filter(check => check.status === "failure" || check.status === "cancelled").map(check => check.name.slice(0, 80)))];
  return names.slice(0, 8).join("、") + (names.length > 8 ? ` 等 ${names.length} 项` : "");
};

/** Whether what was handed in last is the commit there is now, or that one with nothing but the main line taken in since. */
const sameCommit = (last: Handed, pr: PullRequestDetails, same: Seen["same"]) => last.head === pr.headRefOid || same?.only === true && same.from === last.head && same.to === pr.headRefOid;
/** Why one that was merged was not tried through, null when it was. Which commit was merged is not known until it was asked about again. */
const untried = (last: Handed | undefined, pr: PullRequestDetails | null, same: Seen["same"]) => last?.answer !== "right" ? "没等试完就合了。"
  : !last.current ? "试过以后任务重开或者改过，那一次不算数了。"
  : pr?.headRefOid && !sameCommit(last, pr, same) ? "试过以后又推了新的，新的没试就合了。" : null;

/**
 * Where the work is, by the first line that holds (own-sessions.md §7). `pr` is null until it was asked about since the service started.
 * Null for one that was merged and never registered, as every one from before who tries was named: nothing is left to be said of it.
 */
export function workOf(recorded: OwnSessionPullRequest, open: boolean, task: TaskNow | null, seen: Pick<Seen, "pr" | "same" | "trouble" | "refusedHead">): OwnSessionWork | null {
  const { pr, trouble } = seen, state = pr?.state ?? recorded.state, last = task?.round.at(-1), failures = task?.round.filter(item => item.answer === "back").length ?? 0;
  const at = (step: OwnSessionWorkStep, why: string | null = null, since: string | null = null): OwnSessionWork =>
    ({ taskId: task?.id ?? null, step, failures, why, since, mergedAt: pr?.mergedAt ?? null });
  const unknown = "服务刚起来，还没去查这个 PR。", silent = open ? "" : "会话没开着，没法告诉它。";
  if (state === "closed") return at("closed");
  if (!task && state === "merged") return null;
  if (!task) return at("not_registered", trouble?.why ?? (pr ? null : unknown));
  if (task.state === "done" && task.untilUsed) return at("used");
  if (state === "merged") return at("to_install", untried(last, pr, seen.same), pr?.mergedAt ?? null);
  if (trouble) return at(trouble.step, trouble.why);
  if (task.state === "cancelled") return at("leader", "任务取消了，要接着做得由组长重开。");
  if (failures >= TRIES) return at("leader", `${failures} 次没过，要换个做法。`, last!.answeredAt);
  if (last?.answer === "unseen") return at("leader", "有一条没看成。", last.answeredAt);
  if (pr?.mergeable === false) return at("conflict", silent || null);
  if (pr && checksOf(pr) === "failed") return at("checks_failed", `没过的：${failedNames(pr)}。${silent}`);
  if (pr && checksOf(pr) === "running") return at("checks_running", pr.checks.length ? null : "PR 上还没有检查。");
  // Another commit than the one that was tried, and more in it than the main line: it is about to be handed in.
  const tried = last?.current && (!pr || sameCommit(last, pr, seen.same));
  if (!tried && pr && seen.refusedHead === pr.headRefOid) return at("fixing", "这个提交被退回过，等它推新的。");
  if (!tried) return at("checks_running", pr ? pr.isDraft ? "PR 又改成草稿了，标成可以看了再接着。" : null : unknown);
  if (last.answer === "back") return at("fixing", "没过的原因在任务里。服务还不会自己发给它，跟它说一句，它就接着改。", last.answeredAt);
  return last.answer === "right" ? at("to_merge", null, last.answeredAt) : at("trying", null, last.at);
}

export class PullRequestWork {
  private readonly seen = new Map<string, Seen>();
  /** Refused steps by what was asked: how often, when last, and the words. */
  private readonly refused = new Map<string, { count: number; at: number; why: string; leader?: [about: string, words: string] }>();
  /** Part of every operation's number: a refusal is answered the same for ever under its number, and how often it was refused is not kept. */
  private readonly start = randomUUID();
  private readonly said = new Set<string>();
  /** The revision of each Task that says who is doing it. */
  private readonly doing = new Map<string, string>();
  /** One look at a Task at a time, also when two Sessions have the same pull request. */
  private readonly busy = new Map<string, Promise<unknown>>();
  constructor(private readonly deps: PullRequestWorkDeps) {}

  private at(record: OwnSessionRecord): Seen {
    const key = `${record.projectId}\u0000${record.id}\u0000${record.pullRequest!.url}`;
    let seen = this.seen.get(key);
    if (!seen) this.seen.set(key, seen = { pr: null, passed: null, same: null, trouble: null, refusedHead: null, askedAt: null, answeredAt: null, shown: null, shownAt: null });
    return seen;
  }
  private clock() { return Date.parse(this.deps.now()); }

  /** What the owner is shown of it now. */
  async view(record: OwnSessionRecord): Promise<OwnSessionWork | null> {
    if (!record.pullRequest) return null;
    const seen = this.at(record);
    const work = workOf(record.pullRequest, record.state === "open", await this.task(record.projectId, record.pullRequest), seen);
    return work && { ...work, since: work.since ?? (seen.shown === shownAs(work) ? seen.shownAt : null) };
  }

  /**
   * One look, with what `gh` just said. False when something that has to be done before the pull request is left alone could not be:
   * the caller then asks again, and does not write yet that it was merged or closed.
   */
  async look(input: OwnSessionRecord, project: OwnSessionsProject, pr: PullRequestDetails): Promise<boolean> {
    const url = pullRequestUrl(input.pullRequest!.url) ?? input.pullRequest!.url, taskId = pullRequestTaskId(input.projectId, url);
    for (let before = this.busy.get(taskId); before; before = this.busy.get(taskId)) await before;
    const work = this.once(input, project, pr, url).finally(() => this.busy.delete(taskId));
    this.busy.set(taskId, work.catch(() => undefined));
    return work;
  }
  private async once(input: OwnSessionRecord, project: OwnSessionsProject, pr: PullRequestDetails, url: string): Promise<boolean> {
    const record = await this.deps.uow.read(input.projectId, reader => reader.ownSessions!.get(input.id)) ?? input, seen = this.at(input);
    const head = pr.headRefOid ?? "", passed = checksOf(pr) === "passed" ? pr.checks.length : 0;
    seen.pr = pr;
    seen.passed = !passed ? null : seen.passed?.head === head && seen.passed.checks === passed ? { ...seen.passed, times: seen.passed.times + 1 } : { head, checks: passed, times: 1 };
    const look: Look = { record, project, pr, seen, url, startedAt: this.clock(), trouble: null, told: true };
    let done = false;
    try { done = await this.step(look); }
    finally {
      seen.trouble = look.trouble;
      const work = workOf(record.pullRequest!, record.state === "open", await this.task(record.projectId, record.pullRequest!), seen), shown = shownAs(work);
      if (shown !== seen.shown) {
        // Not known since when, for what was already so when the service started.
        seen.shownAt = seen.shown === null ? null : this.deps.now();
        seen.shown = shown;
        await this.deps.uow.transaction(record.projectId, tx => tx.ownSessions!.announce(record.id));
      }
    }
    return done;
  }

  private async step(look: Look): Promise<boolean> {
    const { record, project, pr } = look, { projectId } = record;
    let task = await this.task(projectId, record.pullRequest!);
    if (task && !task.ours || !task && pr.state !== "open") return true;
    const [leader, author, speaker] = await Promise.all([this.standIn(projectId, await this.deps.leader(projectId), "组长"), this.standIn(projectId, project.actorId, "收话身份"),
      this.standIn(projectId, await this.deps.speaker(projectId), "发话身份")]);
    const no = [leader, author, speaker].find(value => typeof value === "string") ?? null;
    if (!task) {
      if (no || !leader || !author || typeof leader === "string" || typeof author === "string") { look.trouble = { step: "not_registered", why: no ?? (leader ? "配置里的收话身份不对，登记不了。" : "项目没有配组长，没有人能登记任务。") }; return true; }
      if (!await this.register(look, leader)) return true;
      task = await this.task(projectId, record.pullRequest!);
    }
    if (!task) return false;
    if (no || !leader || !author || typeof leader === "string" || typeof author === "string") { look.trouble = { step: "leader", why: no ?? "登记任务的身份或者收话身份现在用不了。" }; return pr.state === "open"; }
    // Opened again and merged between two looks, too.
    if (pr.state !== "closed" && task.state === "cancelled" && task.reason === CLOSED_REASON) task = await this.act(look, leader, task, { type: "task.reopen", taskId: task.id, expectedVersion: task.version, reason: REOPENED_REASON });
    if (pr.state !== "open") return task ? this.over(look, leader, task) : !!look.trouble && look.told;
    if (task?.state === "todo") task = await this.act(look, leader, task, { type: "task.start", taskId: task.id, expectedVersion: task.version, reason: "PR 开着，会话在做，服务代办开工。" });
    if (!task || task.state !== "in_progress") return true;
    if (!task.round.at(-1)?.current) await this.sayWhoIsDoingIt(leader, projectId, task);
    await this.handIn(look, author, task);
    return true;
  }

  // ---- registering ----

  /** True once the Task is there. Otherwise why not is said to the owner and nobody else. */
  private async register(look: Look, leader: Principal): Promise<boolean> {
    const { record, project, pr, url } = look, { projectId } = record, consumer = project.acceptorActorId!;
    const no = (why: string) => { look.trouble = { step: "not_registered", why }; return false; };
    const repository = project.repositories.find(value => value.id === record.repository?.id);
    if (!repository) return no("配置里没有这个仓库了。");
    if (pr.isDraft) return no("PR 还是草稿，标成可以看了就登记。");
    if (pr.base !== repository.defaultBranch) return no(`这个 PR 不是合进 ${repository.defaultBranch} 的，是合进 ${pr.base || "别的分支"} 的。`);
    if (consumer === project.actorId) return no("配置里写的试的人就是做的人。");
    const acceptor = await this.writer(projectId, consumer);
    if (!acceptor || acceptor.identityKind === "human") return no("配置里写的试的人不对：要是本项目的一个智能体。");
    const mirrors = await this.deps.mirrors(projectId, url.replace(/^https?:\/\//, "").replace(/\/pull\/\d+$/, ""));
    if (mirrors !== 1) return no(`项目登记的仓库里有 ${mirrors} 个对得上这个 PR，要正好一个，不然看不出合没合。`);
    const words = readPullRequestWords(pr.body), pages = pageFiles(pr.files);
    // The drawing and the pictures of how it is now come first for a change of a page; nothing here can see that they were agreed to.
    if (words.changesPages) return no("这个 PR 改了页面。改页面的要先有画稿，现在还不会自动登记。");
    if (pages.length) return no(`这个 PR 动了页面文件（${pages[0]}${pages.length > 1 ? ` 等 ${pages.length} 个` : ""}）。改页面的要先有画稿，现在还不会自动登记。`);
    if (!pr.allFiles) return no("改到的文件太多，看不全有没有动页面，先不登记。");
    const unreachable = await this.deps.unreachable(projectId, consumer);
    if (unreachable) return no(`试的人现在收不到活：${unreachable}`);
    if (words.missing.length && !await this.asked(look, words)) return no(`PR 正文里还缺：${words.missing.join("、")}。已经请它补。`);
    // The other lines can be done without; that no page changes has to be said, the files do not always show it.
    if (words.changesPages === null) return no("PR 正文没写清改不改页面。不改的，写上“改页面：不改”，就登记。");
    const title = pr.title.trim() || `PR #${record.pullRequest!.number}`;
    const task = await this.act(look, leader, null, { type: "task.create", taskId: pullRequestTaskId(projectId, url),
      title: title.length > 240 ? `${title.slice(0, 239)}…` : title, content: `${ownSessionIsDoingIt}\n\n${taskContent(url, pr.body, words.where)}`,
      owner: record.roleId, taskSize: "small", method: "method-change-software", parts: [{ kind: "pull_request" }], affectsInterface: false, completionBoundary: "used",
      consumer, acceptanceTarget: "named_agent", acceptanceItems: [...words.items, EVERYTHING_SAID],
      noStageReason: "从自己开的会话来，还没归目标。" });
    return !!task;
  }

  /** Whether to go on without what the description still lacks: it was asked for once and the Turn that answered is over, or nobody can answer. */
  private async asked(look: Look, words: PullRequestWords): Promise<boolean> {
    const { record, seen, url, startedAt } = look;
    seen.askedAt ??= startedAt;
    const { messageId, sent } = await this.say(look, "words", `PR #${record.pullRequest!.number}（${url}）的正文里还缺：${words.missing.join("、")}。请照下面的格式补进 PR 正文，只改正文，不用动代码。补好就登记成任务，会有人照着一条条试。\n\n${PULL_REQUEST_FORMAT}`);
    if (sent === "cannot") return true;
    const message = await this.deps.uow.read(record.projectId, reader => reader.sessionMessages!.getSessionMessage(messageId));
    if (startedAt - (message ? Date.parse(message.createdAt) : seen.askedAt) >= ANSWER_MS) return true;
    if (!message || message.state === "queued" || message.state === "processing" || message.state === "unknown") return false;
    // The description was read before this: what the Turn wrote into it is only seen at the next look.
    if (seen.answeredAt === null) { seen.answeredAt = startedAt; return false; }
    return startedAt > seen.answeredAt;
  }

  // ---- handing in ----

  private async handIn(look: Look, author: Principal, task: TaskNow): Promise<void> {
    const { record, project, pr, seen, url } = look, head = pr.headRefOid ?? "", last = task.round.at(-1);
    const number = record.pullRequest!.number, short = head.slice(0, 8);
    if (!/^[0-9a-f]{40}$/.test(head)) return;
    if (task.round.filter(item => item.answer === "back").length >= TRIES || last?.answer === "unseen") return;
    // What it was registered as is fixed; a page changed later would be tried as if none had been.
    const pages = pageFiles(pr.files);
    if (pages.length || readPullRequestWords(pr.body).changesPages || !pr.allFiles) {
      const why = pages.length ? `登记的时候没动页面，后来动了（${pages[0]}）。` : pr.allFiles ? "登记的时候没改页面，现在正文写了改。" : "改到的文件太多，看不全有没有动页面。";
      look.trouble = { step: "leader", why };
      await this.deps.tellLeader(record.projectId, `own-pr-pages:${task.id}`, `任务「${pr.title.slice(0, 200)}」（${task.id}）照 ${url} 登记的：${why}改页面要先有画稿，所以没有交付。请定：把页面的改动拿出去，还是取消这件、按改页面的另走。`);
      return;
    }
    if (pr.mergeable === false)
      return void await this.say(look, `conflict:${head}`, `PR #${number} 和主线冲突了（提交 ${short}）。把主线并进来，解决冲突，再推上来。检查会自己再跑。`);
    const checks = checksOf(pr);
    if (checks === "failed") {
      // Said when all of them are over, so that it hears of every one that failed at once.
      if (!pr.checks.some(check => check.status === "pending"))
        await this.say(look, `checks:${head}`, `PR #${number} 的检查没过（提交 ${short}）：${failedNames(pr)}。看一下日志，改好再推上来。检查会自己再跑，过了就交给人试。`);
      return;
    }
    if (checks !== "passed" || pr.mergeable === null || pr.isDraft) return;
    await this.compare(look, last);
    if (last?.current && sameCommit(last, pr, seen.same)) return;
    // Twice in a row: a check that only begins when another one is over is not there yet at the first look.
    if ((seen.passed?.times ?? 0) < 2) return;
    await this.act(look, author, task, { type: "delivery.record", taskId: task.id, expectedVersion: task.version, artifactRef: url, artifactRevision: head,
      contentHash: createHash("sha256").update(url + head).digest("hex"), technicalResult: "passed",
      technicalEvidence: `PR 上 ${pr.checks.length} 项检查全过：${[...new Set(pr.checks.map(check => check.name.slice(0, 80)))].slice(0, 20).join("、")}`,
      reason: "检查过了，服务替自己开的会话交付。" });
  }

  /** Whether only the main line came in since what was handed in last. */
  private async compare({ record, project, pr, seen }: Look, last: Handed | undefined): Promise<void> {
    const to = pr.headRefOid ?? "", from = last?.head, open = pr.state === "open";
    // What was found while it was open is asked again once it is merged: it can have been merged while that was being found out.
    if (!from || from === to || !/^[0-9a-f]{40}$/.test(to) || open && seen.same?.from === from && seen.same.to === to) return;
    const branch = project.repositories.find(value => value.id === record.repository?.id)?.defaultBranch;
    seen.same = { from, to, only: !!branch && (open || !!pr.mergeCommit)
      && await this.deps.onlyMainAdded(record.repository!.path, branch, record.pullRequest!.number, from, to, open ? null : pr.mergeCommit) };
  }

  /** The pull request is merged or closed: what is left to do before it is not looked at any more. */
  private async over(look: Look, leader: Principal, task: TaskNow): Promise<boolean> {
    const { record, pr, url } = look, open = task.state === "todo" || task.state === "in_progress";
    if (!open) return true;
    if (pr.state === "merged") {
      const last = task.round.at(-1);
      if (last?.answer === "right") await this.compare(look, last);
      const why = untried(last, pr, look.seen.same);
      // It is not looked at again once it is written that it was merged, so the Leader hears of it first.
      return !why || this.deps.tellLeader(record.projectId, `own-pr-merged:${task.id}`, `任务「${pr.title.slice(0, 200)}」（${task.id}）的 PR ${url}：${why}任务还开着，请定怎么收。`);
    }
    const done = await this.act(look, leader, task, { type: "task.cancel", taskId: task.id, expectedVersion: task.version, reason: CLOSED_REASON });
    // Refused: the Leader was told, and the pull request is closed all the same.
    return !!done || !!look.trouble && look.told;
  }

  /**
   * Until it is handed in, the Task reads as one that waits to be given to somebody, and the Leader is reminded of it: say on it that
   * somebody has it. It stands for this revision of the Task only, and handing in makes another. What anybody else wrote on it stays.
   */
  private async sayWhoIsDoingIt(leader: Principal, projectId: string, task: TaskNow): Promise<void> {
    if (!hasPermission(leader, projectId, "management") || this.doing.get(task.id) === task.revisionId) return;
    const now = await this.deps.uow.transaction(projectId, async tx => tx.attention?.getFollowUp(task.id)), version = now?.version ?? 0;
    const result = now?.taskRevisionId === task.revisionId ? null : await this.deps.execute(leader, { type: "task.attention.followUp.set", projectId,
      operationId: fixedId("own-pr-doing", this.start, task.id, task.revisionId, String(version)), taskId: task.id, expectedTaskVersion: task.version, expectedTaskRevisionId: task.revisionId,
      expectedVersion: version, waitingOn: { kind: "session", id: null }, decision: "waiting", actionTaken: ownSessionIsDoingIt, evidenceRef: null,
      nextCheckAt: new Date(this.clock() + 3 * DAY).toISOString(), releaseHandoff: null, reason: "服务照 PR 登记的任务，服务记的。" })
      // Only words on the work list: nothing waits for them, and the next look says them again.
      .catch((error: unknown) => { if (error instanceof DomainError) return { status: "rejected" as const }; throw error; });
    if (result?.status !== "rejected") this.doing.set(task.id, task.revisionId);
  }

  // ---- the rest ----

  /**
   * One step. The Task as it is afterwards, or null when it was not done. A refusal is not repeated at every look, the owner is shown
   * it, and the Leader is told once: only what lost against another writer is simply tried again.
   */
  private async act(look: Look, principal: Principal, task: TaskNow | null, command: Record<string, unknown> & { type: string }): Promise<TaskNow | null> {
    const { record, seen, url } = look, { projectId } = record;
    // The guard against handing in again what was sent back: nothing is wrong, another commit is waited for.
    const waits = () => { seen.refusedHead = look.pr.headRefOid; return null; };
    const asked = createHash("sha256").update(JSON.stringify(command)).digest("hex"), before = this.refused.get(asked);
    const troubled = async (why: string, leader: [about: string, words: string] | undefined) => {
      look.trouble = { step: task ? "leader" : "not_registered", why };
      if (leader) look.told = await this.deps.tellLeader(projectId, ...leader);
      return null;
    };
    if (before && this.clock() - before.at < wait(before.count)) return before.why === RESUBMIT_REJECTED_CODE ? waits() : troubled(before.why, before.leader);
    const result = await this.deps.execute(principal, { ...command, projectId, operationId: fixedId("own-pr-step", this.start, projectId, asked, String(before?.count ?? 0)) })
      .catch((error: unknown) => { if (error instanceof DomainError) return { status: "rejected" as const, code: error.code, message: error.message }; throw error; });
    if (result.status !== "rejected") { this.refused.delete(asked); return this.task(projectId, record.pullRequest!); }
    const doing = { "task.create": "登记", "task.start": "开工", "task.reopen": "重开", "task.cancel": "取消", "delivery.record": "交付" }[command.type] ?? command.type;
    const why = `${doing}被拒：${result.message.slice(0, 500)}`, count = (before?.count ?? 0) + 1;
    const again = command.type === "task.cancel" ? "PR 已经关了，会话也结束的话，服务不会再试，请你来取消。" : "原因去掉以后，服务会自己再试。";
    const leader: [string, string] = [`own-pr-refused:${pullRequestTaskId(projectId, url)}:${command.type}:${result.code}`,
      `自己开的会话里的 PR（${url}），服务代办${doing}被拒（${result.code}）：${result.message.slice(0, 1000)}\n${task ? `任务 ${task.id}。` : "还没有任务。"}${again}`];
    // The count goes on all the same: an operation that was refused stays refused under its number.
    this.refused.set(asked, PASSING.has(result.code) ? { count, at: -Infinity, why } : { count, at: this.clock(), why, leader });
    if (PASSING.has(result.code)) return null;
    if (result.code === RESUBMIT_REJECTED_CODE) { this.refused.set(asked, { count, at: Infinity, why: RESUBMIT_REJECTED_CODE }); return waits(); }
    return troubled(why, leader);
  }

  /** Said once, whatever happens in between. `cannot`: the Session takes no more words. */
  private async say(look: Look, what: string, words: string): Promise<{ messageId: string; sent: "said" | "later" | "cannot" }> {
    const { record, url } = look, messageId = fixedId("own-pr-word", record.projectId, record.id, url, what);
    if (this.said.has(messageId)) return { messageId, sent: "said" };
    if (record.state !== "open" && record.state !== "preparing") return { messageId, sent: "cannot" };
    const before = this.refused.get(messageId);
    if (record.state !== "open" || before && this.clock() - before.at < wait(before.count)) return { messageId, sent: "later" };
    const answer = await this.deps.say(record.projectId, record.sessionId, words, messageId, fixedId("own-pr-say", this.start, messageId, String(before?.count ?? 0)))
      .catch((error: unknown) => { if (error instanceof DomainError) return { ok: false, reason: error.code }; throw error; });
    // Here already, from before the service was restarted; the words may have become others meanwhile.
    if (answer.ok || await this.deps.uow.read(record.projectId, reader => reader.sessionMessages!.getSessionMessage(messageId))) { this.said.add(messageId); this.refused.delete(messageId); return { messageId, sent: "said" }; }
    this.refused.set(messageId, { count: (before?.count ?? 0) + 1, at: this.clock(), why: answer.reason ?? "" });
    return { messageId, sent: "later" };
  }

  /** An identity the service does steps or speaks in the name of; the words why not when it is a person's or the owner's, null when there is none that may write Tasks. */
  private async standIn(projectId: string, actorId: string | null, called: string): Promise<Principal | string | null> {
    if (!actorId) return null;
    // A person who may not write Tasks can still be spoken as.
    if ((await this.deps.principal(projectId, actorId))?.identityKind === "human" || actorId === await this.deps.owner(projectId))
      return `配置里的${called}是真人或者项目所有者。服务不用这个身份替他登记、交付、说话，请配成一个智能体。`;
    return this.writer(projectId, actorId);
  }
  private async writer(projectId: string, actorId: string): Promise<Principal | null> {
    const found = await this.deps.principal(projectId, actorId);
    return found && hasPermission(found, projectId, "task") ? found : null;
  }

  /** The Task of this pull request: the one registered here, else one that handed the same pull request in. */
  private async task(projectId: string, pullRequest: OwnSessionPullRequest): Promise<TaskNow | null> {
    const own = pullRequestTaskId(projectId, pullRequest.url);
    return this.deps.uow.read(projectId, async reader => {
      const id = await reader.getTask(own) ? own : await reader.ownSessions!.deliveredBy(pullRequest);
      const task = id ? await reader.getTask(id) : null;
      if (!task) return null;
      const [revisions, deliveries, observations, proposal] = [await reader.listTaskRevisions(task.id), await reader.listDeliveries(task.id), await reader.listObservations(task.id), await reader.getTaskProposal(task.id)];
      const versions = new Map(revisions.map(value => [value.id, value.version]));
      // Reopened because the pull request was is the same round; the Leader sending it back to the start begins another.
      const from = Math.max(0, ...revisions.filter(value => value.state === "todo" && value.reason !== REOPENED_REASON).map(value => value.version));
      const round = deliveries.filter(value => (versions.get(value.taskRevisionId) ?? 0) > from).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((delivery): Handed => {
        const answers = observations.filter(value => value.deliveryId === delivery.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const answer = answers.filter(value => sendsBack(value, proposal?.flowName) || value.result === "used" && value.observer === proposal?.consumer).at(-1) ?? answers.at(-1);
        return { id: delivery.id, head: delivery.artifactRevision.toLowerCase(), at: delivery.createdAt, current: delivery.taskRevisionId === task.currentRevisionId, answeredAt: answer?.createdAt ?? null, answer: !answer ? "none"
          : sendsBack(answer, proposal?.flowName) ? "back" : answer.result === "used" && answer.conditionReview?.results.every(value => value.result === "passed") !== false ? "right" : "unseen" };
      });
      return { id: task.id, ours: task.id === own, untilUsed: proposal?.completionBoundary === "used", state: task.state, version: task.version, revisionId: task.currentRevisionId,
        reason: revisions.find(value => value.id === task.currentRevisionId)?.reason ?? "", round };
    });
  }
}
const shownAs = (work: OwnSessionWork | null) => JSON.stringify(work && [work.taskId, work.step, work.failures, work.why]);
