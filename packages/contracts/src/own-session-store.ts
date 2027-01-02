import type { OwnSessionMode, OwnSessionPullRequest, OwnSessionState } from "./own-sessions.js";
import type { OwnSessionQuestionDocument, OwnSessionQuestionOutcome } from "./own-session-questions.js";
import type { OwnSessionReviewPast, OwnSessionReviewRest, OwnSessionReviewRound, OwnSessionReviewState, OwnSessionReviewStep } from "./own-session-review.js";
import type { OwnSessionPullRequestFix } from "./own-session-fix.js";
import type { ProjectSessionState } from "./project-events.js";
import type { RuntimeProvider } from "./runtime.js";
import type { WorkspaceTool } from "./session-timeline.js";

/**
 * The authorization scope of an own Session's runtime Session names the own Session. What picks a Session for the team's
 * work, or lists the team's Sessions, leaves those with this scope out.
 */
export const ownSessionScope = (id: string) => `own-session:${id}`;
/**
 * What the service writes on a Task that such a Session is doing, in its description too, which stays as it is when the Leader gives the Task to somebody else:
 * so it has to be true then as well. The work list knows its own words by them: anybody else's stay as they are.
 */
export const ownSessionIsDoingIt = "要是没有另外派人，就由使用者自己开的会话做，不用再找人：检查过了由服务交付，再派给写明的验收人。";
/** The same once the Session does not go on: the Leader is told why. */
export const ownSessionIsStuck = "会话接着做不下去，原因由服务发给统筹，等统筹定。";
/** The same once its pull request was merged with nothing handed in that holds: nobody is at it any more. The Leader is told first, where he can be. */
export const ownSessionWasMerged = "PR 已经合了，任务还没交付好，等统筹收。";
/** As they were written before: the first when it said so of every Task, the last two before they called the Leader 统筹, as every page does. Those still stand on Tasks. */
const written: ReadonlyMap<string, string> = new Map([["做的人是使用者自己开的会话，不用派人：检查过了由服务交付，再派给写明的验收人。", ownSessionIsDoingIt], ["会话接着做不下去，原因由服务发给组长，等组长定。", ownSessionIsStuck], ["PR 已经合了，任务还没交付好，等组长收。", ownSessionWasMerged]]);
/** What is written on a Task, the service's own words as they are now. Whoever compares it with one of these asks here first, and so does the desktop client where it shows it. */
export const ownSessionSaid = (words: string): string => written.get(words) ?? words;
/** That it was merged, in every wording it was ever written on a Task. */
export const ownSessionMergedWords: readonly string[] = [ownSessionWasMerged, ...[...written].flatMap(([before, now]) => now === ownSessionWasMerged ? [before] : [])];
/** Why those are written. By it they are told from what the Leader says, in whose name they are: also when they are to be looked at again is no word of the Leader's. */
export const ownSessionNoted = "服务照 PR 登记的任务，服务记的。";
export const isOwnSessionScope = (scope: string | undefined) => !!scope?.startsWith("own-session:");

/** What the service keeps about an own Session. `own-sessions.ts` is what clients see of it. */
export type OwnSessionEndHow = "pull_request" | "discard" | "plain";
/** A model with how deep it thinks; `effort` null is the engine's own default. */
export interface OwnSessionChoice { model: string; name: string; effort: string | null }
/**
 * The change of model asked for last, until a Turn was answered with it: then there is nothing more to keep. When the engine does not take it the Session goes
 * back to `from`, and this stays, with why, until the next change.
 */
export interface OwnSessionModelChange { from: OwnSessionChoice; to: OwnSessionChoice;
  /** When it was written on the Session: a Turn that began later is one with `to`. */
  at: string; refused: { why: string; code: string | null } | null;
  /** Asked for and not on the Session yet, which could not take it so early: the record's own `model` is still the one before. */
  asked?: true }
export interface OwnSessionRecord {
  projectId: string; id: string; seatId: string; sessionId: string; roleId: string;
  title: string; mode: OwnSessionMode;
  repository: { id: string; name: string; path: string } | null;
  branch: string | null; baseRef: string | null; baseCommit: string | null;
  cwd: string; runtime: RuntimeProvider;
  /** What its next Turn is asked with. The runtime Session's own profile is what counts; this is what one that has yet to be made gets. */
  model: string; modelName: string; effort: string | null;
  modelChange: OwnSessionModelChange | null;
  state: OwnSessionState; problem: string | null; endHow: OwnSessionEndHow | null;
  prepared: boolean; firstMessageId: string; owner: string;
  /** While ending: what the owner saw when they chose it, so that anything written after stops the ending. Null without a worktree. */
  endTree: string | null;
  /** The worktree is being taken away: what was to be kept is kept, and is not saved a second time. */
  removing: boolean;
  pullRequestMessageId: string | null; pullRequest: OwnSessionPullRequest | null;
  /** Native Sessions that could not be created so far. */
  attempts: number;
  version: number; createdAt: string; lastAt: string;
}
export type OwnSessionAction = "create" | "retry" | "rename" | "resume" | "end" | "pull_request" | "ask" | "model";
export interface OwnSessionOperation { operationId: string; ownSessionId: string; action: OwnSessionAction; requestHash: string; createdAt: string }

/** Put aside or ending, an own Session takes up no words that wait; before its pull request they still go to the agent. */
export const ownSessionSetAside = (value: Pick<OwnSessionRecord, "state" | "pullRequestMessageId">) =>
  value.state === "kept" || value.state === "ending" && !value.pullRequestMessageId;
/**
 * What the Session's next Turn is asked with, since when, and whether one has begun with it. `rejected`: the engine was told of it at once, and did not take it.
 * `last`: the newest Turn begun before that, how it stands, and what it was asked with; null when there is none.
 */
export interface OwnSessionModelNow { model: string; effort: string | null; since: string; begun: boolean; rejected: boolean;
  last: { model: string; effort: string | null; state: OwnSessionTurnEnd["state"] } | null }
/** How a Turn went. */
export interface OwnSessionTurnEnd { messageId: string; nativeTurnId: string | null; state: "dispatching" | "running" | "unknown" | "completed" | "failed"; failure: string | null; failureCategory: string | null; stopped: boolean }
/** A Turn of the Session that is not known to be over. */
export interface OwnSessionTurn {
  /** The Session message it is the Turn of; null for a Run. */
  messageId: string | null;
  state: "requested" | "dispatching" | "running" | "unknown";
}

/** Words said in an own Session that no Turn has taken: still at the seat, or waiting in the Session's queue. */
export interface OwnSessionWord {
  /** The seat message's ID where there is one: it is what the timeline shows. */
  messageId: string; text: string;
  /** The queued Session message; null while the words are held at the seat. */
  sessionMessageId: string | null;
  version: number;
}
/** A question put to the team from an own Session (./own-session-questions.ts is what clients see of it). */
export interface OwnSessionQuestionRecord {
  projectId: string; id: string; ownSessionId: string; seatId: string;
  /** The words at the seat. */
  teamMessageId: string; text: string; documents: OwnSessionQuestionDocument[]; askedAt: string;
  outcome: OwnSessionQuestionOutcome | null; answer: string | null; answeredBy: string | null; answeredAt: string | null; mixed: boolean;
}
/** A question and where its words are now. `outcome` and what goes with it are read from the Turn as long as they are not written down. */
export interface OwnSessionQuestionNow extends OwnSessionQuestionRecord {
  /** The seat's name now. */
  name: string;
  sessionId: string | null; seatVersion: number;
  /** The queued or sent Session message, by whatever ID it has in the seat's Session now. */
  sessionMessageId: string | null; sessionMessageVersion: number | null;
  held: boolean; answering: boolean; alsoWaiting: number; withCustomer: boolean;
  /** Changes whenever a client would be shown something else. */
  mark: string;
}
/** A place a review found, as it is kept. `text`: what stood on that line then. */
export interface OwnSessionReviewPlace { id: string; says: string; how: string | null; file: string | null; line: number | null; text: string | null; skipped: boolean; /** Taken back to the Session to be changed; left out: not. */ sent?: boolean;
  /** Which one it was in the words that took it back last. */ number?: number;
  /** Why the Session left it, in its own words, when it was asked to change all of them; left out: it did not say, or was asked once more since. */ left?: string;
  /** The step of the same review that shows it (`OwnSessionReviewFinding.step`). */ step?: number | null }
/** One time another AI looked at what an own Session changed (./own-session-review.ts is what clients see of it). */
export interface OwnSessionReviewRecord {
  projectId: string; id: string; ownSessionId: string;
  state: OwnSessionReviewState; runtime: RuntimeProvider; model: string; modelName: string;
  /** What it looked at: the tree of all there was, committed or not; null until the copy is made. */
  tree: string | null;
  /** How often it was begun: again after the service was started in the middle of it. */
  attempts: number;
  files: number | null; commands: number | null;
  findings: OwnSessionReviewPlace[]; untried: string[]; problem: string | null;
  createdAt: string; endedAt: string | null;
  /** Which one in a row; `byItself`: begun by the service, after what the one before found was changed. */
  round: number; byItself: boolean;
  /** Everything it found was taken back to be changed, and it is looked at again after that. `messageId`: the words, at the seat; `round`: of the next one;
   * `tree`: the files as they were then. `over`: nothing more comes of it. */
  fix: { messageId: string; state: "asked" | "over"; round: number; tree: string | null } | null;
  rest: OwnSessionReviewRest | null;
  /** Its steps are kept. Said once, when it is added. */
  stepsKept: boolean;
}
/** A step as it is kept: `detail`, apart, is what only the reader of this one step gets. */
export interface OwnSessionReviewStepRecord { step: OwnSessionReviewStep; detail: OwnSessionReviewStepDetail | null }
export type OwnSessionReviewStepDetail = Pick<WorkspaceTool, "detail" | "files" | "truncated">;
/** One time a Session was told what is wrong with its pull request. `id`: of the words, at the seat; `fromHead`: the commit it was wrong with. */
export interface OwnSessionPullRequestFixRecord extends OwnSessionPullRequestFix { projectId: string; id: string; ownSessionId: string; number: number; fromHead: string; createdAt: string; updatedAt: string }
/** An answer on its way to the agent of the own Session. */
export interface OwnSessionAnswer { askedAt: string; text: string; answeredAt: string; by: string; outcome: "answered" | "too_long"; answer: string | null; mixed: boolean }
/**
 * What its name goes by. `renamedAt`: when it last got one from its owner, or when the words were said that it got one from (the service writes that time, not
 * its own: what was said since is still to be looked at); null: it still has the one it began with. `first`: its first words, and when they were said; null when
 * nothing was said to begin with. `turn`: the first Turn that was done and that nobody stopped. `said`: the owner's words since `since` and
 * since `renamedAt`, oldest first.
 */
export interface OwnSessionNaming { since: string; renamedAt: string | null; first: string | null; firstAt: string | null; turn: string | null; said: Array<{ messageId: string; text: string; at: string }> }
export interface OwnSessionReader {
  get(id: string): Promise<OwnSessionRecord | null>;
  list(): Promise<OwnSessionRecord[]>;
  /**
   * Those whose pull request may still change: an open one, also after the Session ended; a closed one while the Session is not
   * ended, for it can be reopened. A merged one never changes again.
   */
  following(): Promise<OwnSessionRecord[]>;
  /**
   * Those with a branch and a Turn that is over whose pull request is not known to be open, or whose `problem` may be waiting for GitHub: each
   * with a mark of its last such Turn. Left out while a pull request is being asked for, and while a Turn is under way.
   */
  unrecorded(): Promise<Array<{ record: OwnSessionRecord; turn: string }>>;
  /** Of these IDs, those of an own Session or of something in one, each with who opened it. */
  openers(ids: readonly string[]): Promise<Map<string, string>>;
  operation(operationId: string): Promise<OwnSessionOperation | null>;
  /** The owner pressed for a pull request in this Session, or ended it with one. */
  askedForPullRequest(id: string): Promise<boolean>;
  /** The Task that handed this pull request in last, whoever registered it. */
  deliveredBy(value: OwnSessionPullRequest): Promise<string | null>;
  roleFor(runtime: RuntimeProvider): Promise<string | null>;
  roleIds(): Promise<string[]>;
  /** What the Session is doing, by the same rule the event stream uses; `starting` while it has not been reserved. */
  activity(sessionId: string): Promise<ProjectSessionState>;
  /** Null while the Session has no runtime Session. */
  modelNow(sessionId: string): Promise<OwnSessionModelNow | null>;
  /** Those begun since then, newest first and at most ten. */
  turnsSince(sessionId: string, at: string): Promise<OwnSessionTurnEnd[]>;
  /** When the last Turn that is over ended, if it completed. */
  repliedAt(sessionId: string): Promise<string | null>;
  /** When something was last said to the seat. */
  lastSaid(seatId: string): Promise<string | null>;
  /** The messages written to the Session after then (null: ever), newest first and at most `limit`, whoever wrote them. */
  messagesSince(sessionId: string, at: string | null, limit: number): Promise<Array<{ projectId: string; id: string; operationId: string }>>;
  /** A question of this Session waits for the owner. */
  waiting(sessionId: string): Promise<boolean>;
  /** Oldest first; the newest 200. */
  questions(id: string): Promise<OwnSessionQuestionNow[]>;
  /**
   * Whether these words are such a question, by their ID at the seat or in the Session; to a group assistant or anybody else. The one
   * place that knows: what opens the Turn, what releases a stop, and what may be put into a running Turn all go by it.
   */
  asks(messageId: string): Promise<"team" | "group" | null>;
  /** The last one of this Session. */
  /** The last one. */
  pullRequestFix(id: string): Promise<OwnSessionPullRequestFixRecord | null>;
  review(id: string): Promise<OwnSessionReviewRecord | null>;
  reviewById(reviewId: string): Promise<OwnSessionReviewRecord | null>;
  /** The last one before this that came to its end; the others found nothing out. */
  reviewBefore(id: string, reviewId: string): Promise<OwnSessionReviewRecord | null>;
  /** All that came to their end, oldest first; the newest 100. */
  reviewsDone(id: string): Promise<OwnSessionReviewPast[]>;
  /** All there were, oldest first; the newest 100. */
  reviewRounds(id: string): Promise<OwnSessionReviewRound[]>;
  /** In their order; those written after `cursor`, which begins at 0, and where that is now. */
  reviewSteps(reviewId: string, cursor: number): Promise<{ steps: OwnSessionReviewStep[]; cursor: number }>;
  reviewStep(reviewId: string, n: number): Promise<OwnSessionReviewStepRecord | null>;
  /** The `n` of the last one; 0: there is none. */
  reviewStepsSoFar(reviewId: string): Promise<number>;
  /** What its owner said in it, oldest first: the first words and the newest ones, as many as fit. */
  saidByOwner(id: string): Promise<string[]>;
}
export interface OwnSessionStore extends OwnSessionReader {
  /** Null when there is no such Session. */
  naming(id: string, since: string): Promise<OwnSessionNaming | null>;
  unsent(seatId: string, sessionId: string): Promise<OwnSessionWord[]>;
  /** By the Turns' own records. The Session's activity says `blocked` before it says `working`, and cannot answer this. */
  unfinishedTurns(sessionId: string): Promise<OwnSessionTurn[]>;
  /**
   * The latest Turn, by its own ID and with when it began, if somebody asked for it to be stopped and it is over; null otherwise. One begun before `since`, when this
   * service was started, is over as well, whatever is written of it: its engine is gone.
   */
  stoppedTurn(sessionId: string, since: string): Promise<{ id: string; startedAt: string } | null>;
  /** Whether words wait because the Session's native conversation cannot be read, and whether it ever had a Turn. */
  unreadable(sessionId: string): Promise<{ stuck: boolean; hadTurn: boolean }>;
  /** The seat (kind `own`) and its record together. */
  insert(value: OwnSessionRecord): Promise<void>;
  /** Writes `value` over the row at `value.version - 1`; false when someone else wrote it first. */
  update(value: OwnSessionRecord): Promise<boolean>;
  /** Tells the clients to read it again: something they are shown beside the row changed, and the row itself did not. */
  announce(id: string): Promise<void>;
  addOperation(value: OwnSessionOperation): Promise<void>;
  addRole(runtime: RuntimeProvider, roleId: string, createdAt: string): Promise<void>;
  addQuestion(value: OwnSessionQuestionRecord): Promise<void>;
  /** Writes down how it ended, once, and announces it. */
  settleQuestion(value: OwnSessionQuestionNow): Promise<void>;
  /** False when one of this Session is under way already. */
  /** False: something of the kind is still under way, or the ID is taken. */
  addPullRequestFix(value: OwnSessionPullRequestFixRecord): Promise<boolean>;
  /** Only one that is not over; says whether it was not. */
  updatePullRequestFix(value: OwnSessionPullRequestFixRecord): Promise<boolean>;
  addReview(value: OwnSessionReviewRecord): Promise<boolean>;
  /** Writes it over the row while that is not over, or, with `over`, what the owner said to a finished one; and announces it. False when there was nothing to write over. */
  updateReview(value: OwnSessionReviewRecord, over?: boolean): Promise<boolean>;
  /** Each over the one with its `n`. Nobody is told: whoever watches asks again. */
  writeReviewSteps(projectId: string, reviewId: string, steps: readonly OwnSessionReviewStepRecord[]): Promise<void>;
  /** Nobody is at work on it any more: what still runs there has no result. */
  endReviewSteps(projectId: string, reviewId: string): Promise<void>;
}
