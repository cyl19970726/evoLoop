// The owner's terminals (migration 208): identity, opening and closing, and how to find a terminal's processes again. Never their content.
import type { Pool } from "pg";

export type TerminalCloseReason = "closed" | "session_ended" | "kept" | "unattended" | "access_lost" | "service_stopped" | "service_restarted" | "spawn_failed";
export interface TerminalRecord {
  projectId: string; terminalId: string; sessionId: string; operationId: string; actorId: string; withCommand: boolean; host: string;
  pid: number | null; processStartedAt: string | null; tty: string | null; openedAt: string; closedAt: string | null; closeReason: TerminalCloseReason | null;
  exitCode: number | null; processes: Array<{ pid: number; startedAt: string }>;
}
const iso = (value: unknown) => value == null ? null : new Date(value as string).toISOString();
const recordOf = (r: Record<string, unknown>): TerminalRecord => ({ projectId: r.project_id as string, terminalId: r.terminal_id as string, sessionId: r.session_id as string,
  operationId: r.operation_id as string, actorId: r.actor_id as string, withCommand: r.with_command === true, host: r.host as string,
  pid: r.pid == null ? null : Number(r.pid), processStartedAt: iso(r.process_started_at), tty: (r.tty as string | null) ?? null, openedAt: iso(r.opened_at)!,
  closedAt: iso(r.closed_at), closeReason: (r.close_reason as TerminalCloseReason | null) ?? null, exitCode: r.exit_code == null ? null : Number(r.exit_code),
  processes: Array.isArray(r.processes) ? r.processes as Array<{ pid: number; startedAt: string }> : [] });

export class PgTerminals {
  constructor(private readonly pool: Pool) {}

  /**
   * The terminal of an operation: written once; the same operation reads the row back (`created` false), so two requests never open two
   * terminals. A different project, Session or identity under the same operation is not this terminal: null.
   */
  async claim(row: { projectId: string; terminalId: string; sessionId: string; operationId: string; actorId: string; withCommand: boolean; host: string; at: string }):
    Promise<{ record: TerminalRecord; created: boolean } | null> {
    const inserted = await this.pool.query(`INSERT INTO terminal_session(project_id,terminal_id,session_id,operation_id,actor_id,with_command,host,opened_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING *`,
      [row.projectId, row.terminalId, row.sessionId, row.operationId, row.actorId, row.withCommand, row.host, row.at]);
    if (inserted.rows[0]) return { record: recordOf(inserted.rows[0]), created: true };
    const found = (await this.pool.query(`SELECT * FROM terminal_session WHERE project_id=$1 AND operation_id=$2`, [row.projectId, row.operationId])).rows[0];
    if (!found || found.session_id !== row.sessionId || found.actor_id !== row.actorId) return null;
    return { record: recordOf(found), created: false };
  }
  async started(projectId: string, terminalId: string, process: { pid: number; startedAt: string; tty: string | null }): Promise<void> {
    await this.pool.query(`UPDATE terminal_session SET pid=$3, process_started_at=$4, tty=$5 WHERE project_id=$1 AND terminal_id=$2`,
      [projectId, terminalId, process.pid, process.startedAt, process.tty]);
  }
  /** The terminal's processes at the last look (pid and start time), for finding them after the service was killed. */
  async snapshot(projectId: string, terminalId: string, processes: Array<{ pid: number; startedAt: string }>): Promise<void> {
    await this.pool.query(`UPDATE terminal_session SET processes=$3 WHERE project_id=$1 AND terminal_id=$2 AND closed_at IS NULL`,
      [projectId, terminalId, JSON.stringify(processes.slice(0, 500))]);
  }
  /** Closed once: the first reason stays. */
  async close(projectId: string, terminalId: string, reason: TerminalCloseReason, at: string, exitCode: number | null): Promise<void> {
    await this.pool.query(`UPDATE terminal_session SET closed_at=$3, close_reason=$4, exit_code=COALESCE($5, exit_code) WHERE project_id=$1 AND terminal_id=$2 AND closed_at IS NULL`,
      [projectId, terminalId, at, reason, exitCode]);
  }
  async terminal(projectId: string, terminalId: string): Promise<TerminalRecord | null> {
    const r = (await this.pool.query(`SELECT * FROM terminal_session WHERE project_id=$1 AND terminal_id=$2`, [projectId, terminalId])).rows[0];
    return r ? recordOf(r) : null;
  }
  async forSession(projectId: string, sessionId: string, limit = 50): Promise<TerminalRecord[]> {
    return (await this.pool.query(`SELECT * FROM terminal_session WHERE project_id=$1 AND session_id=$2 ORDER BY opened_at DESC LIMIT $3`, [projectId, sessionId, limit])).rows.map(recordOf);
  }
  /** Terminals this machine left open: the service stopped without closing them (it was killed). */
  async leftOpen(host: string): Promise<TerminalRecord[]> {
    return (await this.pool.query(`SELECT * FROM terminal_session WHERE host=$1 AND closed_at IS NULL ORDER BY opened_at`, [host])).rows.map(recordOf);
  }
}
