import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { ordinaryMessageBudget, sessionSendBlock } from "@evoloop/contracts/session-messages";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { OrdinaryMessageExecutionCapability } from "@evoloop/contracts/session-work";
import type { loadIntegrations } from "../configuration.js";

export interface MessageExecutionReaderDeps {
  loadConfiguration():Promise<Pick<Awaited<ReturnType<typeof loadIntegrations>>,"runtime"|"sessionMessages">>;
  runtimeAvailable():boolean;
  canExecuteSession(session:RuntimeSessionRecord):Promise<boolean>;
  isProjectWriter(projectId:string,actorId:string):Promise<boolean>;
  /** The sender alone; a Hub account with an explicit `senderKind:"hub"` grant counts. Absent: checked like the receiver. */
  isSenderWriter?(projectId:string,actorId:string,origin?:"hub"|undefined):Promise<boolean>;
  readSession(projectId:string,sessionId:string):Promise<RuntimeSessionRecord|null>;
  turnsUsed(projectId:string,sessionId:string,senderActorId:string):Promise<number>;
  cwdIsCurrent(cwd:string):Promise<boolean>;
  ordinaryGrant?(projectId:string,session:RuntimeSessionRecord,sender:string,origin?: "hub"):Promise<import("@evoloop/contracts/session-messages").SessionMessageDispatchGrant|null>;
  now?():string;
}

/** Snapshot projection only: neither a saved message nor a configured grant proves a native Turn can start. */
export function createMessageExecutionReader(deps:MessageExecutionReaderDeps){
  return async (principal:Principal,projectId:string,observed:ObservedSession):Promise<OrdinaryMessageExecutionCapability>=>{
    let observedAt:string;
    try{
      const value=deps.now?.()??new Date().toISOString();
      observedAt=Number.isFinite(Date.parse(value))?new Date(value).toISOString():new Date().toISOString();
    }catch{observedAt=new Date().toISOString();}
    const result=(state:OrdinaryMessageExecutionCapability["state"],reasonCode:string,reason:string):OrdinaryMessageExecutionCapability=>
      ({state,reasonCode,reason,observedAt});
    if(!principal.actorId.trim()||!hasPermission(principal,projectId,"session"))
      return result("blocked","FORBIDDEN","当前身份不能读取此项目的会话执行状态。");
    if(observed.target.kind==="owned"&&!mayAccessSession(principal,projectId,observed.target.sessionId))
      return result("blocked","FORBIDDEN","当前身份没有此 Session 的消息写入权限。");
    if(observed.target.kind==="external"||observed.kind==="external") {
      if(observed.capabilities.send.available&&observed.capabilities.send.mode==="manual-handoff")
        return result("manual","MANUAL_HANDOFF","外部会话需要由宿主手工转交消息。");
      return result("blocked","SESSION_UNAVAILABLE",
        observed.capabilities.send.reason??"外部会话已关闭或接入已撤销，当前不能转交消息。");
    }
    if(observed.kind==="owned"&&observed.target.kind==="owned"&&observed.runtimeState!=="ready"){
      // A Session that is not ready says why: it needs waking first, is starting, closing, closed or unchecked.
      const block=sessionSendBlock(observed.runtimeState);
      if(block)return result("blocked",block.code,block.reason);
    }
    if(observed.kind!=="owned"||observed.target.kind!=="owned"||observed.runtimeState!=="ready"||
      !observed.capabilities.send.available||observed.capabilities.send.mode!=="owned-conversation")
      return result("blocked","SESSION_UNAVAILABLE","此会话当前不能保存并自动处理普通消息。");
    try{
      const session=await deps.readSession(projectId,observed.target.sessionId);
      if(!session||session.projectId!==projectId||session.id!==observed.target.sessionId||
        session.state!=="ready"||!session.nativeThreadId||!session.nativeSessionId)
        return result("blocked","SESSION_UNAVAILABLE","此会话尚未准备好接收普通回复。");

      const configuration=await deps.loadConfiguration();
      const messages=configuration.sessionMessages;
      if(!messages?.enabled)
        return result("disabled","SESSION_MESSAGES_DISABLED","普通自动回复未启用；保存后当前不会启动此会话。");
      if(!configuration.runtime?.enabled)
        return result("disabled","RUNTIME_DISABLED","会话运行功能未启用；保存消息不会启动原生回复。");
      if(!deps.runtimeAvailable())
        return result("blocked","RUNTIME_UNAVAILABLE","会话运行器当前不可用；保存消息不会启动原生回复。");
      if(session.sandbox!=="danger-full-access"||session.approvalPolicy!=="never"||
        session.executionProfile && session.executionProfile.activationState!=="active")
        return result("blocked","EXECUTION_PROFILE_NOT_ACTIVE","此会话的完整执行配置尚未生效；消息保留待处理。");

      if(!await deps.canExecuteSession(session))
        return result("blocked","SESSION_EXECUTION_GRANT_MISSING","此会话的当前执行授权不可用；消息保留待处理。");
      const grant=deps.ordinaryGrant ? await deps.ordinaryGrant(projectId,session,principal.actorId,principal.origin) : messages.grants.find(item=>item.enabled&&item.projectId===projectId&&
        (item.senderKind??"local")===(principal.origin??"local")&&item.sessionId===session.id&&item.senderActorId===principal.actorId&&
        item.receiverRoleId===session.roleId&&item.cwd===session.cwd&&
        !!item.receiverActorId.trim()&&item.receiverActorId!==principal.actorId&&
        (item.maxTurns===undefined||Number.isSafeInteger(item.maxTurns)&&item.maxTurns>=1));
      if(!grant||!await (deps.isSenderWriter??deps.isProjectWriter)(projectId,principal.actorId,principal.origin)||
        !await deps.isProjectWriter(projectId,grant.receiverActorId))
        return result("blocked","MESSAGE_GRANT_MISSING","当前发送人与接收会话没有完整的精确授权。");
      if(!await deps.cwdIsCurrent(session.cwd))
        return result("blocked","SESSION_CWD_UNAVAILABLE","接收会话的工作目录尚未经当前路径核对。");
      const used=await deps.turnsUsed(projectId,session.id,principal.actorId);
      if(!Number.isSafeInteger(used)||used<0)
        return result("unknown","EXECUTION_STATUS_UNAVAILABLE","暂时无法核对普通回复执行状态，请稍后重试。");
      const messageBudget=ordinaryMessageBudget(used,grant.maxTurns);
      if(messageBudget.remaining===0)
        return {...result("blocked","MESSAGE_BUDGET_EXHAUSTED","此发送人与会话的普通回复额度已用完。"),messageBudget};
      if(observed.busy===true)
        return {...result("blocked","SESSION_BUSY","会话正在处理另一项工作，普通回复需等待。"),messageBudget};
      return {...result("unverified","NATIVE_EXECUTION_UNVERIFIED",
        "配置准入已核对；执行前仍需核对原生完整执行配置、Task 答复顺序与持久占用。保存消息不保证回复。"),messageBudget};
    }catch{
      return result("unknown","EXECUTION_STATUS_UNAVAILABLE","暂时无法核对普通回复执行状态，请稍后重试。");
    }
  };
}
