import type { MessageTaskContext } from "@evoloop/contracts/session-messages";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { describeTurnEffort } from "@evoloop/core";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import type { RuntimeBinding, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { DirectInputGrant } from "@evoloop/contracts/direct-input";
import type { UnitOfWork } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";
import { PgDirectInputs } from "@evoloop/adapter-postgres/direct-input";
import { bindingOf } from "../runtime/runner.js";
import type { SessionSteerLock } from "../runtime/session-steer-lock.js";
import type { loadIntegrations } from "../configuration.js";
import { currentConnectorBusinessActor } from "../message-connectors/business-actor.js";
import { findDispatchGrant } from "../session-messages/send-authority.js";
import type { OrdinaryGrantResolver } from "../session-messages/communication.js";
import type { SenderClass } from "../session-messages/sender.js";
import { DirectInputService, type DirectInputAttachments } from "./service.js";

type CurrentConfiguration=Awaited<ReturnType<typeof loadIntegrations>>;

/** The Session must exist with the exact active full profile this entry point can drive. */
async function readSession(uow:UnitOfWork,projectId:string,sessionId:string):Promise<RuntimeSessionRecord>{
  const value=await uow.read(projectId,r=>r.getRuntimeSession(sessionId));
  if(!value||value.projectId!==projectId||value.id!==sessionId||value.state!=="ready"||
    !value.nativeThreadId||!value.nativeSessionId||value.sandbox!=="danger-full-access"||
    value.approvalPolicy!=="never"||value.executionProfile?.activationState!=="active")
    throw new DomainError("SESSION_NOT_READY","Exact owned Session full profile is unavailable");
  return value;
}

export type DirectInputAdmissionDeps={
  uow:UnitOfWork;pool:Pick<Pool,"query">;
  ordinaryGrant?: OrdinaryGrantResolver;
  configuration():Promise<CurrentConfiguration>;
  currentProjectWriter(projectId:string,actorId:string):Promise<boolean>;
  currentSessionExecutionAuthority(session:RuntimeSessionRecord):Promise<boolean>;
  allowedCwd(projectId:string,cwd:string):Promise<boolean>;
};

/**
 * The ordinary grant names the Session's business identity, which differs from the actor that
 * reserved the Session. Resolve it through the same business-actor binding the ordinary path uses.
 */
export function createDirectInputAdmission(deps:DirectInputAdmissionDeps){
  const session=(projectId:string,sessionId:string)=>readSession(deps.uow,projectId,sessionId);
  const admission=async(principal:Principal,projectId:string,sessionId:string,context?:MessageTaskContext):
    Promise<{grant:DirectInputGrant;binding:RuntimeBinding}>=>{
    if(!hasPermission(principal,projectId,"session")||!mayAccessSession(principal,projectId,sessionId))
      throw new DomainError("FORBIDDEN","Session writer required");
    const owner=await session(projectId,sessionId);
    const configured=await deps.configuration();
    const direct=configured.directInputs;
    const directGrant=direct?.enabled?direct.grants.find(g=>g.projectId===projectId&&g.sessionId===sessionId&&
      g.senderActorId===principal.actorId&& (g.canStart||g.canSteer)):null;
    let routeProblem: string | null = null;
    const ordinary = deps.ordinaryGrant
      ? await deps.uow.read(projectId, reader => deps.ordinaryGrant!(reader, { projectId, sender: principal.actorId,
          origin: principal.origin, ...context, action: "message" }, owner)).catch(error => {
          if (!(error instanceof DomainError)) throw error;
          routeProblem = error.message;
          return null;
        })
      : !context && configured.sessionMessages?.enabled ? findDispatchGrant(configured.sessionMessages,
          { projectId, senderActorId:principal.actorId, senderOrigin:principal.origin }, owner) : null;
    // Name what is missing, so a refused sender knows which authorization to ask for (no grant values are echoed).
    const missing:string[]=[];
    if(!directGrant)missing.push("direct input grant (steer or start) for this sender and Session");
    if(!ordinary)missing.push(routeProblem ?? "ordinary message grant for this sender and Session");
    if(directGrant&&ordinary){
      if(!await deps.currentProjectWriter(projectId,principal.actorId))missing.push("current project writer identity for the sender");
      if(!await currentConnectorBusinessActor(owner,ordinary.receiverActorId,configured,deps.pool,deps.currentProjectWriter))
        missing.push("current project writer identity for the receiving Session's business actor");
      if(!await deps.currentSessionExecutionAuthority(owner))missing.push("current execution authority of the receiving Session");
      if(!await deps.allowedCwd(projectId,owner.cwd))missing.push("allowed working directory for the receiving Session");
    }
    if(missing.length)throw new DomainError("DIRECT_GRANT_MISSING",`Direct input refused; missing: ${missing.join("; ")}`);
    return {grant:{...ordinary!,canSteer:directGrant!.canSteer,canStart:directGrant!.canStart},binding:bindingOf(owner)};
  };
  return {session,admission};
}

/** One composition point for capability and submission; direct grants never replace ordinary grants. */
export function createDirectInputService(deps:{
  pool:Pool;uow:UnitOfWork;
  runtime:ConstructorParameters<typeof DirectInputService>[0]["runtime"];
  lock?:SessionSteerLock;
  canWrite():boolean;
  ordinaryGrant?: OrdinaryGrantResolver;
  configuration():Promise<CurrentConfiguration>;
  currentProjectWriter(projectId:string,actorId:string):Promise<boolean>;
  currentSessionExecutionAuthority(session:RuntimeSessionRecord):Promise<boolean>;
  allowedCwd(projectId:string,cwd:string):Promise<boolean>;
  /** Drain mode: true while no new Turn may begin. An idle Session then cannot be started by direct input (the message is
   *  saved as an ordinary queued one); adding to a Turn already running is unaffected. */
  holdNewStarts?():Promise<boolean>;
  /** Who is sending, for the opening line of an idle start. */
  senderClass?(principal:Principal,projectId:string,sessionId?:string):Promise<SenderClass>;
  /** What the team answered the owner of an own Session, for the words that go to it next. */
  answers?(projectId:string,sessionId:string,actorId:string,inputId:string):Promise<string>;
  /** Attachments (images and files) an input may carry. */
  attachments?:DirectInputAttachments;
}):DirectInputService{
  const {session,admission}=createDirectInputAdmission(deps);
  return new DirectInputService({
    store:new PgDirectInputs(deps.pool),runtime:deps.runtime,canWrite:deps.canWrite,
    ...(deps.lock?{lock:deps.lock}:{}),
    ...(deps.senderClass?{senderClass:deps.senderClass}:{}),
    ...(deps.answers?{answers:deps.answers}:{}),
    ...(deps.attachments?{attachments:deps.attachments}:{}),
    bindingFor:async(projectId,sessionId)=>bindingOf(await session(projectId,sessionId)),
    observeEffort:async(projectId,sessionId,inputId,turn,requested)=>{
      const note=describeTurnEffort(requested,turn);
      if(!note)return;
      await deps.uow.transaction(projectId,tx=>tx.appendRuntimeEvent({projectId,id:randomUUID(),runId:null,sessionId,kind:"turn.effortObserved",
        detail:`direct input ${inputId}${note}`,nativeTurnId:turn.id,cursor:null,itemsDigest:null,actorId:"direct-input",createdAt:new Date().toISOString()}));
    },
    // Drain mode: while new Turns are held, an idle Session cannot be started by direct input (it is saved as a queued message);
    // adding to a Turn already running is unaffected.
    admission:async(principal,projectId,sessionId,context)=>{
      const admitted=await admission(principal,projectId,sessionId,context);
      return {...admitted,grant:{...admitted.grant,canStart:admitted.grant.canStart&&!(await deps.holdNewStarts?.())}};
    },
  });
}
