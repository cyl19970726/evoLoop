import type { Pool } from "pg";
import { hasDecisionAuthority, hasPermission, mayAccessSession, type Principal, type RuntimeSessionRecord } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { acceptanceSent, cancelStaleAcceptance, automaticAcceptanceSource, deferAcceptance, noteAcceptanceRouteProblem, hasPendingAcceptance, nextAcceptance, type AcceptanceJob, type AcceptanceRoute } from "@evoloop/adapter-postgres/acceptance-queue";
import type { AcceptanceRelayService } from "./service.js";
import { lateRecordAcceptanceNote } from "@evoloop/contracts/acceptance-relay";

export interface AutomaticAcceptanceDeps {
  pool: Pool; workflow: WorkflowService; relay: AcceptanceRelayService;
  routes(): Promise<AcceptanceRoute[]>; principals(): Promise<Principal[]>; canWrite(): boolean;
  qualify(input: {projectId:string; taskId:string; taskRevisionId:string; session:RuntimeSessionRecord; senderActorId:string; receiverActorId:string}): Promise<string | null>;
}

/** The dispatch message of a declared consumer's item; a Flow check item brings its own (187 `flow_dispatch_content`). */
// A Flow check item's text is compared with the database's own (187), so the late-record note is added to the declared text only.
export function acceptanceDispatchContent(job: Pick<AcceptanceJob, "taskId"|"deliveryId"|"recipient"|"content"> & { recordedAfterRun?: boolean }) {
  return job.content ?? `请独立验收任务 ${job.taskId} 的固定交付 ${job.deliveryId}。从任务的交付记录打开该成果，按固定修订的验收条件核对，再以 ${job.recipient} 在该交付上登记使用观察。` +
    (job.recordedAfterRun ? `\n${lateRecordAcceptanceNote}` : "");
}

export async function dispatchAcceptance(job: AcceptanceJob, sender: Principal, deps: Pick<AutomaticAcceptanceDeps, "workflow"|"relay">) {
  if (job.target === "named_agent") {
    const result = await deps.workflow.execute(sender, {type:"session.message.post",projectId:job.projectId,
      operationId:job.messageOperationId,messageId:job.messageId,target:{kind:"owned",sessionId:job.sessionId},
      context:{taskId:job.taskId,taskRevisionId:job.taskRevisionId},
      content:acceptanceDispatchContent(job)});
    if (result.status !== "applied") throw new DomainError(result.code,result.message);
    return;
  }
  await deps.relay.arrange(sender, {projectId:job.projectId,taskId:job.taskId,expectedTaskVersion:job.taskVersion,
    operationId:job.operationId,relayId:job.relayId,deliveryId:job.deliveryId,stage:job.publicationRef ? "formal" : "candidate",
    scopeKey:"declared-acceptance",scopeDescription:job.acceptance,entrypoint:job.artifactRef,publicationRef:job.publicationRef,
    mode:job.target === "leader" ? "leader" : "session",recipientActorId:job.recipient,senderActorId:job.sender,
    sessionId:job.sessionId,messageId:job.messageId,messageOperationId:job.messageOperationId,reason:"交付登记后按声明的验收者排队"});
}

export async function admitAutomaticAcceptance(deps: AutomaticAcceptanceDeps, projectId: string, messageId: string,
  noteBlocked: (reason: string) => Promise<void>) {
  const job = await automaticAcceptanceSource(deps.pool,projectId,messageId);
  if (!job) return true;
  if (!job.confirmed) {
    await noteBlocked("验收消息与原操作回执待核对");
    return false;
  }
  if (job.obsolete) {
    await cancelStaleAcceptance(deps.pool, projectId, messageId);
    return false;
  }
  const configured = (await deps.routes()).some(r => r.projectId === projectId && r.sessionId === job.sessionId &&
    r.recipient === job.recipient && r.sender === job.sender);
  if (!configured || !job.ready) {
    await noteBlocked("验收队列配置或验收先决条件待核对");
    return false;
  }
  const sender = (await deps.principals()).find(p => p.actorId === job.sender && p.identityKind !== "human" &&
    mayAccessSession(p,projectId,job.sessionId));
  if (!sender) { await noteBlocked("验收发件身份不可用"); return false; }
  const session = await deps.workflow.getRuntimeSession(sender,projectId,job.sessionId);
  const problem = await deps.qualify({projectId,session,taskId:job.taskId,taskRevisionId:job.taskRevisionId,senderActorId:job.sender,receiverActorId:job.recipient});
  if (problem) await noteBlocked(problem);
  return !problem;
}

export async function tickAcceptanceQueue(deps: AutomaticAcceptanceDeps) {
  if (!deps.canWrite()) return;
  const routes = await deps.routes();
  if (!routes.length) return;
  const principals = await deps.principals();
  let failed: unknown;
  for (const route of routes) {
    try {
      if (!deps.canWrite()) break;
      if (!await hasPendingAcceptance(deps.pool,route)) continue;
      const sender = principals.find(p => p.actorId === route.sender && p.identityKind !== "human" &&
        hasPermission(p,route.projectId,"session") && mayAccessSession(p,route.projectId,route.sessionId));
      if (!sender) {
        await noteAcceptanceRouteProblem(deps.pool,route,"SENDER_IDENTITY_UNAVAILABLE");
        continue;
      }
      const session = await deps.workflow.getRuntimeSession(sender,route.projectId,route.sessionId);
      const job = await nextAcceptance(deps.pool,route);
      if (!job) continue;
      try {
        const problem = await deps.qualify({projectId:route.projectId,session,taskId:job.taskId,
          taskRevisionId:job.taskRevisionId,senderActorId:route.sender,receiverActorId:route.recipient});
        if (problem) {
          await deferAcceptance(deps.pool,job,problem);
          continue;
        }
        if (job.target !== "named_agent" && !hasDecisionAuthority(sender,route.projectId,"task"))
          throw new DomainError("FORBIDDEN","Configured sender lacks acceptance arrangement authority");
        await dispatchAcceptance(job,sender,deps);
        await acceptanceSent(deps.pool,job);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        await deferAcceptance(deps.pool,job,error.code);
      }
    } catch (error) { failed ??= error; } // A blocked recipient does not delay other recipients.
  }
  if (failed) throw failed;
}
