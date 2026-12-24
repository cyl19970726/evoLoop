import type { OwnSessionMode, OwnSessionPullRequest, OwnSessionState } from "./own-sessions.js";
import type { ProjectSessionState } from "./project-events.js";
import type { RuntimeProvider } from "./runtime.js";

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
  pullRequestMessageId: string | null; pullRequest: OwnSessionPullRequest | null;
  /** Native Sessions that could not be created so far. */
  attempts: number;
  version: number; createdAt: string; lastAt: string;
}
export type OwnSessionAction = "create" | "retry" | "rename" | "resume" | "end" | "pull_request";
export interface OwnSessionOperation { operationId: string; ownSessionId: string; action: OwnSessionAction; requestHash: string; createdAt: string }

export interface OwnSessionReader {
  get(id: string): Promise<OwnSessionRecord | null>;
  list(): Promise<OwnSessionRecord[]>;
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
  /** The seat (kind `own`) and its record together. */
  insert(value: OwnSessionRecord): Promise<void>;
  /** Writes `value` over the row at `value.version - 1`; false when someone else wrote it first. */
  update(value: OwnSessionRecord): Promise<boolean>;
  addOperation(value: OwnSessionOperation): Promise<void>;
  addRole(runtime: RuntimeProvider, roleId: string, createdAt: string): Promise<void>;
}
