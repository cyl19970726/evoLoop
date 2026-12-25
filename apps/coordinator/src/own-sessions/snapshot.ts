import type { Pool } from "pg";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { liveOwnSessions } from "@evoloop/adapter-postgres/own-sessions";

/** The rule of a look-only own Session (docs/architecture/own-sessions.md §4). A request, not a lock. */
export const LOOK_ONLY_INSTRUCTIONS = "这个会话只看代码：不要改任何文件，也不要提交。";

/**
 * The own Sessions that may still run something, as this process last wrote them. The configuration is composed from it
 * (./composition.ts), and the few checks that do not read the configuration again ask it directly.
 */
export class OwnSessionSnapshot {
  private current: OwnSessionRecord[] = [];
  /** Every Session seen to be an own one since the service started; never taken out, a Session stays what it was. */
  private readonly openers = new Map<string, string>();
  constructor(private readonly pool: Pick<Pool, "query">) {}
  readonly records = (): readonly OwnSessionRecord[] => this.current;
  /** Throws when the records cannot be read; what was there before then no longer stands for anything. */
  readonly refresh = async (): Promise<void> => {
    try { this.current = await liveOwnSessions(this.pool); }
    catch (error) { this.current = []; throw error; }
    for (const value of this.current) this.openers.set(`${value.projectId}/${value.sessionId}`, value.owner);
  };
  openerOf(projectId: string, sessionId: string): string | null { return this.openers.get(`${projectId}/${sessionId}`) ?? null; }
  hasRole(projectId: string, roleId: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.roleId === roleId);
  }
  /** The code an own Session works on and where it started from, answered at once: asked before each Turn starts. */
  sceneOf(projectId: string, sessionId: string): { worktree: string; base: string } | null {
    const found = this.current.find(value => value.projectId === projectId && value.sessionId === sessionId);
    return found?.repository && found.baseRef ? { worktree: found.cwd, base: found.baseRef } : null;
  }
  /**
   * What the Session itself is told, apart from anything the owner says: the engine gets it as the Session's own instructions with
   * every Turn, never inside a message. Null for every other Session.
   */
  instructionsOf(projectId: string, sessionId: string): string | null {
    const found = this.current.find(value => value.projectId === projectId && value.sessionId === sessionId);
    return found?.mode === "look" ? LOOK_ONLY_INSTRUCTIONS : null;
  }
  hasDirectory(projectId: string, cwd: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.cwd === cwd);
  }
}
