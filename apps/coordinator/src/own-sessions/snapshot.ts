import type { Pool } from "pg";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { liveOwnSessions } from "@evoloop/adapter-postgres/own-sessions";

/**
 * The own Sessions that may still run something, as this process last wrote them. The configuration is composed from it
 * (./composition.ts), and the few checks that do not read the configuration again ask it directly.
 */
export class OwnSessionSnapshot {
  private current: OwnSessionRecord[] = [];
  constructor(private readonly pool: Pick<Pool, "query">) {}
  readonly records = (): readonly OwnSessionRecord[] => this.current;
  /** Throws when the records cannot be read; what was there before then no longer stands for anything. */
  readonly refresh = async (): Promise<void> => {
    try { this.current = await liveOwnSessions(this.pool); }
    catch (error) { this.current = []; throw error; }
  };
  hasRole(projectId: string, roleId: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.roleId === roleId);
  }
  /** The code an own Session works on and where it started from, answered at once: asked before each Turn starts. */
  sceneOf(projectId: string, sessionId: string): { worktree: string; base: string } | null {
    const found = this.current.find(value => value.projectId === projectId && value.sessionId === sessionId);
    return found?.repository && found.baseRef ? { worktree: found.cwd, base: found.baseRef } : null;
  }
  hasDirectory(projectId: string, cwd: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.cwd === cwd);
  }
}
