import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { listDueRechecks, recordRecheckReminder, teamMemberSession, type DueRecheck } from "@evoloop/adapter-postgres";
import type { AttentionPostResult, AttentionRecipient } from "../session-attention/pump.js";

export interface RecheckDeps {
  pool: Pool; canWrite(): boolean; now(): string;
  leaderSession(projectId: string): Promise<string | null>;
  /** The requirements identity this managed Session belongs to, or null; a team need not list it. */
  requirementsRecipient(projectId: string, sessionId: string): Promise<AttentionRecipient | null>;
  post(projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same wait always gives the same ids, so a round repeated after a lost answer, or a reopened item, cannot send a second message. */
export function fixedId(...parts: (string | number)[]): string {
  const h = createHash("sha256").update(parts.join(":")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function recheckText(due: DueRecheck): string {
  const record = due.actionTaken.length > 300 ? `${due.actionTaken.slice(0, 300)}…` : due.actionTaken;
  return `【复查时间已过】任务「${due.title}」（${due.taskId}）记着在等你，约定的复查时间是 ${due.nextCheckAt}。当时的记录：${record}\n` +
    "请打开任务核对：能做就现在做并登记结果；已经做过就告诉统筹在哪里；还做不了就说明原因和新的时间。一直没有变化，系统会再提醒统筹一次。";
}

async function requirementsSession(deps: Pick<RecheckDeps, "pool" | "requirementsRecipient">, projectId: string, actorId: string): Promise<string | null> {
  const live = await deps.pool.query("SELECT session_id FROM runtime_session WHERE project_id=$1 AND state='ready' ORDER BY created_at", [projectId]);
  for (const { session_id } of live.rows) if ((await deps.requirementsRecipient(projectId, session_id))?.actorId === actorId) return session_id;
  return null;
}

/** The ready managed Session an actor or Session identifier stands for, or null. */
export async function managedSessionOf(deps: Pick<RecheckDeps, "pool" | "requirementsRecipient">, projectId: string, id: string): Promise<string | null> {
  const sessionId = uuidPattern.test(id) ? id : await teamMemberSession(deps.pool, projectId, id) ??
    await requirementsSession(deps, projectId, id);
  if (!sessionId) return null;
  const ready = await deps.pool.query("SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2 AND state='ready'", [projectId, sessionId]);
  return ready.rowCount ? sessionId : null;
}

/** The Session to tell, or why a message cannot tell them. The Leader hears of every case here anyway, at the recheck time and again after the grace. */
export async function recheckRecipient(deps: Pick<RecheckDeps, "pool" | "leaderSession" | "requirementsRecipient">, projectId: string,
  waitingOn: DueRecheck["waitingOn"]): Promise<{ sessionId: string } | { skipped: string }> {
  const { kind, id } = waitingOn;
  if (kind === "leader") return { skipped: "LEADER_NOTICE: 等的就是统筹，它已收到关注项通知" };
  if (kind === "user") return { skipped: "USER_OUTSIDE: 等的是使用者，由统筹去问" };
  if (kind === "task") return { skipped: "TASK_WAIT: 等的是另一个任务，由统筹核对它的进展" };
  if (!id) return { skipped: "PARTY_UNKNOWN: 没有记下等的是谁" };
  const sessionId = uuidPattern.test(id) ? id : await teamMemberSession(deps.pool, projectId, id) ??
    await requirementsSession(deps, projectId, id);
  if (!sessionId) return { skipped: `NO_MANAGED_SESSION: ${id} 没有受管会话，系统送不到` };
  const ready = await deps.pool.query("SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2 AND state='ready'", [projectId, sessionId]);
  if (!ready.rowCount) return { skipped: "SESSION_NOT_READY: 等的会话已关闭或还不能收消息" };
  if (sessionId === await deps.leaderSession(projectId)) return { skipped: "LEADER_NOTICE: 等的就是统筹，它已收到关注项通知" };
  return { sessionId };
}

/** Tell each waited-on party once that the agreed time has passed. */
export async function remindDueRechecks(deps: RecheckDeps, projectId: string): Promise<void> {
  for (const due of await listDueRechecks(deps.pool, projectId, deps.now())) {
    if (!deps.canWrite()) return;
    const base = { followUpVersion: due.followUpVersion, at: deps.now() };
    const to = await recheckRecipient(deps, projectId, due.waitingOn);
    if ("skipped" in to) { await recordRecheckReminder(deps.pool, projectId, due.itemId, { ...base, state: "skipped", reason: to.skipped }); continue; }
    const messageId = fixedId("task-recheck-message", projectId, due.taskId, due.followUpVersion);
    const result = await deps.post(projectId, to.sessionId, recheckText(due), messageId, fixedId("task-recheck-operation", projectId, due.taskId, due.followUpVersion));
    if (result.ok) await recordRecheckReminder(deps.pool, projectId, due.itemId, { ...base, state: "posted", sessionId: to.sessionId, messageId });
    // A refusal is final for these ids; anything else (no sender just now) is tried again next round.
    else if (result.definitelyRejected) await recordRecheckReminder(deps.pool, projectId, due.itemId, { ...base, state: "rejected", sessionId: to.sessionId, reason: result.reason });
  }
}
