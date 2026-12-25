import { teamRoleSql } from "@evoloop/adapter-postgres/own-sessions";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import type { StoredRoleProposal } from "@evoloop/contracts/roles";
import type { RoleDescriptionDelivery } from "@evoloop/contracts/role-skills";
import type { WorkflowService } from "@evoloop/core";
import { NEVER_STARTED_FAILURE_CATEGORY, NEVER_STARTED_FAILURE_ENDING } from "@evoloop/core/session-messages";
import { ordinaryMessageGrantProblem, type OrdinaryMessageGrant } from "../session-messages/send-authority.js";

interface PendingNotice {
  project_id: string; session_id: string; role_id: string; revision_id: string; message_id: string;
  version: number; initial: boolean; proposal: StoredRoleProposal; reason: string; revision_reason: string | null;
  review_at_utc: Date; cwd: string; authorization_scope: string;
}

/** The working part of a Role revision, in the order an agent uses it. Evidence, alternatives and trial terms are for the
 * decider and stay in the revision, which the read entry fixes to this exact accepted version. */
export function roleNoticeText(n: Pick<PendingNotice, "project_id" | "role_id" | "revision_id" | "version" | "initial" | "proposal" |
  "reason" | "revision_reason" | "review_at_utc">): string {
  const heading = n.initial ? `职责说明 · 第 ${n.version} 版` : `职责说明更新到第 ${n.version} 版`;
  const list = (items: string[]) => items.join("；");
  const fields: [string, string][] = [
    ["职责", n.proposal.title], ["目标", n.proposal.goal], ["负责范围", n.proposal.ownerScope],
    ["什么时候做", list(n.proposal.triggers)], ["用到的输入", list(n.proposal.inputs)],
    // Always said: an empty list is a real answer (change nothing), not a field to leave out.
    ["可以改的", n.proposal.writableAssets.length ? list(n.proposal.writableAssets) : "无"],
    ["做法", n.proposal.workflow], ["交付", list(n.proposal.deliverables)], ["交接边界", n.proposal.handoffBoundary],
    ["回看日", n.review_at_utc.toISOString()],
  ];
  if (!n.initial) {
    fields.splice(1, 0, ["修订理由", n.revision_reason ?? n.reason]);
    if (n.revision_reason && n.revision_reason !== n.reason) fields.splice(2, 0, ["接受理由", n.reason]);
  }
  // A fixed revision, not the Role's current text: a later candidate is not in force until it is accepted.
  const read = `本版完整原文：evoloop get /api/projects/${n.project_id}/roles/${n.role_id}/revisions/${n.revision_id}`;
  const body = (limit: number) => [heading, ...fields.map(([label, value]) =>
    `${label}：${value.length <= limit ? value : value.slice(0, limit) + "…（节选）"}`), read].join("\n");
  const full = body(Infinity);
  return full.length <= 16000 ? full : body(1200);
}

type MessageSettings = {enabled: boolean; grants: Array<OrdinaryMessageGrant & {senderKind?: "local" | "hub" | undefined}>};
export async function postRoleNotices(pool: Pool, workflow: Pick<WorkflowService, "execute">, sender: Principal,
  projectId: string, settings: MessageSettings, isWriter: (actorId: string) => Promise<boolean>, canWrite: () => boolean, routeCheck?: (sessionId: string) => Promise<boolean>) {
  if (!canWrite() || !settings.enabled || sender.identityKind === "human" || sender.origin === "hub" ||
      !hasPermission(sender, projectId, "session")) return;
  const localSettings = {...settings, grants: settings.grants.filter(g => g.senderKind !== "hub")};
  const authorized = localSettings.grants.filter(g => g.enabled && g.projectId === projectId && g.senderActorId === sender.actorId &&
    mayAccessSession(sender, projectId, g.sessionId)).map(g => g.sessionId);
  if (!routeCheck && !authorized.length) return;
  // Oldest outstanding accepted revision per ready recipient. The message PK protects a concurrent tick
  // and a lost post response. A later retry after a rejected operation gets a fresh operation ID.
  const { rows } = await pool.query<PendingNotice>(`SELECT DISTINCT ON (n.session_id) n.*, r.version,r.proposal,r.reason,
    CASE WHEN prev.state='candidate' THEN prev.reason END revision_reason,r.review_at_utc,s.cwd,s.authorization_scope
    FROM role_session_notice n JOIN role_revision r USING(project_id,role_id,revision_id)
    JOIN runtime_session s ON s.project_id=n.project_id AND s.session_id=n.session_id
    LEFT JOIN role_revision prev ON prev.project_id=r.project_id AND prev.role_id=r.role_id AND prev.version=r.version-1
    WHERE n.project_id=$1 AND ($2::uuid[] IS NULL OR n.session_id=ANY($2::uuid[])) AND n.eligible AND s.state='ready'
      AND ${teamRoleSql("$1", "n.role_id")}
      AND NOT EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=n.project_id AND m.message_id=n.message_id)
    ORDER BY n.session_id,r.version`, [projectId, routeCheck ? null : authorized]);
  for (const notice of rows) {
    const session = {id: notice.session_id, roleId: notice.role_id, cwd: notice.cwd, authorizationScope: notice.authorization_scope};
    if (!mayAccessSession(sender, projectId, session.id) || session.authorizationScope.startsWith("connector-receiver:")) continue;
    if (routeCheck ? !await routeCheck(session.id) : await ordinaryMessageGrantProblem({projectId,
      senderActorId: sender.actorId, session, sessionMessages: localSettings, isProjectWriter: isWriter})) continue;
    if (!canWrite()) return;
    await workflow.execute(sender, {type: "session.message.post", projectId, messageId: notice.message_id,
      operationId: randomUUID(), target: {kind: "owned", sessionId: notice.session_id}, content: roleNoticeText(notice)});
  }
}

/**
 * A revision is in force when it is trial/active and was accepted, kept by a review, or pinned by a Session binding
 * (`pinned`: the binding to count, e.g. one Session's, or every binding of the Role). A binding revision repeats the
 * accepted text under a new version number.
 */
export const inForceRevision = (alias: string, pinned: string) => `${alias}.state IN ('active','trial') AND (${pinned}
  OR EXISTS (SELECT 1 FROM role_decision d WHERE d.project_id=${alias}.project_id AND d.role_id=${alias}.role_id
    AND d.revision_id=${alias}.revision_id AND d.decision='accept-trial')
  OR EXISTS (SELECT 1 FROM role_trial_review v WHERE v.project_id=${alias}.project_id AND v.role_id=${alias}.role_id
    AND v.revision_id=${alias}.revision_id AND v.decision IN ('activate','continue-trial')))`;
const anyBinding = (alias: string) => `EXISTS (SELECT 1 FROM role_session_binding x WHERE x.project_id=${alias}.project_id
  AND x.role_id=${alias}.role_id AND x.role_revision_id=${alias}.revision_id)`;
/** The Role's text in force: its latest in-force revision across all bindings. */
export const roleInForceSql = `SELECT r.* FROM role_revision r WHERE r.project_id=$1 AND r.role_id=$2 AND ${inForceRevision("r", anyBinding("r"))}
  ORDER BY r.version DESC LIMIT 1`;
/** Working text only: classification is not part of what a Session is told. */
const text = (alias: string) => `(${alias}.proposal - 'roleClass' - 'templateKey')`;

/**
 * The Role revision a Session works by. A pending revision (candidate or deferred) is not in force until it is accepted,
 * so a Run's first packet and each message's Role context point here, not at the Role's current revision.
 * Null when the Role has never been accepted (its first proposal is still pending): callers then say that no duty is in force,
 * and never fall back to the Role's current revision, which is the pending candidate.
 */
export async function effectiveRoleRevisionId(pool: Pick<Pool, "query">, projectId: string, roleId: string, sessionId: string): Promise<string | null> {
  const {rows} = await pool.query<{revision_id: string | null}>(`SELECT COALESCE(
    (SELECT e.revision_id FROM session_effective_role_description e WHERE e.project_id=$1 AND e.role_id=$2 AND e.session_id=$3),
    (SELECT revision_id FROM (${roleInForceSql}) r)) revision_id`, [projectId, roleId, sessionId]);
  return rows[0]?.revision_id ?? null;
}

/**
 * Per bound Session: the version in force, the last delivered notice and the last work done.
 * A message counts as work only once a native Turn is bound to it: its Role pointer is saved at dispatch, before the Turn starts,
 * and a start that is refused afterwards has done no work. A Turn id can be bound and native history later prove that the Turn
 * never started (failNeverStarted keeps the id for the record): that message has done no work either. A message whose Turn ran
 * and then failed or was interrupted did work, usually with no failure category at all: only a positive never-started match
 * excludes a row, and a NULL category or failure text counts as no match (the COALESCE). It worked by the exact Role pointer it recorded. A Run counts as work only once it started (its `run.bound` event, with a native
 * Turn): a Run that is only reserved, or was withdrawn or refused before starting, has done no work. Its version is the one in
 * force for this Session when it was dispatched (`run.dispatching`, when its first packet and Role pointer are built), so a
 * version accepted between reserving and starting is the one it worked by.
 */
export async function roleDescriptionDeliveries(pool: Pool, projectId: string, roleId: string): Promise<Array<RoleDescriptionDelivery & { closed: boolean }>> {
  const {rows} = await pool.query(`WITH role_text AS (${roleInForceSql})
    SELECT e.session_id,s.state='closed' closed,p.display_name,e.version current_version,last.version,last.delivered_at,
      msg.at message_at,msg.version message_version,run.at run_at,run.version run_version,
      ${text("own")} IS NOT DISTINCT FROM (SELECT ${text("t")} FROM role_text t) same_text
    FROM session_effective_role_description e
    JOIN role_session_binding b ON b.project_id=e.project_id AND b.session_id=e.session_id
    JOIN runtime_session s ON s.project_id=e.project_id AND s.session_id=e.session_id
    JOIN role_revision own ON own.project_id=e.project_id AND own.role_id=e.role_id AND own.revision_id=e.revision_id
    LEFT JOIN session_profile p ON p.project_id=e.project_id AND p.target_kind='owned' AND p.target_id=e.session_id
    LEFT JOIN LATERAL (SELECT r.version,n.delivered_at FROM role_session_notice n JOIN role_revision r USING(project_id,role_id,revision_id)
      WHERE n.project_id=e.project_id AND n.session_id=e.session_id AND n.delivered_at IS NOT NULL
      ORDER BY n.delivered_at DESC,r.version DESC LIMIT 1) last ON true
    LEFT JOIN LATERAL (SELECT m.started_at at,r.version FROM session_message_processing m
      LEFT JOIN role_revision r ON r.project_id=m.project_id AND r.role_id=e.role_id AND r.revision_id=
        substring(m.role_context from '@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')::uuid
      WHERE m.project_id=e.project_id AND m.session_id=e.session_id AND m.role_context IS NOT NULL AND m.native_turn_id IS NOT NULL
        AND NOT COALESCE(m.state='failed' AND (m.failure_category=$3 OR right(m.failure,length($4))=$4),false)
      ORDER BY m.started_at DESC LIMIT 1) msg ON true
    LEFT JOIN LATERAL (SELECT bound.created_at at,(SELECT a.version FROM role_revision a WHERE a.project_id=e.project_id AND a.role_id=e.role_id
        AND a.created_at_utc<=COALESCE(sent.created_at,bound.created_at) AND ${inForceRevision("a", "a.revision_id=b.role_revision_id")}
        ORDER BY a.version DESC LIMIT 1) version
      FROM runtime_run u
      JOIN LATERAL (SELECT x.created_at FROM runtime_record_event x WHERE x.project_id=u.project_id AND x.run_id=u.run_id
        AND x.kind='run.bound' AND x.native_turn_id IS NOT NULL ORDER BY x.sequence LIMIT 1) bound ON true
      LEFT JOIN LATERAL (SELECT x.created_at FROM runtime_record_event x WHERE x.project_id=u.project_id AND x.run_id=u.run_id
        AND x.kind='run.dispatching' AND x.created_at<=bound.created_at ORDER BY x.sequence DESC LIMIT 1) sent ON true
      WHERE u.project_id=e.project_id AND u.session_id=e.session_id ORDER BY bound.created_at DESC LIMIT 1) run ON true
    WHERE e.project_id=$1 AND e.role_id=$2 ORDER BY p.display_name,e.session_id`,
    [projectId, roleId, NEVER_STARTED_FAILURE_CATEGORY, NEVER_STARTED_FAILURE_ENDING]);
  return rows.map(row => {
    const runLater = row.run_at && (!row.message_at || row.run_at > row.message_at);
    const at: Date | null = runLater ? row.run_at : row.message_at ?? null;
    return { sessionId: row.session_id, closed: row.closed, name: row.display_name, currentVersion: row.current_version,
      deliveredVersion: row.version, deliveredAt: row.delivered_at?.toISOString() ?? null, sameTextAsRole: row.same_text,
      lastWorkedAt: at?.toISOString() ?? null, lastWorkedKind: at ? (runLater ? "run" : "message") : null,
      lastWorkedVersion: at ? (runLater ? row.run_version : row.message_version) ?? null : null };
  });
}
