import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hasDecisionAuthority, hasPermission, principalFromAuthEntry, type AuthConfig, type CommandResult, type Principal } from "@evoloop/contracts";
import { ownSessionScope, type OwnSessionAction, type OwnSessionRecord, type OwnSessionStore,
  type OwnSessionWord } from "@evoloop/contracts/own-session-store";
import { ownSessionPullRequestText, type OwnSession, type OwnSessionBranch, type OwnSessionPullRequest, type OwnSessionCreateRequest, type OwnSessionEndRequest,
  gitHubNotLoggedIn, ownSessionContinuedBusy, ownSessionMadeAgain, type OwnSessionEnding, type OwnSessionModelReply, type OwnSessionModelRequest, type OwnSessionOptions, type OwnSessionState, type OwnSessionCheckLog } from "@evoloop/contracts/own-sessions";
import { DomainError, type Reader, type Transaction, type UnitOfWork } from "@evoloop/contracts/ports";
import type { RuntimeHelper, RuntimeProvider } from "@evoloop/contracts/runtime";
import type { SceneCheck, SceneService } from "@evoloop/contracts/scene";
import type { SeatHoldCode, SeatMediaKept, SeatMessage, SeatMessageRecord, SeatSendRequest } from "@evoloop/contracts/seats";
import { toMediaRef } from "@evoloop/contracts/session-media";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";
import { releaseOwnStop } from "@evoloop/core";
import { applyOwnSessionRole } from "@evoloop/core/roles";
import { isProjectWriter } from "../auth.js";
import type { SessionMediaService } from "../chat-media/media.js";
import type { WaitingUploads } from "../chat-media/waiting.js";
import { realPathInsideRoots } from "../hub/roots.js";
import { assertRoom } from "./room.js";
import { Untold } from "../runtime/untold.js";
import type { OwnSessionsConfiguration, OwnSessionsProject } from "./config.js";
import type { ContinueSession, PullRequestWork } from "./work.js";
import { ownSessionOwner, ownerFault } from "./owner.js";
import * as repo from "./git.js";
import { endOfLog, PullRequestChecks } from "./checks.js";
import type { OwnSessionReviewService } from "./reviews.js";
import type { PullRequestFixes } from "./pull-request-fixes.js";
import { GitHubLogins } from "./github-login.js";
import { helperShown, HelpersDone } from "./helpers-done.js";
import { titleOf, type OwnSessionNames } from "./naming.js";
import { OwnSessionModelWork, type OwnSessionModelDeps } from "./model.js";
import { awaitsAnswer, because, leftBeside, leftUncommitted, notAllIn, ofNewOne, ofPullRequest, problemNow, pullRequestFailed, pullRequestProblem, saysLeft } from "./pull-request-words.js";
import { whyNotDone, type TurnCommands } from "./pull-request-why.js";
import { SAME_START_MS, stopCommands, type LeftRunning } from "../scene/processes.js";

/**
 * The owner's own Sessions (docs/architecture/own-sessions.md). Every request is written down first; making the worktree,
 * the Session, the pull request and the ending then go on from what is written, so a restart carries on where it was.
 */
export interface OwnSessionConfigured {
  ownSessions: OwnSessionsConfiguration | undefined; ownSessionsError: string | null;
  projectOwners: ReadonlyArray<{ projectId: string; actorId: string }>;
  messages: boolean; inputs: boolean;
}
/** What other parts of the service add; each is left out where this instance has not got it. */
/** `owners`: it may as well be the owner's (`SceneService.leftRunning`). */
type Left = LeftRunning & { owners: boolean };
export interface OwnSessionHooks {
  closeTerminals?(projectId: string, sessionId: string, why: "session_ended" | "kept"): Promise<void>;
  openTerminals?(projectId: string, sessionId: string): Promise<OwnSessionEnding["terminals"]>;
  latestCheck?(projectId: string, sessionId: string): Promise<SceneCheck | null>;
  services?(projectId: string, sessionId: string): Promise<Array<Pick<SceneService, "pid" | "name" | "port">>>;
  /** Stops the helpers its engine opened for the Session; says whether none is at work. `besideTurn`: also while a Turn of its own runs, which goes on. */
  stopHelpers?(projectId: string, sessionId: string, besideTurn?: boolean): Promise<boolean>;
  /** Whether one is at work now, as far as was heard. */
  helpersAtWork?(sessionId: string): boolean;
  /** Those it opened itself: at work, and over since its last Turn. */
  helpers?(sessionId: string): RuntimeHelper[];
  /** Tells whoever looks at the Session to read it again, though nothing of it was written. */
  announce?(projectId: string, sessionId: string): Promise<void>;
  /** What the Session's commands left running in its directory; throws while that cannot be told. */
  leftRunning?(projectId: string, sessionId: string): Promise<Left[]>;
  /** Of it, what surely a helper began, with a command from before then; throws while that cannot be told. */
  leftByHelpers?(projectId: string, sessionId: string, before: number): Promise<LeftRunning[]>;
  /** Told when some of them were stopped after a stop. */
  commandsStopped?(projectId: string, sessionId: string): void;
  /** Told of a new worktree; never awaited. */
  warm?(worktree: string): Promise<void>;
  /** The worktree is gone: what was kept about it can go. */
  forget?(worktree: string): void;
}
export interface OwnSessionServiceDeps extends Pick<OwnSessionModelDeps, "models" | "preflightModel" | "answered"> {
  uow: UnitOfWork;
  configuration(): Promise<OwnSessionConfigured>;
  identities(): Promise<AuthConfig>;
  /** `guard` runs in the transaction that writes a message; what it throws leaves nothing written. */
  execute(principal: Principal, command: Record<string, unknown>, guard?: (tx: Transaction) => Promise<void>): Promise<CommandResult>;
  say(principal: Principal, projectId: string, seatId: string, request: SeatSendRequest): Promise<SeatMessage>;
  /** Takes back words still held at a seat. */
  unsay(principal: Principal, projectId: string, seatId: string, messageId: string, request: { expectedVersion: number }): Promise<SeatMessage>;
  /** What is wrong with how the engine works in a Session now. Absent: nobody looks. */
  troubles?(projectId: string, sessionId: string): SessionTrouble[];
  /** Why the Session that was asked for is not being made yet; null when nothing keeps it waiting. Absent: nobody can tell. */
  notCreatedYet?(projectId: string, sessionId: string): string | null;
  /** Reads the records again, so that the authorizations made from them are current. */
  refresh(): Promise<void>;
  /** Projects' records that still need work. */
  records(): Promise<OwnSessionRecord[]>;
  providers: readonly RuntimeProvider[];
  roots: readonly string[] | null;
  canWrite(): boolean;
  now(): string;
  newId(): string;
  /** Looks at once at what is waiting: held words, reserved Sessions. */
  nudge(): void;
  hooks?: OwnSessionHooks;
  /** Pictures and files uploaded for the first words of a Session that is not there yet; not there, words go alone. */
  uploads?: Pick<WaitingUploads, "upload" | "bytes" | "hold" | "release" | "handedOver" | "shown" | "place">;
  /** Reads an upload by its ID once a Session has it; null when it is none of this identity's. */
  uploadedBytes?: SessionMediaService["uploadedBytes"];
  /** Whether this engine takes pictures; null while that is not known. */
  takesImages?(provider: RuntimeProvider): boolean | null;
  /** What became of a recorded pull request, asked by its address; throws when that cannot be told. `gh` unless a test gives one. */
  pullRequestState?(repository: string, pullRequest: OwnSessionPullRequest, signal: AbortSignal): Promise<repo.PullRequestNow>;
  /** Why no pull request can be opened from this machine, or null; throws when that cannot be told. `gh` unless a test gives one. */
  gitHubLogin?(repository: string, signal: AbortSignal): Promise<string | null>;
  /** What a Turn ran that may say why its pull request is not there (./pull-request-why.ts); not there, nobody can tell. */
  commands?(projectId: string, sessionId: string, nativeTurnId: string): Promise<TurnCommands>;
  /** Has a pull request tried by somebody else, for a project that names who (./work.ts); not there, pull requests are only shown. */
  work?: Pick<PullRequestWork, "look" | "view">;
  /** What a pull request says, asked in place of its state alone for such a project; `gh` unless a test gives one. */
  pullRequestDetails?(repository: string, pullRequest: OwnSessionPullRequest, signal: AbortSignal): Promise<repo.PullRequestDetails>;
  /** Has another AI look at what a Session changed (./reviews.ts); not there, nobody can be asked. */
  reviews?: Pick<OwnSessionReviewService, "brief" | "look" | "stop">;
  /** Has a Session put right what is wrong with its pull request (./pull-request-fixes.ts). */
  fixes?: Pick<PullRequestFixes, "brief" | "look" | "stop">;
  /** Gives a Session a short name after its first Turn, or the one asked for in it (./naming.ts); not there, it keeps its first words. */
  names?: Pick<OwnSessionNames, "look" | "stop">;
  /** Looks whether an answer has come to something asked of the team (./questions.ts). */
  answers?(): Promise<void>;
  /** The clock the pull requests are followed by; `Date.now` unless a test gives one. */
  pullRequestClock?(): number;
}

/** A stable UUID for a step of the work, so that doing it again after a restart is the same operation. */
const stepId = (...parts: string[]) => {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const hashOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const said = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 600);
const fail = (code: string, message: string): never => { throw new DomainError(code, message); };
const store = (reader: { ownSessions?: unknown }): OwnSessionStore =>
  (reader.ownSessions as OwnSessionStore | undefined) ?? fail("CAPABILITY_UNAVAILABLE", "这个实例开不了自己的会话。");
const ACTIVE_TURN = ["dispatching", "running", "unknown"];
/** Why words were kept while their Session was still being made. Once it is ready the reason is out of date, and the next round sends them. */
const NOT_MADE_YET: readonly SeatHoldCode[] = ["SEAT_NO_SESSION", "SESSION_NEEDS_WAKE", "SESSION_STARTING"];
/** Ignored files named in the end dialog; the rest are counted. */
const IGNORED_NAMED = 100;
/** In the order they are shown in, of which only the first are: what cannot be made again before what can, and else as they came. */
const listed = (names: readonly string[]) => [...names.filter(name => !ownSessionMadeAgain(name)), ...names.filter(ownSessionMadeAgain)];
const OUT_OF_REACH = "工作目录现在读不到，可能是盘没挂上，或者没有权限。什么都没删";
/** Nothing here can tell the two apart, so whoever did it is told what to do. */
const putBack = (cwd: string) => `要是外面那层文件夹被删了，把 ${dirname(cwd)} 建回来就能结束。`;
/** An ending waits this long for the Turn, then for the commands: together less than a client waits for the answer. */
const TURN_STOP_MS = 7_000, COMMAND_STOP_MS = 4_000;
/**
 * After a stop that was not enough the commands are stopped again this long after, for as long as any is left: a shorter try, for by then
 * whatever could still come up has.
 */
const COMMAND_AGAIN_MS = 5_000, COMMAND_RETRY_MS = 1_000;
/** What a helper runs is told no more often than this. */
const HELPER_COMMAND_MS = 4_000;
/** Whoever has the helpers stopped is answered after this long, whether they have stopped or not. */
const HELPERS_ANSWER_MS = 1_500;
/**
 * A service that starts itself again (its code was changed) holds no port for a moment. So one begun before the Turn that was stopped is taken for a command
 * only once no port was seen in it for this long. What the stopped Turn began itself goes at once.
 */
const SERVICE_BACK_MS = 8_000;
/** Of a Session in one of these the seat may not have taken what goes with the first words. */
const NOT_THERE_YET: readonly OwnSessionRecord["state"][] = ["preparing", "failed", "ending"];
const HISTORY_LOST = "引擎读不到这个会话的历史，话发不进去。可以结束它，工作目录和分支都还在。";
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** Of the first words a list carries this much for each Session: enough to know it by. */
const FIRST_WORDS = 2000, cutShort = (text: string, most: number) => text.length > most ? `${text.slice(0, most - 1)}…` : text;
/**
 * Following pull requests (docs/architecture/own-sessions.md §7): which ones may still change is read at most every 5 s; a lookup that
 * failed is tried again no sooner than 5 min later; across all projects at most 4 run at once and at most 10 begin in a minute.
 */
const PR_SCAN_MS = 5_000, PR_RETRY_MS = 5 * MINUTE, PR_AT_ONCE = 4, PR_PER_MINUTE = 10;
const prKey = ({ projectId, id }: Pick<OwnSessionRecord, "projectId" | "id">) => `${projectId}\u0000${id}`;
/** Asked for again sooner than this, the answer of just now is given; and whoever asks waits for GitHub this long at most. */
const PR_PRESS_MS = 3_000, PR_ANSWER_MS = 6_000;
/** How long after the last look a pull request is looked at again: often while it is likely to change, seldom later, never stopping. */
export function pullRequestEvery(record: Pick<OwnSessionRecord, "state" | "lastAt" | "pullRequest">, now: number): number {
  if (record.state !== "ended") return record.pullRequest?.state === "closed" ? 10 * MINUTE : MINUTE;
  const since = now - Date.parse(record.lastAt);
  return since < HOUR ? MINUTE : since < 24 * HOUR ? 10 * MINUTE : HOUR;
}

const STOPPED_WORDS = "服务已经把你之前在这个工作目录里开的命令停掉了，它们不在跑了。占着端口的服务、跑到别的目录去干活的、自己脱离出去的（比如放在 tmux 里的）不算在内，要用先看一眼还在不在。要用那些命令的结果，先核一下，没有就重新跑。";

/** The commands of one stopped Turn. `without`: those no port was seen in, by the first process of each, with its start and since when. */
interface Quieting { turn: string; began: number; quiet: boolean; why: string; tried: number; work: Promise<void> | null; without: Map<number, { start: number; at: number }> }

export class OwnSessionService {
  private readonly running = new Map<string, Promise<void>>();
  /** Sessions being made, by the ID they were asked for with. */
  private readonly opening = new Map<string, Promise<OwnSession>>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly halt = new AbortController();
  private cleanedAt = 0;
  /** Sessions whose close was refused: the next try is a new operation, or the same refusal would be replayed for ever. */
  private readonly refused = new Map<string, { count: number; at: number }>();
  /**
   * The Turn that was stopped last, by Session, and its commands: whether none is left, and else why the next Turn waits. Kept in memory only:
   * after a restart the record of the Turn says that it was stopped, and its commands are looked at once more.
   */
  private readonly quieted = new Map<string, Quieting>();
  /** By Session, once commands were stopped since its last Turn: whether none was left at the last look. In memory only: after a restart nothing is told. */
  private readonly gone = new Map<string, boolean>();
  /** Sessions whose helpers are being stopped, by the owner's own press. */
  private readonly resting = new Map<string, Promise<void>>();
  private readonly untold: Untold;
  private readonly startedAt: string;
  /** The trees the owner was shown before ending, by Session and mark: what changed since can be named. */
  private readonly shown = new Map<string, string>();
  /** Sessions whose work could not be saved before their worktree went: when, and at which version. */
  private readonly unkept = new Map<string, { at: number; version: number }>();
  /** Pull requests being followed, by Session: when each was last asked about, which are being asked now, which could not be. */
  private readonly prAsked = new Map<string, { at: number; failed: number; turn?: string }>();
  /** When the lookups of the last minute began. */
  private prStarts: number[] = [];
  private readonly prAsking = new Set<string>();
  private readonly prUnknown = new Set<string>();
  /** Those something was just pushed to: asked about at the next scan, however short ago the last look was. */
  private readonly prPushed = new Set<string>();
  /** When each was asked about last, whatever for and whatever came back. */
  private readonly prTried = new Map<string, number>();
  /** A lookup that somebody asked for and that is still going on, by Session. */
  private readonly prPressed = new Map<string, Promise<void>>();
  private readonly checks = new PullRequestChecks();
  private prScanning = false;
  private prScannedAt = 0;
  private readonly models: OwnSessionModelWork;
  private readonly logins: GitHubLogins;
  private readonly helpersDone: HelpersDone;
  /** What the helpers of each Session were running when it was last told, and when that was. In memory, as they are. */
  private readonly helpersRan = new Map<string, { what: string; at: number }>();
  constructor(private readonly deps: OwnSessionServiceDeps) { this.startedAt = deps.now(); this.models = new OwnSessionModelWork(deps);
    this.untold = new Untold({ canWrite: () => deps.canWrite(), announce: async (projectId, sessionId) => { await deps.hooks?.announce?.(projectId, sessionId); } });
    this.helpersDone = new HelpersDone({ uow: deps.uow, helpers: sessionId => deps.hooks?.helpers?.(sessionId) ?? [], atWork: sessionId => this.resting.has(sessionId) || !!deps.hooks?.helpersAtWork?.(sessionId),
      principal: record => this.principal(record), post: (principal, command, guard) => deps.execute(principal, command, guard), nudge: () => deps.nudge() });
    this.logins = new GitHubLogins({ signal: this.halt.signal, ...deps.gitHubLogin ? { ask: deps.gitHubLogin } : {}, ...deps.pullRequestClock ? { clock: deps.pullRequestClock } : {} }); }

  start(intervalMs = 2000): void {
    this.timer = setInterval(() => { void this.tick(); }, intervalMs);
    this.timer.unref?.();
    void this.tick();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    // A repository's prepare command may take minutes: it is cut off, and run again after the next start.
    this.halt.abort();
    if (this.timer) clearInterval(this.timer);
    this.deps.fixes?.stop();
    await Promise.all([this.deps.names?.stop(), this.deps.reviews?.stop()]);
    await Promise.allSettled([...this.running.values(), ...this.resting.values(), ...[...this.quieted.values()].map(value => value.work)]);
    await this.logins.drain();
    await this.untold.drain();
  }

  // ---- who may ----

  private async entry(principal: Principal, projectId: string): Promise<{ project: OwnSessionsProject; reason: null } | { project: null; reason: string }> {
    const no = (reason: string) => ({ project: null, reason });
    const configured = await this.deps.configuration();
    if (configured.ownSessionsError) return no("开会话的配置写错了，功能先关着。");
    const project = configured.ownSessions?.projects.find(value => value.projectId === projectId);
    if (!project) return no("这个实例没有给本项目开这个功能。");
    const fault = ownerFault(projectId, project, await this.deps.identities());
    if (fault) return no(fault);
    if (ownSessionOwner(projectId, project, configured.projectOwners) !== principal.actorId) return no("只有项目所有者能开自己的会话。");
    if (principal.origin === "hub") return no("经 Hub 进来的暂时开不了，请在本机打开。");
    if (!hasDecisionAuthority(principal, projectId, "session") || !hasDecisionAuthority(principal, projectId, "management") || principal.sessionIds?.length)
      return no("你的身份缺少本项目的会话或管理决定权限。");
    if (!configured.messages || !configured.inputs) return no("这个实例还没开会话消息。");
    if (project.actorId === principal.actorId || !isProjectWriter(await this.deps.identities(), projectId, project.actorId))
      return no("配置里的收话身份不对：要是本项目能读写、又不是你自己的身份。");
    return { project, reason: null };
  }
  private async allowed(principal: Principal, projectId: string): Promise<OwnSessionsProject> {
    const found = await this.entry(principal, projectId);
    return found.project ?? fail("FORBIDDEN", found.reason!);
  }
  /** Null without an entry for the project. */
  async maxOpen(projectId: string): Promise<number | null> {
    return (await this.deps.configuration()).ownSessions?.projects.find(value => value.projectId === projectId)?.maxOpen ?? null;
  }
  private requireWrite() { if (!this.deps.canWrite()) fail("FORBIDDEN", "服务现在不能写入，稍后再试。"); }
  private usable(project: OwnSessionsProject) {
    const usable = project.models.filter(value => this.deps.providers.includes(value.runtime));
    const preferred = usable.find(value => value.default) ?? usable[0];
    return usable.map(value => ({ model: value.model, name: value.name, runtime: value.runtime, default: value === preferred }));
  }

  async options(principal: Principal, projectId: string): Promise<OwnSessionOptions> {
    const found = await this.entry(principal, projectId);
    const models = found.project ? this.usable(found.project) : [];
    if (!found.project || !models.length) return { allowed: false, reason: found.reason ?? "没有可用的模型：配置里的运行时都没启用。",
      repositories: [], models: [], terminal: false };
    const pictures = new Map(models.map(({ runtime }) => [runtime, this.deps.takesImages?.(runtime) ?? null]));
    return { allowed: true, reason: null, models: (await this.models.offered(models)).map(value => { const takesImages = pictures.get(value.runtime) ?? null; return { ...value, ...takesImages === null ? {} : { takesImages } }; }),
      ...this.deps.uploads ? { takesAttachments: true as const } : {}, terminal: found.project.terminal, maxOpen: found.project.maxOpen,
      repositories: found.project.repositories.map(({ id, name, defaultBranch }) => ({ id, name, defaultBranch })) };
  }

  /** A picture or file for the first words of a Session that is not there yet. */
  async upload(principal: Principal, projectId: string, body: unknown) {
    this.requireWrite();
    await this.allowed(principal, projectId);
    return (this.deps.uploads ?? fail("CAPABILITY_UNAVAILABLE", "这个实例不收图和文件。")).upload(projectId, principal.actorId, body);
  }
  /** One of them, for whoever uploaded it: also once it went into the Session that was made. */
  async uploaded(principal: Principal, projectId: string, mediaId: string, variant: "thumb" | "original") {
    await this.allowed(principal, projectId);
    return await this.deps.uploads?.bytes(projectId, principal.actorId, mediaId, variant) ?? await this.deps.uploadedBytes?.(principal, projectId, mediaId, variant) ?? fail("NOT_FOUND", "这个图片或附件不存在。");
  }

  async branches(principal: Principal, projectId: string, repositoryId: string, query: string): Promise<OwnSessionBranch[]> {
    const project = await this.allowed(principal, projectId);
    const repository = project.repositories.find(value => value.id === repositoryId) ?? fail("NOT_FOUND", "找不到这个仓库。");
    // Not the main line: what is changed there and pushed is on it, with no pull request in between.
    return (await repo.branches(repository.path, query)).filter(value => value.name !== repository.defaultBranch);
  }

  // ---- reading ----

  /**
   * What terminals and tunnels ask before they open anything: whose own Session this is, whether it is open, and where.
   * Null for every other Session.
   */
  async ownSession(projectId: string, sessionId: string): Promise<{ id: string; state: OwnSessionRecord["state"]; ownerActorId: string; cwd: string } | null> {
    const found = (await this.read(projectId, records => records.list())).find(value => value.sessionId === sessionId);
    return found ? { id: found.id, state: found.state, ownerActorId: found.owner, cwd: found.cwd } : null;
  }

  /** Of these IDs, those of an own Session, or of something in one, that somebody else opened. */
  async hidden(projectId: string, ids: readonly string[], actorId: string): Promise<string[]> {
    if (!ids.length) return [];
    const openers = await this.read(projectId, records => records.openers(ids));
    return [...openers].filter(([, owner]) => owner !== actorId).map(([id]) => id);
  }

  private read<T>(projectId: string, action: (records: OwnSessionStore, reader: Parameters<Parameters<UnitOfWork["read"]>[1]>[0]) => Promise<T>) {
    return this.deps.uow.read(projectId, reader => action(store(reader), reader));
  }
  private async record(projectId: string, id: string): Promise<OwnSessionRecord> {
    return await this.read(projectId, records => records.get(id)) ?? fail("NOT_FOUND", "找不到这个会话。");
  }
  /** What was said first is on its way and no Turn was ever begun for it: the Session does not rest, it has not started. Words that something keeps are not on their way. */
  private async toBegin(reader: Parameters<Parameters<UnitOfWork["read"]>[1]>[0], first: SeatMessageRecord | null | undefined): Promise<boolean> {
    if (first?.state === "held") return !first.held || NOT_MADE_YET.includes(first.held.code);
    if (first?.state !== "sent") return false;
    const message = await reader.sessionMessages?.getSessionMessage(first.sessionMessageId!);
    return message?.state === "queued" && message.blockedReason === null && !await reader.sessionMessages!.getSessionMessageProcessing(message.id);
  }
  private async view(record: OwnSessionRecord): Promise<OwnSession> {
    const facts = await this.read(record.projectId, async (records, reader) => {
      const activity = await records.activity(record.sessionId), first = await reader.seats?.message(record.firstMessageId);
      return { activity, model: await records.modelNow(record.sessionId), waiting: await records.waiting(record.sessionId), first, lastSaid: await records.lastSaid(record.seatId),
        carried: this.deps.uploads && first?.state === "held" ? await reader.seats!.attachments(first.sessionMessageId ?? first.messageId) : [],
        repliedAt: await records.repliedAt(record.sessionId), toBegin: record.state === "open" && activity === "idle" && await this.toBegin(reader, first) };
    });
    let working: repo.WorkingState | null = null;
    if (record.repository && record.prepared && !record.removing && record.state !== "ended" && await repo.directoryExists(record.cwd))
      working = await repo.workingState(record.cwd).catch(() => null);
    const changes: OwnSession["changes"] = working?.changes ?? null;
    // Not written on the record: it is over by itself once the engine will do.
    const waits = record.state === "preparing" ? this.deps.notCreatedYet?.(record.projectId, record.sessionId) : null;
    const problem = waits ?? (working ? await problemNow(record.problem, { cwd: record.cwd, branch: record.branch, files: working.changes.files, names: working.names }) : record.problem);
    const failed = pullRequestFailed(problem);
    const { repository, pullRequest } = record, checks = !repository || !pullRequest ? null : pullRequest.state === "open" ? this.checks.shown(prKey(record), pullRequest.number)
      : pullRequest.state === "merged" ? this.checks.merged(prKey(record), pullRequest.number) : null;
    // What was committed after it was merged is no matter of that one.
    const head = pullRequest?.state === "open" ? checks?.head : null;
    const pushed = !!head && !!record.branch && await repo.endsIn(record.repository!.path, record.cwd, record.branch, head);
    const unpushed = !!head && !!record.branch && !pushed && await repo.goesPast(record.repository!.path, record.cwd, record.branch, head);
    const starting = facts.toBegin || record.state === "preparing" && facts.activity !== "working";
    const troubles = this.deps.troubles?.(record.projectId, record.sessionId);
    const work = await this.work(record), blocked = this.logins.why(record), helpers = this.deps.hooks?.helpers?.(record.sessionId) ?? [], review = await this.deps.reviews?.brief(record, working), pullRequestFix = await this.deps.fixes?.brief(record);
    // Written with the Session once it is there; until then they are only kept for it.
    const attachments = facts.first?.state !== "held" ? [] : facts.carried.length ? facts.carried.map(value => ({ ...toMediaRef(value), sessionId: value.sessionId }))
      : NOT_THERE_YET.includes(record.state) ? (await this.deps.uploads?.shown(record.projectId, record.id) ?? []).map(value => ({ ...value, sessionId: null })) : [];
    return { projectId: record.projectId, id: record.id, seatId: record.seatId, sessionId: record.sessionId,
      sessionKey: `owned:${record.sessionId}`, title: record.title, ...facts.first ? { firstWords: cutShort(facts.first.content, FIRST_WORDS) } : {}, mode: record.mode,
      repository: record.repository ? { id: record.repository.id, name: record.repository.name } : null, branch: record.branch,
      ...await this.models.shown(record, facts.model), state: record.state, problem,
      firstMessage: facts.first?.state === "held" ? { messageId: facts.first.messageId, text: facts.first.content, version: facts.first.version, ...attachments.length ? { attachments } : {} } : null,
      activity: starting ? "starting" : facts.activity, waitingYou: facts.waiting,
      ...this.deps.hooks?.helpersAtWork?.(record.sessionId) ? { helpersAtWork: true as const } : {}, ...helpers.length ? { helpers: helpers.map(helperShown) } : {}, ...(troubles?.length ? { troubles } : {}), changes, pullRequest: record.pullRequest, ...checks ? { checks: { ...checks, ...pushed ? { pushed: true as const } : {}, ...unpushed ? { unpushed: true as const } : {} } } : {}, ...blocked ? { pullRequestBlocked: blocked } : {}, ...failed ? { pullRequestFailed: failed } : {}, ...work ? { work } : {}, ...review ? { review } : {}, ...pullRequestFix !== undefined ? { pullRequestFix } : {},
      repliedAt: facts.repliedAt, createdAt: record.createdAt, lastAt: facts.lastSaid && facts.lastSaid > record.lastAt ? facts.lastSaid : record.lastAt,
      version: record.version };
  }
  /** The Task its pull request was registered as, for a project that has them tried. */
  async work(record: OwnSessionRecord): Promise<OwnSession["work"] | null> {
    return record.pullRequest && await this.tried(record.projectId) ? await this.deps.work!.view(record) : null;
  }
  /** The project's entry when it names who tries its pull requests. */
  async tried(projectId: string): Promise<OwnSessionsProject | null> {
    const project = this.deps.work ? (await this.deps.configuration()).ownSessions?.projects.find(value => value.projectId === projectId) : undefined;
    return project?.acceptorActorId ? project : null;
  }
  async list(principal: Principal, projectId: string, state?: OwnSessionState): Promise<OwnSession[]> {
    await this.allowed(principal, projectId);
    const records = await this.read(projectId, records => records.list());
    const views = await Promise.all(records.filter(value => value.owner === principal.actorId && (!state || value.state === state))
      .map(value => this.view(value)));
    return views.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }
  /** Somebody else's session answers as one that does not exist; only its owner is told why it cannot be had. */
  async own(principal: Principal, projectId: string, id: string): Promise<OwnSessionRecord> {
    const record = await this.record(projectId, id);
    if (record.owner !== principal.actorId) fail("NOT_FOUND", "找不到这个会话。");
    await this.allowed(principal, projectId);
    return record;
  }
  async get(principal: Principal, projectId: string, id: string): Promise<OwnSession> {
    return this.view(await this.own(principal, projectId, id));
  }

  /** Whether what is kept for the first words of this one is still to go into it. */
  async needsUploads(projectId: string, id: string): Promise<boolean> {
    const record = await this.read(projectId, records => records.get(id));
    return !!record && NOT_THERE_YET.includes(record.state);
  }

  // ---- writing ----

  /**
   * One write request: a repeat of it is answered by what it did, not done again. `change` returns the record to save, or null
   * when it saved it itself.
   */
  private async apply(projectId: string, id: string, operationId: string, action: OwnSessionAction, request: unknown,
    change: (record: OwnSessionRecord, tx: Transaction) => Promise<OwnSessionRecord | null>): Promise<void> {
    const requestHash = hashOf([action, id, request]);
    await this.deps.uow.transaction(projectId, async tx => {
      const records = store(tx);
      const prior = await records.operation(operationId);
      if (prior) {
        if (prior.requestHash !== requestHash) fail("OPERATION_REUSED", "这个操作编号已经用过了。");
        return;
      }
      const record = await records.get(id) ?? fail("NOT_FOUND", "找不到这个会话。");
      const next = await change(record, tx);
      if (next && !await records.update({ ...next, version: record.version + 1, lastAt: this.deps.now() }))
        fail("VERSION_CONFLICT", "这个会话刚刚变过，再看一眼。");
      await records.addOperation({ operationId, ownSessionId: id, action, requestHash, createdAt: this.deps.now() });
    });
  }
  /** A change made by the background work; false when the record moved on meanwhile. */
  private async move(record: OwnSessionRecord, change: Partial<OwnSessionRecord>): Promise<OwnSessionRecord> {
    const next = { ...record, ...change, version: record.version + 1 };
    const written = await this.deps.uow.transaction(record.projectId, tx => store(tx).update(next));
    if (!written) throw new DomainError("VERSION_CONFLICT", "the own Session changed while it was being worked on");
    return next;
  }

  async create(principal: Principal, projectId: string, request: OwnSessionCreateRequest): Promise<OwnSession> {
    this.requireWrite();
    const project = await this.allowed(principal, projectId);
    const requestHash = hashOf(["create", request.id, request]);
    // One at a time under one ID: what is kept for a Session that goes on from another one is found by it, and pressed twice the second is answered by the first.
    const key = `${projectId}\u0000${request.id}`, before = this.opening.get(key);
    const opened = (async () => {
      await before?.catch(() => undefined);
      const prior = await this.read(projectId, records => records.operation(request.operationId));
      if (!prior) return this.begin(principal, project, request, requestHash);
      if (prior.requestHash !== requestHash) fail("OPERATION_REUSED", "这个操作编号已经用过了。");
      return this.get(principal, projectId, request.id);
    })();
    this.opening.set(key, opened);
    try { return await opened; } finally { if (this.opening.get(key) === opened) this.opening.delete(key); }
  }
  /** The one a new Session goes on from, if it can be: the owner's own, of the same repository, with its worktree there and no Turn running. */
  private async source(principal: Principal, projectId: string, id: string, { id: repositoryId, path }: { id: string; path: string }): Promise<OwnSessionRecord> {
    const record = await this.read(projectId, records => records.get(id));
    if (!record || record.owner !== principal.actorId) return fail("NOT_FOUND", "找不到要接着的那个会话。");
    if (record.repository?.id !== repositoryId || record.repository.path !== path) fail("INVALID_STATE", "要接着的那个会话不在这个仓库里。");
    await this.read(projectId, (_, reader) => this.standsStill(record, reader, null));
    // Stopped, as the refusal says to: what the Turn began writes on until it is stopped as well.
    if (await this.heldByCommands(projectId, record.sessionId)) {
      await this.quieted.get(record.sessionId)?.work;
      if (await this.heldByCommands(projectId, record.sessionId)) fail(ownSessionContinuedBusy, "它上一轮的活还没停干净，停好了再来。");
    }
    if (await repo.outOfReach(record.cwd)) fail("INVALID_STATE", "要接着的那个会话的目录现在读不到。");
    if (!await repo.directoryExists(record.cwd)) fail("INVALID_STATE", "要接着的那个会话的目录不在了。");
    return record;
  }
  /** Refused while a Turn runs there, or when one has begun `since`: what was read then may be half of it. */
  private async standsStill(record: OwnSessionRecord, tx: Pick<Reader, "getRuntimeSession" | "ownSessions">, since: string | null): Promise<void> {
    const now = await store(tx).get(record.id);
    if (now?.state !== "open" && now?.state !== "kept") fail("INVALID_STATE", now?.state === "preparing" ? "要接着的那个会话还在准备，等它好了再来。" : now?.state === "failed" ? "要接着的那个会话没建起来，没有东西可以接着做。" : "要接着的那个会话结束了，没有目录可以接着做。");
    if (await this.atWork(now!, tx) || since && (await store(tx).turnsSince(now!.sessionId, since)).length) fail(ownSessionContinuedBusy, "它正跑着一轮。等它这一轮完，或者先停下。");
  }
  /**
   * Makes the Session and gets it going. `carries` for one the service opens to go on with a pull request: nothing is said in it here,
   * because the first words of a Session read as the owner's and these are not.
   */
  private async begin(principal: Principal, project: OwnSessionsProject, request: OwnSessionCreateRequest, requestHash: string,
    carries: { title: string; pullRequest: OwnSessionPullRequest } | null = null): Promise<OwnSession> {
    const projectId = project.projectId;
    const model = this.usable(project).find(value => value.model === request.model) ?? fail("MODEL_NOT_AUTHORIZED", "这个模型没有开放。");
    if (request.effort !== undefined) {
      const levels = (await this.models.levels(model.runtime))?.(model.model);
      if (levels && !levels.efforts.includes(request.effort)) fail("REASONING_EFFORT_UNSUPPORTED", levels.efforts.length ? `${model.name} 没有这一档，能选 ${levels.efforts.join("、")}。` : `${model.name} 不能挑想多深。`);
    }
    const repository = request.mode === "talk" ? null
      : project.repositories.find(value => value.id === request.repositoryId) ?? fail("NOT_FOUND", "找不到这个仓库。");
    let branch: string | null = null, baseRef: string | null = null, baseCommit: string | null = null;
    const since = this.deps.now(), source = request.continues ? await this.source(principal, projectId, request.continues, repository!) : null;
    if (repository && request.branch !== undefined) {
      // Only a branch the list itself offers: the string is then one git gave us, not one a client made up.
      await repo.checkBranchName(repository.path, request.branch);
      const found = (await repo.branches(repository.path, "", Number.MAX_SAFE_INTEGER)).find(value => value.name === request.branch)
        ?? fail("NOT_FOUND", "仓库里没有这条分支。");
      if (request.mode === "branch_existing") {
        if (found.name === repository.defaultBranch) fail("DEFAULT_BRANCH", `${found.name} 是主线，不能直接接着它改。选“另开一份代码改”，就是从它开始的。`);
        if (found.checkedOutAt) fail("BRANCH_CHECKED_OUT", `这条分支已经检出在 ${found.checkedOutAt}，先在那边放开。`);
        branch = found.name;
      }
      const tip = await repo.branchTip(repository.path, found.name) ? `refs/heads/${found.name}` : `refs/remotes/origin/${found.name}`;
      baseCommit = (await repo.git(repository.path, ["rev-parse", "--verify", `${tip}^{commit}`])).trim();
      // It starts from the branch as it is, and what the branch changes is what it has that the main line has not.
      baseRef = (await repo.defaultTip(repository.path, repository.defaultBranch).catch(() => null))?.ref ?? tip;
    } else if (repository && !source) {
      ({ ref: baseRef, commit: baseCommit } = await repo.startingPoint(repository.path, repository.defaultBranch));
    }
    const at = this.deps.now();
    if (request.mode === "branch_new") {
      branch = `own/${at.slice(5, 7)}${at.slice(8, 10)}-${request.id.replaceAll("-", "").slice(0, 8)}`;
      if (await repo.branchTip(repository!.path, branch)) fail("BRANCH_TAKEN", `分支 ${branch} 已经有了。`);
    }
    const root = await repo.realRoot(project.root);
    if (this.deps.roots && !await realPathInsideRoots(this.deps.roots, root)) fail("FORBIDDEN", "配置的工作目录不在本机允许的范围里。");

    // What is kept goes under this ID: not over what one that is being made still needs, nor along with what a try that broke off left there.
    if ((source || this.deps.uploads) && await this.read(projectId, records => records.get(request.id))) fail("ALREADY_EXISTS", "这个会话编号已经用过了。");
    if (request.attachmentIds?.length) await (this.deps.uploads ?? fail("CAPABILITY_UNAVAILABLE", "这个实例不收图和文件。"))
      .hold(projectId, principal.actorId, request.id, request.attachmentIds, this.deps.takesImages?.(model.runtime) ?? null);
    else await this.deps.uploads?.release(projectId, request.id);
    if (source) {
      baseCommit = await repo.carry(source.cwd, request.id, source.branch).catch(async error => { await this.deps.uploads?.release(projectId, request.id).catch(() => undefined); throw error instanceof DomainError ? error : new DomainError("INVALID_STATE", `那边现在的样子没存下来：${said(error)}`); });
      // What it changes is all that the main line has not, what was done there included.
      baseRef = (await repo.defaultTip(repository!.path, repository!.defaultBranch).catch(() => null))?.ref ?? source.baseRef;
    }

    await this.deps.uow.transaction(projectId, async tx => {
      const records = store(tx);
      if (source) await this.standsStill(source, tx, since);
      const again = await records.operation(request.operationId);
      if (again) { if (again.requestHash !== requestHash) fail("OPERATION_REUSED", "这个操作编号已经用过了。"); return; }
      const existing = await records.list();
      if (existing.some(value => value.id === request.id)) fail("ALREADY_EXISTS", "这个会话编号已经用过了。");
      assertRoom(existing, project.maxOpen);
      if (await tx.seats?.message(request.messageId) || await tx.sessionMessages?.getSessionMessage(request.messageId))
        fail("ALREADY_EXISTS", "这个消息编号已经用过了。");
      let roleId = await records.roleFor(model.runtime);
      if (!roleId) {
        roleId = this.deps.newId();
        await applyOwnSessionRole(tx, principal, { projectId, roleId, provider: model.runtime, operationId: request.operationId },
          { nowUtc: at, nextId: () => this.deps.newId() });
        await records.addRole(model.runtime, roleId, at);
      }
      const record: OwnSessionRecord = { projectId, id: request.id, seatId: stepId("own-seat", projectId, request.id),
        sessionId: stepId("own-session", projectId, request.id), roleId, title: carries?.title ?? source?.title ?? titleOf(request.text), mode: request.mode,
        repository: repository ? { id: repository.id, name: repository.name, path: repository.path } : null, branch, baseRef, baseCommit,
        cwd: join(root, request.id), model: model.model, modelName: model.name, effort: request.effort ?? null, modelChange: null, runtime: model.runtime, state: "preparing", problem: null,
        endHow: null, endTree: null, removing: false, prepared: false, firstMessageId: request.messageId, owner: principal.actorId,
        pullRequestMessageId: null,
        pullRequest: carries?.pullRequest ?? null, attempts: 0, version: 1, createdAt: at, lastAt: at };
      await records.insert(record);
      await records.addOperation({ operationId: request.operationId, ownSessionId: request.id, action: "create", requestHash, createdAt: at });
      // The first words wait at the seat like any others said before it has a Session, so they go out exactly once. They are what
      // the owner typed and nothing else: a look-only Session's rule is its own instruction (OwnSessionSnapshot.instructionsOf).
      if (!carries) await tx.seats!.insertMessage({ projectId, seatId: record.seatId, messageId: request.messageId, operationId: request.operationId,
        senderActorId: principal.actorId, senderOrigin: null, content: request.text, context: null, whenBusy: "queue", state: "held", delivery: null,
        sessionId: null, sessionMessageId: null, held: null, waitCode: null, orderedAt: at, version: 1, createdAt: at, updatedAt: at });
    }).catch(async error => {
      if ((source || request.attachmentIds?.length) && !await this.read(projectId, records => records.get(request.id))) {
        if (source) await repo.dropCarried(repository!.path, request.id).catch(() => undefined);
        await this.deps.uploads?.release(projectId, request.id).catch(() => undefined);
      }
      throw error;
    });
    this.kick(projectId, request.id);
    return this.get(principal, projectId, request.id);
  }

  /** Another Session of the same owner on the branch of one that was ended, for its pull request (./work.ts `ContinueSession`). */
  private readonly carryOn: ContinueSession = async (record, id, title) => {
    const { projectId } = record, pullRequest = record.pullRequest!, records = await this.read(projectId, store => store.list());
    const all = records.filter(value => value.pullRequest?.url === pullRequest.url);
    // One that is only being ended still holds the branch.
    if (all.some(value => value.id !== record.id && (value.state === "open" || value.state === "preparing" || value.state === "ending"))) return null;
    if (all.some(value => value.state === "kept")) return "会话是放着的，没有结束：接着做它，还没听过的话服务会说给它。";
    const failed = all.find(value => value.state === "failed");
    if (failed) return `在这条分支上开的会话没建起来：${(failed.problem ?? "没写原因").slice(0, 300)}。在它那里重试，或者结束它。`;
    if (records.some(value => value.id === id)) return "为这件事另开过一个会话，也结束了。";
    const project = await this.tried(projectId), principal = await this.principal(record);
    if (!project || !principal || !record.repository || !record.branch) return "配置里没有这个项目或者所有者了。";
    const models = this.usable(project), model = (models.find(value => value.model === record.model) ?? models.find(value => value.default) ?? models[0])?.model;
    if (!model) return "没有开放的模型。";
    // The number says which it is, so the same one is not made twice; its messages come from the service and are not held at the seat.
    const request: OwnSessionCreateRequest = { operationId: stepId("own-carry", projectId, id), id, messageId: stepId("own-carry-first", projectId, id), text: title,
      mode: "branch_existing", repositoryId: record.repository.id, branch: record.branch, model, ...(model === record.model && record.effort ? { effort: record.effort } : {}) };
    try { await this.begin(principal, project, request, hashOf(["carry", id]), { title: titleOf(title), pullRequest: { ...pullRequest, state: "open" } }); }
    catch (error) { if (error instanceof DomainError) return `另开一个开不成：${error.message}`; throw error; }
    return null;
  };

  async retry(principal: Principal, projectId: string, id: string, operationId: string): Promise<OwnSession> {
    this.requireWrite();
    await this.own(principal, projectId, id);
    await this.apply(projectId, id, operationId, "retry", null, async (record, tx) => {
      if (record.state !== "failed") fail("INVALID_STATE", "只有没建起来的会话能重试。");
      // A Session whose creation was never confirmed is left as it is, and another is made.
      const used = await tx.getRuntimeSession(record.sessionId);
      const attempts = record.attempts + 1;
      return { ...record, state: "preparing", problem: null, attempts,
        sessionId: used ? stepId("own-session", projectId, record.id, String(attempts)) : record.sessionId };
    });
    this.kick(projectId, id);
    return this.get(principal, projectId, id);
  }

  async rename(principal: Principal, projectId: string, id: string, request: { operationId: string; expectedVersion: number; title: string }) {
    this.requireWrite();
    await this.own(principal, projectId, id);
    await this.apply(projectId, id, request.operationId, "rename", request, async record => {
      if (record.version !== request.expectedVersion) fail("VERSION_CONFLICT", "这个会话刚刚变过，再看一眼。");
      return { ...record, title: request.title };
    });
    return this.get(principal, projectId, id);
  }

  /** Another model, or how deep it thinks, from the next Turn on (./model.ts). What is asked for twice under one number is answered by what it did. */
  async model(principal: Principal, projectId: string, id: string, request: OwnSessionModelRequest): Promise<OwnSessionModelReply> {
    this.requireWrite();
    const record = await this.own(principal, projectId, id), project = await this.allowed(principal, projectId);
    if (!await this.read(projectId, records => records.operation(request.operationId))) {
      const target = this.models.target(record, this.usable(project), request), effort = await this.models.effort(record, target, request.effort);
      const there = await this.models.put(principal, record, target.model, effort, "使用者在自己开的会话里换模型");
      // The background may have written the record since: what stands on the Session is saved, and that somebody else changed it too is no reason to refuse.
      await this.apply(projectId, id, request.operationId, "model", request, async (current, tx) => there ? this.models.after(current, target, tx) : this.models.keep(current, target, effort, this.deps.now()));
      if (there) {
        await this.deps.refresh();
        await this.models.openGate(principal, record);
      }
      this.deps.nudge();
    } else await this.apply(projectId, id, request.operationId, "model", request, async () => null);
    const session = await this.get(principal, projectId, id), now = session.next ?? { model: session.model, effort: session.effort ?? null };
    return { session, effortInstead: request.effort !== null && now.model.model === request.model && now.effort !== request.effort ? { asked: request.effort, used: now.effort } : null };
  }

  async resume(principal: Principal, projectId: string, id: string, operationId: string): Promise<OwnSession> {
    this.requireWrite();
    await this.own(principal, projectId, id);
    const maxOpen = await this.maxOpen(projectId);
    await this.apply(projectId, id, operationId, "resume", null, async (record, tx) => {
      if (record.state !== "kept") fail("INVALID_STATE", "只有先留着的会话能接着做。");
      assertRoom(await store(tx).list(), maxOpen, true);
      // Pressing it is the owner's own act here and now: a stop they made is released with it, by the rule their words go by.
      await releaseOwnStop(tx, principal, projectId, record.sessionId, this.deps.now(), () => this.deps.newId());
      return { ...record, state: "open", problem: null };
    });
    this.deps.nudge();
    return this.get(principal, projectId, id);
  }

  /**
   * Stops the helpers that are at work, and then what their commands left running; a Turn of the Session's own goes on. Answered without waiting for
   * all of it: `helpersAtWork` says whether one is still at work, and it can be asked for again.
   */
  async stopHelpers(principal: Principal, projectId: string, id: string): Promise<OwnSession> {
    this.requireWrite();
    const { sessionId } = await this.own(principal, projectId, id);
    if (!this.deps.hooks?.helpersAtWork?.(sessionId)) this.helpersDone.leave(sessionId);
    else if (!this.resting.has(sessionId)) this.resting.set(sessionId, this.rest(projectId, sessionId));
    await Promise.race([this.resting.get(sessionId), delay(HELPERS_ANSWER_MS)]);
    return this.get(principal, projectId, id);
  }
  private async rest(projectId: string, sessionId: string): Promise<void> {
    const { stopHelpers, leftByHelpers, commandsStopped } = this.deps.hooks ?? {};
    try {
      // One that sees its command stopped runs it again: none is touched before they have stopped.
      if (!await stopHelpers?.(projectId, sessionId, true)) return;
      // A Turn that runs meanwhile may open others: those, and what they begin, are left alone.
      const at = Date.now(); let stopped = false;
      while (Date.now() - at <= COMMAND_STOP_MS && !this.halt.signal.aborted) {
        const left = await leftByHelpers?.(projectId, sessionId, at).catch(() => null) ?? null;
        if (left && !left.length) break;
        // What could not be told halfway is looked at again.
        if (left) { const kept = await stopCommands(left).catch(() => null); if (!kept || kept.length < left.length) stopped = true; }
        await delay(200);
      }
      if (stopped) commandsStopped?.(projectId, sessionId);
    } catch (error) { console.warn(`The helpers of a Session could not be stopped: ${said(error)}`); }
    // Whatever became of it, what was said meanwhile goes now.
    finally { this.resting.delete(sessionId); this.deps.nudge(); }
  }
  /** A helper of a Session began or is over. */
  helpersChanged(projectId: string, sessionId: string): void { this.untold.add(projectId, sessionId); }
  /** Told apart from that, and seldom: one may run a command after the other, and each time it is told a row is written. */
  private lookAtHelpers(record: OwnSessionRecord): void {
    const { projectId, sessionId } = record, now = this.deps.hooks?.helpers?.(sessionId).filter(one => one.state === "working") ?? [], before = this.helpersRan.get(sessionId);
    if (!now.length) { this.helpersRan.delete(sessionId); return; }
    const what = JSON.stringify(now.map(one => one.runs)), none = now.every(one => !one.runs);
    if (what === before?.what || !before && none || Date.now() - (before?.at ?? 0) < HELPER_COMMAND_MS) return;
    this.helpersRan.set(sessionId, { what, at: Date.now() }); this.untold.add(projectId, sessionId);
  }

  /** The worktree is there and whole, so it can be read. */
  private async readable(record: OwnSessionRecord): Promise<boolean> {
    return !!record.repository && record.prepared && !record.removing && await repo.directoryExists(record.cwd);
  }
  /** Its working directory was made and is neither there nor removed: nothing is ended on that, or what is in it would go unsaved and unsaid. */
  private async outOfReach(record: OwnSessionRecord): Promise<boolean> {
    return !!record.repository && record.prepared && !record.removing && await repo.outOfReach(record.cwd);
  }
  /** With the working directory removed, what git still keeps of it. */
  private async leftBehind(record: OwnSessionRecord): Promise<Awaited<ReturnType<typeof repo.leftBehind>>> {
    if (!record.repository || !record.prepared || record.removing || !await repo.directoryExists(record.repository.path)) return null;
    return repo.leftBehind(record.repository.path, record.cwd);
  }
  private unsent(record: OwnSessionRecord): Promise<OwnSessionWord[]> {
    return this.read(record.projectId, records => records.unsent(record.seatId, record.sessionId));
  }

  async ending(principal: Principal, projectId: string, id: string): Promise<OwnSessionEnding> {
    const record = await this.own(principal, projectId, id);
    const made = await this.readable(record);
    const state = made ? await repo.standing(record.cwd) : null;
    if (state) this.remember(record, state);
    const left = made ? null : await this.leftBehind(record), at = made ? record.cwd : left?.directory;
    const hooks = this.deps.hooks ?? {};
    // A part nothing is connected to, or whose read failed, is named: an empty value alone would look like there is nothing.
    const unread: OwnSessionEnding["unread"] = [];
    const part = async <T,>(name: OwnSessionEnding["unread"][number], read: ((projectId: string, sessionId: string) => Promise<T>) | undefined, none: T) => {
      try { if (read) return await read(projectId, record.sessionId); }
      catch (error) { console.warn(`Own session ${name} could not be read: ${said(error)}`); }
      unread.push(name);
      return none;
    };
    const checks = await part("checks", hooks.latestCheck, null), services = await part("services", hooks.services, []),
      terminals = await part("terminals", hooks.openTerminals, []);
    const { names, partial } = state?.ignored ?? { names: left?.unsaved ?? [], partial: [] }, ignored = { names: listed(names), partial: listed(partial) };
    return { changes: state?.changes ?? null, tree: state?.mark ?? null,
      unpushed: at ? await repo.unpushed(at, record.branch, record.baseCommit, record.mode === "branch_existing") : 0,
      unbranched: at ? await repo.unbranched(at) : 0,
      unsent: (await this.unsent(record)).map(({ messageId, text }) => ({ messageId, text })),
      ignored: { names: ignored.names.slice(0, IGNORED_NAMED), partial: ignored.partial.slice(0, IGNORED_NAMED),
        more: Math.max(0, ignored.names.length - IGNORED_NAMED) + Math.max(0, ignored.partial.length - IGNORED_NAMED) },
      repositories: state?.repositories.slice(0, IGNORED_NAMED) ?? [],
      moreRepositories: Math.max(0, (state?.repositories.length ?? 0) - IGNORED_NAMED),
      submoduleCommits: state?.submoduleCommits ?? left?.submoduleCommits ?? [], checks, services, terminals, unread };
  }

  async end(principal: Principal, projectId: string, id: string, request: OwnSessionEndRequest): Promise<OwnSession> {
    this.requireWrite();
    const before = await this.own(principal, projectId, id);
    const repeat = await this.read(projectId, records => records.operation(request.operationId));
    // Refused before anything is stopped: a request that could not be done anyway must not interrupt the work.
    if (!repeat) this.mayEnd(before, request);
    if (!repeat && request.how !== "keep" && await this.outOfReach(before)) fail("INVALID_STATE", `${OUT_OF_REACH}，能读到了再结束。${putBack(before.cwd)}`);
    if (!repeat && request.how === "pull_request") await this.mayAsk(before);
    const messageId = stepId("own-pull-request", projectId, id, request.operationId);
    let stopped = false;
    // Words that were on their way may begin a Turn while the commands are stopped or the content is read. It is stopped too, and
    // the ending is written only with nothing at work, in the transaction that from then on lets no further one begin.
    for (let round = 0; ; round++) {
      if (!repeat) {
        // Whichever way it ends, pressing it stops the agent first; only then is the content compared with what was shown.
        stopped = await this.stopWork(before, principal, !!before.repository && (request.how === "discard" || request.how === "plain")) || stopped;
        if (request.how !== "keep") {
          const state = await this.readable(before) ? await repo.standing(before.cwd) : null;
          if (request.expectedTree !== (state?.mark ?? null)) fail("CHANGES_MOVED", await this.moved(before, request.expectedTree, state, stopped));
          if (request.how === "plain" && state?.dirty) fail("UNCOMMITTED_CHANGES", "还有没提交的改动，要选一种处理办法。");
          // Before a pull request the waiting words still go to the agent; the other two ways take them back, named first.
          if (request.how !== "pull_request") {
            const waiting = await this.unsent(before);
            if (waiting.some(word => !request.dropUnsent?.includes(word.messageId)))
              fail("WORDS_UNSENT", `还有 ${waiting.length} 句没发出去，结束会丢掉它们，再看一眼。`);
          }
        }
      }
      let busy = false;
      await this.apply(projectId, id, request.operationId, "end", request, async (record, tx) => {
        this.mayEnd(record, request);
        // Before a pull request, a Turn of words that were waiting is what was to happen.
        if (request.how !== "pull_request" && await this.atWork(record, tx)) { busy = true; fail("STILL_RUNNING", "它又开始干活了，这次什么都没办；过一会儿再点。"); }
        if (request.how === "keep") {
          return { ...record, state: "kept", endHow: null, endTree: null, problem: null, pullRequestMessageId: null };
        }
        return { ...record, state: "ending", endHow: request.how, endTree: request.expectedTree, problem: null,
          pullRequestMessageId: request.how === "pull_request" ? messageId : null };
      }).catch(error => { if (!busy || round >= 2) throw error; });
      if (!busy || round >= 2) break;
    }
    if (request.how === "keep") await this.deps.hooks?.closeTerminals?.(projectId, before.sessionId, "kept");
    else if (request.how === "pull_request") await this.ask(principal, before, messageId);
    this.kick(projectId, id);
    return this.get(principal, projectId, id);
  }

  /** A Turn not known to be over, as `interrupt` counts them. */
  private async atWork(record: OwnSessionRecord, tx: Pick<Reader, "getRuntimeSession" | "ownSessions">): Promise<boolean> {
    const session = await tx.getRuntimeSession(record.sessionId);
    return !!session && session.state !== "closed" && !!(await store(tx).unfinishedTurns(record.sessionId)).length;
  }
  private mayEnd(record: OwnSessionRecord, request: OwnSessionEndRequest): void {
    if (record.version !== request.expectedVersion) fail("VERSION_CONFLICT", "这个会话刚刚变过，再看一眼。");
    if (!["open", "kept", "failed", "ending"].includes(record.state)) fail("INVALID_STATE", "这个会话现在不能结束。");
    if (request.how === "keep" && record.state !== "open" && record.state !== "kept")
      fail("INVALID_STATE", "这个会话现在只能结束，留不下来。");
    if (request.how !== "pull_request") return;
    if (!record.branch) fail("INVALID_STATE", "这个会话没有分支，建不了 PR。");
    if (record.state === "failed") fail("INVALID_STATE", "这个会话没建起来，建不了 PR。");
  }

  private remember(record: OwnSessionRecord, state: repo.Standing): void {
    const key = `${record.id}\u0000${state.mark}`;
    this.shown.delete(key);
    this.shown.set(key, state.tree);
    if (this.shown.size > 200) this.shown.delete(this.shown.keys().next().value!);
  }
  /** What to say when the content is not the one shown: which files, as far as the shown tree is still known. */
  private async moved(record: OwnSessionRecord, expected: string | null, state: repo.Standing | null, stopped: boolean): Promise<string> {
    const from = this.shown.get(`${record.id}\u0000${expected}`);
    const files = from && state ? await repo.changedBetween(record.cwd, from, state.tree).catch(() => []) : [];
    const named = files.length ? `${files.length} 个文件：${files.slice(0, 8).join("、")}${files.length > 8 ? " 等" : ""}` : "";
    if (stopped) return `停下前它又改了${named ? ` ${named}` : "东西"}。它现在停了，看过再点一次就行。`;
    return `改动在你看的时候又变了${named ? `（${named}）` : ""}，再看一眼。`;
  }

  /**
   * Stops what is at work for an ending the owner asked for: the running Turn, then the commands it left. Those holding a port
   * go only when the worktree does. Says whether anything was stopped, and refuses when it does not come to rest.
   */
  private async stopWork(record: OwnSessionRecord, principal: Principal, everything: boolean): Promise<boolean> {
    let stopped = false;
    // Every press is its own try: a refusal recorded for an earlier one is not played back to this one.
    const press = this.deps.newId();
    for (const until = Date.now() + TURN_STOP_MS; ;) {
      const turn = await this.interrupt(record, principal, press);
      if (turn === "none") break;
      if (turn === "unknown") fail("STILL_RUNNING", "不知道它停没停，这次什么都没办；会话和输入框都还在，过一会儿再点。");
      stopped = true;
      if (Date.now() > until || this.halt.signal.aborted)
        fail("STILL_RUNNING", "它还没停下来，这次什么都没办；会话和输入框都还在，过一会儿再点。");
      this.deps.nudge();
      await delay(200);
    }
    const commands = await this.stopLeft(record.projectId, record.sessionId, everything), still = this.stillWords(commands.left, commands.helpers);
    if (still) fail("STILL_RUNNING", `${still}。会话没有结束，改动都还在；过一会儿再点。`);
    return stopped || commands.stopped;
  }
  private stillWords(left: Left[] | null, helpers: boolean): string | null {
    if (helpers) return "它开的帮手停不下来";
    if (!left) return "没看清它开的命令停没停";
    return left.length ? `它开的命令停不掉：${left.slice(0, 3).map(one => `${one.name}（进程 ${one.pid}）`).join("、")}` : null;
  }
  /**
   * Stops the commands the agent left; with `everything` also services on a port and what may be the owner's. `ready`: which of them may be stopped already, out of
   * everything that was seen. Says whether any was stopped, and what is left when the time is up: null when that cannot be told. Its helpers go first:
   * one that sees its command stopped runs it again. `helpers`: one is still at work, and no command was touched since. What is no command, though it was
   * seen as one (`stopCommands`), counts as what cannot be told.
   */
  private async stopLeft(projectId: string, sessionId: string, everything: boolean, within = COMMAND_STOP_MS, ready?: (seen: Left[]) => (one: Left) => boolean): Promise<{ stopped: boolean; left: Left[] | null; helpers: boolean }> {
    const look = this.deps.hooks?.leftRunning ?? (async () => []), rest = this.deps.hooks?.stopHelpers ?? (async () => true);
    let stopped = false, counted = false, wrong = false;
    for (let since = Date.now(); ;) {
      const rested = await rest(projectId, sessionId).catch(() => null);
      // The commands have their whole time from when no helper is at work.
      if (rested && !counted) { counted = true; since = Date.now(); }
      const helpers = rested === false, seen = !rested ? null : await look(projectId, sessionId).catch(() => null), left = seen && seen.filter(one => everything || one.port === null && !one.owners), may = seen && ready?.(seen);
      if (left && !left.length && this.gone.has(sessionId)) this.gone.set(sessionId, true);
      if (left && !left.length || Date.now() - since > within || this.halt.signal.aborted) return { stopped, left: left?.length && wrong ? null : left, helpers };
      const now = left && (may ? left.filter(may) : left);
      if (now?.length) {
        // What could not be told halfway is looked at again.
        const kept = await stopCommands(now).catch(() => null); if (kept) wrong = kept.length > 0;
        if (!kept || kept.length < now.length) { stopped = true; this.gone.set(sessionId, false); }
      }
      await delay(200);
    }
  }
  /**
   * Why no Turn may begin in this Session yet; null when one may. The engine ends a Turn that is stopped and leaves its commands running: were
   * the next one begun beside them, the same work would be done twice. So they are stopped, by the rules of an ending that keeps the worktree, and
   * until none is left whatever is said waits. Asked before every start, and by every `tick`: they go also when nothing more is said. Whether one is
   * left and cannot be told counts as one that is left.
   */
  async heldByCommands(projectId: string, sessionId: string): Promise<string | null> {
    // Were a Turn begun now, those that get going late would be taken for its own.
    if (this.resting.has(sessionId)) return "COMMANDS_STILL_RUNNING: 正在停它开的帮手，停好就送";
    const turn = await this.read(projectId, records => records.stoppedTurn(sessionId, this.startedAt));
    // What is known stays, unless this names a Turn that began later: an answer that comes late must not stop what the next one began.
    if (!turn) return null;
    let now = this.quieted.get(sessionId);
    if (!now || Date.parse(turn.startedAt) > now.began) this.quieted.set(sessionId, now = { turn: turn.id, began: Date.parse(turn.startedAt), quiet: false, why: "正在停上一轮开的命令，停好就送", tried: 0, work: null, without: new Map() });
    if (!now.quiet && !now.work && !this.stopped && Date.now() - now.tried > COMMAND_AGAIN_MS) now.work = this.quieten(projectId, sessionId, now).catch(error => { console.warn(`The commands of a stopped Turn could not be stopped: ${said(error)}`); });
    return now.quiet ? null : `COMMANDS_STILL_RUNNING: ${now.why}`;
  }
  /**
   * What the model is told ahead of the Turn that begins now: commands of its own were stopped, which the engine still shows it as running. Only once, and
   * only when a look afterwards found none left. No names: what is stopped is seldom called as the model called it, and a program may name itself anything.
   */
  toldOfStopped(sessionId: string): string | null {
    const gone = this.gone.get(sessionId); this.gone.delete(sessionId);
    return gone ? STOPPED_WORDS : null;
  }
  private async quieten(projectId: string, sessionId: string, now: Quieting): Promise<void> {
    const ready = (seen: Left[]) => {
      const before = now.without; now.without = new Map();
      // On Linux the same start is told a little differently every time.
      for (const { port, group: [first] } of seen) if (port === null) { const start = Date.parse(first!.since), known = before.get(first!.pid);
        now.without.set(first!.pid, known && Math.abs(known.start - start) < SAME_START_MS ? known : { start, at: Date.now() }); }
      return ({ group: [first] }: Left) => Date.parse(first!.since) >= now.began - 1_000 || Date.now() - now.without.get(first!.pid)!.at >= SERVICE_BACK_MS;
    };
    try {
      const { stopped, left, helpers } = await this.stopLeft(projectId, sessionId, false, now.tried ? COMMAND_RETRY_MS : COMMAND_STOP_MS, ready);
      if (stopped) this.deps.hooks?.commandsStopped?.(projectId, sessionId);
      if (left?.length === 0) { now.quiet = true; this.deps.nudge(); return; }
      if (helpers) { now.why = "上一轮开的帮手还没停下来"; return; }
      const names = left && [...new Set(left.map(one => one.name))];
      now.why = names ? `上一条命令还没停下来：${names.slice(0, 3).join("、")}${names.length > 3 ? ` 等 ${names.length} 个` : ""}` : "没看清上一轮开的命令停没停，看清了就送";
    } finally { now.tried = Date.now(); now.work = null; }
  }
  /** Asks for the running Turn to be interrupted; says whether one is not over yet, or may not be. */
  private async interrupt(record: OwnSessionRecord, principal: Principal, press = ""): Promise<"none" | "running" | "unknown"> {
    const facts = await this.read(record.projectId, async (records, reader) => ({
      session: await reader.getRuntimeSession(record.sessionId), turns: await records.unfinishedTurns(record.sessionId) }));
    if (!facts.session || facts.session.state === "closed" || !facts.turns.length) return "none";
    if (facts.turns.some(turn => turn.state === "unknown")) return "unknown";
    for (const { messageId } of facts.turns) {
      if (!messageId) continue;
      const { message, processing } = await this.read(record.projectId, async (_, reader) => ({
        message: await reader.sessionMessages!.getSessionMessage(messageId), processing: await reader.sessionMessages!.getSessionMessageProcessing(messageId) }));
      if (!message || processing?.state !== "running" || !processing.nativeTurnId || processing.interruptOperationId) continue;
      await this.deps.execute(principal, { type: "session.message.interrupt", projectId: record.projectId,
        // One already asked for is skipped above, so a fresh ID cannot ask twice.
        operationId: stepId("own-stop", record.projectId, processing.id, String(message.version), String(processing.version), press),
        messageId: message.id, sessionId: record.sessionId,
        processingId: processing.id, nativeTurnId: processing.nativeTurnId, expectedMessageVersion: message.version,
        expectedProcessingVersion: processing.version, reason: "使用者结束了这个会话" });
    }
    return "running";
  }

  /** Commit and open a pull request without ending. */
  async pullRequest(principal: Principal, projectId: string, id: string, operationId: string): Promise<OwnSession> {
    this.requireWrite();
    const record = await this.own(principal, projectId, id);
    const messageId = stepId("own-pull-request", projectId, id, operationId);
    // A repeat is answered by what it did, also where nothing more could be asked for now.
    if (!await this.read(projectId, records => records.operation(operationId))) await this.mayAsk(record);
    const maxOpen = await this.maxOpen(projectId);
    await this.apply(projectId, id, operationId, "pull_request", null, async (current, tx) => {
      if (!current.branch) fail("INVALID_STATE", "这个会话没有分支，建不了 PR。");
      if (current.state !== "open" && current.state !== "kept") fail("INVALID_STATE", "这个会话现在建不了 PR。");
      // It is open again afterwards, unlike one that is ended by way of a pull request.
      if (current.state === "kept") assertRoom(await store(tx).list(), maxOpen, true);
      return { ...current, state: "open", problem: null, pullRequestMessageId: messageId };
    });
    await this.ask(principal, record, messageId);
    this.kick(projectId, id);
    return this.get(principal, projectId, id);
  }

  /**
   * Nobody can commit in a working directory that is not there, and nothing could be found out afterwards. Nor is it asked of one opened on the
   * main line before that was refused: the fixed words would have it pushed there.
   */
  private async mayAsk(record: OwnSessionRecord): Promise<void> {
    if (record.branch && record.prepared && !await this.readable(record))
      fail("INVALID_STATE", `工作目录不在了，或者现在读不到，建不了 PR。提交过的都还在分支 ${record.branch} 上。`);
    const main = await this.mainLine(record);
    if (record.branch && record.branch === main) fail("INVALID_STATE", `这个会话开在主线 ${main} 上，从这里提会直接推进主线。让它另开一条分支再提 PR。`);
    // Asked before anything is stopped or said: the agent would push first, and find out only then.
    const blocked = record.repository && record.branch ? await this.logins.ask(record.repository.path) : null;
    if (blocked) fail(gitHubNotLoggedIn, `${blocked}什么都没推，改动都还在。`);
  }

  async mainLine(record: OwnSessionRecord): Promise<string | undefined> {
    return (await this.deps.configuration()).ownSessions?.projects.find(value => value.projectId === record.projectId)
      ?.repositories.find(value => value.id === record.repository?.id)?.defaultBranch;
  }

  /** The fixed words, said with an ID made from the request, so a repeat says nothing twice. */
  private async ask(principal: Principal, record: OwnSessionRecord, messageId: string) {
    await this.deps.say(principal, record.projectId, record.seatId,
      { messageId, operationId: messageId, content: ownSessionPullRequestText, whenBusy: "queue" });
  }

  /** Asks GitHub now what it says of the open pull request, and answers with that; or with what is known where GitHub takes longer, and it is told once it is here. */
  async askChecks(principal: Principal, projectId: string, id: string): Promise<OwnSession> {
    this.requireWrite();
    const record = await this.own(principal, projectId, id);
    if (!record.repository || record.pullRequest?.state !== "open") fail("INVALID_STATE", "这个会话没有开着的 PR。");
    await this.askChecksOf(record);
    return this.get(principal, projectId, id);
  }
  checksOf(record: OwnSessionRecord) { return this.checks.shown(prKey(record), record.pullRequest!.number); }
  goesInto(record: OwnSessionRecord): string | null { return this.checks.base(prKey(record), record.pullRequest!.number); }
  async askChecksOf(record: OwnSessionRecord): Promise<void> {
    const key = prKey(record), now = (this.deps.pullRequestClock ?? Date.now)(), tried = this.prTried.get(key);
    // One that is under way may have been asked before the push that this is about: it is asked once more after it.
    if (!this.prPressed.has(key) && (this.prAsking.has(key) || tried === undefined || now - tried >= PR_PRESS_MS))
      this.prPressed.set(key, this.askNow(record, key).finally(() => this.prPressed.delete(key)));
    await Promise.race([this.prPressed.get(key), delay(PR_ANSWER_MS, undefined, { ref: false })]);
  }
  /** What one of the checks that are shown wrote, up to where it failed. */
  async checkLog(principal: Principal, projectId: string, id: string, checkUrl: string): Promise<OwnSessionCheckLog> {
    return this.checkLogOf(await this.own(principal, projectId, id), checkUrl);
  }
  async checkLogOf(record: OwnSessionRecord, checkUrl: string): Promise<OwnSessionCheckLog> {
    const { repository, pullRequest } = record;
    if (!repository || pullRequest?.state !== "open" || !this.checks.shown(prKey(record), pullRequest.number).items.some(item => item.detailsUrl === checkUrl)) return fail("NOT_FOUND", "这一项检查已经换了，再看一眼。");
    const text = await repo.checkLog(repository.path, pullRequest.url, checkUrl, undefined, this.halt.signal).catch((error: unknown) => {
      const why = said(error);
      if (/HTTP (404|410)/.test(why)) return fail("NOT_FOUND", "GitHub 那边还没有这份日志，或者已经删了。");
      console.warn(`The log of a check could not be read: ${why}`);
      if ((error as { code?: unknown }).code === 4 || /HTTP 401/.test(why)) return fail("CAPABILITY_UNAVAILABLE", "服务那台电脑的 GitHub 登录失效了，要重新登录才看得到日志。");
      if (/HTTP 403/.test(why) && !/rate limit/i.test(why)) return fail("CAPABILITY_UNAVAILABLE", "服务那台电脑的 GitHub 登录看不了这份日志。");
      return fail("CAPABILITY_UNAVAILABLE", "没取到日志，过一会儿再试。");
    });
    if (text === null) return fail("INVALID_STATE", "这一项的日志不在 GitHub 上，点开它自己的网页看。");
    return endOfLog(text);
  }
  private async askNow(record: OwnSessionRecord, key: string): Promise<void> {
    while (this.prAsking.has(key) && !this.stopped) await delay(50, undefined, { ref: false });
    if (this.stopped) return;
    const now = (this.deps.pullRequestClock ?? Date.now)();
    this.prStarts.push(now);
    await this.askPullRequest(record, key, now, true);
  }

  // ---- the work that goes on ----

  async tick(): Promise<void> {
    if (this.stopped || !this.deps.canWrite()) return;
    void this.untold.tell();
    // Not waited for: a `gh` that hangs for one repository holds up nothing else.
    void this.followPullRequests();
    void this.deps.reviews?.look();
    void this.deps.fixes?.look();
    await this.deps.answers?.().catch(error => { console.error(`What was asked of the team could not be looked at: ${said(error)}`); });
    try {
      const records = await this.deps.records();
      const changed = this.logins.takeChanged();
      for (const record of records) if (record.repository && changed.has(record.repository.path)) this.untold.add(record.projectId, record.sessionId);
      this.logins.look(records);
      for (const record of records) this.lookAtHelpers(record);
      for (const record of records) if (record.state === "open" || record.pullRequestMessageId)
        void this.heldByCommands(record.projectId, record.sessionId).catch(error => { console.warn(`The commands of a stopped Turn could not be looked at: ${said(error)}`); });
      for (const record of records) if (record.state === "preparing" || record.state === "open" || record.state === "ending" || record.pullRequestMessageId)
        this.kick(record.projectId, record.id);
      if (Date.now() - this.cleanedAt > 3_600_000) {
        this.cleanedAt = Date.now();
        const waiting = new Set(records.filter(value => !value.prepared && value.state !== "ended").map(value => value.id));
        for (const path of new Set(records.flatMap(value => value.repository ? [value.repository.path] : []))) {
          await repo.dropOldDiscarded(path, new Date()).catch(() => undefined);
          await repo.dropLostCarried(path, waiting, new Date()).catch(() => undefined);
        }
      }
    } catch (error) { console.error(`Own sessions could not be looked at: ${said(error)}`); }
  }
  /** One piece of work per Session at a time. */
  kick(projectId: string, id: string): Promise<void> {
    const key = `${projectId}\u0000${id}`;
    const busy = this.running.get(key);
    if (busy) return busy;
    if (this.stopped) return Promise.resolve();
    const work = this.advance(projectId, id).catch(error => {
      if (!(error instanceof DomainError && error.code === "VERSION_CONFLICT")) console.warn(`Own session work failed: ${said(error)}`);
    }).finally(() => this.running.delete(key));
    this.running.set(key, work);
    return work;
  }

  async principal(record: OwnSessionRecord, actorId = record.owner): Promise<Principal | null> {
    return (await this.deps.identities()).filter(entry => entry.actorId === actorId && entry.projectIds.includes(record.projectId))
      .map(principalFromAuthEntry).find(entry => hasPermission(entry, record.projectId, "session")) ?? null;
  }

  private async advance(projectId: string, id: string): Promise<void> {
    const record = await this.record(projectId, id);
    this.deps.names?.look(record);
    if (record.state === "preparing") await this.prepare(record);
    else if (record.state === "ending") await this.finish(record);
    else if (record.state === "open" && (await this.rescue(record) || await this.followModel(record))) return;
    else if (record.pullRequestMessageId) await this.checkPullRequest(record);
    else if (record.state === "open") await this.helpersDone.look(record);
  }

  /**
   * Words wait because the native conversation cannot be read, as after a restart before its first Turn. With no Turn there is
   * no history to lose: another Session is made and the seat carries the words over to it. With one, the owner is told.
   */
  private async rescue(record: OwnSessionRecord): Promise<boolean> {
    const found = await this.read(record.projectId, records => records.unreadable(record.sessionId));
    if (!found.stuck) {
      if (record.problem !== HISTORY_LOST) return false;
      await this.move(record, { problem: await this.missing(record) });
    } else if (found.hadTurn || record.attempts >= 3) {
      // Three replacements that could not be read either is not something another one puts right.
      if (record.problem === HISTORY_LOST) return false;
      await this.move(record, { problem: HISTORY_LOST });
    } else {
      const attempts = record.attempts + 1;
      await this.move(record, { state: "preparing", problem: null, attempts,
        sessionId: stepId("own-session", record.projectId, record.id, String(attempts)) });
    }
    return true;
  }

  /** What did not come along from the Session it goes on from: said again wherever another problem took its place before it was open. */
  private missing(record: OwnSessionRecord): Promise<string | null> { return record.mode === "branch_new" ? repo.notCarried(record.cwd) : Promise.resolve(null); }

  /** What came of another model, or of a change made elsewhere. */
  private async followModel(record: OwnSessionRecord): Promise<boolean> {
    const change = await this.models.follow(record, () => this.principal(record));
    if (!change) return false;
    await this.move(record, change);
    await this.deps.refresh();
    this.deps.nudge();
    return true;
  }

  private async prepare(input: OwnSessionRecord): Promise<void> {
    const config = (await this.deps.configuration()).ownSessions?.projects.find(value => value.projectId === input.projectId);
    const principal = await this.principal(input);
    if (!config || !principal) return;
    let record = input;
    if (!record.prepared) {
      try {
        await repo.makeWorkingCopy({ mode: record.mode, repository: record.repository?.path ?? null, cwd: record.cwd,
          branch: record.branch, baseCommit: record.baseCommit });
        if (record.mode === "branch_new") await repo.layOut(record.cwd, record.id);
        const prepare = config.repositories.find(value => value.id === record.repository?.id)?.prepare;
        if (prepare && record.repository) await repo.prepareWorkingCopy(record.cwd, prepare, this.halt.signal);
        if (record.repository) await repo.rememberIgnored(record.cwd);
      } catch (error) {
        // Cut off by the service stopping: nothing failed.
        if (!this.stopped) await this.move(await this.record(record.projectId, record.id), { state: "failed", problem: `工作目录没建好：${said(error)}` });
        return;
      }
      // It may have taken minutes: a new name or another model since then is no reason to do it again.
      record = await this.move(await this.record(record.projectId, record.id), { prepared: true });
      if (record.mode === "branch_new") await repo.dropCarried(record.repository!.path, record.id).catch(() => undefined);
      if (record.repository) void this.deps.hooks?.warm?.(record.cwd).catch(() => undefined);
    }
    await this.deps.refresh();
    const facts = () => this.read(record.projectId, async (_, reader) => ({
      session: await reader.getRuntimeSession(record.sessionId), seat: await reader.seats?.get(record.seatId) }));
    let { session, seat } = await facts();
    let media: SeatMediaKept[] = [];
    if (this.deps.uploads && seat && seat.currentSessionId !== record.sessionId) {
      // Before the Session is asked for: what cannot be read leaves none behind that nobody speaks in.
      try { media = await this.deps.uploads.place(record.projectId, record.id); }
      catch (error) { if (!this.stopped) await this.move(record, { state: "failed", problem: `第一句带的图或文件没放进去：${said(error)}` }); return; }
    }
    if (!session) {
      // Read again: making the working copy may have taken minutes.
      const offered = (await this.deps.configuration()).ownSessions?.projects.find(value => value.projectId === record.projectId)?.models ?? [];
      const settled = this.models.settle(record, offered);
      if (settled) { record = await this.move(record, settled); await this.deps.refresh(); }
      const operationId = stepId("own-reserve", record.projectId, record.sessionId, String(record.attempts));
      const result = await this.deps.execute(principal, { type: "runtime.session.reserve", projectId: record.projectId, operationId,
        sessionId: record.sessionId, roleId: record.roleId, cwd: record.cwd, authorizationScope: ownSessionScope(record.id),
        model: record.model, ...(record.effort ? { reasoningEffort: record.effort } : {}), sandbox: "danger-full-access", approvalPolicy: "never" });
      if (result.status !== "applied") { await this.move(record, { state: "failed", problem: `会话没开成：${result.message.slice(0, 500)}` }); return; }
      ({ session, seat } = await facts());
    }
    if (!session) return;
    // The seat takes the Session as soon as there is one: the words waiting there go out when it is ready.
    if (seat && seat.currentSessionId !== record.sessionId) {
      await this.deps.uow.transaction(record.projectId, async tx => {
        // With the Session, not after it: words that found it without theirs would go out alone.
        if (media.length) {
          const seats = tx.seats!, first = await seats.message(record.firstMessageId);
          await seats.keepMedia(record.sessionId, media);
          const wordsId = first?.state === "held" ? first.sessionMessageId ?? first.messageId : null;
          // Those they have already are theirs from a Session before, and `changeSession` brings them along.
          if (wordsId && !(await seats.attachments(wordsId)).length) await seats.attach(wordsId, media.map(value => value.id));
        }
        await tx.seats!.changeSession({ seatId: record.seatId, sessionId: record.sessionId,
          at: this.deps.now(), actorId: record.owner, reason: "使用者自己开的会话", source: "register", teamVersion: null,
          operationId: stepId("own-tenure", record.projectId, record.sessionId), missingGrants: [] });
      });
      // That they are gone from there is not waited for. Cut off, the rest goes with what nobody sent.
      if (media.length) await this.deps.uploads!.handedOver(record.projectId, record.id).then(({ cleared }) => void cleared.catch(() => undefined), () => undefined);
    }
    if (session.state === "unknown") await this.move(record, { state: "failed", problem: "会话没建起来（引擎没有确认），可以重试。" });
    else if (session.state === "ready") {
      const missing = await this.missing(record);
      // Speaking into a running Turn needs the Role and the Session to know each other; that is written with the state.
      await this.deps.uow.transaction(record.projectId, async tx => {
        const role = await tx.getRole(record.roleId);
        await tx.addSessionBinding({ projectId: record.projectId, id: this.deps.newId(), roleId: record.roleId, sessionId: record.sessionId,
          roleRevisionId: role!.currentRevisionId, actorId: record.owner, note: "使用者自己开的会话", createdAtUtc: this.deps.now() });
        // A problem already on the record says why this Session replaced another; it stays for the owner to read.
        if (!await store(tx).update({ ...record, state: "open", problem: record.problem ?? missing, version: record.version + 1 }))
          throw new DomainError("VERSION_CONFLICT", "the own Session changed while it was being worked on");
      });
      // Asked for since it was reserved: at once, so that its first Turn may still begin with it.
      if (record.modelChange?.asked) await this.followModel(await this.record(record.projectId, record.id));
      this.deps.nudge();
    } else this.deps.nudge();
  }

  /** Whether the Turn that was asked for is over, and what the seat says of the words. */
  async asked(record: OwnSessionRecord, messageId: string): Promise<"waiting" | "over" | "lost"> {
    return this.read(record.projectId, async (records, reader) => {
      const message = await reader.seats?.message(messageId);
      if (!message) return "lost";
      if (message.state === "held") return "waiting";
      if (message.state !== "sent") return "over";
      if (message.delivery === "interjected") return await records.activity(record.sessionId) === "idle" ? "over" : "waiting";
      const processing = await reader.sessionMessages?.getSessionMessageProcessing(message.sessionMessageId!);
      // Taken back while it waited in the Session: no Turn comes of it.
      if (!processing) return (await reader.sessionMessages?.getSessionMessage(message.sessionMessageId!))?.state === "cancelled" ? "over" : "waiting";
      return ACTIVE_TURN.includes(processing.state) ? "waiting" : "over";
    });
  }

  /** What the Turn the words `messageId` were said in tells of why it did not get there; without them the last one that tried, of the newest few: more than one may have ended since it was
   * looked at. Null when that cannot be read: it says no more then. */
  private async why(record: OwnSessionRecord, lacks: "push" | "open" | null, messageId?: string, since = record.createdAt): Promise<ReturnType<typeof whyNotDone> | null> {
    if (!lacks || !this.deps.commands) return null;
    try {
      const turns = await this.read(record.projectId, async (records, reader) => {
        const said = messageId ? await reader.seats?.message(messageId) : null;
        const own = said?.sessionMessageId && said.delivery !== "interjected" ? (await reader.sessionMessages?.getSessionMessageProcessing(said.sessionMessageId))?.nativeTurnId : null;
        return own ? [own] : (await records.turnsSince(record.sessionId, since)).flatMap(value => value.nativeTurnId ?? []).slice(0, messageId ? 1 : 3);
      });
      let last: ReturnType<typeof whyNotDone> | null = null;
      for (const turn of turns) {
        const found = whyNotDone(await this.deps.commands(record.projectId, record.sessionId, turn), lacks);
        if (found.says || found.tried) return found;
        last ??= found;
      }
      return last;
    } catch (error) { console.warn(`Why an own Session's pull request is not there could not be read: ${said(error)}`); return null; }
  }

  /** Nothing is under way in the Session and nothing waits to be; nor is one of its helpers at work, or over with the Session still to go on for it. */
  async rests(record: OwnSessionRecord): Promise<boolean> {
    if (record.pullRequestMessageId || this.deps.hooks?.helpersAtWork?.(record.sessionId) || this.helpersDone.due(record)) return false;
    return this.read(record.projectId, async records => await records.activity(record.sessionId) === "idle" && !(await records.unsent(record.seatId, record.sessionId)).length && !(await records.unfinishedTurns(record.sessionId)).length);
  }

  private async checkPullRequest(record: OwnSessionRecord): Promise<void> {
    const messageId = record.pullRequestMessageId!;
    let turn = await this.asked(record, messageId);
    if (turn === "lost") {
      // Written down but not said: the service stopped in between.
      const principal = await this.principal(record);
      if (principal) await this.ask(principal, record, messageId);
      return;
    }
    if (turn === "waiting") return;
    const facts = await repo.pullRequestFacts(record.cwd, record.branch!, { recorded: record.pullRequest?.number ?? null });
    const beside = facts.left && leftBeside(facts.left);
    // Ending after it: what was found committed is what may be taken away. With something beside it the Session stays.
    if (facts.pullRequest && !(beside && record.state === "ending")) await this.move(record, { pullRequest: facts.pullRequest, pullRequestMessageId: null, problem: beside,
      // What was committed is the content to end with; the ignored files stay the ones the owner was shown.
      ...(record.state === "ending" ? { endTree: repo.markOf(facts.mark, record.endTree) } : {}) });
    else await this.move(record, { ...facts.pullRequest ? { pullRequest: facts.pullRequest } : {}, pullRequestMessageId: null, problem: beside ?? pullRequestProblem({ ...facts, missing: because(facts, await this.why(record, facts.lacks, messageId)) }, record.pullRequest?.state === "open"),
      ...(record.state === "ending" ? { state: "open" as const, endHow: null } : {}) });
    // Only now: a scan forgets those that have no pull request recorded.
    this.prPushed.add(prKey(record));
  }

  /**
   * What became of the pull requests already recorded (docs/architecture/own-sessions.md §7). An open one is looked at, also after
   * the Session ended, a closed one while the Session is not ended, a merged one never again; how often is `pullRequestEvery`. Each
   * lookup runs on its own, at most one per Session, so a slow repository holds up neither the others nor the tick. What does not fit
   * under the caps waits for the next round: open Sessions first, then the one looked at longest ago. Resolves when the lookups it
   * began are over.
   */
  async followPullRequests(): Promise<void> {
    const clock = this.deps.pullRequestClock ?? Date.now, now = clock();
    if (this.prScanning || this.stopped || now - this.prScannedAt < PR_SCAN_MS) return;
    this.prScanning = true;
    this.prScannedAt = now;
    const begun: Array<Promise<void>> = [], seen = new Set<string>();
    try {
      const due: Array<{ record: OwnSessionRecord; key: string; at: number; turn?: string }> = [];
      for (const { projectId } of (await this.deps.configuration()).ownSessions?.projects ?? []) {
        if (this.stopped) break;
        const records = await this.read(projectId, store => store.following()).catch((error: unknown) => {
          console.warn(`Own session pull requests could not be read: ${said(error)}`);
          for (const key of [...this.prAsked.keys(), ...this.prTried.keys(), ...this.checks.keys()]) if (key.startsWith(`${projectId}\u0000`)) seen.add(key);
          return [];
        });
        for (const record of records) {
          const key = prKey(record), last = this.prAsked.get(key);
          seen.add(key);
          // One that is being asked for is looked at once that is over; what is known of it stands until then.
          if (!record.repository || !record.pullRequest || record.pullRequestMessageId || this.prAsking.has(key)) continue;
          if (last && !this.prPushed.has(key) && now - last.at < Math.max(pullRequestEvery(record, now), last.failed ? PR_RETRY_MS : 0)) continue;
          due.push({ record, key, at: last?.at ?? -Infinity });
        }
        // One opened in the conversation, or by hand, is asked for once after each Turn; what GitHub did not answer, again later and later.
        const unrecorded = await this.read(projectId, store => store.unrecorded()).catch((error: unknown) => {
          console.warn(`Own Sessions without an open pull request could not be read: ${said(error)}`);
          // When each was asked last still counts.
          for (const key of this.prAsked.keys()) if (key.startsWith(`${projectId}\u0000`)) seen.add(key);
          return [];
        });
        for (const { record, turn } of unrecorded) {
          if (record.pullRequest?.state === "open" && !ofPullRequest(record.problem)) continue;
          const key = `${projectId}\u0000${record.id}\u0000branch`, last = this.prAsked.get(key);
          seen.add(key);
          if (this.prAsking.has(key)) continue;
          if (last?.turn === turn && (last.failed ? now - last.at < Math.min(PR_RETRY_MS * 2 ** (last.failed - 1), HOUR) : !awaitsAnswer(record.problem))) continue;
          due.push({ record, key, at: last?.at ?? -Infinity, turn });
        }
      }
      this.checks.keepOnly(seen);
      for (const key of [...this.prPushed, ...this.prTried.keys()]) if (!seen.has(key)) { this.prPushed.delete(key); this.prTried.delete(key); }
      for (const key of this.prAsked.keys()) if (!seen.has(key) && !this.prAsking.has(key)) { this.prAsked.delete(key); this.prUnknown.delete(key); }
      due.sort((a, b) => Number(a.record.state === "ended") - Number(b.record.state === "ended") || (a.at === b.at ? 0 : a.at < b.at ? -1 : 1));
      this.prStarts = this.prStarts.filter(at => now - at < MINUTE);
      for (const { record, key, turn } of due) {
        if (this.stopped || this.prAsking.size >= PR_AT_ONCE || this.prStarts.length >= PR_PER_MINUTE) break;
        // Somebody asked for it since this scan began.
        if (this.prAsking.has(key)) continue;
        this.prStarts.push(now);
        begun.push(turn === undefined ? this.askPullRequest(record, key, now, this.prPushed.delete(key)) : this.findPullRequest(record, key, now, turn));
      }
    } catch (error) { console.warn(`Own session pull requests could not be looked at: ${said(error)}`); }
    finally { this.prScanning = false; }
    await Promise.all(begun);
  }
  /**
   * `extra`: asked for beside the looks a minute apart. Of one that is to be tried and still open only what is shown is taken from it, and the looks go
   * on at their own times: that checks passed at two of them in a row is what it is handed in by (work.ts), and pressing twice is no two looks.
   */
  private async askPullRequest(record: OwnSessionRecord, key: string, now: number, extra = false): Promise<void> {
    const recorded = record.pullRequest!, last = this.prAsked.get(key);
    this.prAsking.add(key); this.prTried.set(key, now);
    if (!extra) this.prAsked.set(key, { at: now, failed: 0 });
    try {
      let found: repo.PullRequestNow, details: repo.PullRequestDetails | null = null;
      let project: OwnSessionsProject | null = null;
      const ask = this.deps.pullRequestState
        ?? ((path: string, pullRequest: OwnSessionPullRequest, signal: AbortSignal) => repo.pullRequestState(path, pullRequest.url, undefined, signal));
      const askAll = this.deps.pullRequestDetails
        ?? ((path: string, pullRequest: OwnSessionPullRequest, signal: AbortSignal) => repo.pullRequestDetails(path, pullRequest.url, undefined, signal));
      try {
        // The configuration is read once more here; one that is being written just now is not known, like an answer that did not come.
        project = await this.tried(record.projectId);
        if (project) found = details = await askAll(record.repository!.path, recorded, this.halt.signal);
        else found = await ask(record.repository!.path, recorded, this.halt.signal);
      }
      catch (error) {
        // Not known is not closed: the state stays as it was and the owner is shown no problem. Said once until it can be told again.
        this.prAsked.set(key, { at: now, failed: 1 });
        if (this.stopped) return;
        if (recorded.state === "open" && this.checks.unread(key, recorded.number)) this.untold.add(record.projectId, record.sessionId);
        if (!this.prUnknown.has(key)) console.warn(`Own session pull request #${recorded.number} could not be looked at: ${said(error)}`);
        this.prUnknown.add(key);
        return;
      }
      this.prUnknown.delete(key);
      if (this.stopped) return;
      const { state } = found;
      const at = new Date(now).toISOString();
      if (state === "open" && this.checks.heard(key, recorded.number, found, at)) this.untold.add(record.projectId, record.sessionId);
      if (state === "merged") this.checks.heardMerged(key, recorded.number, found, at);
      // What it was read as is written by whoever asked for it, first.
      if (record.pullRequestMessageId) return;
      if (extra && project && state === "open") { if (last?.failed) this.prAsked.set(key, { ...last, failed: 0 }); return; }
      if (extra) this.prAsked.set(key, { at: now, failed: 0 });
      if (project && details) {
        let done = false;
        try { done = await this.deps.work!.look(record, project, details, this.carryOn); }
        catch (error) { console.warn(`Own session pull request #${recorded.number} could not be taken further: ${said(error)}`); }
        // Merged or closed is written once what follows from it is done: a closed one is hardly looked at afterwards, a merged one never.
        if (!done && state !== "open") return;
      }
      if (state === recorded.state) return;
      await this.writeFound(record, key, ({ pullRequest, problem }) =>
        !pullRequest || pullRequest.number !== recorded.number || pullRequest.state === "merged" || pullRequest.state === state ? null
          : { pullRequest: { ...pullRequest, state }, ...state !== "open" && ofPullRequest(problem) && !ofNewOne(problem) ? { problem: null } : {} });
    } finally { this.prAsking.delete(key); }
  }
  /** The open pull request of a Session's branch, however it came to be; and what is really missing where that was not known. */
  private async findPullRequest(record: OwnSessionRecord, key: string, now: number, turn: string): Promise<void> {
    const last = this.prAsked.get(key), waits = awaitsAnswer(record.problem), recorded = record.pullRequest?.number ?? null;
    const askLater = () => this.prAsked.set(key, { at: now, failed: (last?.turn === turn ? last.failed : 0) + 1, turn });
    this.prAsking.add(key);
    this.prAsked.set(key, { at: now, failed: 0, turn });
    try {
      let found: OwnSessionPullRequest | null, problem = record.problem;
      try {
        // Nor is the main line's its own, for one opened there before that was refused.
        if (record.branch === await this.mainLine(record)) { if (waits) askLater(); return; }
        const open = await repo.openPullRequest(record.cwd, record.branch!, recorded, this.halt.signal);
        found = open && open.number !== recorded ? open : null;
        // That it is there does not say that everything is in it: what was said of it is looked into again, and not simply taken back.
        const working = open && saysLeft(problem) ? await repo.workingState(record.cwd) : null, beside = working && leftBeside({ files: working.changes.files, names: working.names });
        if (working && !beside) problem = null;
        else if (ofPullRequest(problem) && (open || ofNewOne(problem))) {
          const facts = await repo.pullRequestFacts(record.cwd, record.branch!, { again: true, changedSince: !leftUncommitted(problem), recorded: open?.number ?? null, signal: this.halt.signal });
          // Once commits got there, why they had not says nothing of the ones that came after.
          const failing = facts.lacks === "push" ? facts.failing : undefined;
          if (!facts.known) {
            if (!found) throw new Error(facts.missing!);
            askLater();
          }
          problem = facts.pullRequest ? beside ?? (facts.left && leftBeside(facts.left)) : beside && facts.known ? notAllIn : pullRequestProblem({ ...facts, missing: because(facts, await this.why(record, facts.lacks, undefined, failing?.since ?? undefined), failing?.went ? "" : record.problem) }, !!open);
        } else if (ofPullRequest(problem)) {
          // It was about one that is not open any more. What became of that one is written first, by whoever follows it.
          if (record.pullRequest?.state === "open") { askLater(); return; }
          problem = null;
        }
      } catch (error) {
        askLater();
        if (!this.stopped && !this.prUnknown.has(key)) console.warn(`Whether an own Session's branch has a pull request could not be asked: ${said(error)}`);
        this.prUnknown.add(key);
        return;
      }
      this.prUnknown.delete(key);
      if (!found && problem === record.problem) return;
      await this.writeFound(record, key, current => (current.state !== "open" && current.state !== "kept") || current.problem !== record.problem
        || current.pullRequest?.number !== record.pullRequest?.number ? null : { problem, ...found ? { pullRequest: found } : {} });
    } finally { this.prAsking.delete(key); }
  }
  /** Written when no other work on the Session is going on, over what is there now; asked again soon when it could not be. */
  private async writeFound(record: OwnSessionRecord, asked: string, change: (current: OwnSessionRecord) => Partial<OwnSessionRecord> | null): Promise<void> {
    const key = `${record.projectId}\u0000${record.id}`;
    for (let busy = this.running.get(key); busy; busy = this.running.get(key)) await busy;
    if (this.stopped) return;
    const write = this.deps.uow.transaction(record.projectId, async tx => {
      const current = await store(tx).get(record.id), changed = current && !current.pullRequestMessageId ? change(current) : null;
      // The change of the row is what tells the clients (the seat's event, 209_own_session.sql). An end dialog opened before it
      // is refused with VERSION_CONFLICT and reads the Session again.
      return !changed || store(tx).update({ ...current!, ...changed, version: current!.version + 1 });
    }).then(written => { if (!written) this.prAsked.delete(asked); }, (error: unknown) => {
      this.prAsked.delete(asked);
      console.warn(`An own Session's pull request could not be written: ${said(error)}`);
    }).finally(() => this.running.delete(key));
    this.running.set(key, write);
    await write;
  }

  /** A problem the owner should see, written once however often it recurs. */
  private async trouble(record: OwnSessionRecord, problem: string, change: Partial<OwnSessionRecord> = {}): Promise<void> {
    if (record.problem !== problem || Object.keys(change).length) await this.move(record, { ...change, problem });
  }

  /** Takes back the words no Turn has taken: a Session with any waiting cannot be closed. The owner was told of them. */
  private async takeBack(record: OwnSessionRecord, principal: Principal): Promise<void> {
    for (const word of await this.unsent(record)) {
      // Only who said it can take it back, and what the service said about the pull request (./work.ts) is not the owner's.
      const sender = word.sessionMessageId ? (await this.read(record.projectId, (_, reader) => reader.sessionMessages!.getSessionMessage(word.sessionMessageId!)))?.senderActorId : null;
      const theirs = sender && sender !== principal.actorId ? await this.principal(record, sender) : null;
      if (word.sessionMessageId) await this.deps.execute(theirs && theirs.identityKind !== "human" ? theirs : principal, { type: "session.message.cancel", projectId: record.projectId,
        operationId: stepId("own-drop", record.projectId, word.sessionMessageId, String(word.version)), messageId: word.sessionMessageId,
        expectedVersion: word.version, reason: "使用者结束了这个会话" });
      // Refused when it went out meanwhile: then it is in the queue, and taken back on the next pass.
      else await this.deps.unsay(principal, record.projectId, record.seatId, word.messageId, { expectedVersion: word.version })
        .catch(() => undefined);
    }
  }

  /**
   * Ends a Session: stop its Turn, close its terminals and itself, then take the worktree away. Nothing is lost on the way:
   * what was written after the owner looked puts it back, and what goes with the worktree is kept first.
   */
  private async finish(record: OwnSessionRecord): Promise<void> {
    if (record.pullRequestMessageId) { await this.checkPullRequest(record); return; }
    const principal = await this.principal(record);
    if (!principal) return;
    await this.deps.hooks?.closeTerminals?.(record.projectId, record.sessionId, "session_ended");
    await this.takeBack(record, principal);
    if (await this.interrupt(record, principal) !== "none") return;
    const facts = await this.read(record.projectId, async (_, reader) => ({ session: await reader.getRuntimeSession(record.sessionId) }));
    const session = facts.session && facts.session.state !== "closed" && facts.session.state !== "unknown" ? facts.session : null;
    if (session && session.state !== "ready") { this.deps.nudge(); return; }
    if (await this.outOfReach(record)) { await this.trouble(record, `${OUT_OF_REACH}，会再试。${putBack(record.cwd)}`); return; }
    // Whatever was begun since the press, by the Turn of its pull request for one: nothing is looked at or taken away while it
    // runs, a service on a port included. Every round of an ending comes by here, also after a restart.
    // A directory without a repository stays, and a service in it goes on.
    const { left, helpers } = await this.stopLeft(record.projectId, record.sessionId, !!record.repository), still = this.stillWords(left, helpers);
    if (still) { await this.trouble(record, `${still}。${record.repository ? "工作树没删，改动都还在" : "目录和里面的东西都还在"}，会再试。`); return; }
    const state = await this.readable(record) ? await repo.standing(record.cwd) : null;
    // Also where the owner was shown none, the directory being gone, and it is there again.
    if (state && state.mark !== record.endTree) { await this.reopen(record, !!session); return; }
    if (session) { await this.close(record, principal, session.version); return; }
    await this.takeAway(record, state);
  }

  /** The working tree is no longer the one the owner chose to end: nothing is removed. A closed Session gets a successor. */
  private async reopen(record: OwnSessionRecord, stillOpen: boolean): Promise<void> {
    const change = { endHow: null, endTree: null, problem: "结束前工作目录又变了，什么都没删。看过新的改动再结束。" };
    if (stillOpen) { await this.move(record, { ...change, state: "open" }); return; }
    const attempts = record.attempts + 1;
    await this.move(record, { ...change, state: "preparing", attempts,
      sessionId: stepId("own-session", record.projectId, record.id, String(attempts)) });
  }

  private async close(record: OwnSessionRecord, principal: Principal, version: number): Promise<void> {
    const refused = this.refused.get(record.sessionId);
    if (refused && refused.count > 1 && Date.now() - refused.at < 30_000) return;
    const result = await this.deps.execute(principal, { type: "runtime.session.close", projectId: record.projectId,
      operationId: stepId("own-close", record.projectId, record.sessionId, String(version), String(refused?.count ?? 0)),
      sessionId: record.sessionId, expectedVersion: version, reason: "使用者结束了这个会话" });
    if (result.status !== "applied") {
      this.refused.set(record.sessionId, { count: (refused?.count ?? 0) + 1, at: Date.now() });
      await this.trouble(record, `会话还没关上：${result.message.slice(0, 500)}`);
    }
    this.deps.nudge();
  }

  private async takeAway(input: OwnSessionRecord, state: repo.Standing | null): Promise<void> {
    let record = input;
    const repository = input.repository?.path;
    if (repository) {
      const there = await repo.directoryExists(record.cwd);
      // Not as it was read a moment ago, or out of reach since: looked at anew the next round.
      if (record.prepared && !record.removing && (there !== !!state || await this.outOfReach(record))) return;
      // Saved once, while the worktree is whole: a second look at a half-removed one would save the deletions over it.
      if (!record.removing && (there || record.prepared)) {
        // Not packed over again every round; asked to end once more (another version), it is tried at once.
        const tried = this.unkept.get(record.id);
        if (tried && tried.version === record.version && Date.now() - tried.at < 60_000) return;
        try {
          // Somebody removed the directory: git forgets the worktree with it, and with that the commits only it points at.
          const left = there ? null : await this.leftBehind(record), at = there ? record.cwd : left?.directory, inner = left?.inner ?? state?.inner ?? [];
          // A worktree that was never finished holds nothing of the user's.
          if (state?.dirty) await repo.keepDiscarded(record.cwd, record.id, state.tree);
          if (at && inner.length) await repo.keepNested(at, record.id, inner);
          if (record.prepared && state?.repositories.length) await repo.keepRepositories(record.cwd, record.id, state.repositories);
          if (at && record.prepared) await repo.keepCommits(at, record.id);
        } catch (error) {
          const problem = `改动没存下来，什么都没删，会再试：${said(error).slice(0, 400)}`;
          if (record.problem !== problem) record = await this.move(record, { problem });
          this.unkept.set(record.id, { at: Date.now(), version: record.version });
          return;
        }
        this.unkept.delete(record.id);
        // Of one that is not there nothing can be half removed: put back, it is looked at like any other.
        if (there) record = await this.move(record, { removing: true });
      }
      try { await repo.removeWorkingCopy(repository, record.cwd, !record.prepared); }
      catch (error) {
        // Only with the repository itself gone is there nothing left to take away.
        if (there || await repo.directoryExists(repository)) {
          // A locked worktree is untouched, so what is in it may still change and is saved anew when it goes.
          await this.trouble(record, `工作树没删掉：${said(error)}`, /locked/i.test(said(error)) && record.removing ? { removing: false } : {});
          return;
        }
      }
    } else await repo.removeWorkingCopy(null, record.cwd);
    this.refused.delete(record.sessionId);
    this.deps.hooks?.forget?.(record.cwd);
    await this.move(record, { state: "ended", problem: null, lastAt: this.deps.now() });
    await this.deps.uploads?.release(record.projectId, record.id).catch(() => undefined);
    await this.deps.refresh();
  }
}
