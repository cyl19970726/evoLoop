import { teamRoleSql } from "@evoloop/adapter-postgres/own-sessions";
import { hasCurrentAcceptanceScope } from "@evoloop/adapter-postgres/acceptance-queue";
import { whileReadOnly, type MessageTaskContext } from "@evoloop/contracts/session-messages";
import { givenPages, type GivenPage } from "@evoloop/contracts/work-rules";
import { acceptorMethodGuidance, acceptorPrototypeGuidance, readsPrototypePage, type TaskMethodForHandoff } from "../task-methods/index.js";
import { judgeMyDelivery } from "@evoloop/contracts/delivery-for-me";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { flowVerdictResult } from "@evoloop/contracts/flow";
import { ONLY_READS_SQL } from "@evoloop/adapter-postgres/leader-result-notices";
import { readLeaderWorkTask, readLeaderWorkTasks } from "@evoloop/adapter-postgres/work-index";
import { bindAcceptanceRelayMessage, bumpAcceptanceRelayVersion, cancelQueuedAcceptanceMessage, cancelReassignedAcceptanceMessage,
  cancelReleasedAcceptanceMessage, cancelSupersededAcceptanceMessage, insertAcceptanceHumanRead, insertAcceptanceObservationLink,
  insertAcceptanceRelay, insertAcceptanceRelayRelease, insertSessionRetirementDecision, noteAcceptanceRelay, noteQueuedAcceptanceMessage,
  releaseAcceptanceRelay, supersedeReassignedAcceptanceRelay, updateAcceptanceRelayState } from "@evoloop/adapter-postgres/acceptance-relay";
import { observationLinkProblem } from "./observation-link.js";
import { configurationWrong } from "../configuration-sections.js";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { acceptanceConditions, hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession, mayRespondAsHuman,
  type Principal, type RuntimeSessionRecord } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { lateRecordAcceptanceNote, type AcceptanceArrangeInput, type AcceptanceCapacityView, type AcceptanceReleaseInput } from "@evoloop/contracts/acceptance-relay";
import { INTERFACE_TASK_METHOD, type WorkflowService } from "@evoloop/core";
import type { SessionMessageService } from "@evoloop/core/session-messages";
import { deliveredPieces } from "@evoloop/core/task-parts";
import { partTitle } from "@evoloop/contracts/task-parts";
export interface AcceptanceRelayRecord {
  projectId: string; relayId: string; operationId: string; taskId: string; taskRevisionId: string;
  version: number; supersedesRelayId: string | null;
  deliveryId: string; stage: "candidate" | "formal"; scopeKey: string; mode: "human" | "leader" | "session";
  scopeDescription: string; entrypoint: string | null; publicationRef: string | null; reason: string;
  recipientActorId: string; sessionId: string | null; nativeThreadId: string | null; senderActorId: string | null;
  roleId: string | null;
  messageId: string | null; messageOperationId: string | null; state: "pending" | "linked" | "blocked" | "superseded" | "released";
  blockedReason: string | null; arrangedBy: string; createdAt: string; updatedAt: string;
}
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(",")}]` :
  value && typeof value === "object" ? `{${Object.entries(value).filter(([,v])=>v!==undefined)
    .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,v])=>`${JSON.stringify(key)}:${canonical(v)}`).join(",")}}` :
  JSON.stringify(value);
const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const row = (r: Record<string, unknown>): AcceptanceRelayRecord => ({
  projectId: String(r.project_id), relayId: String(r.relay_id), operationId: String(r.operation_id),
  version: Number(r.version), supersedesRelayId: r.supersedes_relay_id as string | null,
  taskId: String(r.task_id), taskRevisionId: String(r.task_revision_id), deliveryId: String(r.delivery_id),
  stage: r.stage as AcceptanceRelayRecord["stage"], scopeKey: String(r.scope_key),
  scopeDescription:String(r.scope_description),entrypoint:r.entrypoint as string|null,
  publicationRef:r.publication_ref as string|null,reason:String(r.reason),
  mode: r.mode as AcceptanceRelayRecord["mode"], recipientActorId: String(r.recipient_actor_id),
  sessionId: r.session_id as string | null, nativeThreadId: r.native_thread_id as string | null,
  roleId: r.role_id as string | null,
  senderActorId: r.sender_actor_id as string | null, messageId: r.message_id as string | null,
  messageOperationId: r.message_operation_id as string | null, state: r.state as AcceptanceRelayRecord["state"],
  blockedReason: r.blocked_reason as string | null, arrangedBy: String(r.arranged_by),
  createdAt: new Date(r.created_at as string).toISOString(), updatedAt: new Date(r.updated_at as string).toISOString(),
});
const required = <T>(value: T | null, label: string): T => {
  if (!value) throw new DomainError("NOT_FOUND", `${label} not found`);
  return value;
};
/** `pieces`: what the Delivery brings when it is more than one thing; empty otherwise, and the message is then word for word what it was. */
const messageContent = (item: AcceptanceRelayRecord, pieces = "") =>
  `验收接力 ${item.stage} / ${item.scopeKey}\nTask ${item.taskId}@${item.taskRevisionId}\n当前 Delivery ${item.deliveryId}。范围：${item.scopeDescription}。入口：${item.entrypoint??"按当前交付读取"}${pieces}。请先读当前 Task、固定 Delivery 和验收安排 ${item.relayId}，按声明范围独立使用；先用 session.message.receipt 记录本人已读，再以 ${item.recipientActorId} 留 observation，回报原 Leader。保存或排队不代表已开始、已使用或通过。`;

/** A durable handoff to the existing ordinary message queue. The saved message ID is never replaced on an unknown outcome. */
export class AcceptanceRelayService {
  constructor(private readonly deps: {
    pool: Pool; workflow: WorkflowService; messages: SessionMessageService;
    principals(): Promise<Principal[]>; canWrite(): boolean;
    leaderSession(projectId: string): Promise<string | null>;
    qualify(input: { taskId: string; taskRevisionId: string; projectId: string; session: RuntimeSessionRecord; senderActorId: string; receiverActorId: string }): Promise<string | null>;
    /** Capability gaps for one exact Session and sender. Read-only; no grant is created here. */
    capabilities(input: Partial<MessageTaskContext> & { projectId: string; session: RuntimeSessionRecord; senderActorId: string; receiverActorId: string }): Promise<string[]>;
    /** The business CLI identity this Session signs as: who an arrangement would name as recipient. Null when none is bound. */
    boundRecipient?(projectId: string, session: RuntimeSessionRecord): Promise<string | null>;
    /** The Task revision's method as a handoff states it; absent: acceptance handoffs say nothing about methods. */
    /** `was`: the version of it that whoever did the work was given. */
    taskMethodForHandoff?(name: string | null | undefined, projectId: string, was?: GivenPage | null): Promise<TaskMethodForHandoff | null>;
  }) {}

  /** Every piece of one Delivery, main first, with who looks at each; null when it is a single thing. */
  private async pieces(projectId: string, taskId: string, deliveryId: string) {
    const r = (await this.deps.pool.query(`SELECT d.artifact_ref,d.artifact_revision,d.content_hash,d.parts,r.visual_evidence,
        (SELECT p.parts FROM task_proposal p JOIN task_revision pr ON pr.project_id=p.project_id AND pr.task_id=p.task_id AND pr.revision_id=p.task_revision_id
          WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND pr.version<=r.version ORDER BY pr.version DESC LIMIT 1) AS wanted
      FROM delivery d JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
      WHERE d.project_id=$1 AND d.task_id=$2 AND d.delivery_id=$3`, [projectId, taskId, deliveryId])).rows[0];
    return r ? deliveredPieces(r.wanted ? { parts: r.wanted } : null, r.visual_evidence ?? undefined, { projectId,
      artifactRef: r.artifact_ref, artifactRevision: r.artifact_revision, contentHash: r.content_hash, ...(r.parts && { parts: r.parts }) }) : null;
  }
  private async piecesInWords(projectId: string, taskId: string, deliveryId: string): Promise<string> {
    const pieces = await this.pieces(projectId, taskId, deliveryId);
    if (!pieces) return "";
    const names = pieces.map(piece => piece.kind ? partTitle({ kind: piece.kind, name: piece.name }) : piece.name);
    const listed = pieces.map((piece, index) => `${names[index]} ${piece.artifactRef}（${piece.artifactRevision}）`).join("，");
    // A message has a length; very long addresses are read where the Delivery is.
    return `；这次交的 ${pieces.length} 样：${listed.length > 3000 ? `${names.join("，")}，地址看当前 Delivery` : listed}`;
  }

  /**
   * What the acceptor is told about the Task's method: the same version the executor was given, by the record of the Run the Delivery came from. Work that
   * came from no such Run is tried by the page as it is now, and where that page can change by itself, it is said that nobody knows which one was followed.
   */
  private async methodGuidance(projectId: string, taskId: string, taskRevisionId: string, deliveryId: string, roleId: string | null): Promise<{ name: string; guidance: string } | null> {
    if (!this.deps.taskMethodForHandoff) return null;
    const row = (await this.deps.pool.query(`SELECT r.method,r.visual_evidence,
        (SELECT p.parts FROM task_proposal p JOIN task_revision pr ON pr.project_id=p.project_id AND pr.task_id=p.task_id AND pr.revision_id=p.task_revision_id
          WHERE p.project_id=r.project_id AND p.task_id=r.task_id AND pr.version<=r.version ORDER BY pr.version DESC LIMIT 1) AS wanted,
        (SELECT e.detail FROM delivery d JOIN runtime_record_event e ON e.project_id=d.project_id AND e.run_id=d.run_id
          WHERE d.project_id=r.project_id AND d.task_id=r.task_id AND d.delivery_id=$4 AND e.kind='run.methodPages' ORDER BY e.sequence LIMIT 1) AS given
      FROM task_revision r WHERE r.project_id=$1 AND r.task_id=$2 AND r.revision_id=$3`, [projectId, taskId, taskRevisionId, deliveryId])).rows[0];
    const was = row?.given ? givenPages(row.given) : null, given = (page: string) => was?.find(item => item.name === page) ?? null;
    const unknown = (page: TaskMethodForHandoff) => page.state === "skill" && page.method.document && !given(page.method.name) ? "\n不知道做的人读的是哪一版，这是现在生效的那一版。" : "";
    const name = row?.method as string | null | undefined, method = name ? await this.deps.taskMethodForHandoff(name, projectId, given(name)) : null;
    // A Task may name no method and still ask for a drawing: whoever made it was given this page, and whoever tries it needs the same.
    const page = readsPrototypePage(name, row?.visual_evidence?.affectsInterface, row?.wanted) ? await this.deps.taskMethodForHandoff(INTERFACE_TASK_METHOD, projectId, given(INTERFACE_TASK_METHOD)) : null;
    if (!method && !page) return null;
    return { name: method ? name! : INTERFACE_TASK_METHOD, guidance: [method && acceptorMethodGuidance(method, projectId, roleId) + unknown(method), page && acceptorPrototypeGuidance(page, projectId, roleId) + unknown(page)].filter(Boolean).join("\n") };
  }

  async arrange(principal: Principal, input: AcceptanceArrangeInput): Promise<AcceptanceRelayRecord> {
    if (!hasDecisionAuthority(principal, input.projectId, "task"))
      throw new DomainError("FORBIDDEN", "Acceptance arrangement requires project review authority");
    if (input.mode !== "human" && input.senderActorId !== principal.actorId)
      throw new DomainError("SENDER_MISMATCH", "The arranging reviewer must be the declared message sender");
    const client = await this.deps.pool.connect();
    try {
      await client.query("BEGIN");
      // Project lock first, as core, Leader work and relay tick writes do. It serializes arrangements of
      // one project, so the project row itself is not locked: a FOR UPDATE on it waited on every
      // writer's foreign-key share and formed cycles with writers that hold the Task or relay row.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[input.projectId]);
      // Serialize decisions for one Task before looking up the operation. A concurrent retry
      // must see the first commit and return its original result, even with an old version.
      const task = required((await client.query("SELECT task_id,version,current_revision_id,state FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [input.projectId, input.taskId])).rows[0] ?? null, "Task");
      const prior = await client.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND operation_id=$2", [input.projectId, input.operationId]);
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash([principal.actorId, input])) throw new DomainError("OPERATION_REUSED", "Acceptance operation changed");
        await client.query("COMMIT"); return row(prior.rows[0]);
      }
      // The declared acceptance policy is read right after the replay check, so a direct-acceptance Task is refused for what it is
      // (not as a missing Delivery or a stale version).
      // Execution/basis revisions inherit the most recent declared policy; they do not insert a new proposal row.
      const proposal = (await client.query(`SELECT p.consumer,p.acceptance_mode,p.acceptance_target,p.acceptance_purpose,to_jsonb(p)->>'flow_name' AS flow_name
        FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
          AND r.revision_id=p.task_revision_id
        WHERE p.project_id=$1 AND p.task_id=$2 ORDER BY r.version DESC LIMIT 1`,
        [input.projectId, input.taskId])).rows[0];
      if (proposal?.acceptance_purpose === "opinion")
        throw new DomainError("ACCEPTANCE_PURPOSE_MISMATCH", "本次交付用于征求意见，请使用任务上的给意见入口。");
      if (proposal?.flow_name) {
        // A pinned Task's checks are the Flow's: a manual arrangement would be a second dispatch of the same Delivery.
        const seats = (await client.query(`SELECT q.check_id,q.recipient,COALESCE(to_jsonb(q)->>'session_id',to_jsonb(q)->>'seat_session_id') AS session_id
          FROM delivery_acceptance_queue q WHERE q.project_id=$1 AND q.delivery_id=$2 AND COALESCE(to_jsonb(q)->>'check_id','')<>'' ORDER BY q.check_id`,
          [input.projectId, input.deliveryId])).rows.map(r => `${r.check_id} → ${r.recipient}${r.session_id ? `（会话 ${String(r.session_id).slice(0, 8)}）` : ""}`);
        throw new DomainError("ACCEPTANCE_FLOW_DISPATCHED", seats.length
          ? `这份交付已由流转 ${proposal.flow_name} 派给席位：${seats.join("；")}。不另安排验收；要换人请改流转或等检查人记观察。`
          : `该 Task 固定在流转 ${proposal.flow_name} 上，交付由流转派给检查席位，不另安排验收。`);
      }
      if (proposal?.acceptance_target === "named_agent")
        throw new DomainError("ACCEPTANCE_NAMED_AGENT",
          `该 Task 由声明的业务身份 ${proposal.consumer || "（未写明）"} 直接验收，不经验收接力；不要安排接力，由该身份用 consumer observation 直接签署。`);
      if (task.version !== input.expectedTaskVersion) throw new DomainError("VERSION_CONFLICT", "Task changed", task.version);
      if (task.state === "done" || task.state === "cancelled") throw new DomainError("TASK_NOT_ACTIVE", "Task no longer accepts arrangements");
      const latest = required((await client.query("SELECT delivery_id,task_revision_id,run_id FROM delivery WHERE project_id=$1 AND task_id=$2 ORDER BY created_at DESC,delivery_id DESC LIMIT 1",
        [input.projectId, input.taskId])).rows[0] ?? null, "current Delivery");
      if (latest.delivery_id !== input.deliveryId || latest.task_revision_id !== task.current_revision_id)
        throw new DomainError("DELIVERY_CHANGED", "Only the current Task Delivery may be arranged");
      if (!input.supersedesRelayId && await hasCurrentAcceptanceScope(client,input))
        throw new DomainError("ACCEPTANCE_ALREADY_ASSIGNED", "This Delivery and acceptance scope already have a current arrangement");
      if (!proposal?.consumer || proposal.consumer !== input.recipientActorId ||
        proposal.acceptance_mode !== (input.mode === "human" ? "human_required" : "independent_agent"))
        throw new DomainError("CONSUMER_MISMATCH", "Recipient must match the Task's current declared consumer and mode");
      if (input.mode === "leader" && proposal.acceptance_target !== "leader" ||
        input.mode === "session" && proposal.acceptance_target && proposal.acceptance_target !== "business_session" ||
        input.mode === "human" && proposal.acceptance_target && proposal.acceptance_target !== "human")
        throw new DomainError("ACCEPTANCE_TARGET_MISMATCH", "Task does not permit this acceptance target");
      const leaderSession=await this.deps.leaderSession(input.projectId);
      if (input.mode === "leader" && (!leaderSession || leaderSession !== input.sessionId) ||
        input.mode === "session" && leaderSession === input.sessionId)
        throw new DomainError("LEADER_TARGET_MISMATCH", "Select the explicitly permitted Leader or an independent business Session");
      let thread: string | null = null;
      let roleId: string | null = null;
      if (input.mode !== "human") {
        if (!latest.run_id) throw new DomainError("AUTHOR_SESSION_UNVERIFIED", "Current Delivery has no bound author Run");
        const author=(await client.query("SELECT session_id FROM runtime_run WHERE project_id=$1 AND run_id=$2 AND task_id=$3",
          [input.projectId,latest.run_id,input.taskId])).rows[0];
        if (!author?.session_id || author.session_id === input.sessionId)
          throw new DomainError("INDEPENDENT_SESSION_REQUIRED", "Author and acceptance Session must be verified and distinct");
        const session = required((await client.query(`SELECT s.session_id,s.native_thread_id,s.state,s.role_id,
          EXISTS(SELECT 1 FROM role_session_binding b WHERE b.project_id=s.project_id AND b.session_id=s.session_id AND b.role_id::text=s.role_id) AS bound
          FROM runtime_session s WHERE s.project_id=$1 AND s.session_id=$2`, [input.projectId, input.sessionId])).rows[0] ?? null, "recipient Session");
        if (session.state !== "ready" || !session.native_thread_id || !session.bound)
          throw new DomainError("SESSION_NOT_READY", "Recipient must be a ready Role-bound Session");
        thread = session.native_thread_id;
        roleId = session.role_id;
        const bound = await this.deps.workflow.getRuntimeSession(principal,input.projectId,input.sessionId!);
        const problem = await this.deps.qualify({projectId:input.projectId,session:bound,taskId:input.taskId,taskRevisionId:task.current_revision_id,
          senderActorId:input.senderActorId!,receiverActorId:input.recipientActorId});
        if(problem)throw new DomainError(problem,"Recipient lacks the current native, CLI or message authorization");
      }
      if (!!input.supersedesRelayId !== !!input.expectedRelayVersion)
        throw new DomainError("INVALID_REASSIGNMENT", "Reassignment needs the exact earlier arrangement and version");
      if(input.supersedesRelayId){
        const earlier=required((await client.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$2 FOR UPDATE",
          [input.projectId,input.supersedesRelayId])).rows[0]??null,"earlier arrangement");
        if(earlier.version!==input.expectedRelayVersion||earlier.delivery_id!==input.deliveryId||
          earlier.stage!==input.stage||earlier.scope_key!==input.scopeKey||earlier.state==='superseded')
          throw new DomainError("REASSIGNMENT_CHANGED","Earlier acceptance arrangement changed",earlier.version);
        if((await client.query("SELECT 1 FROM task_acceptance_human_read WHERE project_id=$1 AND relay_id=$2 UNION ALL SELECT 1 FROM task_acceptance_observation_link WHERE project_id=$1 AND relay_id=$2 LIMIT 1",
          [input.projectId,input.supersedesRelayId])).rows[0])
          throw new DomainError("ACCEPTANCE_IN_FLIGHT","Read or observed acceptance cannot be reassigned");
        if(earlier.message_id){
          const message=(await client.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2 FOR UPDATE",
            [input.projectId,earlier.message_id])).rows[0];
          if(message && !["queued","cancelled","failed"].includes(message.state))
            throw new DomainError("ACCEPTANCE_IN_FLIGHT","Started or unknown acceptance must settle before reassignment");
          if(message?.state==='queued')await cancelReassignedAcceptanceMessage(client,input.projectId,earlier.message_id);
        }
        await supersedeReassignedAcceptanceRelay(client,input.projectId,input.supersedesRelayId);
      }
      const inserted = await insertAcceptanceRelay(client,{projectId:input.projectId,relayId:input.relayId,operationId:input.operationId,
        requestHash:hash([principal.actorId,input]),taskId:input.taskId,taskRevisionId:task.current_revision_id,
        deliveryId:input.deliveryId,stage:input.stage,scopeKey:input.scopeKey,scopeDescription:input.scopeDescription,
        entrypoint:input.entrypoint,publicationRef:input.publicationRef,reason:input.reason,
        mode:input.mode,recipientActorId:input.recipientActorId,sessionId:input.sessionId,nativeThreadId:thread,roleId,
        senderActorId:input.senderActorId,messageId:input.messageId,messageOperationId:input.messageOperationId,
        arrangedBy:principal.actorId,supersedesRelayId:input.supersedesRelayId??null});
      await client.query("COMMIT");
      return row(inserted);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async list(projectId: string, taskId: string): Promise<unknown[]> {
    const result = await this.deps.pool.query(`SELECT a.*,m.state AS message_state,m.blocked_reason AS message_blocked_reason,${ONLY_READS_SQL} AS only_reads,
      p.state AS processing_state,p.native_turn_id,rr.actor_id AS read_actor_id,
      hr.read_at AS human_read_at,l.evidence_level,
      o.result AS observation_result,o.observer AS observation_actor_id,o.observation_id,l.operation_id AS observation_operation_id,
      (SELECT r.session_id FROM delivery d JOIN runtime_run r
        ON r.project_id=d.project_id AND r.run_id=d.run_id
        WHERE d.project_id=a.project_id AND d.delivery_id=a.delivery_id LIMIT 1) AS author_session_id
      FROM task_acceptance_relay a
      LEFT JOIN session_message m ON m.project_id=a.project_id AND m.message_id=a.message_id
      LEFT JOIN session_message_processing p ON p.project_id=m.project_id AND p.message_id=m.message_id
      LEFT JOIN session_message_read_receipt rr ON rr.project_id=m.project_id AND rr.message_id=m.message_id
        AND rr.actor_id=a.recipient_actor_id
      LEFT JOIN task_acceptance_human_read hr ON hr.project_id=a.project_id AND hr.relay_id=a.relay_id
      LEFT JOIN task_acceptance_observation_link l ON l.project_id=a.project_id AND l.relay_id=a.relay_id
      LEFT JOIN consumer_observation o ON o.project_id=l.project_id AND o.observation_id=l.observation_id
      WHERE a.project_id=$1 AND a.task_id=$2 ORDER BY a.created_at DESC,a.relay_id DESC LIMIT 50`, [projectId,taskId]);
    return result.rows.map(r => ({ ...row(r), messageState:r.message_state ?? null, messageBlockedReason:whileReadOnly(r.message_blocked_reason as string | null, r.only_reads === true) ?? null,
      processingState:r.processing_state ?? null, nativeTurnId:r.native_turn_id ?? null,
      readActorId:r.read_actor_id ?? null, humanReadAt:r.human_read_at ? new Date(r.human_read_at).toISOString() : null,
      observationId:r.observation_id ?? null, observationOperationId:r.observation_operation_id ?? null,
      observationResult:r.observation_result ?? null,
      observationActorId:r.observation_actor_id ?? null, evidenceLevel:r.evidence_level ?? null,
      independenceEvidence:r.mode === "human" ? "human_credential" :
        r.session_id && r.author_session_id && r.session_id !== r.author_session_id
          ? "distinct_runtime_session" : "unverified" }));
  }

  async mine(principal: Principal, projectId: string): Promise<unknown[]> {
    if (!isProjectMember(principal, projectId))
      throw new DomainError("FORBIDDEN", "Project read authority required");
    if (!mayRespondAsHuman(principal, projectId)) return [];
    const result = await this.deps.pool.query(`SELECT a.project_id,a.relay_id,a.task_id,a.task_revision_id,a.delivery_id,a.version,
      a.stage,a.scope_key,a.scope_description,a.entrypoint,a.publication_ref,a.created_at,
      hr.read_at,l.observation_id
      FROM task_acceptance_relay a
      JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id AND t.current_revision_id=a.task_revision_id
      LEFT JOIN task_acceptance_human_read hr ON hr.project_id=a.project_id AND hr.relay_id=a.relay_id
      LEFT JOIN task_acceptance_observation_link l ON l.project_id=a.project_id AND l.relay_id=a.relay_id
      WHERE a.project_id=$1 AND a.mode='human' AND t.state NOT IN ('done','cancelled') AND a.recipient_actor_id=$2
        AND a.state NOT IN ('superseded','released')
        AND NOT EXISTS (
          SELECT 1 FROM consumer_observation o
          WHERE o.project_id=a.project_id AND o.observation_id=l.observation_id
            AND o.task_id=a.task_id AND o.delivery_id=a.delivery_id
            AND o.observer=a.recipient_actor_id AND o.observer_kind='human' AND o.result='used'
        )
      ORDER BY a.created_at DESC,a.relay_id DESC LIMIT 100`,[projectId,principal.actorId]);
    return result.rows.map(r=>({projectId:r.project_id,relayId:r.relay_id,taskId:r.task_id,
      taskRevisionId:r.task_revision_id,deliveryId:r.delivery_id,stage:r.stage,scopeKey:r.scope_key,
      scopeDescription:r.scope_description,entrypoint:r.entrypoint,publicationRef:r.publication_ref,version:r.version,
      createdAt:new Date(r.created_at).toISOString(),readAt:r.read_at ? new Date(r.read_at).toISOString() : null,
      observationId:r.observation_id ?? null}));
  }

  /**
   * Deliveries this identity still has to use. Ordinary items share `judgeMyDelivery` with the workbench; this query also
   * reports when a legacy or claimed queue consumer needs to record use again. `readiness` says whether the declared
   * acceptance precondition (release, migration, ...) is marked met for the current delivery.
   */
  async mineDirect(principal: Principal, projectId: string): Promise<{ items: unknown[]; complete: boolean; tasksRead: number }> {
    if (!isProjectMember(principal, projectId))
      throw new DomainError("FORBIDDEN", "Project read authority required");
    if (!hasPermission(principal, projectId, "task")) return { items: [], complete: true, tasksRead: 0 };
    const maxPages = 40;
    let tasks: LeaderWorkTask[] = [], complete = false;
    // A write between two pages changes the snapshot; read again from the first page once, as the workbench does.
    for (let attempt = 0; attempt < 3 && !complete; attempt++) {
      tasks = []; let cursor: string | undefined, sequence: number | null = null, changed = false;
      for (let pages = 0; pages < maxPages; pages++) {
        // A write between two pages makes the index refuse the cursor (WORK_INDEX_CHANGED): read again from the first page.
        let page: Awaited<ReturnType<typeof readLeaderWorkTasks>>;
        try { page = await readLeaderWorkTasks(this.deps.pool, projectId, { view: "tasks", limit: 50, includeClosed: false, ...(cursor ? { cursor } : {}) }); }
        catch (error) {
          if ((error as { code?: string }).code === "WORK_INDEX_CHANGED" && cursor) { changed = true; break; }
          throw error;
        }
        if (sequence !== null && page.changeSequence !== sequence) { changed = true; break; }
        sequence = page.changeSequence; tasks.push(...page.items.filter(item => item.kind === "task"));
        if (!page.nextCursor) { complete = page.partial !== true; break; }
        cursor = page.nextCursor;
      }
      if (!changed) break;
    }
    const items: unknown[] = [];
    for (const task of tasks) {
      const item = await this.directItem(principal, projectId, task);
      if (item) items.push(item);
    }
    return { items, complete, tasksRead: tasks.length };
  }

  async directForTask(principal: Principal, projectId: string, taskId: string) {
    if (!hasPermission(principal, projectId, "task")) return null;
    const task = await readLeaderWorkTask(this.deps.pool, projectId, taskId);
    return task ? this.directItem(principal, projectId, task) : null;
  }

  private async directItem(principal: Principal, projectId: string, task: LeaderWorkTask) {
    const convention = task.acceptanceConvention;
    if (convention?.acceptanceTarget === "human" && principal.identityKind !== "human") return null;
    const readiness = convention?.readiness ?? "ready";
    const resignRequired = task.delivery?.resignConsumer === principal.actorId && readiness === "ready";
    const judgement = judgeMyDelivery(task, principal.actorId, principal.identityKind === "human");
    if (!resignRequired && (judgement.kind === "none" || judgement.kind === "used" || judgement.kind === "failed")) return null;
    const delivery = task.delivery!;
    let last: "used" | "notUsed" | null = resignRequired ? "used" : judgement.kind === "waiting" ? judgement.last : null;
    let othersObserved = resignRequired;
    if (!resignRequired && judgement.kind === "check-own") {
      // Someone else observed last: my own latest observation of this delivery decides.
      const mine = (await this.deps.pool.query(`SELECT result FROM consumer_observation WHERE project_id=$1 AND delivery_id=$2
        AND observer=$3 ORDER BY created_at DESC,sequence DESC LIMIT 1`, [projectId, delivery.deliveryId, principal.actorId])).rows[0];
      if (mine?.result === "used" || mine?.result === "failed") return null;
      othersObserved = true; last = mine ? "notUsed" : null;
    }
    const method = await this.methodGuidance(projectId, task.taskId, delivery.taskRevisionId, delivery.deliveryId, null).catch(error => {
      const wrong = configurationWrong(error);
      return wrong && { name: null, guidance: `这一类事的方法现在读不到：${wrong.words}改好以后再读一次。` };
    });
    const parts = await this.pieces(projectId, task.taskId, delivery.deliveryId);
    const directTarget = !convention?.acceptanceTarget || convention.acceptanceTarget === "named_agent";
    const step = task.flowSteps?.find(item => item.actorId === principal.actorId && item.state !== "passed");
    const observation = directTarget && principal.identityKind !== "human" && task.taskState === "in_progress" && readiness === "ready"
      ? await this.directObservation(principal, projectId, task.taskId, delivery, step?.verdict === true) : null;
    return { projectId, taskId: task.taskId, title: task.title, taskKind: task.taskKind, taskState: task.taskState,
      deliveryId: delivery.deliveryId, taskRevisionId: delivery.taskRevisionId, useRequired: delivery.useRequired,
      acceptanceTarget: convention?.acceptanceTarget ?? null, acceptancePrecondition: convention?.acceptancePrecondition ?? null,
      readiness, last, othersObserved, ...(step ? { flowStep: { checkId: step.checkId, verdict: step.verdict } } : {}), ...(resignRequired ? {
        resignRequired: true,
        nextAction: "请重新核对这份交付并记录使用结果。你上次签过已使用，但最近一条观察来自另一位观察者。",
      } : {}), ...(observation ? { observation } : {}),
      ...(parts ? { parts } : {}),
      ...(method ? { ...(method.name && { method: method.name }), methodGuidance: method.guidance } : {}) };
  }

  private async directObservation(principal: Principal, projectId: string, taskId: string,
    delivery: NonNullable<LeaderWorkTask["delivery"]>, verdict: boolean) {
    const { rowCount } = await this.deps.pool.query(`SELECT 1 FROM task t
      JOIN delivery d ON d.project_id=t.project_id AND d.task_id=t.task_id AND d.task_revision_id=t.current_revision_id
      WHERE t.project_id=$1 AND t.task_id=$2 AND d.delivery_id=$3 AND d.submitted_by_actor_id<>$4
        AND t.state='in_progress'`, [projectId, taskId, delivery.deliveryId, principal.actorId]);
    if (!rowCount) return null;
    const fixed = await this.deps.workflow.getTaskRevision(principal, projectId, taskId, delivery.taskRevisionId);
    if (fixed.acceptancePurpose !== undefined) return null; // Includes legacy human policies without an explicit target.
    const count = acceptanceConditions(fixed.revision.acceptance).length;
    return { type: "observation.record", observer: principal.actorId, observerKind: "agent",
      // A Flow's review step is settled by a verdict, and each one goes with one result; the verdict is its record, so a checklist is optional.
      ...(verdict ? { verdict: { required: true, result: flowVerdictResult } } : {}),
      // A check's `used` must name every condition (notChecked only for what the merge or a release has to show); a list is never wrong with the other results.
      conditionResults: verdict ? { required: false, count, note: `判词步可以不写逐条结果；要写就按编号写全 ${count} 条，每条 passed、failed 或 notChecked。` }
        : { required: true, count },
      omit: ["acceptanceBaseline", "opinionBaseline"] };
  }

  /** Capacity is a snapshot of persisted obligations. It does not claim native writer ownership. */
  async capacity(principal: Principal, projectId: string, context?: MessageTaskContext): Promise<unknown[]> {
    if (!isProjectMember(principal, projectId))
      throw new DomainError("FORBIDDEN", "Project read authority required");
    const leaderSession = await this.deps.leaderSession(projectId);
    const result = await this.deps.pool.query(`SELECT s.session_id,s.role_id,s.actor_id,s.cwd,s.state,s.native_thread_id,
      p.tenure,
      (SELECT count(*)::int FROM runtime_run r WHERE r.project_id=s.project_id AND r.session_id=s.session_id
        AND r.state IN ('requested','dispatching','running','unknown')) AS active_runs,
      (SELECT count(*)::int FROM session_message m WHERE m.project_id=s.project_id AND m.session_id=s.session_id
        AND m.state IN ('queued','processing','unknown')) AS pending_messages,
      (SELECT count(*)::int FROM resident_queue_entry e WHERE e.project_id=s.project_id AND e.session_id=s.session_id
        AND e.state<>'released') AS queue_entries,
      (SELECT count(*)::int FROM task_session_assignment a JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
        WHERE a.project_id=s.project_id AND a.target_kind='owned' AND a.target_id=s.session_id
          AND a.state<>'released' AND t.state NOT IN ('done','cancelled')
          -- An assignment the Session line wrote before the Task started is the line's, not an unfinished arrangement.
          AND NOT EXISTS(SELECT 1 FROM session_line_entry le WHERE le.project_id=a.project_id AND le.task_id=a.task_id
            AND le.state IN ('queued','suspended','starting'))) AS open_assignments,
      (SELECT count(*)::int FROM session_line_entry le WHERE le.project_id=s.project_id AND le.session_id=s.session_id
        AND le.state IN ('queued','suspended')) AS line_queued,
      (SELECT count(*)::int FROM session_line_entry le WHERE le.project_id=s.project_id AND le.session_id=s.session_id
        AND le.state='starting') AS line_starting,
      (SELECT count(*)::int FROM task_acceptance_relay a WHERE a.project_id=s.project_id AND a.session_id=s.session_id
        AND a.state NOT IN ('superseded','released') AND NOT EXISTS (
          SELECT 1 FROM task_acceptance_observation_link l WHERE l.project_id=a.project_id AND l.relay_id=a.relay_id
        ) AND NOT EXISTS (
          SELECT 1 FROM session_message tm WHERE tm.project_id=a.project_id AND tm.message_id=a.message_id
            AND tm.state IN ('failed','cancelled')
        )) AS open_acceptance
      FROM runtime_session s LEFT JOIN session_profile p ON p.project_id=s.project_id
        AND p.target_kind='owned' AND p.target_id=s.session_id
      WHERE s.project_id=$1 AND s.state<>'closed' AND ${teamRoleSql("$1", "s.role_id")} ORDER BY s.role_id,s.session_id LIMIT 200`,[projectId]);
    const capacity: AcceptanceCapacityView[] = [];
    for (const r of result.rows) {
      const persistedWorkIdle = r.state === "ready" && !!r.native_thread_id &&
        [r.active_runs,r.pending_messages,r.queue_entries,r.open_assignments,r.open_acceptance,r.line_starting]
          .every((n:number) => n === 0);
      let missingCapabilities: string[] = [];
      if (r.state === "ready" && r.native_thread_id) {
        try {
          const session = await this.deps.workflow.getRuntimeSession(principal, projectId, r.session_id);
          // An arrangement names the Session's CLI-bound identity, not the Session creator (runtime_session.actor_id);
          // with no binding the creator is kept, so RECIPIENT_BINDING_MISSING is still reported for real.
          const receiverActorId = await this.deps.boundRecipient?.(projectId, session) ?? r.actor_id;
          missingCapabilities = await this.deps.capabilities({ projectId, session, ...context,
            senderActorId: principal.actorId, receiverActorId });
        } catch {
          missingCapabilities = ["SESSION_READBACK_FAILED"];
        }
      } else {
        missingCapabilities = ["SESSION_NOT_READY"];
      }
      capacity.push({ sessionId:r.session_id, roleId:r.role_id, sessionActorId:r.actor_id, cwd:r.cwd,
        state:r.state, nativeThreadId:r.native_thread_id, tenure:r.tenure ?? "unknown",
        isLeader:r.session_id === leaderSession,
        activeRuns:r.active_runs, pendingMessages:r.pending_messages, queueEntries:r.queue_entries,
        openAssignments:r.open_assignments, openAcceptance:r.open_acceptance,
        lineQueued:r.line_queued, lineStarting:r.line_starting,
        persistedWorkIdle, missingCapabilities,
        readyForAcceptance:persistedWorkIdle && missingCapabilities.length === 0 });
    }
    return capacity;
  }

  async humanRead(principal: Principal, projectId: string, taskId: string, relayId: string, operationId: string,
    expectedVersion: number, evidence: string): Promise<void> {
    if (principal.identityKind !== "human" || !isProjectMember(principal, projectId))
      throw new DomainError("TRUSTED_HUMAN_REQUIRED","Human recipient credential required");
    const client=await this.deps.pool.connect();
    try {
      await client.query("BEGIN");
      const item=required((await client.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$2 FOR UPDATE",
        [projectId,relayId])).rows[0]??null,"acceptance arrangement");
      if(item.task_id!==taskId)throw new DomainError("TARGET_MISMATCH","Arrangement belongs to another Task");
      const prior=(await client.query("SELECT * FROM task_acceptance_human_read WHERE project_id=$1 AND relay_id=$2",
        [projectId,relayId])).rows[0];
      if(prior){
        if(prior.operation_id!==operationId || prior.actor_id!==principal.actorId || prior.evidence!==evidence)
          throw new DomainError("OPERATION_REUSED","Human read has a different fixed operation");
      }else{
        if(item.mode!=="human" || item.recipient_actor_id!==principal.actorId || item.state!=="pending" ||
          item.version!==expectedVersion)throw new DomainError("ACCEPTANCE_CHANGED","Human acceptance arrangement changed",item.version);
        if(!await this.current(row(item)) || !await this.publicationReady(row(item)))
          throw new DomainError("ACCEPTANCE_NOT_READY","Current Delivery or publication is not ready for human review");
        await insertAcceptanceHumanRead(client,{projectId,relayId,operationId,actorId:principal.actorId,evidence});
        await bumpAcceptanceRelayVersion(client,projectId,relayId);
      }
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  /**
   * Release an effective arrangement that can no longer be satisfied: one that is blocked, or one whose recipient recorded something other than use
   * (the Delivery was checked again, by another arrangement, later). It needs review authority and a reason, which is kept. It is refused for the last
   * effective arrangement of the Delivery's stage (closure must still be governed by someone's recorded use), for one already satisfied (that is evidence,
   * not an obstacle) and while its message is already running.
   */
  async release(principal: Principal, input: AcceptanceReleaseInput): Promise<{ relayId: string; state: "released"; version: number }> {
    if (!hasDecisionAuthority(principal, input.projectId, "task"))
      throw new DomainError("FORBIDDEN", "Releasing an acceptance arrangement requires project review authority");
    const client = await this.deps.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [input.projectId]);
      await client.query("SELECT task_id FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE", [input.projectId, input.taskId]);
      const prior = (await client.query("SELECT * FROM task_acceptance_relay_release WHERE project_id=$1 AND operation_id=$2", [input.projectId, input.operationId])).rows[0];
      if (prior) {
        if (prior.relay_id !== input.relayId || prior.actor_id !== principal.actorId || prior.reason !== input.reason)
          throw new DomainError("OPERATION_REUSED", "This operation released another arrangement or with another reason");
        await client.query("COMMIT");
        return { relayId: input.relayId, state: "released", version: Number(prior.from_version) + 1 };
      }
      const item = required((await client.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$2 FOR UPDATE", [input.projectId, input.relayId])).rows[0] ?? null, "acceptance arrangement");
      if (item.task_id !== input.taskId) throw new DomainError("TARGET_MISMATCH", "Arrangement belongs to another Task");
      if (item.version !== input.expectedVersion) throw new DomainError("ACCEPTANCE_CHANGED", "Acceptance arrangement changed", item.version);
      if (["superseded", "released"].includes(item.state)) throw new DomainError("ACCEPTANCE_NOT_EFFECTIVE", "This arrangement is already out of effect");
      const satisfied = (await client.query(`SELECT 1 FROM task_acceptance_observation_link l JOIN consumer_observation o ON o.project_id=l.project_id AND o.observation_id=l.observation_id
        WHERE l.project_id=$1 AND l.relay_id=$2 AND o.result='used' AND o.delivery_id=$3 AND o.observer=$4`, [input.projectId, input.relayId, item.delivery_id, item.recipient_actor_id])).rows[0];
      if (satisfied) throw new DomainError("ARRANGEMENT_SATISFIED", "An arrangement whose recipient recorded use is evidence and is not released");
      const others = (await client.query(`SELECT 1 FROM task_acceptance_relay WHERE project_id=$1 AND task_id=$2 AND delivery_id=$3 AND stage=$4 AND relay_id<>$5
        AND state NOT IN ('superseded','released') LIMIT 1`, [input.projectId, input.taskId, item.delivery_id, item.stage, input.relayId])).rows[0];
      if (!others) throw new DomainError("LAST_ARRANGEMENT", "The last effective arrangement of this stage cannot be released: closure still needs a recorded use");
      if (item.message_id) {
        const message = (await client.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2 FOR UPDATE", [input.projectId, item.message_id])).rows[0];
        // Settled: nothing more will happen to the message (queued and blocked are cancelled below; cancelled and failed are over; replied and completed_without_reply
        // were handled, which is the state of a stuck arrangement whose message was answered, as dcd01bb1's was). Anything still moving (processing, unknown, manual_pending) must settle first.
        if (message && !["queued", "cancelled", "failed", "blocked", "replied", "completed_without_reply"].includes(message.state))
          throw new DomainError("ACCEPTANCE_IN_FLIGHT", "A started or unknown acceptance message must settle before the arrangement is released");
        if (message && ["queued", "blocked"].includes(message.state))
          await cancelReleasedAcceptanceMessage(client, input.projectId, item.message_id);
      }
      await releaseAcceptanceRelay(client, input.projectId, input.relayId, `Released: ${input.reason}`.slice(0, 4000));
      await insertAcceptanceRelayRelease(client, { projectId: input.projectId, relayId: input.relayId, operationId: input.operationId,
        actorId: principal.actorId, reason: input.reason, fromState: item.state, fromVersion: item.version });
      await client.query("COMMIT");
      return { relayId: input.relayId, state: "released", version: item.version + 1 };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  /** Links an existing workflow observation; the actor credential and saved native Turn are distinct evidence. */
  async linkObservation(principal: Principal, projectId: string, taskId: string, relayId: string, observationId: string,
    operationId: string, expectedVersion: number): Promise<void> {
    if(!isProjectMember(principal,projectId))
      throw new DomainError("FORBIDDEN","Project read authority required");
    const client=await this.deps.pool.connect();
    try{
      await client.query("BEGIN");
      const item=required((await client.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$2 FOR UPDATE",
        [projectId,relayId])).rows[0]??null,"acceptance arrangement");
      if(item.task_id!==taskId)throw new DomainError("TARGET_MISMATCH","Arrangement belongs to another Task");
      const prior=(await client.query("SELECT * FROM task_acceptance_observation_link WHERE project_id=$1 AND relay_id=$2",
        [projectId,relayId])).rows[0];
      if(prior){
        if(prior.observation_id!==observationId||prior.operation_id!==operationId||prior.actor_id!==principal.actorId)
          throw new DomainError("OPERATION_REUSED","Observation link has a different fixed operation");
      }else{
        if(!hasPermission(principal,projectId,"task"))
          throw new DomainError("FORBIDDEN","关联使用观察需要当前项目的任务写权限。");
        if(item.version!==expectedVersion||!['pending','linked'].includes(item.state)||
          item.recipient_actor_id!==principal.actorId)
          throw new DomainError("ACCEPTANCE_CHANGED","Current acceptance recipient or version changed",item.version);
        if(!await this.current(row(item)) || !await this.publicationReady(row(item)))
          throw new DomainError("ACCEPTANCE_NOT_READY","Current Delivery or publication changed");
        // "Earlier than the arrangement" is decided by PostgreSQL on the stored timestamptz values, at their full (microsecond) precision. The node driver turns a
        // timestamptz into a JavaScript Date, which holds milliseconds only: comparing those would let an observation 1 to 999 microseconds older than the arrangement
        // pass as "not older" (defect ba59825a; the first fix, which compared milliseconds, still had this). Equal instants are not earlier and are accepted:
        // one arrangement links one observation, so there is no tie to break between candidates.
        const observation=required((await client.query(`SELECT o.*,
            o.created_at < (SELECT r.created_at FROM task_acceptance_relay r WHERE r.project_id=o.project_id AND r.relay_id=$3) AS earlier_than_arrangement
          FROM consumer_observation o WHERE o.project_id=$1 AND o.observation_id=$2`,[projectId,observationId,relayId])).rows[0]??null,"consumer observation");
        if(observation.task_id!==item.task_id||observation.delivery_id!==item.delivery_id||
          observation.observer!==principal.actorId||observation.actor_id!==principal.actorId||
          observation.earlier_than_arrangement)
          throw new DomainError("OBSERVATION_MISMATCH","Observation does not belong to this recipient, Delivery and arrangement");
        if(item.mode==='human'){
          if(principal.identityKind!=="human"||observation.observer_kind!=="human"||
            !(await client.query("SELECT 1 FROM task_acceptance_human_read WHERE project_id=$1 AND relay_id=$2",[projectId,relayId])).rows[0])
            throw new DomainError("HUMAN_READ_REQUIRED","Human recipient must read this arrangement first");
        }else{
          if(principal.identityKind==="human"||observation.observer_kind!=="agent")
            throw new DomainError("AGENT_OBSERVER_REQUIRED","Agent recipient credential required");
          const process=(await client.query(`SELECT p.state,p.native_turn_id,p.session_id,
            rr.actor_id,o.created_at>=rr.recorded_at AS after_read
            FROM session_message_processing p
            LEFT JOIN session_message_read_receipt rr ON rr.project_id=p.project_id AND rr.message_id=p.message_id
              AND rr.actor_id=$3 JOIN consumer_observation o ON o.project_id=p.project_id AND o.observation_id=$4
            WHERE p.project_id=$1 AND p.message_id=$2`,
            [projectId,item.message_id,principal.actorId,observationId])).rows[0];
          const problem=observationLinkProblem(process?{state:process.state,nativeTurnId:process.native_turn_id,
            sessionId:process.session_id,readReceiptActorId:process.actor_id,afterRead:!!process.after_read}:undefined,item.session_id);
          if(problem)throw problem;
        }
        await insertAcceptanceObservationLink(client,{projectId,relayId,observationId,operationId,actorId:principal.actorId,
          evidenceLevel:item.mode==='human'?'human_credential':'actor_message_turn'});
        await bumpAcceptanceRelayVersion(client,projectId,relayId);
      }
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async retirementStatus(principal: Principal, projectId: string, sessionId: string): Promise<unknown> {
    if(!isProjectMember(principal,projectId))
      throw new DomainError("FORBIDDEN","Project read authority required");
    const result=await this.deps.pool.query(`SELECT s.session_id,s.role_id,s.cwd,s.version,s.state,
      s.native_thread_id,s.close_operation_id,s.close_verified_at,p.tenure,
      (SELECT (e.detail LIKE 'native_absent:%') FROM runtime_record_event e WHERE e.project_id=s.project_id AND e.session_id=s.session_id
        AND e.kind='session.closed' ORDER BY e.sequence DESC LIMIT 1) AS closed_native_absent,
      (SELECT count(*)::int FROM runtime_run r WHERE r.project_id=s.project_id AND r.session_id=s.session_id
        AND r.state IN ('requested','dispatching','running','unknown')) AS active_runs,
      (SELECT count(*)::int FROM session_message m WHERE m.project_id=s.project_id AND m.session_id=s.session_id
        AND m.state IN ('queued','processing','unknown')) AS pending_messages,
      (SELECT count(*)::int FROM resident_queue_entry e WHERE e.project_id=s.project_id AND e.session_id=s.session_id
        AND e.state<>'released') AS queue_entries,
      (SELECT count(*)::int FROM task_session_assignment a JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
        WHERE a.project_id=s.project_id AND a.target_kind='owned' AND a.target_id=s.session_id
          AND a.state<>'released' AND t.state NOT IN ('done','cancelled')) AS open_assignments,
      (SELECT count(*)::int FROM task_acceptance_relay a WHERE a.project_id=s.project_id AND a.session_id=s.session_id
        AND a.state NOT IN ('superseded','released') AND NOT EXISTS (
          SELECT 1 FROM task_acceptance_observation_link l WHERE l.project_id=a.project_id AND l.relay_id=a.relay_id
        ) AND NOT EXISTS (
          SELECT 1 FROM session_message tm WHERE tm.project_id=a.project_id AND tm.message_id=a.message_id
            AND tm.state IN ('failed','cancelled')
        )) AS open_acceptance,
      (SELECT row_to_json(d) FROM (SELECT decision_id,close_operation_id,expected_session_version,actor_id,
        reason,handoff_evidence,created_at FROM session_retirement_decision d WHERE d.project_id=s.project_id
        AND d.session_id=s.session_id ORDER BY d.created_at DESC LIMIT 1) d) AS decision
      FROM runtime_session s LEFT JOIN session_profile p ON p.project_id=s.project_id AND p.target_kind='owned'
        AND p.target_id=s.session_id WHERE s.project_id=$1 AND s.session_id=$2`,[projectId,sessionId]);
    const x=required(result.rows[0]??null,"Session");
    const blockers={activeRuns:x.active_runs,pendingMessages:x.pending_messages,queueEntries:x.queue_entries,
      openAssignments:x.open_assignments,openAcceptance:x.open_acceptance};
    const idle=Object.values(blockers).every(value=>value===0);
    return {sessionId:x.session_id,roleId:x.role_id,cwd:x.cwd,version:x.version,state:x.state,
      nativeThreadId:x.native_thread_id,tenure:x.tenure??"unknown",closeOperationId:x.close_operation_id,
      closeVerifiedAt:x.close_verified_at ? new Date(x.close_verified_at).toISOString() : null,
      // A close verified by "the native side has no such thread" is not an archive: the two are told apart here (and in the event text).
      closeBasis:!x.close_verified_at ? null : x.closed_native_absent ? "native_absent" : "archived",
      nativeArchiveVerified:!!x.close_verified_at && !x.closed_native_absent,
      blockers,
      nextAction:x.state==="closed" ? (x.closed_native_absent ? "closed because the native thread no longer exists (not archived); keep history and dependent resources"
          : "closed and native archive verified; keep history and dependent resources")
        :x.state==="closing" ? "closing; reconcile the original close operation before retrying archive"
        :!idle ? "settle the listed Run, message, queue, assignment or acceptance responsibility first"
        :x.tenure!=="temporary" ? "resident or unknown tenure stays reusable; retirement is not automatic"
        :x.decision ? "approved; submit runtime.session.close with the recorded close operation"
        :"record an exact retirement decision with handoff evidence before close",
      decision:x.decision??null};
  }

  async approveRetirement(principal: Principal, input: {projectId:string;sessionId:string;decisionId:string;
    closeOperationId:string;expectedSessionVersion:number;reason:string;handoffEvidence:string}): Promise<unknown> {
    if(!hasDecisionAuthority(principal,input.projectId,"session"))
      throw new DomainError("FORBIDDEN","Session retirement needs project review authority");
    const client=await this.deps.pool.connect();
    try{
      await client.query("BEGIN");
      const prior=(await client.query("SELECT * FROM session_retirement_decision WHERE project_id=$1 AND decision_id=$2",
        [input.projectId,input.decisionId])).rows[0];
      const requestHash=hash([principal.actorId,input]);
      if(prior){
        if(prior.request_hash!==requestHash)throw new DomainError("OPERATION_REUSED","Retirement decision changed");
      }else{
        const s=required((await client.query(`SELECT s.*,p.tenure FROM runtime_session s
          LEFT JOIN session_profile p ON p.project_id=s.project_id AND p.target_kind='owned' AND p.target_id=s.session_id
          WHERE s.project_id=$1 AND s.session_id=$2 FOR UPDATE OF s`,[input.projectId,input.sessionId])).rows[0]??null,"Session");
        if(s.version!==input.expectedSessionVersion||s.state!=="ready"||!s.native_thread_id||s.tenure!=="temporary")
          throw new DomainError("RETIREMENT_CHANGED","Only a current ready temporary Session can be approved",s.version);
        const pending=await client.query(`SELECT
          EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=$1 AND r.session_id=$2 AND r.state IN ('requested','dispatching','running','unknown'))
          OR EXISTS(SELECT 1 FROM session_message m WHERE m.project_id=$1 AND m.session_id=$2 AND m.state IN ('queued','processing','unknown'))
          OR EXISTS(SELECT 1 FROM resident_queue_entry e WHERE e.project_id=$1 AND e.session_id=$2 AND e.state<>'released')
          OR EXISTS(SELECT 1 FROM task_session_assignment a JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
            WHERE a.project_id=$1 AND a.target_kind='owned' AND a.target_id=$2 AND a.state<>'released'
              AND t.state NOT IN ('done','cancelled'))
          OR EXISTS(SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=$1 AND a.session_id=$2
            AND a.state NOT IN ('superseded','released') AND NOT EXISTS(
              SELECT 1 FROM task_acceptance_observation_link l WHERE l.project_id=a.project_id AND l.relay_id=a.relay_id)
            AND NOT EXISTS(
              SELECT 1 FROM session_message tm WHERE tm.project_id=a.project_id AND tm.message_id=a.message_id
                AND tm.state IN ('failed','cancelled')))
          AS blocked`,[input.projectId,input.sessionId]);
        if(pending.rows[0]?.blocked)throw new DomainError("RETIREMENT_BLOCKED","Session still has active or unhanded work");
        await insertSessionRetirementDecision(client,{projectId:input.projectId,decisionId:input.decisionId,sessionId:input.sessionId,
          closeOperationId:input.closeOperationId,requestHash,expectedSessionVersion:input.expectedSessionVersion,
          actorId:principal.actorId,reason:input.reason,handoffEvidence:input.handoffEvidence,roleId:s.role_id,nativeThreadId:s.native_thread_id});
      }
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
    return this.retirementStatus(principal,input.projectId,input.sessionId);
  }

  async tick(projectIds: string[]): Promise<void> {
    if (!this.deps.canWrite()) return;
    for (const projectId of projectIds) {
      const active = await this.deps.pool.query(`SELECT a.*,m.state AS message_state
        FROM task_acceptance_relay a LEFT JOIN session_message m
          ON m.project_id=a.project_id AND m.message_id=a.message_id
        WHERE a.project_id=$1 AND (a.state='pending' OR
          (a.state='linked' AND m.state IN ('failed','cancelled')) OR
          (a.state='blocked' AND a.blocked_reason='MESSAGE_BINDING_CHANGED'))
        ORDER BY a.created_at,a.relay_id LIMIT 30`, [projectId]);
      let firstError: unknown = null;
      for (const value of active.rows) {
        try {
          const item = row(value);
          // Human work has no message to cancel; a changed Delivery or Task revision still retires it.
          if (!await this.current(item)) { await this.setState(item,"superseded","Current Delivery or Task revision changed"); continue; }
          if (value.message_state === "failed" || value.message_state === "cancelled") {
            await this.setState(item,"blocked",`ACCEPTANCE_MESSAGE_${String(value.message_state).toUpperCase()}`);
            continue;
          }
          if (item.mode === "human" || item.state === "linked") continue;
          await this.dispatch(item);
        } catch (error) {
          firstError ??= error;
        }
      }
      if (firstError) throw firstError;
    }
  }

  private async dispatch(item: AcceptanceRelayRecord): Promise<void> {
    if (item.mode === "human" || !item.sessionId || !item.senderActorId || !item.messageId || !item.messageOperationId) return;
    // A relay blocked only by MESSAGE_BINDING_CHANGED is looked at again (the rule changed); while it still cannot link
    // it stays exactly as it is — no new reason, no version bump on every tick.
    const retry = item.state === "blocked";
    const hold = (reason: string) => retry ? Promise.resolve() : this.note(item,reason);
    const current = await this.current(item);
    if (!current) { await this.setState(item,"superseded","Current Delivery or Session binding changed"); return; }
    if(!await this.publicationReady(item)){await hold("PUBLICATION_PENDING");return;}
    const principals = await this.deps.principals();
    const sender = principals.find(p => p.actorId === item.senderActorId && hasPermission(p,item.projectId,"session") &&
      mayAccessSession(p,item.projectId,item.sessionId!));
    if (!sender) { await hold("SENDER_UNAVAILABLE"); return; }
    const session = await this.deps.workflow.getRuntimeSession(sender,item.projectId,item.sessionId);
    const problem = await this.deps.qualify({projectId:item.projectId,session,taskId:item.taskId,taskRevisionId:item.taskRevisionId,senderActorId:item.senderActorId,receiverActorId:item.recipientActorId});
    if (problem) { await hold(problem); return; }
    let operation = await this.deps.workflow.getOperation(sender,item.projectId,item.messageOperationId);
    if (!operation) {
      let method = "";
      try { const value = await this.methodGuidance(item.projectId,item.taskId,item.taskRevisionId,item.deliveryId,item.roleId); if (value) method = `\n这一类事的方法：${value.guidance}`; }
      catch (error) {
        // The message goes out once. While the configuration that says where the page is kept is wrong, it waits, and does not go out without saying anything about it.
        const wrong = configurationWrong(error);
        if (wrong) { await hold(wrong.code); return; }
      }
      const command = {type:"session.message.post" as const,projectId:item.projectId,operationId:item.messageOperationId,
        messageId:item.messageId,target:{kind:"owned" as const,sessionId:item.sessionId},
        context:{taskId:item.taskId,taskRevisionId:item.taskRevisionId},
        content:messageContent(item,await this.piecesInWords(item.projectId,item.taskId,item.deliveryId))+(await this.recordedAfterRun(item)?`\n${lateRecordAcceptanceNote}`:"")+method};
      try { await this.deps.workflow.execute(sender,command); } catch { /* Preserve the original ID until journal readback. */ }
      operation = await this.deps.workflow.getOperation(sender,item.projectId,item.messageOperationId);
    }
    if (!operation) { await hold("MESSAGE_POST_UNCONFIRMED"); return; }
    let messageId = item.messageId;
    if (operation.result.status !== "applied") {
      if (!retry) await this.setState(item,"blocked",`MESSAGE_POST_${operation.result.status}`);
      return;
    }
    if (operation.result.entityId !== item.messageId) {
      // The reserved operation ID was used, and applied, for a message with ANOTHER message ID (for example a Leader who posted the arrangement's message
      // with the reserved operation ID but a message ID of its own). That used to be blocked as the unexplained "MESSAGE_POST_applied", and the message
      // sat at the head of the Session's queue (defect 0fd4a99b). If the message that operation created is the one the arrangement asks for — the same
      // sender, Session and Task revision, written under the reserved operation ID — the arrangement is bound to it; anything else says what happened.
      const created = typeof operation.result.entityId === "string" ? await this.deps.messages.get(item.projectId, operation.result.entityId).catch(() => null) : null;
      const same = !!created && created.operationId === item.messageOperationId && created.senderActorId === item.senderActorId &&
        created.target.kind === "owned" && created.target.sessionId === item.sessionId &&
        created.context?.taskId === item.taskId && created.context?.taskRevisionId === item.taskRevisionId;
      if (!same) {
        if (!retry) await this.setState(item,"blocked",`MESSAGE_OPERATION_ID_USED_BY_ANOTHER_MESSAGE: operation ${item.messageOperationId} created ${String(operation.result.entityId).slice(0, 8)}, which is not this arrangement's message for ${item.messageId.slice(0, 8)}`);
        return;
      }
      messageId = operation.result.entityId as string;
      await this.write(item.projectId, async client => {
        await bindAcceptanceRelayMessage(client, item.projectId, item.relayId, messageId);
      });
    }
    const message = await this.deps.messages.get(item.projectId,messageId);
    if (message.state === "failed" || message.state === "cancelled") {
      await this.setState(item,"blocked",`ACCEPTANCE_MESSAGE_${message.state.toUpperCase()}`);
      return;
    }
    // The arrangement reserves the message ID and operation ID. What binds the saved message to it is who sent it, to
    // which Session, about which Task revision — not its wording. A message the arranging reviewer wrote with the
    // reserved IDs (for example a more detailed handoff than the template) is accepted and checked as saved; it is
    // never rewritten (the saved message itself is the record of what was said).
    if (message.operationId !== item.messageOperationId || message.senderActorId !== item.senderActorId ||
      message.target.kind !== "owned" || message.target.sessionId !== item.sessionId ||
      message.context?.taskId !== item.taskId || message.context?.taskRevisionId !== item.taskRevisionId)
      { if (!retry) await this.setState(item,"blocked","MESSAGE_BINDING_CHANGED"); return; }
    await this.setState(item,"linked",null);
  }

  /** Whether the relay's Delivery was recorded by its Run's recipient after the Run (213; false before that migration). */
  private async recordedAfterRun(item: AcceptanceRelayRecord): Promise<boolean> {
    const r = await this.deps.pool.query(`SELECT COALESCE((to_jsonb(d)->>'recorded_after_run')::boolean,false) AS late
      FROM delivery d WHERE d.project_id=$1 AND d.delivery_id=$2`, [item.projectId,item.deliveryId]);
    return r.rows[0]?.late === true;
  }
  private async current(item: AcceptanceRelayRecord): Promise<boolean> {
    const r = await this.deps.pool.query(`SELECT t.state,t.current_revision_id,d.delivery_id,s.native_thread_id,s.role_id,s.state AS session_state
      FROM task t LEFT JOIN LATERAL (SELECT delivery_id FROM delivery WHERE project_id=t.project_id AND task_id=t.task_id
        ORDER BY created_at DESC,delivery_id DESC LIMIT 1) d ON true
      LEFT JOIN runtime_session s ON s.project_id=t.project_id AND s.session_id=$3
      WHERE t.project_id=$1 AND t.task_id=$2`, [item.projectId,item.taskId,item.sessionId]);
    const x = r.rows[0];
    return !!x && x.state !== "done" && x.state !== "cancelled" && x.current_revision_id === item.taskRevisionId &&
      x.delivery_id === item.deliveryId && (item.mode === "human" ||
        x.session_state === "ready" && x.native_thread_id === item.nativeThreadId && x.role_id === item.roleId);
  }
  private async publicationReady(item:AcceptanceRelayRecord):Promise<boolean>{
    if(item.stage!=="formal")return true;
    const publication=await this.deps.pool.query("SELECT publication,task_revision_id FROM task_attention_follow_up WHERE project_id=$1 AND task_id=$2",[item.projectId,item.taskId]);
    return publication.rows[0]?.task_revision_id===item.taskRevisionId &&
      publication.rows[0]?.publication?.publicationRef===item.publicationRef;
  }
  /**
   * A relay update locks its row and then, through leader_result_notice_acceptance_block, inserts a
   * notice whose foreign keys share the project row; a session message update fires its own triggers.
   * Each such write runs in a short transaction that takes the project lock first, like core writes,
   * so an arrangement holding the project lock and waiting on this relay row cannot meet it in a cycle.
   */
  private async write(projectId: string, action: (client: PoolClient) => Promise<void>): Promise<void> {
    const client = await this.deps.pool.connect();
    let broken = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[projectId]);
      await action(client);
      await client.query("COMMIT");
    } catch (error) {
      // A failed ROLLBACK must not replace the original error; discard that connection instead.
      try { await client.query("ROLLBACK"); } catch { broken = true; }
      throw error;
    } finally { client.release(broken); }
  }
  private async note(item: AcceptanceRelayRecord, reason: string): Promise<void> {
    await this.write(item.projectId, async client => {
      await noteAcceptanceRelay(client,item.projectId,item.relayId,reason);
    });
  }
  /** Returns how many arrangements changed: 1, or 0 when its state moved on since it was read. */
  private async updateState(client: PoolClient, item: AcceptanceRelayRecord, state: AcceptanceRelayRecord["state"], reason: string | null): Promise<number> {
    return updateAcceptanceRelayState(client,{projectId:item.projectId,relayId:item.relayId,fromState:item.state,state,reason});
  }
  private async setState(item: AcceptanceRelayRecord, state: AcceptanceRelayRecord["state"], reason: string | null): Promise<void> {
    await this.write(item.projectId, async client => { await this.updateState(client, item, state, reason); });
  }
  /** Say why a queued acceptance message is not starting; written once (only when the reason changes), never on a message that already started. */
  private async noteMessage(item: AcceptanceRelayRecord, reason: string): Promise<void> {
    if (!item.messageId) return;
    await noteQueuedAcceptanceMessage(this.deps.pool, item.projectId, item.messageId, reason.slice(0, 500));
  }
  /** An arrangement that will never run: its queued message is cancelled with the reason, under the project lock and only while still queued. */
  private async retireMessage(item: AcceptanceRelayRecord, reason: string): Promise<void> {
    if (!item.messageId) return;
    await this.write(item.projectId, async client => {
      await cancelQueuedAcceptanceMessage(client, item.projectId, item.messageId!, reason.slice(0, 500));
    });
  }
  /** Called before native start. A stale queued handoff is retired; a started one remains immutable evidence. */
  async messageAdmission(projectId: string, messageId: string): Promise<boolean> {
    const r = await this.deps.pool.query("SELECT * FROM task_acceptance_relay WHERE project_id=$1 AND message_id=$2",[projectId,messageId]);
    if (!r.rows[0]) return true;
    const item = row(r.rows[0]);
    // An arrangement that is no longer live (blocked, superseded, released) must not leave its message waiting silently at the head of the Session's
    // queue (defect 0fd4a99b). Superseded or released: the message has no purpose, it is cancelled with the reason. Blocked: it may still be retried
    // (the rule can change, the sender can come back), so the message stays, now saying why, and does not hold the messages behind it.
    if (item.state === "superseded" || item.state === "released") { await this.retireMessage(item, `ACCEPTANCE_RELAY_${item.state.toUpperCase()}`); return false; }
    if (item.state === "blocked") { await this.noteMessage(item, `ACCEPTANCE_RELAY_BLOCKED: ${item.blockedReason ?? "blocked"}`); return false; }
    if (item.state !== "linked" && item.state !== "pending") return false;
    if (await this.current(item)) {
      // Waiting for the publication it names: the message says so and does not hold the line (it is looked at again each pass).
      if(!await this.publicationReady(item)){await this.note(item,"PUBLICATION_PENDING");await this.noteMessage(item,"PUBLICATION_PENDING: the arrangement waits for its publication marker");return false;}
      const m=await this.deps.pool.query(`SELECT operation_id,sender_actor_id,session_id,
        context_task_id,context_task_revision_id,content,state FROM session_message
        WHERE project_id=$1 AND message_id=$2`,[projectId,messageId]);
      if (m.rows[0]?.state === "failed" || m.rows[0]?.state === "cancelled") {
        await this.setState(item,"blocked",`ACCEPTANCE_MESSAGE_${String(m.rows[0].state).toUpperCase()}`);
        return false;
      }
      if(m.rows[0]?.operation_id===item.messageOperationId && m.rows[0]?.sender_actor_id===item.senderActorId &&
        m.rows[0]?.session_id===item.sessionId && m.rows[0]?.context_task_id===item.taskId &&
        m.rows[0]?.context_task_revision_id===item.taskRevisionId)return true;
    }
    const currentMessage=await this.deps.pool.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2",
      [projectId,messageId]);
    // Never retire an in-flight or unknown native source; its original operation must settle first.
    if(["processing","unknown"].includes(currentMessage.rows[0]?.state))return false;
    if(["failed","cancelled"].includes(currentMessage.rows[0]?.state)){
      await this.setState(item,"superseded",`Current Delivery changed after message ${String(currentMessage.rows[0].state)}`);
      return false;
    }
    // The reads above ran without locks. Under the project lock, lock this arrangement and its message and
    // judge again: retire only the arrangement exactly as read, never with an in-flight message, and cancel
    // the queued message only when that retirement applied, so both commit together or not at all.
    await this.write(projectId, async client => {
      const locked = (await client.query("SELECT state,version FROM task_acceptance_relay WHERE project_id=$1 AND relay_id=$2 FOR UPDATE",
        [projectId,item.relayId])).rows[0];
      if (locked?.state !== item.state || locked?.version !== item.version) return;
      const message = (await client.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2 FOR UPDATE",
        [projectId,messageId])).rows[0];
      if (["processing","unknown"].includes(message?.state)) return;
      if (await this.updateState(client,item,"superseded","Current Delivery or recipient changed") !== 1) return;
      await cancelSupersededAcceptanceMessage(client,projectId,messageId);
    });
    return false;
  }
}
