import { createHash, randomUUID } from "node:crypto";
import { hasPermission, type AcceptanceItem, type CommandResult, type ConsumerObservation, type Principal, type TaskState } from "@evoloop/contracts";
import { ownSessionIsDoingIt, ownSessionIsStuck, ownSessionNoted, ownSessionSaid, ownSessionWasMerged, type OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionPullRequest, OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import type { SessionMessageRecord, SessionMessageState } from "@evoloop/contracts/session-messages";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import { pullRequestUrl } from "@evoloop/contracts";
import { sendsBack } from "@evoloop/core";
import { RESUBMIT_REJECTED_CODE } from "@evoloop/core/resubmission-guard";
import type { LeaderHeard } from "../leader-word.js";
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
  /** Says something to the one who tries it, by the way its work comes to it. */
  askAcceptor(projectId: string, actorId: string, words: string, messageId: string, operationId: string): Promise<{ ok: boolean; reason?: string }>;
  /** Whom that is said as: its way can name another one than the Leader notices do. Null when there is no way. */
  asker(projectId: string, actorId: string): Promise<string | null>;
  tellLeader(projectId: string, about: string, words: string): Promise<LeaderHeard>;
  /** Whether he was told of this one before, however long ago. */
  leaderHas(projectId: string, about: string): Promise<boolean>;
  onlyMainAdded(repository: string, defaultBranch: string, number: number, from: string, to: string, merged: string | null): Promise<boolean>;
  now(): string;
}

/** A stable UUID, so that doing a step again after a restart is the same operation. */
const fixedId = (...parts: string[]) => {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
/**
 * Opens another Session on the branch of one that is over, for the same pull request, under a number of its own. Null when there is nothing
 * to do but wait: it was just made, or another one has the pull request already or is only now being ended. Otherwise why nobody goes on.
 */
export type ContinueSession = (record: OwnSessionRecord, id: string, title: string) => Promise<string | null>;
/** Why, as part of what the Leader is told of: the same thing for another reason is told him as well. */
const inShort = (why: string) => createHash("sha256").update(why).digest("hex").slice(0, 12);
/** The same pull request is the same Task, whichever Session it was opened from. */
export const pullRequestTaskId = (projectId: string, url: string) => fixedId("own-pr-task", projectId, pullRequestUrl(url) ?? url);

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
/** An answer to what was asked for is not waited for any longer than this. */
const ANSWER_MS = 30 * MINUTE;
/** Refused this often on end, over a quarter of an hour, it is somebody's to hear of. */
const REFUSED = 3;
/** A refused step is tried again after 5 min, 10, 20 … at most 6 h; what lost against another writer, at the next look. */
const PASSING = new Set(["VERSION_CONFLICT", "TASK_BUSY"]);
const wait = (count: number) => Math.min(5 * MINUTE * 2 ** (count - 1), 360 * MINUTE);
/** Sent back this often, it needs another approach and not another try. */
export const TRIES = 3;
/** So many commits on end whose checks fail are no better: whoever makes them needs another approach as well. */
export const FAILED_COMMITS = 5;
export const CLOSED_REASON = "PR 没合就关了，服务代办取消。", REOPENED_REASON = "PR 又打开了，服务代办重开。";

interface Handed {
  id: string; head: string; at: string;
  /** For the Task as it is now: one that was changed or reopened since asks to be handed in again. */
  current: boolean;
  answer: "none" | "right" | "back" | "unseen"; answeredAt: string | null;
  /** What did not hold, item by item, as whoever tried it wrote it; and how often it was tried without seeing all of it. */
  found: string; unseen: number;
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
  /** How the Leader wants it done instead, when that is what began this round. */
  approach: { id: string; words: string } | null;
}
interface Trouble { step: "not_registered" | "leader" | "fixing"; why: string }
interface Seen {
  pr: PullRequestDetails | null;
  /** The commit whose checks were all seen passed, and with how many: a check that begins later is not missed. */
  passed: { head: string; checks: number; times: number } | null;
  /** The last commit handed in and the present one, and whether only the main line came in between. */
  same: { from: string; to: string; only: boolean } | null;
  trouble: Trouble | null;
  /** The commit that was sent back before and is not taken again as it is. */
  refusedHead: string | null;
  /** The Session is over and another one goes on with the pull request: that one does every step. */
  byAnother: boolean;
  /** When what was asked for was asked first, and when the Turns that answer what was said were first seen over, by message. */
  askedAt: number | null; over: Map<string, number>;
  shown: string | null; shownAt: string | null;
  /** The numbers the clients were told of last. */
  sized: string | null;
  /** The Leader was told of what it waits for him for, or had been, when it was looked at last. */
  told: boolean;
  /** The Session was at something at the last look that asked. */
  atWork: boolean;
}
type Checks = "running" | "failed" | "passed";
interface Look { record: OwnSessionRecord; project: OwnSessionsProject; pr: PullRequestDetails; seen: Seen; url: string; startedAt: number; trouble: Trouble | null;
  /** What the Leader has to hear of a refusal was said. */
  told: boolean; next: ContinueSession;
  /** He was told of anything, or had been. */
  leaderTold: boolean;
  /** Who has it now is only known at a later look: a Turn was seen over for the first time, the commit turned out to be one that was sent back, or whether it merges is still being worked out. */
  unsure: boolean }

const checksOf = (pr: PullRequestDetails): Checks => pr.checks.some(check => check.status === "failure" || check.status === "cancelled") ? "failed"
  : !pr.checks.length || pr.checks.some(check => check.status === "pending") ? "running" : "passed";
const backs = (task: Pick<TaskNow, "round">) => task.round.filter(item => item.answer === "back").length;
const AGAIN = "改好再推上来。检查会自己再跑，过了会自动再试，不用另外说。";
/** Said the second time: the Leader reads the pull request, not the Session. */
const OR_SAY_WHY = "要是觉得不用改，把为什么写成 PR 上的一条评论，组长照着定。";
/** What did not hold or was not seen, as whoever tried it wrote it: words to be read, long ones cut. */
const foundIn = (observation: ConsumerObservation, items: readonly AcceptanceItem[] | undefined): string => {
  const cut = (value: string, most = 600) => { const line = value.replace(/\s+/g, " ").trim(); return line.length > most ? `${line.slice(0, most)}…` : line; };
  const open = observation.conditionReview?.results.filter(value => value.result !== "passed") ?? [];
  const lines = open.map(value => { const item = items?.[value.number - 1];
    return `- ${item ? `${cut(item.how ?? "")}；应该看到：${cut(item.expect ?? "")}` : cut(value.condition)}\n  ${value.result === "failed" ? "看到的" : "没看成"}：${cut(value.seen ?? "")}${"reason" in value && value.reason ? `。${cut(value.reason)}` : ""}`; });
  return [...lines, `${lines.length ? "总的说：" : ""}${cut(observation.reason || observation.evidence || "没写原因。", 1500)}`].join("\n").slice(0, 6000);
};
const failedNames = (pr: PullRequestDetails) => {
  const names = [...new Set(pr.checks.filter(check => check.status === "failure" || check.status === "cancelled").map(check => check.name.slice(0, 80)))];
  return names.slice(0, 8).join("、") + (names.length > 8 ? ` 等 ${names.length} 项` : "");
};

/** What becomes of what the service has to say, by the state of the Session it is said to. */
const unheard: Partial<Record<OwnSessionRecord["state"], string>> = { kept: "会话放着，没人接着改。接着做它，还没听过的话服务会说给它。", failed: "会话没建起来，在它那里重试，服务就接着说。",
  ending: "会话正在结束，结束完服务在这条分支上另开一个接着改。", ended: "会话结束了，服务在这条分支上另开一个接着改。" };
/** Nobody is at the work in one of these. */
const isGone = (record: OwnSessionRecord) => record.state === "ended" || record.state === "failed" || record.state === "kept";
/** Said after why it waits for the Leader, and only once that is so. */
const LEADER_TOLD = "已经告诉组长。";
const BY_ANOTHER = "由这个 PR 的另一个会话接着，走到哪看那边。";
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
export function workOf(recorded: OwnSessionPullRequest, session: OwnSessionRecord["state"], task: TaskNow | null, seen: Pick<Seen, "pr" | "same" | "trouble" | "refusedHead" | "byAnother" | "told">): OwnSessionWork | null {
  const { pr, trouble } = seen, state = pr?.state ?? recorded.state, last = task?.round.at(-1), failures = task ? backs(task) : 0;
  const at = (step: OwnSessionWorkStep, why: string | null = null, since: string | null = null): OwnSessionWork =>
    ({ taskId: task?.id ?? null, step, failures, why: why ?? (state === "open" && seen.byAnother ? BY_ANOTHER : null), since, mergedAt: pr?.mergedAt ?? null, size: pr?.size ?? null });
  const unknown = "服务刚起来，还没去查这个 PR。", silent = seen.byAnother ? BY_ANOTHER : unheard[session] ?? "", told = seen.byAnother ? BY_ANOTHER : seen.told ? LEADER_TOLD : "";
  if (state === "closed") return at("closed");
  if (!task && state === "merged") return null;
  if (!task) return at("not_registered", trouble?.why ?? (pr ? null : unknown));
  if (task.state === "done" && task.untilUsed) return at("used");
  if (state === "merged") return at("to_install", untried(last, pr, seen.same), pr?.mergedAt ?? null);
  if (trouble) return at(trouble.step, `${trouble.why}${trouble.step === "leader" ? told : ""}`);
  if (task.state === "cancelled") return at("leader", "任务取消了，要接着做得由组长重开。");
  if (failures >= TRIES) return at("leader", `${failures} 次没过，要换个做法。${told}`, last!.answeredAt);
  if (last?.answer === "unseen") return last.unseen > 1 ? at("leader", `看了两次，还有没看成的。${told}`, last.answeredAt) : at("trying", "有没看成的，请它再看一次。", last.answeredAt);
  if (pr?.mergeable === false) return at("conflict", silent || null);
  if (pr && checksOf(pr) === "failed") return at("checks_failed", `没过的：${failedNames(pr)}。${silent}`);
  if (pr && checksOf(pr) === "running") return at("checks_running", pr.checks.length ? null : "PR 上还没有检查。");
  // Another commit than the one that was tried, and more in it than the main line: it is about to be handed in.
  const tried = last && (last.current || last.answer === "back") && (!pr || sameCommit(last, pr, seen.same));
  if (!tried && pr && seen.refusedHead === pr.headRefOid) return at("fixing", `这个提交被退回过，等它推新的。${silent}`);
  if (!tried) return at("checks_running", pr ? pr.isDraft ? "PR 又改成草稿了，标成可以看了再接着。" : null : unknown);
  if (last.answer === "back") return at("fixing", `没过的原因由服务发给它，改好推上来会自动再试。${silent}`, last.answeredAt);
  return last.answer === "right" ? at("to_merge", null, last.answeredAt) : at("trying", null, last.at);
}

export class PullRequestWork {
  private readonly seen = new Map<string, Seen>();
  /** Refused steps by what was asked: how often, when last, and the words. */
  private readonly refused = new Map<string, { count: number; at: number; why: string; leader?: [about: string, words: string] }>();
  /** Part of every operation's number: a refusal is answered the same for ever under its number, and how often it was refused is not kept. */
  private readonly start = randomUUID();
  /** The commits whose checks failed, by Task, with what failed: since all passed at one of them, or since the Leader's last approach. Counted anew by a service that was started again. */
  private readonly failed = new Map<string, { approach: string | null; commits: Map<string, string> }>();
  /** What was written last of who has each Task, and for which revision. */
  private readonly doing = new Map<string, string>();
  /** One look at a Task at a time, also when two Sessions have the same pull request. */
  private readonly busy = new Map<string, Promise<unknown>>();
  constructor(private readonly deps: PullRequestWorkDeps) {}

  private at(record: OwnSessionRecord): Seen {
    const key = `${record.projectId}\u0000${record.id}\u0000${record.pullRequest!.url}`;
    let seen = this.seen.get(key);
    if (!seen) this.seen.set(key, seen = { pr: null, passed: null, same: null, trouble: null, refusedHead: null, byAnother: false, askedAt: null, over: new Map(), shown: null, shownAt: null, sized: null, told: false, atWork: false });
    return seen;
  }
  private clock() { return Date.parse(this.deps.now()); }

  /** What the owner is shown of it now. */
  async view(record: OwnSessionRecord): Promise<OwnSessionWork | null> {
    if (!record.pullRequest) return null;
    const seen = this.at(record);
    const work = workOf(record.pullRequest, record.state, await this.task(record.projectId, record.pullRequest), seen);
    return work && { ...work, since: work.since ?? (seen.shown === shownAs(work) ? seen.shownAt : null) };
  }

  /**
   * One look, with what `gh` just said. False when something that has to be done before the pull request is left alone could not be:
   * the caller then asks again, and does not write yet that it was merged or closed.
   */
  async look(input: OwnSessionRecord, project: OwnSessionsProject, pr: PullRequestDetails, next: ContinueSession): Promise<boolean> {
    const url = pullRequestUrl(input.pullRequest!.url) ?? input.pullRequest!.url, taskId = pullRequestTaskId(input.projectId, url);
    for (let before = this.busy.get(taskId); before; before = this.busy.get(taskId)) await before;
    const work = this.once(input, project, pr, url, next).finally(() => this.busy.delete(taskId));
    this.busy.set(taskId, work.catch(() => undefined));
    return work;
  }
  private async once(input: OwnSessionRecord, project: OwnSessionsProject, pr: PullRequestDetails, url: string, next: ContinueSession): Promise<boolean> {
    const record = await this.deps.uow.read(input.projectId, reader => reader.ownSessions!.get(input.id)) ?? input, seen = this.at(input);
    const head = pr.headRefOid ?? "", passed = checksOf(pr) === "passed" ? pr.checks.length : 0;
    seen.pr = pr;
    seen.passed = !passed ? null : seen.passed?.head === head && seen.passed.checks === passed ? { ...seen.passed, times: seen.passed.times + 1 } : { head, checks: passed, times: 1 };
    // Passed is seen so twice, here as where it is handed in.
    if ((seen.passed?.times ?? 0) > 1) this.failed.delete(pullRequestTaskId(record.projectId, url));
    const look: Look = { record, project, pr, seen, url, startedAt: this.clock(), trouble: null, told: true, next, leaderTold: false, unsure: false };
    let done = false;
    try { done = await this.step(look); }
    finally {
      seen.trouble = look.trouble; seen.told = look.leaderTold;
      const work = workOf(record.pullRequest!, record.state, await this.task(record.projectId, record.pullRequest!), seen), shown = shownAs(work), sized = JSON.stringify(work?.size ?? null), changed = shown !== seen.shown, resized = sized !== seen.sized;
      if (changed) {
        // Not known since when, for what was already so when the service started. That the Leader was told of it is nothing new of the work.
        if (seen.shown === null || shown.replace(LEADER_TOLD, "") !== seen.shown.replace(LEADER_TOLD, "")) seen.shownAt = seen.shown === null ? null : this.deps.now();
        seen.shown = shown;
      }
      seen.sized = sized;
      // More was pushed and it is at the same step: nothing new since when, but other numbers to be shown.
      if (changed || resized) await this.deps.uow.transaction(record.projectId, tx => tx.ownSessions!.announce(record.id));
    }
    return done;
  }

  private async step(look: Look): Promise<boolean> {
    const { record, project, pr } = look, { projectId } = record;
    // Two of them would take each other's steps: what the one at work has pushed half way would be handed in for the one that is over.
    look.seen.byAnother = pr.state === "open" && isGone(record) && (await this.sameOnes(record)).some(value => !isGone(value));
    if (look.seen.byAnother) return true;
    let task = await this.task(projectId, record.pullRequest!);
    if (task && !task.ours || !task && pr.state !== "open") return true;
    const [leader, author, speaker] = await Promise.all([this.standIn(projectId, await this.deps.leader(projectId), "组长"), this.standIn(projectId, project.actorId, "收话身份"),
      this.standIn(projectId, await this.deps.speaker(projectId), "发话身份")]);
    const no = [leader, author, speaker].find(value => typeof value === "string") ?? null;
    if (!task) {
      // Found on a branch that was there before the Session: somebody else's, until the owner asks for it here. It is shown, and nothing is done with it.
      if (pr.createdAt && Date.parse(pr.createdAt) < Date.parse(record.createdAt) && !await this.deps.uow.read(projectId, reader => reader.ownSessions!.askedForPullRequest(record.id))) {
        look.trouble = { step: "not_registered", why: "这个 PR 在会话开始以前就开着，在这里按过提 PR 才登记。" };
        return true;
      }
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
    const last = task.round.at(-1);
    // Handing in makes another revision, and then it waits for whoever tries it.
    if (!await this.handIn(look, author, task) && !look.unsure && (!last?.current || last.answer === "back" && backs(task) < TRIES))
      await this.sayWhoHasIt(leader, projectId, task, look.trouble?.step === "leader" ? ownSessionIsStuck : ownSessionIsDoingIt);
    return true;
  }

  /** The other Sessions with this pull request. */
  private sameOnes(record: OwnSessionRecord): Promise<OwnSessionRecord[]> {
    return this.deps.uow.read(record.projectId, async reader => (await reader.ownSessions!.list()).filter(value => value.id !== record.id && value.pullRequest?.url === record.pullRequest!.url));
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
    const said = await this.say(look, "words", `PR #${record.pullRequest!.number}（${url}）的正文里还缺：${words.missing.join("、")}。请照下面的格式补进 PR 正文，只改正文，不用动代码。补好就登记成任务，会有人照着一条条试。\n\n${PULL_REQUEST_FORMAT}`);
    if (said.sent === "cannot") return true;
    const { since, over } = await this.turn(look, said.messageId);
    return over || startedAt - (since ?? seen.askedAt) >= ANSWER_MS;
  }
  /**
   * Whether the Turn that answers a message of ours is over. True only from the look after the one that saw it over: what that Turn
   * pushed, or wrote into the description, may not have been there yet when `gh` was asked for this one.
   */
  private async turn(look: Look, messageId: string): Promise<{ since: number | null; over: boolean; state: SessionMessageState | null; still: number }> {
    const message = await this.message(look.record.projectId, messageId);
    const since = message ? Date.parse(message.createdAt) : null, state = message?.state ?? null, at = look.seen.over.get(messageId);
    // For how long it is what it is now: one that was taken up and put back into the queue waits anew.
    const still = message ? look.startedAt - Date.parse(message.updatedAt) : 0;
    if (!state || state === "queued" || state === "processing" || state === "unknown") return { since, over: false, state, still };
    // At the next thing by now, it may be over with that one too at the next look.
    if (at === undefined) { look.seen.over.set(messageId, look.startedAt); await this.atWork(look); look.unsure = true; return { since, over: false, state, still }; }
    return { since, over: look.startedAt > at, state, still };
  }
  private message(projectId: string, messageId: string) {
    return this.deps.uow.read(projectId, reader => reader.sessionMessages!.getSessionMessage(messageId));
  }

  // ---- handing in ----

  /** True when it was handed in. */
  private async handIn(look: Look, author: Principal, task: TaskNow): Promise<boolean> {
    const { record, pr, seen, url } = look, head = pr.headRefOid ?? "", last = task.round.at(-1);
    const number = record.pullRequest!.number, short = head.slice(0, 8);
    if (!/^[0-9a-f]{40}$/.test(head)) return false;
    if (backs(task) >= TRIES) { await this.toLeader(look, `own-pr-tries:${last!.id}`, `任务「${pr.title.slice(0, 200)}」（${task.id}）${TRIES} 次没过，服务不再叫会话改了，要换个做法：${url}\n\n${task.round
      .filter(item => item.answer === "back").map((item, index) => `第 ${index + 1} 次（提交 ${item.head.slice(0, 8)}）：\n${item.found.slice(0, 2500)}`).join("\n\n")}\n\n想好了用 task.reopen 退回待办，reason 就写新做法：服务把这句话原样发给会话，次数从头数。不做了就取消。`); return false; }
    if (last?.answer === "unseen") { await this.lookAgain(look, task, last); return false; }
    // What it was registered as is fixed; a page changed later would be tried as if none had been.
    const pages = pageFiles(pr.files);
    if (pages.length || readPullRequestWords(pr.body).changesPages || !pr.allFiles) {
      const [kind, why] = pages.length ? ["files", `登记的时候没动页面，后来动了（${pages[0]}）。`] : pr.allFiles ? ["words", "登记的时候没改页面，现在正文写了改。"] : ["unseen", "改到的文件太多，看不全有没有动页面。"];
      look.trouble = { step: "leader", why };
      await this.toLeader(look, `own-pr-pages:${task.id}:${kind}`, `任务「${pr.title.slice(0, 200)}」（${task.id}）照 ${url} 登记的：${why}改页面要先有画稿，所以没有交付。请定：把页面的改动拿出去，还是取消这件、按改页面的另走。`);
      return false;
    }
    // What did not hold still did not when the Task was closed and opened again meanwhile, or its text changed.
    const same = !!last && (last.current || last.answer === "back") && await this.sameWork(look, last.head, head);
    // What it is to do next is said before anything else, and what it pushes counts once the Turn that heard it is over.
    if (task.approach && !task.round.length && !await this.approached(look, task, task.approach)) return false;
    if (last?.answer === "back" && !await this.sentBack(look, task, last, same)) return false;
    const failed = this.failedOnEnd(task);
    if (pr.mergeable === false) {
      // The Leader was told that the Session is left alone: with a conflict on top of it, too.
      if (failed.size >= FAILED_COMMITS) return this.failsOn(look, task, failed);
      return this.untilPushed(look, task, "conflict", "和主线冲突这件事", `PR #${number} 和主线冲突了（提交 ${short}）。把主线并进来，解决冲突，再推上来。检查会自己再跑。`,
        `PR #${number} 没有新的提交，和主线还是冲突（提交 ${short}）。把主线并进来，解决冲突，再推上来。检查会自己再跑。`, `提交 ${short} 和主线冲突。`);
    }
    const checks = checksOf(pr);
    if (checks === "failed") {
      // Said when all of them are over, so that it hears of every one that failed at once.
      if (pr.checks.some(check => check.status === "pending")) return false;
      const names = failedNames(pr);
      if (failed.set(head, names).size >= FAILED_COMMITS) return this.failsOn(look, task, failed);
      return this.untilPushed(look, task, "checks", "检查没过这件事", `PR #${number} 的检查没过（提交 ${short}）：${names}。看一下日志，改好再推上来。检查会自己再跑，过了就交给人试。`,
        `PR #${number} 没有新的提交，检查还是没过（提交 ${short}）：${names}。看一下日志，改好再推上来。检查会自己再跑，过了就交给人试。`, `提交 ${short} 没过的检查：${names}。`);
    }
    // Not worked out yet, as after every change of the main line: who has it stays as it is written, or the day the Leader is reminded after would begin anew each time.
    if (pr.mergeable === null) look.unsure = true;
    if (checks !== "passed" || pr.mergeable === null || pr.isDraft || same) return false;
    // Twice in a row: a check that only begins when another one is over is not there yet at the first look.
    if ((seen.passed?.times ?? 0) < 2) return false;
    return !!await this.act(look, author, task, { type: "delivery.record", taskId: task.id, expectedVersion: task.version, artifactRef: url, artifactRevision: head,
      contentHash: createHash("sha256").update(url + head).digest("hex"), technicalResult: "passed",
      technicalEvidence: `PR 上 ${pr.checks.length} 项检查全过：${[...new Set(pr.checks.map(check => check.name.slice(0, 80)))].slice(0, 20).join("、")}`,
      reason: "检查过了，服务替自己开的会话交付。" });
  }

  /** What is wrong with the present commit is said, once more when it was heard and nothing was pushed, and then it is the Leader's. */
  private async untilPushed(look: Look, task: TaskNow, kind: "conflict" | "checks", called: string, first: string, again: string, forLeader: string): Promise<false> {
    const what = `${look.pr.headRefOid}`;
    if (await this.heard(look, `${kind}:${what}`, first) !== "over" || await this.heard(look, `${kind}-again:${what}`, `${again}${OR_SAY_WHY}`) !== "over") return false;
    // His new way of doing it, with nothing pushed for that either, is another thing to tell him; but not before it was heard.
    const approach = task.round.length ? null : task.approach;
    if (approach && !await this.took(look, `approach:${approach.id}`)) { await this.heard(look, `approach:${approach.id}`, this.newWay(look, approach.words)); return false; }
    // A Turn that failed is over as well, and may never have begun.
    const came = !approach ? "" : (await this.word(look, `approach:${approach.id}`)).message?.state === "failed" ? "上次写的新做法，发给它的那一轮没跑成，它可能没听到。" : "上次写的新做法它听过了。";
    return this.silent(look, task, `own-pr-silent:${task.approach?.id ?? task.id}:${kind}:${what}`, called, `${forLeader}${came}`);
  }
  /** The commits on end whose checks failed, oldest first, with what failed. */
  private failedOnEnd(task: TaskNow): Map<string, string> {
    const approach = task.approach?.id ?? null;
    let since = this.failed.get(task.id);
    if (!since || since.approach !== approach) this.failed.set(task.id, since = { approach, commits: new Map() });
    return since.commits;
  }
  /** The Session is not told of it any more. What passes, or is pushed by itself, goes on all the same. */
  private async failsOn(look: Look, task: TaskNow, commits: Map<string, string>): Promise<false> {
    look.trouble = { step: "leader", why: `连着 ${commits.size} 个提交检查都没过，要换个做法。` };
    const first = [...commits].slice(0, FAILED_COMMITS);
    await this.toLeader(look, `own-pr-checks:${task.id}:${first.at(-1)![0]}`, `任务「${look.pr.title.slice(0, 200)}」（${task.id}）连着 ${FAILED_COMMITS} 个提交检查都没过，服务不再叫会话改了，要换个做法：${look.url}\n\n${first
      .map(([head, names]) => `- 提交 ${head.slice(0, 8)}：${names}`).join("\n")}\n\n想好了用 task.reopen 退回待办，reason 就写新做法：服务把这句话原样发给会话，次数从头数。检查自己过了的，照样接着走。不做了就取消。`);
    return false;
  }

  /** Whether this commit is what was tried then, with nothing but the main line taken in since. */
  private async sameWork(look: Look, from: string, to: string): Promise<boolean> {
    const { record, project, pr, seen } = look, open = pr.state === "open";
    if (from === to) return true;
    // What was found while it was open is asked again once it is merged: it can have been merged while that was being found out.
    if (!open || seen.same?.from !== from || seen.same.to !== to) {
      const branch = project.repositories.find(value => value.id === record.repository?.id)?.defaultBranch;
      seen.same = { from, to, only: !!branch && (open || !!pr.mergeCommit)
        && await this.deps.onlyMainAdded(record.repository!.path, branch, record.pullRequest!.number, from, to, open ? null : pr.mergeCommit) };
    }
    return seen.same.only;
  }

  /** What was tried did not hold: the Session is told what, once more when it pushed nothing, and then it is the Leader's. True when what is there now may go on. */
  private async sentBack(look: Look, task: TaskNow, last: Handed, same: boolean): Promise<boolean> {
    const { record, pr, url } = look, number = record.pullRequest!.number, short = last.head.slice(0, 8);
    // Nobody is at it any more: what is there now is all there will be.
    if (!same && isGone(record)) return true;
    const heard = await this.heard(look, `back:${last.id}`, `PR #${number}（${url}）有人照着试了，没过（提交 ${short}，第 ${backs(task)} 次）。下面抄自验收记录：\n\n${last.found}\n\n${AGAIN}`, same);
    if (!same) return heard !== "no";
    if (heard !== "over" || await this.heard(look, `back-again:${last.id}`, `PR #${number} 上还是试过的那个提交 ${short}，没有新的改动，所以没有再试。没过的是：\n\n${last.found}\n\n${AGAIN}${OR_SAY_WHY}`) !== "over") return false;
    return this.silent(look, task, `own-pr-silent:${last.id}`, "没过的原因", last.found);
  }
  private newWay(look: Look, words: string): string { return `组长定了，换个做法接着改 PR #${look.record.pullRequest!.number}（${look.url}）：\n\n${words}\n\n${AGAIN}`; }
  /** The Leader wrote another way of doing it: the Session is told before anything is handed in again, and once more when it pushed nothing. */
  private async approached(look: Look, task: TaskNow, approach: { id: string; words: string }): Promise<boolean> {
    const { record, pr, seen, url } = look, number = record.pullRequest!.number;
    // One that heard it and is over has done what it was going to do.
    const what = `approach:${approach.id}`, refused = seen.refusedHead === pr.headRefOid;
    const heard = !refused && isGone(record) && await this.took(look, what) ? "over"
      : await this.heard(look, what, this.newWay(look, approach.words), refused);
    if (heard === "no") { look.trouble ??= { step: "fixing", why: "组长定了新做法，等会话听完再接着。" }; return false; }
    // Not known before it was handed in again and refused, so the first look after that Turn goes on.
    if (!refused) return true;
    if (heard !== "over" || await this.heard(look, `approach-again:${approach.id}`, `PR #${number} 上还是退回过的那个提交，没有新的改动。组长定的做法是：\n\n${approach.words}\n\n${AGAIN}${OR_SAY_WHY}`) !== "over") return false;
    return this.silent(look, task, `own-pr-silent:${approach.id}`, "新做法", approach.words);
  }
  private async silent(look: Look, task: TaskNow, about: string, what: string, words: string): Promise<false> {
    // Given something else since, it may push yet. Once the Leader knows, it is his, whatever the Session is at.
    if (!await this.deps.leaderHas(look.record.projectId, about) && await this.atWork(look)) return false;
    look.trouble = { step: "leader", why: `${what}说了两次，没有推新的提交。` };
    await this.toLeader(look, about, `任务「${look.pr.title.slice(0, 200)}」（${task.id}）的${what}跟会话说了两次，它没有推新的提交：${look.url}\n\n${words}\n\n它要是觉得不用改，理由会写在 PR 的评论里，先看一眼。再定怎么办：用 task.reopen 退回待办，reason 写新做法，服务会发给它；不做了就取消。`);
    return false;
  }

  /** Part of it could not be looked at: whoever tries it is asked once more, and then it is the Leader's. */
  private async lookAgain(look: Look, task: TaskNow, last: Handed): Promise<void> {
    const { record, project, pr, url } = look, { projectId } = record, about = `任务「${pr.title.slice(0, 200)}」（${task.id}）`;
    const messageId = fixedId("own-pr-look-again", projectId, last.id);
    const leader = async (why: string) => {
      look.trouble = { step: "leader", why };
      await this.toLeader(look, `own-pr-unseen:${last.id}:${inShort(why)}`, `${about}试的人有没看成的：${why}${url}\n\n${last.found}\n\n请定：给它缺的东西让它再看，或者换个人试。`);
    };
    if (last.unseen > 1) return leader("看了两次，还是没看成。");
    const { there, why } = await this.post(messageId, async operationId => {
      const asker = await this.standIn(projectId, await this.deps.asker(projectId, project.acceptorActorId!), "派活身份");
      return typeof asker === "string" ? { ok: false, reason: asker } : this.deps.askAcceptor(projectId, project.acceptorActorId!,
        `${about}，交付 ${last.id}：上一次有没看成的。\n\n${last.found}\n\n请对同一份交付再看一次，把每一条都重新登记一遍。真的看不成的，写明差什么，会交给组长。`, messageId, operationId);
    }, projectId);
    if (why) return leader(`请它再看一次的话发不出去（${why}）。`);
    const turn = there ? await this.turn(look, messageId) : null;
    if (turn?.over) await leader("请它再看了一次，没有新的结论。");
    else if (turn && this.lost(turn)) await leader("请它再看了一次，不知道它听没听到。");
  }

  /** The pull request is merged or closed: what is left to do before it is not looked at any more. */
  private async over(look: Look, leader: Principal, task: TaskNow): Promise<boolean> {
    const { record, pr, url } = look, open = task.state === "todo" || task.state === "in_progress";
    if (!open) return true;
    if (pr.state === "merged") {
      const last = task.round.at(-1);
      if (last?.answer === "right" && pr.headRefOid) await this.sameWork(look, last.head, pr.headRefOid);
      const why = untried(last, pr, look.seen.same);
      if (!why) return true;
      // It is not looked at again once it is written that it was merged, so the Leader hears of it first, and then nobody is said to be at it.
      return await this.toLeader(look, `own-pr-merged:${task.id}`, `任务「${pr.title.slice(0, 200)}」（${task.id}）的 PR ${url}：${why}任务还开着，请定怎么收。`) !== "later"
        && await this.sayWhoHasIt(leader, record.projectId, task, ownSessionWasMerged);
    }
    const done = await this.act(look, leader, task, { type: "task.cancel", taskId: task.id, expectedVersion: task.version, reason: CLOSED_REASON });
    // Refused: the Leader was told, and the pull request is closed all the same.
    return !!done || !!look.trouble && look.told;
  }

  /**
   * Until it is handed in, the Task reads as one that waits to be given to somebody, and the Leader is reminded of it: say on it that
   * somebody has it, or that the Session is stuck and the Leader was told. It stands for this revision of the Task only, and handing in makes
   * another. What anybody else wrote on it stays. That it was merged only takes the place of one of the other two: where neither stands,
   * nobody is said to be at it. False when another writer was first, and it is to be said at the next look.
   */
  private async sayWhoHasIt(leader: Principal, projectId: string, task: TaskNow, words: typeof ownSessionIsDoingIt | typeof ownSessionIsStuck | typeof ownSessionWasMerged): Promise<boolean> {
    const done = `${task.revisionId}:${words}`, leaders = words !== ownSessionIsDoingIt;
    if (!hasPermission(leader, projectId, "management") || this.doing.get(task.id) === done) return true;
    const now = await this.deps.uow.transaction(projectId, async tx => tx.attention?.getFollowUp(task.id)), version = now?.version ?? 0;
    const stands = now?.taskRevisionId === task.revisionId ? ownSessionSaid(now.actionTaken) : null;
    const stays = stands === null ? words === ownSessionWasMerged : stands === words || ![ownSessionIsDoingIt, ownSessionIsStuck, ownSessionWasMerged].includes(stands);
    const result = stays ? null : await this.deps.execute(leader, { type: "task.attention.followUp.set", projectId,
      operationId: fixedId("own-pr-doing", this.start, task.id, done, String(version)), taskId: task.id, expectedTaskVersion: task.version, expectedTaskRevisionId: task.revisionId,
      expectedVersion: version, waitingOn: { kind: leaders ? "leader" : "session", id: null }, decision: "waiting", actionTaken: words, evidenceRef: null,
      nextCheckAt: new Date(this.clock() + (leaders ? 1 : 3) * DAY).toISOString(), releaseHandoff: null, reason: ownSessionNoted })
      // Only words on the work list: no step waits for them, and the next look says them again.
      .catch((error: unknown) => { if (error instanceof DomainError) return { status: "rejected" as const, code: error.code }; throw error; });
    if (result?.status === "rejected") return !PASSING.has(result.code);
    this.doing.set(task.id, done);
    return true;
  }

  // ---- the rest ----

  /**
   * One step. The Task as it is afterwards, or null when it was not done. A refusal is not repeated at every look, the owner is shown
   * it, and the Leader is told once: only what lost against another writer is simply tried again.
   */
  private async act(look: Look, principal: Principal, task: TaskNow | null, command: Record<string, unknown> & { type: string }): Promise<TaskNow | null> {
    const { record, seen, url } = look, { projectId } = record;
    // The guard against handing in again what was sent back: nothing is wrong, another commit is waited for. Learnt only now, as after a restart, whose it is comes with the next look.
    const waits = () => { if (seen.refusedHead !== look.pr.headRefOid) look.unsure = true; seen.refusedHead = look.pr.headRefOid; return null; };
    const asked = createHash("sha256").update(JSON.stringify(command)).digest("hex"), before = this.refused.get(asked);
    const troubled = async (why: string, leader: [about: string, words: string] | undefined) => {
      look.trouble = { step: task ? "leader" : "not_registered", why };
      if (leader) look.told = await this.toLeader(look, ...leader) !== "later";
      return null;
    };
    if (before && this.clock() - before.at < wait(before.count)) return before.why === RESUBMIT_REJECTED_CODE ? waits() : troubled(before.why, before.leader);
    const result = await this.deps.execute(principal, { ...command, projectId, operationId: fixedId("own-pr-step", this.start, projectId, asked, String(before?.count ?? 0)) })
      .catch((error: unknown) => { if (error instanceof DomainError) return { status: "rejected" as const, code: error.code, message: error.message }; throw error; });
    if (result.status !== "rejected") { this.refused.delete(asked); return this.task(projectId, record.pullRequest!); }
    const doing = { "task.create": "登记", "task.start": "开工", "task.reopen": "重开", "task.cancel": "取消", "delivery.record": "交付" }[command.type] ?? command.type;
    const why = `${doing}被拒：${result.message.slice(0, 500).replace(/[。.]?$/, "。")}`, count = (before?.count ?? 0) + 1;
    const again = command.type === "task.cancel" ? "PR 已经关了，会话也结束的话，服务不会再试，请你来取消。" : "原因去掉以后，服务会自己再试。";
    // Not by the words: they can name a commit or a version, another one with every push.
    const leader: [string, string] = [`own-pr-refused:${pullRequestTaskId(projectId, url)}:${command.type}:${result.code}`,
      `自己开的会话里的 PR（${url}），服务代办${doing}被拒（${result.code}）：${result.message.slice(0, 1000)}\n${task ? `任务 ${task.id}。` : "还没有任务。"}${again}`];
    // The count goes on all the same: an operation that was refused stays refused under its number.
    this.refused.set(asked, PASSING.has(result.code) ? { count, at: -Infinity, why } : { count, at: this.clock(), why, leader });
    if (PASSING.has(result.code)) return null;
    if (result.code === RESUBMIT_REJECTED_CODE) { this.refused.set(asked, { count, at: Infinity, why: RESUBMIT_REJECTED_CODE }); return waits(); }
    return troubled(why, leader);
  }

  /**
   * The message these words are, when they were said. One that was taken back, as ending a Session does, was not heard: they are said again
   * under another number. Not for ever, for the owner can take them back by hand: the third is left as it is.
   */
  private async word(look: Look, what: string): Promise<{ messageId: string; message: SessionMessageRecord | null }> {
    const { record, url } = look;
    for (let again = 0; ; again++) {
      const messageId = fixedId("own-pr-word", record.projectId, record.id, url, what, ...again ? [String(again)] : []), message = await this.message(record.projectId, messageId);
      if (message?.state !== "cancelled" || again === 2) return { messageId, message };
    }
  }
  /** Whether the Session heard these words, and the Turn that did is over. */
  private async took(look: Look, what: string): Promise<boolean> {
    const { message } = await this.word(look, what);
    return !!message && !["queued", "processing", "unknown", "cancelled"].includes(message.state);
  }
  /** Said once, whatever happens in between. `cannot`: the Session is over or put away. */
  private async say(look: Look, what: string, words: string): Promise<{ messageId: string; sent: "said" | "later" | "cannot"; why: string | null }> {
    const { record } = look, { messageId, message } = await this.word(look, what);
    // Whatever it heard before, nobody is there now to do it.
    if (isGone(record)) return { messageId, sent: "cannot", why: null };
    if (message) return { messageId, sent: "said", why: null };
    // One that is being ended still holds its branch: what comes after it is not begun before it is over.
    if (record.state !== "open") return { messageId, sent: "later", why: null };
    const { there, why } = await this.post(messageId, operationId => this.deps.say(record.projectId, record.sessionId, words, messageId, operationId), record.projectId);
    return { messageId, sent: there ? "said" : "later", why };
  }
  /** Whether the message is there, from before the service was restarted too; and why not, once it was refused often enough on end. */
  private async post(messageId: string, send: (operationId: string) => Promise<{ ok: boolean; reason?: string }>, projectId: string): Promise<{ there: boolean; why: string | null }> {
    const before = this.refused.get(messageId), not = (value: { count: number; why: string }) => ({ there: false, why: value.count >= REFUSED ? value.why : null });
    if (await this.message(projectId, messageId)) return { there: true, why: null };
    if (before && this.clock() - before.at < wait(before.count)) return not(before);
    const answer = await send(fixedId("own-pr-say", this.start, messageId, String(before?.count ?? 0)))
      .catch((error: unknown) => { if (error instanceof DomainError) return { ok: false, reason: error.code }; throw error; });
    if (answer.ok) { this.refused.delete(messageId); return { there: true, why: null }; }
    const now = { count: (before?.count ?? 0) + 1, at: this.clock(), why: answer.reason ?? "没说原因" };
    this.refused.set(messageId, now);
    return not(now);
  }
  private unfinished(record: OwnSessionRecord) { return this.deps.uow.transaction(record.projectId, tx => tx.ownSessions!.unfinishedTurns(record.sessionId)); }
  /** Whether the Session is at anything, or was at the look before: what it pushed as that ended may not have been there yet when `gh` was asked for this one. */
  private async atWork(look: Look): Promise<boolean> {
    const before = look.seen.atWork;
    look.seen.atWork = (await this.unfinished(look.record)).some(value => value.state !== "unknown");
    if (look.seen.atWork || before) look.unsure = true;
    return look.seen.atWork || before;
  }
  private async toLeader(look: Look, about: string, words: string): Promise<LeaderHeard> {
    const heard = await this.deps.tellLeader(look.record.projectId, about, words);
    look.leaderTold = heard === "told";
    return heard;
  }
  /** Half an hour without knowing whether it was taken up. */
  private lost(turn: { still: number; state: SessionMessageState | null }): boolean {
    return turn.state === "unknown" && turn.still >= ANSWER_MS;
  }

  /**
   * Says what is to be done, and whether the Turn that heard it is `over`; `late` when it was not taken up for half an hour though the Session
   * does nothing, so that one that is held up does not hold up what was pushed meanwhile. One that is at work, on this or on anything else, is
   * waited for: what it pushes on the way is not done. A Session that was ended is carried on by another on the same branch, which is told the
   * same. Where nobody hears it and nothing was pushed either (`same`), the Leader does.
   */
  private async heard(look: Look, what: string, words: string, same = true): Promise<"no" | "late" | "over"> {
    const { record, pr, url } = look, about = `${pullRequestTaskId(record.projectId, url)}:${what.replace("-again:", ":")}`;
    const { messageId, sent, why } = await this.say(look, what, (await this.sameOnes(record)).some(value => value.createdAt < record.createdAt && value.state === "ended")
      ? `原来开这个 PR 的会话已经结束了，由你在同一条分支（${record.branch}）上接着改。先把分支拉到最新，看一遍 PR 的说明和改动。\n\n${words}` : words);
    // One thing of one pull request is told once for each reason, however many Sessions have it.
    const nobody = async (kind: string, short: string) => {
      look.trouble = { step: "leader", why: short };
      await this.toLeader(look, `own-pr-${kind}:${about}:${inShort(short)}`, `「${pr.title.slice(0, 200)}」要接着改：${url}\n${short}\n要说给会话的是：\n\n${words.slice(0, 6000)}`);
    };
    if (sent === "cannot") {
      const not = await look.next(record, fixedId("own-pr-next", record.projectId, url, what.replace("-again:", ":")), `接着改：${pr.title}`);
      if (not) await nobody("nobody", `没有人接着改。${not}`);
      return "no";
    }
    if (sent === "later") { if (why) await nobody("unsaid", `要说给会话的话一直发不出去（${why}）。`); return "no"; }
    const turn = await this.turn(look, messageId);
    if (turn.state === "cancelled") { if (same) await nobody("taken", "说给会话的话收回了三次，它没听到。"); return same ? "no" : "late"; }
    if (turn.over) return "over";
    // It may be at it still, so what was pushed meanwhile waits as well.
    if (this.lost(turn)) { await nobody("lost", "不知道会话听没听到，也不知道它停没停。"); return "no"; }
    if (turn.state !== "queued" || turn.still < ANSWER_MS) return "no";
    const turns = await this.unfinished(record);
    if (turns.some(value => value.state !== "unknown")) return "no";
    if (turns.length) { await nobody("lost", "话排着没轮到，不知道会话上一轮停没停。"); return "no"; }
    if (same) await nobody("held", "话排了半小时还没轮到，会话停着。");
    return "late";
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
        return { id: delivery.id, found: answer ? foundIn(answer, proposal?.acceptanceItems) : "", unseen: answers.length, head: delivery.artifactRevision.toLowerCase(), at: delivery.createdAt, current: delivery.taskRevisionId === task.currentRevisionId, answeredAt: answer?.createdAt ?? null, answer: !answer ? "none"
          : sendsBack(answer, proposal?.flowName) ? "back" : answer.result === "used" && answer.conditionReview?.results.every(value => value.result === "passed") !== false ? "right" : "unseen" };
      });
      // Sent back to the start by the Leader, for whom `reason` is where the new way of doing it goes; a later change of its text is not another one.
      const ordered = [...revisions].sort((a, b) => a.version - b.version);
      const anew = ordered.filter((value, index) => index > 0 && value.state === "todo" && ordered[index - 1]!.state !== "todo" && value.reason !== REOPENED_REASON).at(-1);
      return { id: task.id, ours: task.id === own, untilUsed: proposal?.completionBoundary === "used", approach: anew ? { id: anew.id, words: anew.reason } : null, state: task.state, version: task.version, revisionId: task.currentRevisionId,
        reason: revisions.find(value => value.id === task.currentRevisionId)?.reason ?? "", round };
    });
  }
}
const shownAs = (work: OwnSessionWork | null) => JSON.stringify(work && [work.taskId, work.step, work.failures, work.why]);
