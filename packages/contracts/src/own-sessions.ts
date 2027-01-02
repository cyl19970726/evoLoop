import { z } from "zod";
import type { OwnSessionPullRequestFix } from "./own-session-fix.js";
import type { OwnSessionReviewBrief } from "./own-session-review.js";
import type { ProjectSessionState } from "./project-events.js";
import type { PullRequestCheck } from "./pull-requests.js";
import type { RuntimeProvider } from "./runtime.js";
import type { SceneCheck, SceneService } from "./scene.js";
import { attachmentIds, type TimelineMediaRef } from "./session-media.js";
import type { SessionTrouble } from "./session-observation.js";
import type { SessionKey } from "./session-work.js";

/**
 * Sessions the project owner opens for themselves. Each is a seat of kind `own`: talking to it reuses the seat messages and
 * timeline, and it is not a team member. The service chooses the working directory; no request carries a path.
 */
const id = z.uuid();
const branch = z.string().trim().min(1).max(250);
const effort = z.string().trim().min(1).max(40);

/** `branch_new`: a new branch off the default one. `branch_existing`: continue a branch. `look`: a detached checkout.
 * `talk`: an empty directory. The first two and `look` each get their own worktree. */
export const ownSessionMode = z.enum(["branch_new", "branch_existing", "look", "talk"]);
export type OwnSessionMode = z.infer<typeof ownSessionMode>;
export type OwnSessionState = "preparing" | "open" | "kept" | "ending" | "ended" | "failed";
/** Whether one in this state counts towards `OwnSessionOptions.maxOpen`: one put aside does not, until it is taken up again. */
export const holdsSlot = (state: OwnSessionState): boolean => state !== "ended" && state !== "kept";
/** Refused because `maxOpen` are open: making one, and everything that takes up one that was put aside (`resume`, words said in it, a question to the team). */
export const ownSessionsFull = "TOO_MANY_SESSIONS";

export interface OwnSessionModel { model: string; name: string; runtime: RuntimeProvider }
/** `effort`: how deep it thinks; null is the engine's own default. */
export interface OwnSessionNextModel { model: OwnSessionModel; effort: string | null }
export interface OwnSessionChanges { files: number; added: number; removed: number }
export interface OwnSessionPullRequest { number: number; url: string; state: "open" | "merged" | "closed" }
/**
 * What GitHub said of an open pull request, or one that was merged, when it was asked last: about once a minute, and at once by `POST …/own-sessions/:id/checks`. Kept in the
 * service's memory only. Of a merged one it is what GitHub said when it told of that, without `pushed` and `unpushed`, and mostly with `conflict` unknown;
 * left out where the service was started since, or could not read it then. A closed one has none.
 */
export interface OwnSessionChecks {
  /** When that was; null: not once since the service was started, and the rest says nothing yet. */
  at: string | null;
  /** The commit it is about; null while it is not known. */
  head: string | null;
  /** One each, by the names GitHub gives; of one that ran again, the latest. Failed first, then cancelled, pending, passed, skipped. None at all, with `at`: none has begun yet, and that is not passed. */
  items: PullRequestCheck[];
  /** How many are not listed; none of them stands before one that is. */
  more: number;
  /** Whether it conflicts with the branch it goes into. `unknown`: GitHub is still working it out, as for a while after each push; that is not `none`. */
  conflict: "conflict" | "none" | "unknown";
  /** When the last of these checks ended, as GitHub says. Left out while one is not over, when there is none, when GitHub does not say, and by a service that does not. */
  doneAt?: string;
  /** It is still marked as a draft. Left out: it is not, or a service that does not say. */
  draft?: true;
  /** The last time it was asked there was no answer; the rest is as of `at`. */
  unread?: true;
  /** The Session's branch, and its working directory, are at that very commit now: whatever is committed there is on the pull request. Missing: it is not, somebody else pushed more, or that is not known. What is not committed is in `changes`. */
  pushed?: true;
  /** The Session's branch has commits after that one that are not pushed: what GitHub says is of an older state. Left out: there are none, somebody else pushed more, that commit was written anew here (amend, rebase), or that is not known. */
  unpushed?: true;
}

/** The last lines of the log of one check, up to where it failed. Read from GitHub each time it is asked for, and kept nowhere. */
export interface OwnSessionCheckLog {
  lines: string[];
  /** There are more lines before these. */
  cut: boolean;
}

/** How far the pull request of an own Session has come (docs/architecture/own-sessions.md §7). */
export type OwnSessionWorkStep =
  | "not_registered"
  | "checks_running" | "checks_failed" | "conflict"
  | "trying" | "fixing" | "leader"
  | "to_merge" | "asks_owner"
  | "to_install" | "owner_only" | "to_use" | "used_bad" | "used"
  | "closed";
export interface OwnSessionWork {
  /** The Task it was registered as; null until it is. */
  taskId: string | null;
  step: OwnSessionWorkStep;
  /** How often it was sent back in this round; a new approach from the Leader counts anew. */
  failures: number;
  /** What the step alone does not say, in plain words. */
  why: string | null;
  /** Since when it has been at this step, where that is known. */
  since: string | null;
  mergedAt: string | null;
  /**
   * How much is on the pull request, as GitHub said when it was asked last. Null while that is not known, as after the service was started: what
   * is in the working directory (`OwnSession.changes`) can be more or less, and does not stand in for it.
   */
  size: OwnSessionChanges | null;
}

export interface OwnSessionFirstMedia extends TimelineMediaRef { sessionId: string | null }
export interface OwnSession {
  projectId: string; id: string; seatId: string; sessionId: string; sessionKey: SessionKey;
  /** The first words, cut short, or the name of the one it goes on from as that was then; until renamed, by the owner or by the service after its first Turn. */
  title: string;
  /** What was said to it first, line breaks and all, at most 2000 characters (then it ends in `…`). Left out where nothing was, and by a service that does not say. */
  firstWords?: string;
  mode: OwnSessionMode; repository: { id: string; name: string } | null; branch: string | null;
  /** What answers now, as confirmed for the Session and not as asked for. */
  model: OwnSessionModel;
  /** How deep it thinks now; null is the engine's own default. Left out by a service that cannot change either. */
  effort?: string | null;
  /** What answers from its next Turn on, once that was asked for. Null when nothing changes; left out as `effort` is. */
  next?: OwnSessionNextModel | null;
  /** Why the change asked for last did not come about, in plain words, and what answers instead. Gone with the next change that is asked for. */
  modelProblem?: string | null;
  /** With `modelProblem`: what was asked for then, and `code` where more can be offered than those words (`ownSessionOldModelSpent`). */
  modelRefused?: OwnSessionNextModel & { code: string | null } | null;
  state: OwnSessionState;
  /** One sentence in plain words, as seats write theirs. */
  problem: string | null;
  /** The first words while they are not yet in the Session, so the page can show them as said. `attachments`: what goes with them, in the order it was uploaded
   * and with the IDs it was given then, left out when nothing does; its bytes are read from the Session named, and with `sessionId` null from
   * `…/own-sessions/attachments/:mediaId`, as there is no Session yet. `version`: what taking them back names (`expectedVersion`). A service that does not
   * say leaves out both. */
  firstMessage: { messageId: string; text: string; version?: number; attachments?: OwnSessionFirstMedia[] } | null;
  /** `starting` until a Turn was begun for the first words, also when the Session is open by then; not when something keeps those words. */
  activity: ProjectSessionState; waitingYou: boolean;
  /** A helper its engine opened for it is at work, also when its own Turn is over (`activity` says nothing of them). Left out when none is, and when
   * that is not known, as after the service was started. `POST …/own-sessions/:id/stop-helpers` stops them. */
  helpersAtWork?: true;
  /** Those it opened itself, in the order they came: each at work, and each that is over, until it next begins a Turn with none at work. Left out when there
   * are none, and when that is not known, as `helpersAtWork` is. Once all are over the service has the Session go on by itself (own-sessions.md). */
  helpers?: OwnSessionHelper[];
  /** Absent when there is none. */
  troubles?: SessionTrouble[];
  /** Not committed; null without a worktree. */
  changes: OwnSessionChanges | null;
  pullRequest: OwnSessionPullRequest | null;
  /** Left out unless the pull request is open, and by a service that does not say. */
  checks?: OwnSessionChecks;
  /** The last time another AI was asked to look at what it changed; left out when none was. */
  review?: OwnSessionReviewBrief;
  /** What its open pull request had wrong and the Session was last asked to put right; null when it never was. Left out where it cannot be asked: no
   * open pull request, the service itself has it put right (`work`), or a service that does not know of this. So the page offers it only where this is. */
  pullRequestFix?: OwnSessionPullRequestFix | null;
  /** Why no pull request can be opened from the service's machine, in plain words: `gh` is not logged in to GitHub there, or not installed. Asking
   * for one all the same is refused with `gitHubNotLoggedIn`. Left out when it can, when that is not known, and by a service that does not say. */
  pullRequestBlocked?: string;
  /** Its pull request was asked for and is not there, or is there without what was to go into it. Left out where nothing is wrong with it, and by a
   * service that does not say. That files were changed after it was pushed is no such thing: `problem` alone says it. */
  pullRequestFailed?: OwnSessionPullRequestFailed;
  /** Left out without a pull request, for one merged that never was a Task, and where the project names nobody to try it. */
  work?: OwnSessionWork | null;
  /** When its last Turn that is over ended with nothing amiss: it has replied. Null when there was none, and when that one failed or was stopped;
   * while it works on the next it stands, and while nobody knows yet what became of one. Left out by a service that does not say. */
  repliedAt?: string | null;
  createdAt: string; lastAt: string; version: number;
}

/**
 * Why a pull request is not there: `not_logged_in` to GitHub, or the login ended; no `gh`; the remote is none of GitHub's, or GitHub does not know it
 * for this login; the login may not, or the repository's rules refused it; no way to GitHub; nothing to open one for; the working directory is on
 * another branch; files not committed; GitHub has commits of others on the branch; commits that are not there yet; closed or merged meanwhile; nobody
 * saw the agent try; `other`: `says` quotes the line that `git` or `gh` wrote; `unknown`: nobody could tell.
 */
export type OwnSessionPullRequestReason = "not_logged_in" | "no_gh" | "wrong_repository" | "not_allowed" | "too_often" | "offline" | "nothing_new" | "other_branch"
  | "uncommitted" | "others_pushed" | "not_pushed" | "closed" | "not_tried" | "other" | "unknown";
export interface OwnSessionPullRequestFailed {
  /** None is open, or the open one was not brought up to date. */
  what: "open" | "update";
  /** False while GitHub does not answer: then it may be there, and it is asked again by itself. */
  known: boolean;
  reason: OwnSessionPullRequestReason;
  /** The reason alone, in plain words: `problem` without what it begins with. */
  says: string;
}

/** A helper the engine opened for an own Session, as far as was heard since the service was started. */
export interface OwnSessionHelper {
  id: string;
  /** The first words it was given, cut at 400 characters; null when none were heard. They are the model's own, written for the helper. */
  asked: string | null;
  /** `stopped`: before it was done. `done` says that it answered, not that it managed what it was asked. */
  state: "working" | "done" | "failed" | "stopped";
  startedAt: string; endedAt: string | null;
  /** Only with `failed`: why, as the engine says it. */
  problem?: string;
  /** Only with `working`: the command it runs now, in one line without credentials. Left out while it runs none. Whoever looks is told of another one
   * every few seconds at most, so a short one may never show. */
  runs?: { command: string; startedAt: string };
}

export interface OwnSessionOptions {
  allowed: boolean;
  /** Why not, when not allowed. */
  reason: string | null;
  repositories: Array<{ id: string; name: string; defaultBranch: string }>;
  /** `efforts`: the levels the engine says this model takes, and `defaultEffort` the one it uses unasked. Both are left out while the engine's own
   * list is not read, and by a service that takes no `effort`: nothing is offered then, and none is sent. */
  /** `takesImages`: whether its engine takes pictures. As its version is known to; left out while that is not known. */
  models: Array<OwnSessionModel & { default: boolean; efforts?: string[]; defaultEffort?: string | null; takesImages?: boolean }>;
  /** The first words can take pictures and files along (`ownSessionCreateRequest.attachmentIds`). Left out by a service that knows nothing of it. */
  takesAttachments?: true;
  terminal: boolean;
  /** How many may be open at once, counted by `holdsSlot`. Left out where none may be opened, and by a service that counts those put aside too.
   * `pull-request` takes up one that was put aside as well; ending one is never refused for it. */
  maxOpen?: number;
}
/** Most recent first. One with `checkedOutAt` cannot be chosen. */
export interface OwnSessionBranch { name: string; lastAt: string; checkedOutAt: string | null }

export const ownSessionCreateRequest = z.strictObject({ operationId: id, id, messageId: id,
  text: z.string().trim().min(1).max(16000), mode: ownSessionMode,
  repositoryId: z.string().min(1).max(100).optional(), branch: branch.optional(), model: z.string().min(1).max(200),
  /** One of the model's `efforts`; left out, the engine's own default. */
  effort: effort.optional(),
  /**
   * What goes with the words: IDs from `POST …/own-sessions/attachments`, which takes and answers what an upload to a Session does (`attachmentUpload`),
   * with `sessionId` null. `GET …/own-sessions/attachments/:mediaId?variant=thumb|original` reads one, for whoever uploaded it, also once
   * it is in a Session. When one of them cannot go along no Session is opened: `NOT_FOUND`, `MEDIA_NOT_STORED`, `IMAGE_INPUT_UNSUPPORTED`. What no words
   * took along is cleared away after a day.
   */
  attachmentIds: attachmentIds.optional(),
  /** The own Session this one goes on from: its new branch begins with what that one has now, and what is not committed there is there too, still not
   * committed. That one is left as it is. */
  continues: id.optional() })
  .superRefine((value, context) => {
    const issue = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
    if (value.mode === "talk" && value.repositoryId !== undefined) issue("repositoryId", "talk takes no repository");
    if (value.mode !== "talk" && value.repositoryId === undefined) issue("repositoryId", "this mode needs a repository");
    if (value.mode === "branch_existing" && value.branch === undefined) issue("branch", "name the branch to continue");
    if ((value.mode === "talk" || value.mode === "branch_new") && value.branch !== undefined)
      issue("branch", "this mode takes no branch");
    if (value.continues !== undefined && value.mode !== "branch_new") issue("continues", "going on from another one takes a new branch");
  });
/** `retry`, `resume`, `pull-request` and `checks`. */
export const ownSessionActionRequest = z.strictObject({ operationId: id });
export const ownSessionRenameRequest = z.strictObject({ operationId: id, expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(100) });
/** `POST …/own-sessions/:id/model`: another model of the same `runtime`, or another `effort`, from the next Turn on; a running Turn goes on as it is.
 * `effort: null` is the model's own default. */
export const ownSessionModelRequest = /* @__PURE__ */ z.strictObject({ operationId: id, expectedVersion: z.number().int().positive(),
  model: z.string().min(1).max(200), effort: effort.nullable() });
export type OwnSessionModelRequest = z.infer<typeof ownSessionModelRequest>;
export interface OwnSessionModelReply {
  session: OwnSession;
  /** The model does not take the level asked for: its own default stands instead. */
  effortInstead: { asked: string; used: string | null } | null;
}
/** What a refused change of the model is told apart by; the message says it in words. */
export const ownSessionModelRefusals = {
  /** Of another `runtime`: that takes a new Session. */
  otherRuntime: "OWN_SESSION_OTHER_RUNTIME",
  /** The project does not offer it. */
  notOffered: "MODEL_NOT_AUTHORIZED",
  /** Its first Turn is not over. Services before 2026-12-31 only: now the change is kept, and shown as `next`. */
  firstTurn: "OWN_SESSION_FIRST_TURN",
} as const;
/** `OwnSession.modelRefused.code`: before it changes over the engine has the model before sum up what was said, and that one's quota is spent. The same change
 * is refused again until there is quota; a new Session that goes on from this one (`continues`) needs nothing of it. */
export const ownSessionOldModelSpent = "OWN_SESSION_OLD_MODEL_SPENT";
/** The Session to go on from (`continues`) has a Turn running: wait for it, or stop it first. */
export const ownSessionContinuedBusy = "OWN_SESSION_CONTINUED_BUSY";
/** Asked for a pull request that cannot be opened from the service's machine (`OwnSession.pullRequestBlocked`): nothing was stopped, said or pushed. */
export const gitHubNotLoggedIn = "GITHUB_NOT_LOGGED_IN";
/** `plain` is taken only with nothing uncommitted. `expectedTree` is the one `ending` showed (null without a worktree):
 * edits made since then refuse the request, so the owner looks again. Edits made after it was accepted, while the Session
 * stops, put it back to `open` with a `problem`. With `discard` and `plain`, `dropUnsent` names the words `ending` listed
 * as not sent, which are then taken back; a different list refuses the request. With `pull_request` they are said first. */
export const ownSessionEndRequest = z.strictObject({ operationId: id, expectedVersion: z.number().int().positive(),
  expectedTree: z.string().min(1).max(64).nullable(), how: z.enum(["pull_request", "keep", "discard", "plain"]),
  dropUnsent: z.array(id).max(500).optional() });
export type OwnSessionCreateRequest = z.infer<typeof ownSessionCreateRequest>;
export type OwnSessionActionRequest = z.infer<typeof ownSessionActionRequest>;
export type OwnSessionRenameRequest = z.infer<typeof ownSessionRenameRequest>;
export type OwnSessionEndRequest = z.infer<typeof ownSessionEndRequest>;

/** What the dialog before ending shows. */
export interface OwnSessionEnding {
  changes: OwnSessionChanges | null;
  /** Commits the remote does not have: on the branch, or for a detached checkout those on no branch at all. */
  unpushed: number;
  /** Commits on no branch: the worktree was what pointed at them. They are kept under `refs/evoloop/commits/`. */
  unbranched: number;
  /** Words said that no Turn has taken yet. Ending takes them back (see `dropUnsent`). */
  unsent: Array<{ messageId: string; text: string }>;
  /** Ignored files and directories that appeared or changed since the worktree was made. They go with it and are not saved.
   * A directory ends in `/` and stands for what is in it. `more` counts those not listed. `partial` names, instead of in
   * `names`, directories that were already there and hold more changes than are named one by one: say
   * `ownSessionPartialDirectory` of each. A repository inside the worktree too large to keep comes first in `names`, with
   * `ownSessionUnsaved` said of it; what was built or installed (`ownSessionMadeAgain`) comes last in both, so that it is what is not listed.
   * `tree` covers these names and these files' size and times too, so one that appears or changes after the look refuses the ending. */
  ignored: { names: string[]; more: number; partial: string[] };
  /** Repositories inside the worktree that are not its submodules, ignored ones aside: git saves at most a pointer to one, so
   * each is packed whole, uncommitted files and history, before the worktree goes. One that cannot be is in `ignored.names`.
   * `moreRepositories` counts those not listed; they are packed all the same. */
  repositories: string[];
  moreRepositories: number;
  /** Submodules, checked out or not, with commits their remote does not have (on a branch, at HEAD, stashed or pointed at): the
   * worktree's copy of their history goes with it, so each is bundled whole first. */
  submoduleCommits: string[];
  checks: SceneCheck | null;
  services: Array<Pick<SceneService, "pid" | "name" | "port">>;
  terminals: Array<{ id: string; title: string }>;
  /** Which of the three above were not read: nothing connected, or the read failed. Their value then says nothing. */
  unread: Array<"checks" | "services" | "terminals">;
  tree: string | null;
}

export const ownSessionPartialDirectory = "这个目录里还有别的改动，没一一列出";
/** Said of a repository inside the worktree that is too large to keep: it stands in `ignored.names` with these words. */
export const ownSessionUnsaved = "这里面的文件不会存";
const madeIn = new Set(["dist", "node_modules", "coverage", ".vite", ".turbo", ".next", "__pycache__"]);
/** Whether a name of `ignored` is one that is built or installed again, by its name alone: it stands, or lies in a directory that stands, for such. */
export const ownSessionMadeAgain = (name: string): boolean => {
  if (name.endsWith(`（${ownSessionUnsaved}）`)) return false;
  const parts = name.split("/"), last = parts.at(-1)!;
  return parts.some(part => madeIn.has(part)) || last.endsWith(".tsbuildinfo") || last === ".DS_Store";
};

/** What "commit and open a pull request" says to the agent. Whether it happened is read from git and `gh`, never from its answer. */
const askedForPullRequest = "请把这个工作目录里的改动提交，推送到远端的同名分支，并为这条分支开一个 PR（已经有开着的就更新它）。做完把 PR 链接发给我。";
export const ownSessionPullRequestText = `${askedForPullRequest}推不上去、远端有本地没有的提交时，先把它们合进来再推，不要强推。`;
/** Every wording the button has sent: the earlier one still stands in conversations, and is known for what it is. */
export const ownSessionPullRequestTexts: readonly string[] = [ownSessionPullRequestText, askedForPullRequest];
