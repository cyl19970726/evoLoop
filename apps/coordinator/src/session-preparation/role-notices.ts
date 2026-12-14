import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import type { StoredRoleProposal } from "@evoloop/contracts/roles";
import type { RoleDescriptionDelivery } from "@evoloop/contracts/role-skills";
import type { WorkflowService } from "@evoloop/core";
import { ordinaryMessageGrantProblem, type OrdinaryMessageGrant } from "../session-messages/send-authority.js";

interface PendingNotice {
  project_id: string; session_id: string; role_id: string; revision_id: string; message_id: string;
  version: number; initial: boolean; proposal: StoredRoleProposal; reason: string; revision_reason: string | null;
  review_at_utc: Date; cwd: string; authorization_scope: string;
}

function roleNoticeText(n: PendingNotice): string {
  const heading = n.initial ? `职责说明 · 第 ${n.version} 版` : `职责说明更新到第 ${n.version} 版`;
  const fields: [string, string][] = [
    ["职责", n.proposal.title],

    ["负责范围", n.proposal.ownerScope], ["做法", n.proposal.workflow],
    ["交付", n.proposal.deliverables.join("\n")], ["交接边界", n.proposal.handoffBoundary],
    ["回看日", n.review_at_utc.toISOString()],
  ];
  if (!n.initial) {
    fields.splice(1, 0, ["修订理由", n.revision_reason ?? n.reason]);
    if (n.revision_reason && n.revision_reason !== n.reason) fields.splice(2, 0, ["接受理由", n.reason]);
  }
  const read = `开工前读取当前职责：evoloop read role ${n.role_id} --project ${n.project_id}`;
  const body = (limit: number) => [heading, ...fields.map(([label, value]) =>
    `${label}：${value.length <= limit ? value : value.slice(0, limit) + "…（节选）"}`), read].join("\n");
  const full = body(Infinity);
  if (full.length <= 16000) return full;
  return body(1650) + `\n本版完整原文：evoloop get /api/projects/${n.project_id}/roles/${n.role_id}/revisions/${n.revision_id}`;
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

export async function roleDescriptionDeliveries(pool: Pool, projectId: string, roleId: string): Promise<RoleDescriptionDelivery[]> {
  const {rows} = await pool.query(`SELECT e.session_id,p.display_name,e.version current_version,last.version,last.delivered_at
    FROM session_effective_role_description e LEFT JOIN session_profile p ON p.project_id=e.project_id
      AND p.target_kind='owned' AND p.target_id=e.session_id
    LEFT JOIN LATERAL (SELECT r.version,n.delivered_at FROM role_session_notice n JOIN role_revision r USING(project_id,role_id,revision_id)
      WHERE n.project_id=e.project_id AND n.session_id=e.session_id AND n.delivered_at IS NOT NULL
      ORDER BY n.delivered_at DESC,r.version DESC LIMIT 1) last ON true
    WHERE e.project_id=$1 AND e.role_id=$2 ORDER BY p.display_name,e.session_id`, [projectId, roleId]);
  return rows.map(row => ({ sessionId: row.session_id, name: row.display_name, currentVersion: row.current_version,
    deliveredVersion: row.version, deliveredAt: row.delivered_at?.toISOString() ?? null }));
}
