import { messageTaskContext } from "@evoloop/contracts/session-messages";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { listAcceptanceQueue, changeAcceptance, deliveryAcceptanceTiming, type AcceptanceRoute } from "@evoloop/adapter-postgres/acceptance-queue";
import { mayAccessSession, hasDecisionAuthority, hasPermission, type AuthConfig } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { refuseSaidForHelpers } from "../own-sessions/helpers-done.js";
import { z } from "zod";
import { acceptanceQueueChangeSchema, acceptanceArrangeSchema, acceptanceReleaseSchema, acceptanceObserveSchema, acceptanceReadSchema,
  retirementApprovalSchema } from "@evoloop/contracts/acceptance-relay";
import type { AcceptanceRelayService } from "./service.js";
import type { LeaderWorkIndexReader } from "../work-management/work-index.js";
import { authenticate } from "../auth.js";

export interface AcceptanceQueueRoutes {
  pool: Pool;
  routes(): Promise<AcceptanceRoute[]>;
  canWrite(): boolean;
  leader(projectId: string): Promise<string | undefined>;
}

export async function currentAcceptancePrincipal(request: FastifyRequest, readCredentials?: () => Promise<AuthConfig>) {
  const caller = request.principal;
  // Hub permissions are verified per request. A local recheck can narrow the authenticated credential.
  if (!caller || caller.origin === "hub" || !readCredentials) return caller;
  const current = authenticate(request.headers.authorization, await readCredentials());
  if (!current || current.actorId !== caller.actorId || current.identityKind !== caller.identityKind) return null;
  return { ...caller, projectIds: caller.projectIds.filter(projectId => current.projectIds.includes(projectId)),
    permissions: caller.permissions.filter(permission => current.permissions.includes(permission)) };
}

export function registerAcceptanceRelayRoutes(app: FastifyInstance, workflow: WorkflowService,
  relay: AcceptanceRelayService, workIndex?: LeaderWorkIndexReader, readCredentials?: () => Promise<AuthConfig>, queue?: AcceptanceQueueRoutes): void {
  const params = z.strictObject({projectId:z.uuid(),taskId:z.uuid()});
  const relayParams = z.strictObject({projectId:z.uuid(),taskId:z.uuid(),relayId:z.uuid()});
  const directQuery = z.looseObject({ direct: z.enum(["1", "true", "0", "false"]).optional() });
  const currentLinkPrincipal = (request: FastifyRequest) => currentAcceptancePrincipal(request, readCredentials);
  if (queue) {
    app.get("/api/projects/:projectId/runtime/sessions/:sessionId/acceptance-queue", async request => {
      const {projectId,sessionId} = z.strictObject({projectId:z.uuid(),sessionId:z.uuid()}).parse(request.params);
      if (!request.principal) throw new DomainError("FORBIDDEN","Authentication required");
      if (!mayAccessSession(request.principal,projectId,sessionId)) throw new DomainError("FORBIDDEN","Session access required");
      await workflow.getRuntimeSession(request.principal,projectId,sessionId);
      // A Session can have a team route (Flow checks) and an old route (declared consumers) side by side.
      const routes = (await queue.routes()).filter(r => r.projectId === projectId && r.sessionId === sessionId);
      return {configured:routes.length > 0,items:(await Promise.all(routes.map(route => listAcceptanceQueue(queue.pool,route)))).flat()};
    });
    app.get("/api/projects/:projectId/acceptance-queue/:deliveryId", async request => {
      const {projectId,deliveryId} = z.strictObject({projectId:z.uuid(),deliveryId:z.uuid()}).parse(request.params);
      // A pinned Task's Delivery has one item per Flow check step; without checkId the declared consumer's item ('') or the first step.
      const {checkId} = z.looseObject({checkId:z.string().max(63).optional()}).parse(request.query ?? {});
      if (!request.principal) throw new DomainError("FORBIDDEN","Authentication required");
      await workflow.getProject(request.principal, projectId);
      const entry = await queue.pool.query(`SELECT check_id, state, version, last_reason FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2
        AND ($3::text IS NULL OR check_id=$3) ORDER BY check_id LIMIT 1`,[projectId,deliveryId,checkId ?? null]);
      if (!entry.rowCount) throw new DomainError("NOT_FOUND","Queue entry not found");
      const {check_id: foundCheck, ...row} = entry.rows[0];
      const changes = await queue.pool.query("SELECT operation_id, action, reason, actor_id FROM delivery_acceptance_change WHERE project_id=$1 AND delivery_id=$2 AND check_id=$3 ORDER BY created_at",[projectId,deliveryId,foundCheck]);
      return {deliveryId,...(foundCheck ? {checkId:foundCheck} : {}),...row,changes:changes.rows};
    });
    app.post("/api/projects/:projectId/acceptance-queue/:deliveryId/change", async request => {
      const {projectId,deliveryId} = z.strictObject({projectId:z.uuid(),deliveryId:z.uuid()}).parse(request.params);
      const input = acceptanceQueueChangeSchema.parse(request.body);
      if (projectId !== input.projectId || deliveryId !== input.deliveryId) throw new DomainError("TARGET_MISMATCH","Queue target differs");
      const caller = request.principal;
      if (!caller || !hasDecisionAuthority(caller,projectId,"task") || caller.actorId !== await queue.leader(projectId))
        throw new DomainError("FORBIDDEN","Only the project Leader may reorder acceptance");
      if (!queue.canWrite()) throw new DomainError("COORDINATOR_NOT_WRITABLE","Writer lease unavailable");
      await changeAcceptance(queue.pool,input,caller.actorId);
      return {status:"recorded",operationId:input.operationId,deliveryId};
    });
  }
  app.get("/api/projects/:projectId/acceptance-relay/overview", async request => {
    const p=z.strictObject({projectId:z.uuid()}).parse(request.params);
    const q=z.strictObject({limit:z.coerce.number().int().min(1).max(100).default(50),
      cursor:z.string().min(1).max(500).optional(), ...messageTaskContext.partial().shape}).parse(request.query);
    const context = q.taskId || q.taskRevisionId ? messageTaskContext.parse({taskId:q.taskId,taskRevisionId:q.taskRevisionId}) : undefined;
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    return {work:workIndex ? await workIndex.index(request.principal,p.projectId,
      {view:"tasks",limit:q.limit,includeClosed:false,...(q.cursor?{cursor:q.cursor}:{})}) : null,
      capacity:await relay.capacity(request.principal,p.projectId,context),
      observedAt:new Date().toISOString()};
  });
  app.get("/api/projects/:projectId/acceptance-relay/mine", async request => {
    const p=z.strictObject({projectId:z.uuid()}).parse(request.params);
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    // The deliveries the caller is a declared consumer of are read only on request (they scan the whole work index), and a failure
    // there never takes the human relay list down with it.
    // direct=1 or true asks for it; 0, false or no flag does not. Parameters this route does not know are ignored (a cache-busting or tracking
    // parameter must not turn a read into a 400).
    const q=directQuery.parse(request.query);
    const items=await relay.mine(request.principal,p.projectId);
    if(q.direct!=="1"&&q.direct!=="true")return {items};
    try{
      const direct=await relay.mineDirect(request.principal,p.projectId);
      return {items,direct:direct.items,directComplete:direct.complete,directTasksRead:direct.tasksRead};
    }catch(error){
      const code=(error as {code?:string}).code??"DIRECT_UNAVAILABLE";
      // The failure is not swallowed: it is logged, and the answer says the owed list is incomplete (an empty list here is not "nothing owed").
      request.log.error({err:error,projectId:p.projectId,code},"acceptance-relay mine: the direct list could not be read");
      return {items,direct:[],directComplete:false,directTasksRead:0,directError:code,
        directMessage:`待本人验收的列表没有读完整（${code}）：这里的空列表不代表没有待验收的交付，请稍后重读。`};
    }
  });
  app.get("/api/projects/:projectId/tasks/:taskId/acceptance-relay", async request => {
    const p = params.parse(request.params);
    if (!request.principal) throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    const [items, current] = await Promise.all([
      relay.list(p.projectId,p.taskId),
      currentLinkPrincipal(request).catch(() => null),
    ]);
    const response = {items, ...(queue ? {timings:await deliveryAcceptanceTiming(queue.pool,p.projectId,p.taskId)} : {}), canLinkObservation: !!current && hasPermission(current,p.projectId,"task")};
    const q = directQuery.parse(request.query);
    if (q.direct !== "1" && q.direct !== "true") return response;
    try {
      return { ...response, direct: current ? await relay.directForTask(current, p.projectId, p.taskId) : null };
    } catch (error) {
      const code = (error as { code?: string }).code ?? "DIRECT_UNAVAILABLE";
      request.log.error({ err: error, ...p, code }, "acceptance-relay task: direct acceptance could not be read");
      return { ...response, direct: null, directComplete: false, directError: code,
        directMessage: `该任务的直接验收没有读到（${code}），请稍后重读。` };
    }
  });
  app.post("/api/projects/:projectId/tasks/:taskId/acceptance-relay", async request => {
    const p = params.parse(request.params);
    const input = acceptanceArrangeSchema.parse(request.body);
    if (p.projectId !== input.projectId || p.taskId !== input.taskId)
      throw new DomainError("TARGET_MISMATCH","Route and arrangement target differ");
    if (!request.principal) throw new DomainError("FORBIDDEN","Authentication required");
    if (input.messageId && input.messageOperationId) refuseSaidForHelpers({ projectId: p.projectId, messageId: input.messageId, operationId: input.messageOperationId });
    await workflow.getProject(request.principal,p.projectId);
    const arranged = await relay.arrange(request.principal,input);
    await relay.tick([p.projectId]);
    return {status:"recorded",operationId:input.operationId,arranged,
      items:await relay.list(p.projectId,p.taskId)};
  });
  app.post("/api/projects/:projectId/tasks/:taskId/acceptance-relay/:relayId/read", async request => {
    const p=relayParams.parse(request.params);
    const body=acceptanceReadSchema.parse(request.body);
    if(p.projectId!==body.projectId||p.taskId!==body.taskId||p.relayId!==body.relayId)
      throw new DomainError("TARGET_MISMATCH","Route and human read target differ");
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    await relay.humanRead(request.principal,p.projectId,p.taskId,p.relayId,body.operationId,body.expectedVersion,body.evidence);
    // The CLI confirms a mutation only from status "recorded" with the same operationId; without them an applied read exits as unconfirmed.
    return {status:"recorded",operationId:body.operationId,items:await relay.list(p.projectId,p.taskId)};
  });
  app.post("/api/projects/:projectId/tasks/:taskId/acceptance-relay/:relayId/observation", async request => {
    const p=relayParams.parse(request.params);
    const body=acceptanceObserveSchema.parse(request.body);
    if(p.projectId!==body.projectId||p.taskId!==body.taskId||p.relayId!==body.relayId)
      throw new DomainError("TARGET_MISMATCH","Route and observation target differ");
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    const current = await currentLinkPrincipal(request);
    if (!current) throw new DomainError("FORBIDDEN","当前身份的验收接力授权不可用。");
    await relay.linkObservation(current,p.projectId,p.taskId,p.relayId,body.observationId,
      body.operationId,body.expectedVersion);
    return {status:"recorded",operationId:body.operationId,relayId:p.relayId,observationId:body.observationId,
      items:await relay.list(p.projectId,p.taskId)};
  });
  app.post("/api/projects/:projectId/tasks/:taskId/acceptance-relay/:relayId/release", async request => {
    const p=relayParams.parse(request.params);
    const body=acceptanceReleaseSchema.parse(request.body);
    if(p.projectId!==body.projectId||p.taskId!==body.taskId||p.relayId!==body.relayId)
      throw new DomainError("TARGET_MISMATCH","Route and release target differ");
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    const released=await relay.release(request.principal,body);
    return {status:"recorded",operationId:body.operationId,released};
  });
  app.get("/api/projects/:projectId/runtime/sessions/:sessionId/retirement", async request => {
    const p=z.strictObject({projectId:z.uuid(),sessionId:z.uuid()}).parse(request.params);
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    return relay.retirementStatus(request.principal,p.projectId,p.sessionId);
  });
  app.post("/api/projects/:projectId/runtime/sessions/:sessionId/retirement", async request => {
    const p=z.strictObject({projectId:z.uuid(),sessionId:z.uuid()}).parse(request.params);
    const body=retirementApprovalSchema.parse(request.body);
    if(!request.principal)throw new DomainError("FORBIDDEN","Authentication required");
    await workflow.getProject(request.principal,p.projectId);
    return {status:"recorded",operationId:body.operationId,
      retirement:await relay.approveRetirement(request.principal,{...p,...body})};
  });
}
