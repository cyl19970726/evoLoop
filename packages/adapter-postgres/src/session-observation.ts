import { openedBySql, teamRoleSql, teamSessionSql } from "./own-sessions.js";
import { createHash } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import { sessionSendBlock } from "@evoloop/contracts/session-messages";
import type { ObservationMetadata, ObservationSource, SessionTarget } from "@evoloop/contracts/session-work";
import type { SessionProfileRecord } from "@evoloop/contracts/session-assignments";
import type { SessionIdentity } from "@evoloop/contracts/session-identity";
import type { ObservedRole, ObservedSession, ObservedTask, SessionActivity, SessionActivityPage, SessionChanges,
  SessionDirectory, SessionObservationReader, SessionSnapshot, ObservedResource, BusinessNode } from "@evoloop/contracts/session-observation";
import { PgSessionAssignments } from "./session-assignments.js";
import { readRunDispatches } from "./session-line.js";
import { uncheckedOnlySql } from "./unchecked-review.js";

type Row = QueryResultRow;
const iso = (v: Date | string | null | undefined): string | null => v ? new Date(v).toISOString() : null;
const clip = (v: unknown, n = 600): string => typeof v === "string" ? v.slice(0, n) : "";
const byteLimit = 256 * 1024;
const active = ["requested", "dispatching", "running", "unknown"];
const validKey = /^(owned|external):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (target: SessionTarget) => target.kind === "owned" ? target.sessionId : target.linkId;
const selectedProfile = (row: Row): SessionProfileRecord | null => {
  const p = row.profile as Row | null;
  if (!p) return null;
  return { projectId: p.project_id, target: p.target_kind === "owned" ? { kind: "owned", sessionId: p.target_id } : { kind: "external", linkId: p.target_id },
    version: p.version, displayName: p.display_name, purpose: p.purpose, membership: p.membership, tenure: p.tenure,
    identityColor: p.identity_color, identityMark: p.identity_mark,
    actorId: p.actor_id, reason: p.reason, updatedAt: iso(p.updated_at)! };
};
const selectedIdentity = (row: Row): SessionIdentity | null => {
  const i = row.visual_profile as Row | null;
  if (!i?.identity_color || !i.identity_mark) return null;
  return { projectId: i.project_id,
    target: i.target_kind === "owned" ? { kind: "owned", sessionId: i.target_id } : { kind: "external", linkId: i.target_id },
    version: i.version, color: i.identity_color, mark: i.identity_mark, actorId: i.actor_id, reason: i.reason, updatedAt: iso(i.updated_at)! };
};
interface PreparedSessions { runs: Map<string, Row>; work: Map<string, Row>; busy: Set<string>; asking: Set<string> }

/** Only current project identities are combined; the CTE never reads native history. `also`: rows beside the team's own. */
const catalogOf = (also = "") => `WITH hosts AS (
  SELECT h.link_id,h.role_id,h.state,v.host,v.verified_capabilities,v.observed_at_utc,v.version,
    first.created_at_utc AS registered_at,
    CASE WHEN v.host->>'kind'='external' AND v.host->>'provider'='codex-desktop' THEN
      CASE WHEN v.host->>'ref' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN lower(v.host->>'ref')
      WHEN v.host->>'ref' ~ '^codex://threads/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN lower(substring(v.host->>'ref' from 17)) END END AS external_ref
  FROM role_host_link h JOIN role_host_link_revision v ON v.project_id=h.project_id AND v.link_id=h.link_id AND v.version=h.version
  JOIN role_host_link_revision first ON first.project_id=h.project_id AND first.link_id=h.link_id AND first.version=1
  WHERE h.project_id=$1
), grouped_hosts AS (
  SELECT host->>'provider' AS provider,max(external_ref) AS external_ref,
    (array_agg(link_id ORDER BY registered_at,link_id))[1] AS identity,
    (array_agg(link_id ORDER BY registered_at,link_id))[1:20] AS aliases,
    array_agg(link_id ORDER BY registered_at,link_id) AS all_aliases,
    (array_agg(DISTINCT role_id::text))[1:10] AS role_ids,
    bool_or(state='verified') AS verified,bool_and(state='revoked') AS revoked,
    bool_or(host->>'provider'='codex-desktop' AND external_ref IS NOT NULL AND state='verified' AND verified_capabilities ? 'open') AS can_open,
    max(observed_at_utc) AS observed_at, count(*) AS alias_count
  FROM hosts WHERE host->>'kind'='external'
    GROUP BY host->>'provider',COALESCE(external_ref,'link:'||link_id::text)
), identities AS (
  SELECT 'owned:'||s.session_id::text AS key,'owned'::text AS kind,s.session_id AS identity,
    ARRAY[s.session_id]::uuid[] AS aliases,ARRAY[s.session_id]::uuid[] AS all_aliases,
    ARRAY[s.role_id]::text[] AS role_ids,to_jsonb(s) || COALESCE((SELECT jsonb_build_object('actual_model',a.model,'actual_model_at',a.observed_at)
      FROM runtime_session_actual_model a WHERE a.project_id=s.project_id AND a.session_id=s.session_id),'{}'::jsonb) AS runtime,
    EXISTS(SELECT 1 FROM hosts h WHERE h.host->>'kind'='owned' AND h.host->>'sessionId'=s.session_id::text AND h.state='verified') AS verified,
    EXISTS(SELECT 1 FROM hosts h WHERE h.host->>'kind'='owned' AND h.host->>'sessionId'=s.session_id::text
      AND h.state='verified' AND h.verified_capabilities ? 'open') AS can_open,
    -- A Role binding (role.bindSession, which session prepare also makes) is a project record that the Session belongs to
    -- that Role's team; membership does not depend on how the Session was set up (display profile or not).
    EXISTS(SELECT 1 FROM role_session_binding b WHERE b.project_id=$1 AND b.session_id=s.session_id) AS bound,
    s.state='closed' AS historical,s.updated_at AS observed_at,
    CASE WHEN s.native_thread_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      THEN s.native_thread_id END AS external_ref,1::bigint AS alias_count
  FROM runtime_session s WHERE s.project_id=$1 AND (${teamRoleSql("$1", "s.role_id")}${also})
  UNION ALL
  SELECT 'external:'||h.identity::text,'external',h.identity,h.aliases,h.all_aliases,h.role_ids,NULL::jsonb,h.verified,h.can_open,false,h.revoked,h.observed_at,
    h.external_ref,h.alias_count FROM grouped_hosts h
), described AS (
  SELECT i.*,to_jsonb(p) AS profile,to_jsonb(v) AS visual_profile,
    CASE WHEN p.membership IS NOT NULL THEN p.membership WHEN i.historical THEN 'historical'
      WHEN i.verified OR i.bound THEN 'current' ELSE 'unclassified' END AS membership,
    COALESCE(p.display_name,CASE WHEN i.kind='owned' THEN COALESCE(r.proposal->>'title',i.runtime->>'role_id')
      ELSE COALESCE(r.proposal->>'title','外部会话')||' · 外部 '||left(i.identity::text,8) END) AS title
  FROM identities i
  LEFT JOIN LATERAL (SELECT sp.* FROM session_profile sp WHERE sp.project_id=$1 AND sp.target_kind=i.kind
    AND sp.target_id=ANY(i.all_aliases) ORDER BY (sp.display_name IS NOT NULL OR sp.membership IS NOT NULL) DESC,
      (sp.target_id=i.identity) DESC,sp.updated_at DESC,sp.target_id LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT sp.* FROM session_profile sp WHERE sp.project_id=$1 AND sp.target_kind=i.kind
    AND sp.target_id=i.identity LIMIT 1) v ON true
  LEFT JOIN role_definition rd ON rd.project_id=$1 AND rd.role_id::text=i.role_ids[1]
  LEFT JOIN role_revision r ON r.project_id=rd.project_id AND r.role_id=rd.role_id AND r.revision_id=rd.current_revision_id
)
`;

/** The team's Sessions: what is listed and counted. */
const catalog = catalogOf();
/** For one Session asked for by its key: the viewer's own Sessions are there too. */
const catalogFor = catalogOf(` OR ${openedBySql("$1", "s.session_id", "$4")}`);

export class PgSessionObservation implements SessionObservationReader {
  private readonly scope: string;
  private readonly roleCache = new Map<string, ObservedRole | null>();
  constructor(private readonly client: PoolClient, private readonly projectId: string, scope: string, private readonly viewer: string | null = null) {
    this.scope = createHash("sha256").update(`${projectId}\0${scope}`).digest("hex");
  }
  private meta(observedAt: string | null = null, limitations: string[] = []): ObservationMetadata {
    return { generatedAt: new Date().toISOString(), sourceObservedAt: observedAt, partial: limitations.length > 0, limitations };
  }
  private href(path: string): string { return `#/p/${this.projectId}/${path}`; }
  private source(kind: ObservationSource["kind"], id: string, revision: string | null = null,
    evidence: ObservationSource["evidence"] = "project-record", taskId?: string | null): ObservationSource {
    const segment = kind === "run" ? `runtime?run=${id}` : kind === "role" ? `roles?role=${id}` :
      kind === "discussion" ? `discussions/${id}` : kind === "document" ? `documents/${id}${revision ? `?revision=${revision}` : ''}` :
      kind === "stage" ? 'journey' : kind === "message" ? `session-messages/${id}` :
      kind === "task" || kind === "delivery" || kind === "consumer-observation" || kind === "task-assignment" ? `tasks/${taskId ?? id}` : "runtime";
    return { kind, id, revision, evidence, href: this.href(segment) };
  }
  private encode(kind: string, position: string, filter: string): string {
    return Buffer.from(JSON.stringify({ v: 1, scope: this.scope, kind, position, filter })).toString("base64url");
  }
  private decode(value: string, kind: string, filter: string): string {
    try {
      if (value.length > 4096) throw new Error();
      const d = JSON.parse(Buffer.from(value, "base64url").toString());
      if (d.v !== 1 || d.scope !== this.scope || d.kind !== kind || d.filter !== filter || typeof d.position !== "string") throw new Error();
      return d.position;
    } catch { throw new DomainError("INVALID_CURSOR", "读取位置与当前项目、身份或筛选不符，请重新读取快照。"); }
  }
  private async head(): Promise<string> {
    const r = await this.client.query("SELECT sequence::text FROM session_observation_head WHERE project_id=$1", [this.projectId]);
    return r.rows[0]?.sequence ?? "0";
  }
  private bound(limit: number, max: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) throw new DomainError("INVALID_PAGE", `Page limit must be 1..${max}`);
  }
  private async raw(key: string): Promise<Row | null> {
    if (!validKey.test(key)) throw new DomainError("INVALID_SESSION_KEY", "会话入口无效。");
    const [kind, id] = key.split(":");
    const r = await this.client.query(`${catalogFor} SELECT * FROM described WHERE kind=$2 AND $3::uuid=ANY(all_aliases)`, [this.projectId, kind, id, this.viewer]);
    return r.rows[0] ?? null;
  }
  private async roles(ids: string[]): Promise<ObservedRole[]> {
    const missing = ids.filter(id => !this.roleCache.has(id));
    if (!missing.length) return ids.flatMap(id => this.roleCache.get(id) ?? []).slice(0, 10);
    await this.preloadRoles(missing);
    return ids.flatMap(id => this.roleCache.get(id) ?? []).slice(0, 10);
  }
  private async preloadRoles(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const r = await this.client.query(`SELECT d.role_id,d.state,r.proposal FROM role_definition d JOIN role_revision r
      ON r.project_id=d.project_id AND r.role_id=d.role_id AND r.revision_id=d.current_revision_id
      WHERE d.project_id=$1 AND d.role_id::text=ANY($2::text[]) ORDER BY d.role_id LIMIT 500`, [this.projectId, ids]);
    for (const id of ids) this.roleCache.set(id, null);
    for (const x of r.rows) this.roleCache.set(x.role_id, { id: x.role_id, title: clip(x.proposal.title, 240), state: x.state,
      roleClass: x.proposal.roleClass ?? null, templateKey: x.proposal.templateKey ?? null,
      responsibility: clip(x.proposal.independentResponsibility) });
  }
  private task(row: Row, relation: ObservedTask["relation"]): ObservedTask {
    return { id: row.task_id, title: clip(row.title, 240), state: row.state, revisionId: row.current_revision_id,
      owner: row.owner, relation, source: this.source("task", row.task_id, row.current_revision_id) };
  }
  private async prepare(rows: Row[]): Promise<PreparedSessions> {
    const owned = rows.filter(row => row.kind === "owned").map(row => row.identity as string);
    const aliases = [...new Set(rows.flatMap(row => row.all_aliases as string[]))];
    const runs = await this.client.query(`SELECT DISTINCT ON(session_id) session_id,run_id,task_id,state,updated_at FROM runtime_run
        WHERE project_id=$1 AND session_id=ANY($2::uuid[]) ORDER BY session_id,created_at DESC,run_id DESC`, [this.projectId, owned]);
    const claims = await this.client.query(`SELECT DISTINCT ON(c.session_id) c.session_id,t.*,'claimed'::text AS relation FROM resident_queue_claim c
        JOIN task t ON t.project_id=c.project_id AND t.task_id=c.task_id
        WHERE c.project_id=$1 AND c.session_id=ANY($2::uuid[]) AND c.released_at IS NULL AND t.state='in_progress'
        ORDER BY c.session_id,t.task_id`, [this.projectId, owned]);
    const assignments = await this.client.query(`SELECT DISTINCT ON(a.target_kind,a.target_id) a.target_kind,a.target_id,t.*,a.state AS relation FROM task_session_assignment a
        JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
        WHERE a.project_id=$1 AND a.target_id=ANY($2::uuid[]) AND a.state IN ('assigned','accepted')
          AND a.task_revision_id=t.current_revision_id AND t.state='in_progress'
        ORDER BY a.target_kind,a.target_id,(a.state='accepted') DESC,t.task_id`, [this.projectId, aliases]);
    // One row per Session with a live Run, carrying the Task that Run executes (the Session is busy and this is its current work).
    const activeRuns = await this.client.query(`SELECT DISTINCT ON(r.session_id) r.session_id,t.*,'run'::text AS relation FROM runtime_run r
        JOIN task t ON t.project_id=r.project_id AND t.task_id=r.task_id
        WHERE r.project_id=$1 AND r.session_id=ANY($2::uuid[]) AND r.state=ANY($3::text[])
        ORDER BY r.session_id,r.created_at DESC,r.run_id DESC`, [this.projectId, owned, active]);
    // One read for both: messages in flight make a Session busy; a pending native question means it waits for its reader.
    const flags = await this.client.query(`SELECT DISTINCT session_id,'busy'::text AS flag FROM session_message_processing WHERE project_id=$1 AND session_id=ANY($2::uuid[])
        AND state IN ('dispatching','running','unknown')
      UNION SELECT DISTINCT session_id,'asking' FROM session_native_input_request WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND state='pending'`, [this.projectId, owned]);
    const work = new Map<string, Row>();
    for (const row of assignments.rows) work.set(`${row.target_kind}:${row.target_id}`, row);
    for (const row of claims.rows) work.set(`owned:${row.session_id}`, row);
    // The Task a live Run is executing is the current work, whatever later happened to its revision or assignment (defect 52eb5ecf item 6).
    for (const row of activeRuns.rows) work.set(`owned:${row.session_id}`, row);
    return { runs: new Map(runs.rows.map(row => [row.session_id, row])), work,
      busy: new Set([...activeRuns.rows, ...flags.rows.filter(row => row.flag === "busy")].map(row => row.session_id)),
      asking: new Set(flags.rows.filter(row => row.flag === "asking").map(row => row.session_id)) };
  }
  private async describe(row: Row, prepared?: PreparedSessions): Promise<ObservedSession> {
    const target: SessionTarget = row.kind === "owned" ? { kind: "owned", sessionId: row.identity } : { kind: "external", linkId: row.identity };
    const roles = await this.roles(row.role_ids);
    const profile = selectedProfile(row);
    const limitations = row.kind === "external" ? ["外部会话仅人工接入；未同步原聊天实时状态和完整历史。"] : [];
    if (Number(row.alias_count) > 20) limitations.push("重复接入别名仅返回前20项。仍按真实身份归并。");
    if (!roles.length) limitations.push("当前没有可核对的正式职责，保留原会话身份。");
    const runs = prepared ? { rows: [prepared.runs.get(row.identity)].filter(Boolean) } : row.kind === "owned" ? await this.client.query(`SELECT run_id,task_id,state,updated_at FROM runtime_run
      WHERE project_id=$1 AND session_id=$2 ORDER BY created_at DESC,run_id DESC LIMIT 1`, [this.projectId, row.identity]) : { rows: [] };
    const run = runs.rows[0];
    const executing = prepared || row.kind !== "owned" ? { rows: [] } : await this.client.query(`SELECT t.*,'run'::text AS relation FROM runtime_run r
      JOIN task t ON t.project_id=r.project_id AND t.task_id=r.task_id WHERE r.project_id=$1 AND r.session_id=$2 AND r.state=ANY($3::text[])
      ORDER BY r.created_at DESC,r.run_id DESC LIMIT 1`, [this.projectId, row.identity, active]);
    const work = prepared ? { rows: [((row.all_aliases as string[]).map(id => prepared.work.get(`${row.kind}:${id}`)).find(Boolean))].filter(Boolean) } : executing.rows.length ? executing : await this.client.query(`SELECT t.*,CASE WHEN c.claim_id IS NOT NULL THEN 'claimed' ELSE a.state END AS relation
      FROM task t LEFT JOIN resident_queue_claim c ON c.project_id=t.project_id AND c.task_id=t.task_id
        AND c.session_id=$2 AND c.released_at IS NULL
      LEFT JOIN task_session_assignment a ON a.project_id=t.project_id AND a.task_id=t.task_id AND a.target_kind=$3
        AND a.target_id=ANY($4::uuid[]) AND a.task_revision_id=t.current_revision_id AND a.state IN ('assigned','accepted')
      WHERE t.project_id=$1 AND t.state='in_progress' AND (c.claim_id IS NOT NULL OR a.task_id IS NOT NULL)
      ORDER BY (c.claim_id IS NOT NULL) DESC,(a.state='accepted') DESC,t.task_id LIMIT 2`,
      [this.projectId, row.kind === "owned" ? row.identity : null, row.kind, row.all_aliases]);
    if (work.rows.length > 1) limitations.push("存在多项分派/承接工作；首屏只列一项，分派与任务列表保留全部。不能推定都在执行。");
    const inFlight = prepared ? { rows: [{ busy: prepared.busy.has(row.identity) }] } : row.kind === "owned" ? await this.client.query(`SELECT EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
        AND state=ANY($3::text[])) OR EXISTS(SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2
        AND state IN ('dispatching','running','unknown')) AS busy`, [this.projectId, row.identity, active]) : { rows: [] };
    const current = work.rows[0];
    const unavailable = (reason: string) => ({ available: false, reason });
    const sendEligible = row.kind === "owned" ? row.runtime?.state === "ready" : !row.historical;
    // An owned Session that is not ready says why (needs waking first, starting, closing, closed, unknown); only an ended or revoked external link says "revoked".
    const ownedBlock = row.kind === "owned" ? sessionSendBlock(row.runtime?.state, !!row.runtime?.native_thread_id) : null;
    const send = sendEligible ? row.kind === "owned"
      ? { available: true, reason: "可保存排队；执行仍需精确授权、剩余额度和当前完整执行配置。", mode: "owned-conversation" as const }
      : { available: true, reason: "仅可保存人工转交；不证明已经送达或被读取。", mode: "manual-handoff" as const }
      : { ...unavailable(ownedBlock ? ownedBlock.reason : "外部会话接入已结束或已撤销，不能再转交消息。"), reasonCode: ownedBlock ? ownedBlock.code : "LINK_ENDED", mode: "unavailable" as const };
    const canOpen = !!row.can_open && !!row.external_ref && !row.historical;
    return { key: row.key, target, aliases: row.aliases.map((id: string) => row.kind === "owned" ? { kind: "owned", sessionId: id } : { kind: "external", linkId: id }),
      title: profile?.displayName ?? clip(row.title, 240), profile, identity: selectedIdentity(row), kind: row.kind, roles,
      membership: row.membership, membershipReason: profile?.membership ? "Lead 明确维护的项目会话归类。" : row.historical ? "来源记录已结束或接入已撤销。" : row.verified ? "项目中已验证的实际接入。" : row.bound ? "已按项目记录绑定到职责，归入该职责的团队。" : "尚无明确当前团队归类，不能用 ready 状态推断。",
      runtime: row.kind === "owned" && row.runtime ? { provider: row.runtime.runtime_provider === "claude" ? "claude" : "codex",
        model: (row.runtime.model ?? row.runtime.observed_model ?? null) as string | null } : null,
      runtimeState: row.runtime?.state ?? null, busy: row.kind === "owned" ? !!inFlight.rows[0]?.busy : null,
      // The directory's batch read and one Session's own read both say whether a native question waits for its reader (Task f1e8829a),
      // so the row and the page header make the same judgement.
      ...(row.kind === "owned" ? { awaitingReader: prepared ? prepared.asking.has(row.identity)
        : !!(await this.client.query(`SELECT 1 FROM session_native_input_request WHERE project_id=$1 AND session_id=$2 AND state='pending' LIMIT 1`, [this.projectId, row.identity])).rows.length } : {}),
      currentTask: current ? this.task(current, current.relation) : null,
      latestBusinessRun: run ? { id: run.run_id, taskId: run.task_id, state: run.state, updatedAt: iso(run.updated_at)!, source: this.source("run", run.run_id),
        // One Session's own read looks the dispatch up; the directory's batch read leaves it out (no per-row query).
        ...(prepared ? {} : { dispatch: (await readRunDispatches(this.client, this.projectId, [run.run_id])).get(run.run_id) ?? null }) } : null,
      lastProgressAt: run ? iso(run.updated_at) : null,
      capabilities: { observe: { available: true, reason: null },
        send,
        open: canOpen ? { available: true, reason: "原聊天入口不证明已打开或具备自动发送。", ref: row.external_ref } : { ...unavailable("缺少已验证的打开能力或有效聊天引用。"), ref: null },
        interrupt: unavailable("请在原业务 Run 入口核对当前执行和权限。"), close: unavailable("关闭需核对占用与当前复核权限。") },
      source: this.source(row.kind === "owned" ? "session" : "host-link", row.identity), metadata: this.meta(iso(row.observed_at), limitations) };
  }
  async directory(options: { limit: number; cursor?: string; search?: string; membership?: string }): Promise<SessionDirectory> {
    this.bound(options.limit, 50);
    const filter = JSON.stringify({ search: options.search ?? "", membership: options.membership ?? "current" });
    const currentHead = await this.head();
    let boundary = currentHead;
    let after: string | null = null;
    if (options.cursor) {
      try {
        const saved = JSON.parse(this.decode(options.cursor, "directory", filter));
        if (!validKey.test(saved.key) || !/^(0|[1-9][0-9]{0,18})$/.test(saved.boundary)) throw new Error();
        after = saved.key; boundary = saved.boundary;
      } catch { throw new DomainError("INVALID_CURSOR", "目录分页位置无效，请从第一页重读。"); }
    }
    const r = await this.client.query(`${catalog} SELECT * FROM described WHERE ($2::text IS NULL OR key>$2)
      AND ($3='all' OR membership=$3) AND ($4='' OR title ILIKE '%'||$4||'%' OR COALESCE(profile->>'purpose','') ILIKE '%'||$4||'%')
      ORDER BY key LIMIT $5`, [this.projectId, after, options.membership ?? "current", options.search ?? "", options.limit + 1]);
    const total = await this.client.query(`${catalog} SELECT membership,count(*)::int AS count FROM described GROUP BY membership`, [this.projectId]);
    const totals = { current: 0, historical: 0, unclassified: 0 };
    for (const row of total.rows) totals[row.membership as keyof typeof totals] = row.count;
    const attention = await this.client.query(`SELECT
      (SELECT count(*)::int FROM discussion_event q JOIN discussion d ON d.project_id=q.project_id AND d.discussion_id=q.discussion_id
        JOIN task t ON t.project_id=d.project_id AND t.task_id=d.task_id
        WHERE q.project_id=$1 AND t.state='in_progress' AND q.collaboration_payload->>'kind'='question' AND NOT EXISTS(SELECT 1 FROM discussion_event a
          WHERE a.project_id=q.project_id AND a.discussion_id=q.discussion_id AND a.collaboration_payload->>'kind'='answer'
            AND a.collaboration_payload->>'replyToEventId'=q.event_id::text)) AS questions,
      (SELECT count(*)::int FROM session_message WHERE project_id=$1 AND state IN ('queued','processing','unknown','manual_pending')
        AND ${teamSessionSql("session_message.project_id", "session_message.session_id")}) AS messages,
      -- The agreement of a started Task is on an earlier revision than its current one (as getTaskProposal reads it). What waits is a Delivery of what the
      -- Task is now that its consumer has not answered: sent back it waits for its author, only not checked it is not answered yet. In a Flow its required
      -- steps say so together: until one of them sent it back, or all passed it. Both as the work index has it.
      (SELECT count(*)::int FROM task t JOIN LATERAL(SELECT a.use_required,a.consumer FROM task_proposal a JOIN task_revision ar ON ar.project_id=a.project_id AND ar.task_id=a.task_id AND ar.revision_id=a.task_revision_id
          WHERE a.project_id=t.project_id AND a.task_id=t.task_id ORDER BY ar.version DESC LIMIT 1) p ON true
        JOIN LATERAL(SELECT * FROM delivery d WHERE d.project_id=t.project_id AND d.task_id=t.task_id AND d.task_revision_id=t.current_revision_id ORDER BY created_at DESC,delivery_id DESC LIMIT 1) d ON true
        WHERE t.project_id=$1 AND t.state='in_progress' AND d.technical_result='passed' AND p.use_required AND COALESCE(
          (SELECT NOT bool_or(s.state IN ('failed','changes','reject')) AND NOT bool_and(s.state='passed') FROM flow_delivery_steps(t.project_id,d.delivery_id) s WHERE s.required),
          (SELECT ${uncheckedOnlySql("o")} FROM consumer_observation o WHERE o.project_id=t.project_id AND o.delivery_id=d.delivery_id AND o.observer=p.consumer
            ORDER BY o.sequence DESC LIMIT 1),true)) AS acceptance`, [this.projectId]);
    const items: ObservedSession[] = [];
    await this.preloadRoles([...new Set(r.rows.slice(0, options.limit).flatMap(x => x.role_ids as string[]))]);
    const prepared = await this.prepare(r.rows.slice(0, options.limit));
    let bytes = 2000;
    for (const row of r.rows.slice(0, options.limit)) {
      const item = await this.describe(row, prepared); const size = Buffer.byteLength(JSON.stringify(item));
      if (bytes + size > byteLimit) break;
      items.push(item); bytes += size;
    }
    const more = r.rows.length > items.length;
    return { items, nextCursor: more && items.length ? this.encode("directory", JSON.stringify({ key: items.at(-1)!.key, boundary }), filter) : null,
      observationCursor: this.encode("changes", boundary, ""),
      metadata: this.meta(null, [...(more ? ["目录已分页，不能把当前页当成全部团队。"] : []),
        ...(boundary !== currentHead ? ["分页期间事实已变化；保留第一页观察位置，变化到达时从第一页重建已加载目录。"] : [])]), totals,
      attention: { unansweredQuestions: attention.rows[0]!.questions, pendingMessages: attention.rows[0]!.messages,
        pendingAcceptance: attention.rows[0]!.acceptance, unclassifiedSessions: totals.unclassified } };
  }
  private async taskIds(row: Row): Promise<string[]> {
    const r = await this.client.query(`SELECT task_id FROM (
      SELECT task_id FROM runtime_run WHERE project_id=$1 AND session_id=$2
      UNION SELECT task_id FROM task_session_assignment_revision WHERE project_id=$1 AND target_kind=$3 AND target_id=ANY($4::uuid[])
      UNION SELECT task_id FROM resident_queue_entry WHERE project_id=$1 AND session_id=$2
      ) related ORDER BY task_id LIMIT 201`, [this.projectId, row.kind === "owned" ? row.identity : null, row.kind, row.all_aliases]);
    return r.rows.map(x => x.task_id);
  }
  private async acceptedWindows(row: Row): Promise<Array<{ task_id: string; start_at: Date; end_at: Date | null }>> {
    const r = await this.client.query(`WITH revisions AS (
      SELECT task_id,target_kind,target_id,state,ack_at,updated_at,
        lead(updated_at) OVER (PARTITION BY task_id ORDER BY version) AS end_at
      FROM task_session_assignment_revision WHERE project_id=$1
    ) SELECT task_id,ack_at AS start_at,end_at FROM revisions
      WHERE target_kind=$2 AND target_id=ANY($3::uuid[]) AND state='accepted' AND ack_at IS NOT NULL
      ORDER BY task_id,ack_at LIMIT 201`, [this.projectId, row.kind, row.all_aliases]);
    return r.rows;
  }
  private async changeScope(row: Row, tasks: string[]): Promise<{ sql: string; params: unknown[]; limited: boolean }> {
    const allWindows = await this.acceptedWindows(row), windows = allWindows.slice(0, 200);
    return { sql: `(session_id=$2::uuid OR (target_kind=$3 AND target_id=ANY($4::uuid[]))
      OR (run_id IS NOT NULL AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=session_observation_change.project_id
        AND r.run_id=session_observation_change.run_id AND r.session_id=$2::uuid))
      OR (task_id=ANY($5::uuid[]) AND occurred_at IS NOT NULL AND EXISTS(
        SELECT 1 FROM unnest($7::uuid[],$8::timestamptz[],$9::timestamptz[]) AS w(task_id,start_at,end_at)
        WHERE w.task_id=session_observation_change.task_id AND session_observation_change.occurred_at>=w.start_at
          AND (w.end_at IS NULL OR session_observation_change.occurred_at<w.end_at)))
      OR (source_table='role_revision' AND role_id=ANY($6::text[])))`,
      params: [this.projectId, row.kind === "owned" ? row.identity : null, row.kind, row.all_aliases, tasks.slice(0, 200), row.role_ids,
        windows.map(x => x.task_id), windows.map(x => x.start_at), windows.map(x => x.end_at)], limited: allWindows.length > 200 || tasks.length > 200 };
  }
  private eventSource(row: Row): ObservationSource {
    const table = row.source_table as string;
    if (table === "runtime_run") return this.source("run", row.run_id ?? row.entity_id, row.source_revision);
    if (table === "runtime_record_event") return row.run_id
      ? this.source("run", row.run_id, row.entity_id)
      : this.source("session", row.session_id ?? row.entity_id, row.entity_id);
    if (table === "runtime_session") return this.source("session", row.entity_id, row.source_revision);
    if (table === "session_native_input_request") return this.source("session", row.session_id, row.source_revision);
    if (table === "session_native_observation") return this.source("session", row.session_id, row.source_revision);
    if (table === "role_revision") return this.source("role", row.entity_id, row.source_revision);
    if (table === "role_host_link_revision") return this.source("host-link", row.entity_id, row.source_revision);
    if (table === "discussion_event") return this.source("discussion", row.discussion_id ?? row.entity_id, row.entity_id);
    if (table === "discussion") return this.source("discussion", row.entity_id, row.source_revision);
    if (table === "process_document" || table === "document_revision") return this.source("document", row.entity_id, row.source_revision);
    if (table === "project_stage" || table === "stage_revision") return this.source("stage", row.entity_id, row.source_revision);
    if (table.startsWith("session_message")) return this.source("message", row.message_id ?? row.entity_id, row.entity_id);
    if (table === "session_profile") return this.source("session-profile", row.entity_id, row.source_revision);
    if (table === "delivery") return this.source("delivery", row.entity_id, row.source_revision, "project-record", row.task_id);
    if (table === "consumer_observation") return this.source("consumer-observation", row.entity_id, row.source_revision, "independent-use", row.task_id);
    return this.source("task", row.task_id ?? row.entity_id, row.source_revision);
  }
  private activity(row: Row, key: string): SessionActivity {
    const detail = row.detail ?? {};
    const discussionLabels: Record<string, string> = { allocation: "分工讨论", direction: "方向讨论", task_collaboration: "任务沟通" };
    const targetLabels: Record<string, string> = { task: "任务", role: "职责", document: "文档", stage: "阶段" };
    const discussionTarget = row.source_table === "discussion_event" && row.target_kind && row.target_id
      ? `讨论关联目标：${targetLabels[row.target_kind] ?? row.target_kind} ${row.target_id}` : null;
    const label: Record<string, string> = { runtime_session: "会话", runtime_run: "业务运行", runtime_record_event: "运行记录", role_revision: "职责修订",
      role_host_link_revision: "接入变化", task_revision: "任务修订", resident_queue_entry: "队列安排", resident_queue_claim: "任务承接",
      discussion_event: discussionLabels[row.discussion_kind] ?? "讨论记录", delivery: "提交成果", consumer_observation: "使用观察", session_message: "会话消息", session_message_processing: "消息处理",
      session_profile: "会话名称与用途", task_session_assignment: "具体分派", session_message_read_receipt: "接收者记录已读",
      session_native_input_request: "原生提问" };
    return { id: `${this.projectId}:${row.sequence}`, sequence: String(row.sequence), sessionKey: key,
      kind: detail.kind ?? row.source_table, summary: clip([label[row.source_table] ?? row.source_table, discussionTarget, detail.title, detail.result ?? detail.state,
        detail.summary].filter(Boolean).join(" · ")), occurredAt: iso(row.occurred_at), recordedAt: iso(row.recorded_at)!,
      actorId: row.actor_id, taskId: row.task_id, importance: "important", source: this.eventSource(row) };
  }
  private boundSnapshot(snapshot: SessionSnapshot): SessionSnapshot {
    const omitted: string[] = [];
    const sections: Array<[string, unknown[]]> = [["职责任务", snapshot.roleTasks], ["动态", snapshot.activity],
      ["成果", snapshot.results], ["队列", snapshot.queue], ["分派", snapshot.assignments], ["问题", snapshot.questions]];
    while (Buffer.byteLength(JSON.stringify(snapshot)) > byteLimit - 1024) {
      const candidates = sections.slice(0, -1).flatMap(([label, items]) => items.map((item, index) => ({
        label, items, index, bytes: Buffer.byteLength(JSON.stringify(item)) })));
      const largest = candidates.sort((a, b) => b.bytes - a.bytes)[0];
      if (largest) { largest.items.splice(largest.index, 1); if (!omitted.includes(largest.label)) omitted.push(largest.label); }
      else if (snapshot.questions.length) { snapshot.questions.pop(); if (!omitted.includes("问题")) omitted.push("问题"); }
      else throw new DomainError("RESULT_TOO_LARGE", "Session snapshot exceeds the bounded response limit");
    }
    if (omitted.length) snapshot.metadata = this.meta(snapshot.metadata.sourceObservedAt,
      [...snapshot.metadata.limitations, `响应大小限制：已省略部分${omitted.join("、")}，可从对应任务与固定来源继续读取。`]);
    return snapshot;
  }
  /** Task 13518ac6: the business steps of the Tasks this Session accepted, newest first, from `since`; paged by time, not by journal sequence. */
  private async businessHistory(row: Row, options: { limit: number; cursor?: string; since?: string }): Promise<SessionActivityPage> {
    const windows = (await this.acceptedWindows(row)).slice(0, 200);
    const starts = new Map<string, Date>();
    for (const w of windows) { const had = starts.get(w.task_id); if (!had || w.start_at < had) starts.set(w.task_id, w.start_at); }
    const filter = JSON.stringify({ key: row.key, business: true, since: options.since ?? null });
    const position = options.cursor ? this.decode(options.cursor, "business", filter) : null;
    const [cursorAt, cursorId] = position ? position.split("|") : [null, null];
    if (position && (!cursorAt || Number.isNaN(Date.parse(cursorAt)) || !cursorId)) throw new DomainError("INVALID_CURSOR", "历史读取位置无效。");
    const ids = [...starts.keys()], from = ids.map(id => starts.get(id)!);
    const r = ids.length === 0 ? { rows: [] } : await this.client.query(`WITH w AS (SELECT * FROM unnest($2::uuid[],$3::timestamptz[]) AS w(task_id,start_at)),
      numbered AS (SELECT d.*,row_number() OVER (PARTITION BY d.task_id ORDER BY d.created_at,d.delivery_id)::int AS n FROM delivery d WHERE d.project_id=$1 AND d.task_id=ANY($2::uuid[])),
      nodes AS (
        SELECT 'accepted'::text AS node_kind,r.task_id,r.ack_at AS at,'a:'||r.task_id||':'||r.version AS nid,r.actor_id,
          jsonb_build_object('method',r.ack_method,'by',(SELECT p.actor_id FROM task_session_assignment_revision p
            WHERE p.project_id=r.project_id AND p.task_id=r.task_id AND p.version<r.version AND p.state='assigned' ORDER BY p.version DESC LIMIT 1)) AS d
          FROM task_session_assignment_revision r WHERE r.project_id=$1 AND r.task_id=ANY($2::uuid[]) AND r.target_kind=$4 AND r.target_id=ANY($5::uuid[])
            AND r.state='accepted' AND r.ack_at IS NOT NULL
        UNION ALL SELECT 'delivered',n.task_id,n.created_at,'d:'||n.delivery_id,n.actor_id,
          jsonb_build_object('deliveryId',n.delivery_id,'ref',n.artifact_ref,'revision',n.artifact_revision,'technical',n.technical_result,'number',n.n)
          FROM numbered n JOIN w ON w.task_id=n.task_id AND n.created_at>=w.start_at
        UNION ALL SELECT 'observed',o.task_id,o.created_at,'o:'||o.observation_id,o.actor_id,
          jsonb_build_object('deliveryId',o.delivery_id,'result',o.result,'observer',o.observer,'reason',o.reason,
            'number',(SELECT n.n FROM numbered n WHERE n.delivery_id=o.delivery_id))
          FROM consumer_observation o JOIN w ON w.task_id=o.task_id AND o.created_at>=w.start_at WHERE o.project_id=$1
        UNION ALL SELECT 'closed',c.task_id,c.created_at,'c:'||c.closure_id,c.actor_id,jsonb_build_object('cancelled',false)
          FROM task_closure c JOIN w ON w.task_id=c.task_id AND c.created_at>=w.start_at WHERE c.project_id=$1
        UNION ALL SELECT 'closed',v.task_id,v.created_at,'x:'||v.revision_id,v.actor_id,jsonb_build_object('cancelled',true)
          FROM task_revision v JOIN w ON w.task_id=v.task_id AND v.created_at>=w.start_at WHERE v.project_id=$1 AND v.state='cancelled')
      SELECT x.*,to_char(x.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at_text,tr.title FROM nodes x
        JOIN task t ON t.project_id=$1 AND t.task_id=x.task_id
        JOIN task_revision tr ON tr.project_id=t.project_id AND tr.task_id=t.task_id AND tr.revision_id=t.current_revision_id
      WHERE ($6::timestamptz IS NULL OR x.at>=$6::timestamptz)
        AND ($7::timestamptz IS NULL OR (x.at,x.nid)<($7::timestamptz,$8::text))
      ORDER BY x.at DESC,x.nid DESC LIMIT $9`,
      [this.projectId, ids, from, row.kind, row.all_aliases, options.since ?? null, cursorAt, cursorId, options.limit + 1]);
    const chosen = r.rows.slice(0, options.limit);
    const documentIds = [...new Set(chosen.flatMap(x => x.node_kind === "delivered" ? [/documents\/([0-9a-f-]{36})/i.exec(x.d.ref)?.[1]] : []).filter((v): v is string => !!v))];
    const titles = new Map<string, string>();
    if (documentIds.length) for (const d of (await this.client.query("SELECT document_id,title FROM process_document WHERE project_id=$1 AND document_id=ANY($2::uuid[])", [this.projectId, documentIds])).rows) titles.set(d.document_id, d.title);
    const sentence = (text: unknown): string | null => {
      const first = typeof text === "string" ? text.trim().split(/(?<=[。！？!?])|\n/, 1)[0]?.trim() ?? "" : "";
      return first ? (first.length > 120 ? `${first.slice(0, 120)}…` : first) : null;
    };
    const items: SessionActivity[] = chosen.map(x => {
      let node: BusinessNode;
      if (x.node_kind === "accepted") node = { kind: "accepted", taskId: x.task_id, title: x.title, by: x.d.by ?? null, method: x.d.method ?? null };
      else if (x.node_kind === "delivered") {
        const pr = /\/pull\/(\d+)/.exec(x.d.ref), doc = /documents\/([0-9a-f-]{36})/i.exec(x.d.ref);
        node = { kind: "delivered", taskId: x.task_id, title: x.title, deliveryId: x.d.deliveryId, number: x.d.number, by: x.actor_id, technicalResult: x.d.technical,
          artifact: pr ? { kind: "pr", label: `PR #${pr[1]}` } : doc ? { kind: "document", label: titles.get(doc[1]!) ?? "文档" } : { kind: "other", label: clip(x.d.ref, 80) } };
      } else if (x.node_kind === "observed") node = { kind: "observed", taskId: x.task_id, title: x.title, deliveryId: x.d.deliveryId, deliveryNumber: x.d.number ?? 0,
        result: x.d.result, observer: x.d.observer, reason: x.d.result === "used" ? null : sentence(x.d.reason) };
      else node = { kind: "closed", taskId: x.task_id, title: x.title, cancelled: x.d.cancelled === true, by: x.actor_id };
      return { id: `${this.projectId}:node:${x.nid}`, sequence: "0", sessionKey: row.key, kind: `business_${x.node_kind}`, summary: "", occurredAt: iso(x.at), recordedAt: iso(x.at)!,
        actorId: x.actor_id, taskId: x.task_id, importance: "important" as const, source: this.source(x.node_kind === "accepted" ? "task-assignment" : x.node_kind === "delivered" ? "delivery" : x.node_kind === "observed" ? "consumer-observation" : "task", x.task_id, null, "project-record", x.task_id), node };
    });
    const last = chosen.at(-1);
    return { items, nextCursor: r.rows.length > chosen.length && last ? this.encode("business", `${last.at_text}|${last.nid}`, filter) : null,
      metadata: { ...this.meta(null, ["节点来自这个会话接手过的任务的记录，不表示该会话执行过全部步骤。"]), partial: windows.length >= 200 } };
  }
  async history(key: string, options: { limit: number; cursor?: string; taskId?: string; importance?: "important" | "all"; business?: boolean; since?: string }): Promise<SessionActivityPage | null> {
    this.bound(options.limit, 50); const row = await this.raw(key); if (!row) return null;
    if (options.business) return this.businessHistory(row, options);
    const tasks = await this.taskIds(row); const scope = await this.changeScope(row, tasks);
    const filter = JSON.stringify({ key: row.key, taskId: options.taskId ?? null, importance: options.importance ?? "important" });
    const position = options.cursor ? this.decode(options.cursor, "history", filter) : await this.head();
    if (!/^\d+$/.test(position)) throw new DomainError("INVALID_CURSOR", "历史读取位置无效。");
    const n = scope.params.length;
    const r = await this.client.query(`SELECT h.*,d.kind AS discussion_kind FROM (
      SELECT * FROM session_observation_change WHERE project_id=$1 AND ${scope.sql}
        AND source_table NOT IN ('discussion','session_native_observation')
        AND sequence<=$${n + 1}::bigint AND ($${n + 2}::uuid IS NULL OR task_id=$${n + 2}) ORDER BY sequence DESC LIMIT $${n + 3}
      ) h LEFT JOIN discussion d ON d.project_id=h.project_id AND d.discussion_id=h.discussion_id ORDER BY h.sequence DESC`,
      [...scope.params, position, options.taskId ?? null, options.limit + 1]);
    const chosen = r.rows.slice(0, options.limit); const limits = scope.limited ? ["关联任务或接受窗口仅覆盖前200项，请从原任务读取其余来源。"] : [];
    const items = chosen.map(x => this.activity(x, row.key));
    while (items.length && Buffer.byteLength(JSON.stringify(items)) > byteLimit - 1024) items.pop();
    if (items.length < chosen.length) limits.push("历史响应按字节分页，请继续读取下一页。");
    return { items,
      nextCursor: r.rows.length > items.length && items.length ? this.encode("history", (BigInt(items.at(-1)!.sequence) - 1n).toString(), filter) : null,
      metadata: { ...this.meta(null, ["关联任务历史按真实操作者保留，不表示该会话执行过全部步骤。", ...limits]), partial: limits.length > 0 } };
  }
  async changes(options: { cursor: string; limit: number; key?: string }): Promise<SessionChanges> {
    this.bound(options.limit, 100);
    const filter = options.key ?? "";
    const position = this.decode(options.cursor, "changes", filter);
    if (!/^\d+$/.test(position)) throw new DomainError("INVALID_CURSOR", "变化读取位置无效。");
    const head = await this.head();
    if (BigInt(position) > BigInt(head)) return { items: [], nextCursor: this.encode("changes", head, filter), hasMore: false, resetRequired: true, metadata: this.meta() };
    let scope = { sql: "true", params: [this.projectId] as unknown[], limited: false };
    if (options.key) { const row = await this.raw(options.key); if (!row) throw new DomainError("NOT_FOUND", "会话已不在此项目目录。"); scope = await this.changeScope(row, await this.taskIds(row)); }
    const n = scope.params.length;
    const r = await this.client.query(`SELECT * FROM session_observation_change WHERE project_id=$1 AND ${scope.sql}
      AND sequence>$${n + 1}::bigint AND sequence<=$${n + 2}::bigint ORDER BY sequence LIMIT $${n + 3}`,
      [...scope.params, position, head, options.limit + 1]);
    const items: SessionChanges["items"] = []; let bytes = 2000;
    for (const row of r.rows.slice(0, options.limit)) {
      const item: SessionChanges["items"][number] = { id: `${this.projectId}:${row.sequence}`, sequence: String(row.sequence), operation: "invalidate",
        sessionKeys: options.key ? [options.key] : [], source: this.eventSource(row), recordedAt: iso(row.recorded_at)! };
      const size = Buffer.byteLength(JSON.stringify(item)); if (bytes + size > byteLimit) break;
      items.push(item); bytes += size;
    }
    const hasMore = r.rows.length > items.length;
    return { items, nextCursor: this.encode("changes", hasMore ? items.at(-1)?.sequence ?? position : head, filter), hasMore,
      resetRequired: false, metadata: this.meta(null, scope.limited ? ["关联任务或接受窗口仅覆盖前200项，请从原任务读取其余来源。"] : []) };
  }
  async snapshot(key: string): Promise<SessionSnapshot | null> {
    const observationHead = await this.head();
    const row = await this.raw(key); if (!row) return null;
    const session = await this.describe(row);
    const taskIds = await this.taskIds(row);
    const windows = await this.acceptedWindows(row);
    const visibleWindows = windows.slice(0, 200);
    const windowTasks = visibleWindows.map(x => x.task_id), windowStarts = visibleWindows.map(x => x.start_at), windowEnds = visibleWindows.map(x => x.end_at);
    const owned = row.kind === "owned" ? row.identity : null;
    const assignments = await this.client.query(`SELECT a.task_id,t.title,t.state,t.owner,t.current_revision_id FROM task_session_assignment a
      JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id WHERE a.project_id=$1 AND a.target_kind=$2
      AND a.target_id=ANY($3::uuid[]) AND a.state<>'released' AND NOT (a.state='assigned' AND t.state IN ('done','cancelled'))
      ORDER BY t.state IN ('done','cancelled'),a.updated_at DESC,a.task_id LIMIT 21`, [this.projectId, row.kind, row.all_aliases]);
    const store = new PgSessionAssignments(this.client, this.projectId);
    const assigned: SessionSnapshot["assignments"] = [];
    for (const item of assignments.rows.slice(0, 20)) { const assignment = await store.getTaskSessionAssignment(item.task_id); if (assignment)
      assigned.push({ assignment, task: this.task(item, assignment.state === "accepted" ? "accepted" : "assigned"), stale: assignment.taskRevisionId !== item.current_revision_id }); }
    const roleTasks = await this.client.query(`SELECT task_id,title,state,owner,current_revision_id FROM task WHERE project_id=$1
      AND owner=ANY($2::text[]) AND state IN ('todo','in_progress') ORDER BY task_id LIMIT 21`, [this.projectId, row.role_ids]);
    const queue = await this.client.query(`SELECT e.*,t.title FROM resident_queue_entry e JOIN task t ON t.project_id=e.project_id AND t.task_id=e.task_id
      WHERE e.project_id=$1 AND e.session_id=$2 AND e.state<>'released' ORDER BY e.queue_id,e.position LIMIT 21`, [this.projectId, owned]);
    const results = await this.client.query(`SELECT d.*,t.title,o.result AS use_result,o.observer,o.observer_kind,o.created_at AS use_at,o.observation_id
      FROM delivery d JOIN task t ON t.project_id=d.project_id AND t.task_id=d.task_id
      LEFT JOIN LATERAL(SELECT * FROM consumer_observation o WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id ORDER BY sequence DESC LIMIT 1) o ON true
      WHERE d.project_id=$1 AND (
        (d.run_id IS NOT NULL AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=d.project_id AND r.run_id=d.run_id AND r.session_id=$2::uuid))
        OR (d.run_id IS NULL AND EXISTS(SELECT 1 FROM unnest($3::uuid[],$4::timestamptz[],$5::timestamptz[]) AS w(task_id,start_at,end_at)
          WHERE w.task_id=d.task_id AND d.created_at>=w.start_at AND (w.end_at IS NULL OR d.created_at<w.end_at)))
      ) ORDER BY d.created_at DESC,d.delivery_id DESC LIMIT 11`, [this.projectId, owned, windowTasks, windowStarts, windowEnds]);
    const questions = await this.client.query(`SELECT d.discussion_id,d.task_id,d.task_revision_id,q.event_id,q.collaboration_payload,
      EXISTS(SELECT 1 FROM discussion_event a WHERE a.project_id=q.project_id AND a.discussion_id=q.discussion_id
        AND a.collaboration_payload->>'replyToEventId'=q.event_id::text AND a.collaboration_payload->>'kind'='answer') AS answered
      FROM discussion d JOIN discussion_event q ON q.project_id=d.project_id AND q.discussion_id=d.discussion_id
      WHERE d.project_id=$1 AND d.kind='task_collaboration' AND (
        d.collaboration_session_id=$2::uuid OR (d.collaboration_session_id IS NULL AND EXISTS(
          SELECT 1 FROM unnest($3::uuid[],$4::timestamptz[],$5::timestamptz[]) AS w(task_id,start_at,end_at)
          WHERE w.task_id=d.task_id AND q.created_at>=w.start_at AND (w.end_at IS NULL OR q.created_at<w.end_at)))
      ) AND q.collaboration_payload->>'kind'='question' ORDER BY answered ASC,q.created_at DESC,q.event_id DESC LIMIT 21`,
      [this.projectId, owned, windowTasks, windowStarts, windowEnds]);
    const history = await this.history(key, { limit: 20 });
    const unavailable = (unit: string, reason: string): ObservedResource => ({ value: null, unit, source: null, scope: "session", observedAt: null, interval: null, unavailableReason: reason });
    const limits: string[] = [];
    // Closing the Session is held back by this line, so it is said only when an assignment still open is not shown.
    const openLeftOut = assigned.length === 20 && !["done", "cancelled", undefined].includes(assignments.rows[20]?.state);
    if (history?.nextCursor) limits.push("活动首屏仅展示前20项，请从分页历史继续读取。");
    for (const [label, count, max] of [["分派", openLeftOut ? 21 : 0, 20], ["职责任务", roleTasks.rows.length, 20],
      ["队列", queue.rows.length, 20], ["成果", results.rows.length, 10], ["问题", questions.rows.length, 20], ["关联历史任务", taskIds.length, 200], ["历史接受窗口", windows.length, 200]] as const)
      if (count > max) limits.push(`${label}首屏仅展示前${max}项，沿原来源读取其余记录。`);
    const snapshot: SessionSnapshot = { session, observationCursor: this.encode("changes", observationHead, row.key), currentWork: session.currentTask,
      assignments: assigned, roleTasks: roleTasks.rows.slice(0, 20).map(x => this.task(x, "role-responsibility")),
      queue: queue.rows.slice(0, 20).map(x => ({ queueId: x.queue_id, entryId: x.entry_id, taskId: x.task_id, taskTitle: clip(x.title, 240), position: x.position,
        state: x.state, holdCode: x.hold_code, holdReason: x.hold_reason, dependsOn: x.depends_on, source: this.source("queue", x.queue_id) })),
      results: results.rows.slice(0, 10).map(x => ({ deliveryId: x.delivery_id, taskId: x.task_id, taskTitle: clip(x.title, 240), technicalResult: x.technical_result,
        artifactRef: x.artifact_ref, artifactRevision: x.artifact_revision, contentHash: x.content_hash, submittedAt: iso(x.created_at)!,
        latestUse: x.use_result ? { result: x.use_result, observer: x.observer, observerKind: x.observer_kind, createdAt: iso(x.use_at)!, source: this.source("consumer-observation", x.observation_id, null, "independent-use", x.task_id) } : null,
        source: this.source("delivery", x.delivery_id, null, "project-record", x.task_id) })),
      questions: questions.rows.slice(0, 20).map(x => ({ discussionId: x.discussion_id, taskId: x.task_id, taskRevisionId: x.task_revision_id,
        questionEventId: x.event_id, recipientActorId: x.collaboration_payload.recipientActorId, answered: x.answered, source: this.source("discussion", x.discussion_id, x.event_id) })),
      activity: history?.items ?? [], resources: {
        configuredModel: { ...unavailable("model", "来源未登记配置模型。"), value: row.runtime?.model ?? null, source: row.runtime ? "runtime_session.model" : null,
          observedAt: row.runtime ? iso(row.observed_at) : null, unavailableReason: row.runtime?.model ? null : "配置模型未知，不能猜实际用模。" },
        actualModel: row.runtime?.actual_model
          ? { value: row.runtime.actual_model, unit: "model", source: "runtime_session.actual_model", scope: "session", observedAt: new Date(String(row.runtime.actual_model_at)).toISOString(), interval: null, unavailableReason: null }
          : unavailable("model", "还没有任何一轮报告过实际模型；不用配置值代替。"), inputTokens: unavailable("tokens", "尚未持久采集输入 token。"),
        outputTokens: unavailable("tokens", "尚未持久采集输出 token。"), cost: unavailable("currency", "未采集宿主账单，不作估价。"),
        processMemory: { ...unavailable("bytes", "没有可靠进程映射，共享进程不均摊到会话。"), scope: "runtime-process" } },
      metadata: { ...this.meta(session.metadata.sourceObservedAt,
        [...new Set([...session.metadata.limitations, ...(history?.metadata.limitations ?? []), ...limits])]),
        partial: session.metadata.partial || !!history?.metadata.partial || limits.length > 0 } };
    return this.boundSnapshot(snapshot);
  }
}
