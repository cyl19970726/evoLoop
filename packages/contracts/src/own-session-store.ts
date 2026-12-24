import type { OwnSessionMode, OwnSessionPullRequest, OwnSessionState } from "./own-sessions.js";
import type { ProjectSessionState } from "./project-events.js";
import type { RuntimeProvider } from "./runtime.js";

/**
 * The authorization scope of an own Session's runtime Session names the own Session. What picks a Session for the team's
 * work, or lists the team's Sessions, leaves those with this scope out.
 */
export const ownSessionScope = (id: string) => `own-session:${id}`;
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
  /** Who opened the own Session this managed Session or seat belongs to; null for the team's. */
  openerOf(of: { sessionId: string } | { seatId: string }): Promise<string | null>;
  operation(operationId: string): Promise<OwnSessionOperation | null>;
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
  /** Whether words wait because the Session's native conversation cannot be read, and whether it ever had a Turn. */
  unreadable(sessionId: string): Promise<{ stuck: boolean; hadTurn: boolean }>;
  /** The seat (kind `own`) and its record together. */
  insert(value: OwnSessionRecord): Promise<void>;
  /** Writes `value` over the row at `value.version - 1`; false when someone else wrote it first. */
  update(value: OwnSessionRecord): Promise<boolean>;
  addOperation(value: OwnSessionOperation): Promise<void>;
  addRole(runtime: RuntimeProvider, roleId: string, createdAt: string): Promise<void>;
}
