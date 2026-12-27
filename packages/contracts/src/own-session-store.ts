import type { OwnSessionMode, OwnSessionPullRequest, OwnSessionState } from "./own-sessions.js";
import type { ProjectSessionState } from "./project-events.js";
import type { RuntimeProvider } from "./runtime.js";

/**
 * The authorization scope of an own Session's runtime Session names the own Session. What picks a Session for the team's
 * work, or lists the team's Sessions, leaves those with this scope out.
 */
export const ownSessionScope = (id: string) => `own-session:${id}`;
/** What the service writes on a Task that such a Session is doing. The work list knows its own words by them: anybody else's stay as they are. */
export const ownSessionIsDoingIt = "做的人是使用者自己开的会话，不用派人：检查过了由服务交付，再派给写明的验收人。";
/** The same once the Session does not go on: the Leader is told why. */
export const ownSessionIsStuck = "会话接着做不下去，原因由服务发给统筹，等统筹定。";
/** The same once its pull request was merged with nothing handed in that holds: nobody is at it any more. The Leader is told first, where he can be. */
export const ownSessionWasMerged = "PR 已经合了，任务还没交付好，等统筹收。";
/** The last two as they were written before they called the Leader 统筹, as every page does: those still stand on Tasks. */
const written: ReadonlyMap<string, string> = new Map([["会话接着做不下去，原因由服务发给组长，等组长定。", ownSessionIsStuck], ["PR 已经合了，任务还没交付好，等组长收。", ownSessionWasMerged]]);
/** What is written on a Task, the service's own words as they are now. Whoever compares it with one of these asks here first, and so does the desktop client where it shows it. */
export const ownSessionSaid = (words: string): string => written.get(words) ?? words;
/** That it was merged, in every wording it was ever written on a Task. */
export const ownSessionMergedWords: readonly string[] = [ownSessionWasMerged, ...[...written].flatMap(([before, now]) => now === ownSessionWasMerged ? [before] : [])];
/** Why those are written. By it they are told from what the Leader says, in whose name they are: also when they are to be looked at again is no word of the Leader's. */
export const ownSessionNoted = "服务照 PR 登记的任务，服务记的。";
export const isOwnSessionScope = (scope: string | undefined) => !!scope?.startsWith("own-session:");

/** What the service keeps about an own Session. `own-sessions.ts` is what clients see of it. */
export type OwnSessionEndHow = "pull_request" | "discard" | "plain";
export interface OwnSessionRecord {
  projectId: string; id: string; seatId: string; sessionId: string; roleId: string;
  title: string; mode: OwnSessionMode;
  repository: { id: string; name: string; path: string } | null;
  branch: string | null; baseRef: string | null; baseCommit: string | null;
  cwd: string; model: string; modelName: string; runtime: RuntimeProvider;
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
export type OwnSessionAction = "create" | "retry" | "rename" | "resume" | "end" | "pull_request";
export interface OwnSessionOperation { operationId: string; ownSessionId: string; action: OwnSessionAction; requestHash: string; createdAt: string }

/** Put aside or ending, an own Session takes up no words that wait; before its pull request they still go to the agent. */
export const ownSessionSetAside = (value: Pick<OwnSessionRecord, "state" | "pullRequestMessageId">) =>
  value.state === "kept" || value.state === "ending" && !value.pullRequestMessageId;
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
export interface OwnSessionReader {
  get(id: string): Promise<OwnSessionRecord | null>;
  list(): Promise<OwnSessionRecord[]>;
  /**
   * Those whose pull request may still change: an open one, also after the Session ended; a closed one while the Session is not
   * ended, for it can be reopened. A merged one never changes again. Left out while a pull request is being asked for.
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
  /** When something was last said to the seat. */
  lastSaid(seatId: string): Promise<string | null>;
  /** A question of this Session waits for the owner. */
  waiting(sessionId: string): Promise<boolean>;
}
export interface OwnSessionStore extends OwnSessionReader {
  unsent(seatId: string, sessionId: string): Promise<OwnSessionWord[]>;
  /** By the Turns' own records. The Session's activity says `blocked` before it says `working`, and cannot answer this. */
  unfinishedTurns(sessionId: string): Promise<OwnSessionTurn[]>;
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
}
