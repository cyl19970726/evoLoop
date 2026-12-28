import { holdMarks, type MessageTaskContext, type RecoveryHold } from "@evoloop/contracts/session-messages";
import { hasDecisionAuthority, hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import type { DirectInputCommand, DirectInputGrant, DirectInputReceipt, DirectInputRecord, DirectInputCapability } from "@evoloop/contracts/direct-input";
import { publicDirectInput } from "@evoloop/contracts/direct-input";
import type { RuntimeBinding, RuntimeCapabilities, RuntimePage, RuntimeTurn } from "@evoloop/contracts/runtime";
import { DomainError } from "@evoloop/contracts/ports";
import { RuntimeLocalBusyError, RuntimeProtocolError, RuntimeServerError, RuntimeUnknownError } from "@evoloop/adapter-codex-app-server";
import type { PgDirectInputs } from "@evoloop/adapter-postgres/direct-input";
import { senderPreamble, type SenderClass } from "../session-messages/sender.js";
import { SessionSteerLock } from "../runtime/session-steer-lock.js";
import { configurationWrong } from "../configuration-sections.js";

/** Image files to send as image input with the text (absolute paths of stored attachments). */
export type TurnExtra={images?:string[]};
/** The attachments of an input (see chat-media/media.ts): checked before anything is reserved, made ready only just before the send. */
export interface DirectInputAttachments{
  /** Writes nothing: they exist, belong to the Session, are stored, and the runtime takes images. */
  check(projectId:string,sessionId:string,ids:string[]|undefined,supportsImages:boolean,runtimeLabel:string):Promise<{ids:string[]}>;
  /** Copies files to where the agent reads them; called only once the input is reserved and still authorized. */
  place(projectId:string,sessionId:string,ids:string[]):Promise<{imagePaths:string[];note:string;ids:string[]}>;
  /** What the input named when it was reserved (saved with it), so a retry that names others is a conflict; of a queued message, what goes with it. */
  idsOf(projectId:string,inputId:string):Promise<string[]>;
  consumed(projectId:string,ids:string[],inputId:string):Promise<void>;
}
type Native = {
  isReady():boolean;
  capabilities?():RuntimeCapabilities;
  capabilitiesFor?(binding:RuntimeBinding):RuntimeCapabilities;
  registerBinding(binding:RuntimeBinding):Promise<void>;
  qualifyConversationThread(binding:RuntimeBinding):Promise<{available:boolean;reason:string;fingerprint:string|null}>;
  startConversationTurn(binding:RuntimeBinding,input:string,operationId:string,extra?:TurnExtra):Promise<RuntimeTurn>;
  steerTurn(binding:RuntimeBinding,expectedTurnId:string,input:string,inputId:string,extra?:TurnExtra):Promise<{turnId:string;itemId:string|null}>;
  listTurns(binding:RuntimeBinding,cursor?:string):Promise<RuntimePage<RuntimeTurn>>;
  listItems(binding:RuntimeBinding,turnId:string,cursor?:string):Promise<RuntimePage<unknown>>;
};
/** Narrow runtime adapter check at the shared composition edge. */
export function requireDirectInputRuntime(value:unknown):Native{
  const native=value as Partial<Native>|null;
  if(!native||typeof native.isReady!=="function"||typeof native.registerBinding!=="function"||
    typeof native.capabilities!=="function"&&typeof native.capabilitiesFor!=="function"||
    typeof native.qualifyConversationThread!=="function"||typeof native.startConversationTurn!=="function"||
    typeof native.steerTurn!=="function"||typeof native.listTurns!=="function"||
    typeof native.listItems!=="function")
    throw new DomainError("DIRECT_RUNTIME_UNAVAILABLE","Owned direct input adapter is unavailable");
  return native as Native;
}
/** The same pictures and files, in whatever order or letter case they are named. */
export const sameIds=(a:readonly string[],b:readonly string[]):boolean=>{
  const one=new Set(a.map(id=>id.toLowerCase())),two=new Set(b.map(id=>id.toLowerCase()));
  return one.size===two.size&&[...one].every(id=>two.has(id));
};
const marker=(operationId:string)=>`[evoloop-message-operation:${operationId}]`;
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const textOf=(item:unknown):string=>{
  const x=object(item);if(typeof x?.text==="string")return x.text;
  return Array.isArray(x?.content)?x.content.map(part=>object(part)?.text).filter(x=>typeof x==="string").join("\n"):"";
};
export interface DirectInputServiceDeps {
  store:PgDirectInputs; runtime():Native; canWrite():boolean;
  /** Shared with the ordinary-message pump; omitted only by isolated callers and tests. */
  lock?:SessionSteerLock;
  /** Re-reads the current direct grant, writer identities and Session execution authority. */
  admission(principal:Principal,projectId:string,sessionId:string,context?:MessageTaskContext):Promise<{grant:DirectInputGrant;binding:RuntimeBinding}>;
  /** Existing owned binding for read-only reconciliation; a revoked sender grant cannot erase prior evidence. */
  bindingFor(projectId:string,sessionId:string):Promise<RuntimeBinding>;
  /** Who is sending and its class, for the opening line of an idle start. Absent: named with an unrecorded class, never as the user. */
  senderClass?(principal:Principal,projectId:string,sessionId?:string):Promise<SenderClass>;
  /** Records the requested effort beside the one the Thread reported for the started Turn. Best effort. */
  observeEffort?(projectId:string,sessionId:string,inputId:string,turn:RuntimeTurn,requested:string|null):Promise<void>;
  /** What the team answered the owner, put before their next words in an own Session; empty everywhere else. */
  answers?(projectId:string,sessionId:string,actorId:string,inputId:string):Promise<string>;
  /** Attachment handling; without it an input that carries attachment IDs is refused. */
  attachments?:DirectInputAttachments;
}

/** The HTTP caller never controls the native binding, source or mode. */
export class DirectInputService {
  private readonly lock:SessionSteerLock;
  /** Inputs the adapter proved were never handed to the transport; the same ID may be sent again. */
  private readonly provedUnsent = new Set<string>();
  constructor(private readonly deps:DirectInputServiceDeps){
    this.lock=deps.lock??new SessionSteerLock();
  }
  async capability(principal:Principal,projectId:string,sessionId:string,context?:MessageTaskContext):Promise<DirectInputCapability>{
    const result=(available:boolean,mode:DirectInputCapability["mode"],expectedTurnId:string|null,reasonCode:string,detail?:string):DirectInputCapability=>
      ({available,mode,expectedTurnId,reasonCode,observedAt:new Date().toISOString(),...(detail?{detail}:{})});
    if(!hasPermission(principal,projectId,"session")||!mayAccessSession(principal,projectId,sessionId))
      return result(false,null,null,"FORBIDDEN");
    let runtime:Native;
    try{runtime=this.deps.runtime();if(!this.deps.canWrite()||!runtime.isReady())
      return result(false,null,null,"NATIVE_UNAVAILABLE");}
    catch{return result(false,null,null,"NATIVE_UNAVAILABLE");}
    // A stopped Session starts no new Turn for anyone: that is the answer whatever this sender may do.
    const stopped=(state:{state:string;stop?:RecoveryHold|null;unsettled?:RecoveryHold|null})=>{
      // A Turn that ended without a completion time still counts as running until it is checked.
      const why=state.state==="idle"?state.stop:state.unsettled;
      return why?{...result(false,null,null,why.code,why.reason),canRelease:why.canRelease,...holdMarks(why)}:null;
    };
    let grant:DirectInputGrant,binding:RuntimeBinding;
    try{({grant,binding}=await this.deps.admission(principal,projectId,sessionId,context));}
    catch(error){
      // Without a grant the reason is still not "no authorization" when the runtime cannot take an addition at all: a Session whose
      // runtime has no mid-turn input (Claude) running a turn is told so, because adding a grant would not change it.
      try{
        const held=stopped(await this.deps.store.inspect(projectId,sessionId,principal.actorId));
        if(held)return held;
        const owned=await this.deps.bindingFor(projectId,sessionId);
        const known=runtime.capabilitiesFor?.(owned)??runtime.capabilities?.();
        if(known&&!known.delivery.midTurnInput&&(await this.deps.store.inspect(projectId,sessionId,principal.actorId)).state==="running")
          return result(false,null,null,"NATIVE_STEER_UNAVAILABLE");
      }catch{/* the runtime facts are unknown: the grant is what the page can say */}
      // Nobody can say who may while the configuration is wrong: that is the reason, not an authorization that is missing.
      const wrong=configurationWrong(error);
      if(wrong)return result(false,null,null,wrong.code,wrong.words);
      // The refusal's own message names what is missing (main): it travels with the reason.
      return result(false,null,null,"DIRECT_GRANT_MISSING",error instanceof DomainError?error.message:undefined);
    }
    // Before the short lock: a retry of a waiting message takes it for a moment, and a stopped Session is stopped all the same.
    const state=await this.deps.store.inspect(projectId,sessionId,principal.actorId);
    const held=stopped(state);
    if(held)return held;
    if(this.lock.isBusy(projectId,sessionId))return result(false,null,null,"SESSION_INPUT_BUSY");
    const capabilities=runtime.capabilitiesFor?.(binding)??runtime.capabilities?.();
    if(!capabilities)return result(false,null,null,"NATIVE_CAPABILITY_UNKNOWN");
    if(state.state==="busy")return result(false,null,null,"SESSION_BUSY");
    if(state.state==="running"){
      // Words put into a Turn that is being stopped would count as delivered and be acted on by nobody: they wait and go after it.
      if(state.stopping)return result(false,null,null,"TURN_STOPPING","它正在停，这句先存着，停好就送。");
      // What the runtime cannot do comes first: a grant to steer does not make a runtime without mid-turn input steerable.
      if(!capabilities.delivery.midTurnInput)return result(false,null,null,"NATIVE_STEER_UNAVAILABLE");
      if(!grant.canSteer)return result(false,null,null,"DIRECT_STEER_DISABLED");
      try{
        await runtime.registerBinding(binding);
        const turn=await this.findTurn(runtime,binding,state.turnId!);
        return turn?.status==="inProgress"?result(true,"steer",state.turnId,"READY_TO_STEER"):
          result(false,null,null,"NATIVE_TURN_NOT_ACTIVE");
      }catch{return result(false,null,null,"NATIVE_TURN_UNKNOWN");}
    }
    if(await this.deps.store.providerHeld(projectId,sessionId))return {...result(false,null,null,"PROVIDER_HELD",
      "the model provider is paused for quota or authentication; messages are saved queued and go out with the release"),...holdMarks(state)};
    if(!grant.canStart)return result(false,null,null,"DIRECT_START_DISABLED");
    if(!capabilities.delivery.idleTurnStart)return result(false,null,null,"NATIVE_IDLE_START_UNAVAILABLE");
    if(grant.maxTurns!==undefined&&state.used>=grant.maxTurns)
      return result(false,null,null,"MESSAGE_BUDGET_EXHAUSTED");
    try{
      await runtime.registerBinding(binding);
      const native=await runtime.qualifyConversationThread(binding);
      return native.available&&native.fingerprint?result(true,"start",null,"READY_TO_START"):
        result(false,null,null,"NATIVE_ADMISSION_MISSING");
    }catch{return result(false,null,null,"NATIVE_ADMISSION_UNKNOWN");}
  }
  async get(principal:Principal,projectId:string,inputId:string):Promise<DirectInputReceipt>{
    const record=await this.deps.store.get(projectId,inputId);
    if(!record)throw new DomainError("NOT_FOUND","Direct input was not found");
    this.requireReader(principal,record);
    return publicDirectInput(record);
  }
  async list(principal:Principal,projectId:string,sessionId:string,limit:number,cursor?:string){
    if(!hasPermission(principal,projectId,"session")||!mayAccessSession(principal,projectId,sessionId))
      throw new DomainError("FORBIDDEN","Session input permission required");
    const page=await this.deps.store.list(projectId,sessionId,limit,cursor,
      hasDecisionAuthority(principal,projectId,"session")?undefined:principal.actorId);
    return {...page,items:page.items.map(publicDirectInput)};
  }
  /** `claim` runs inside the reservation of a new input, before anything is sent; `sending` right before the native call, so a
   * caller knows that an error thrown without it left nothing with the runtime. See the seat service. */
  async submit(principal:Principal,projectId:string,sessionId:string,command:DirectInputCommand,
    caller:{claim?:Parameters<PgDirectInputs["reserve"]>[7];sending?():void}={}):Promise<DirectInputReceipt>{
    if(!hasPermission(principal,projectId,"session")||!mayAccessSession(principal,projectId,sessionId)||!this.deps.canWrite())
      throw new DomainError("FORBIDDEN","Current Session writer is unavailable");
    const key=`${projectId}\u0000${command.inputId}`;
    command=await this.withSourceAttachments(projectId,command);
    const prior=await this.deps.store.get(projectId,command.inputId);
    const retrying=!!prior&&prior.state==="attempted"&&this.provedUnsent.has(key);
    if(prior){
      this.requireSameIntent(principal,sessionId,command,prior);
      await this.requireSameAttachments(projectId,command);
      // A later request may reuse the exact intent only after a local admission refusal proved no send.
      if(!retrying)return publicDirectInput(prior);
    }
    const {grant,binding}=await this.deps.admission(principal,projectId,sessionId,command.context);
    const runtime=this.deps.runtime();
    if(!runtime.isReady())throw new DomainError("NATIVE_UNAVAILABLE","Owned native connection is unavailable");
    await runtime.registerBinding(binding);
    const capabilities=runtime.capabilitiesFor?.(binding)??runtime.capabilities?.();
    if(!capabilities)throw new DomainError("NATIVE_CAPABILITY_UNKNOWN","Session runtime capabilities are unavailable");
    if(command.attachmentIds?.length&&!this.deps.attachments)
      throw new DomainError("ATTACHMENTS_UNAVAILABLE","这个实例没有启用附件，带附件的输入没有发送");
    // Only a check here: nothing is copied before the input is reserved and its authorization confirmed.
    const checked=this.deps.attachments?await this.deps.attachments.check(projectId,sessionId,command.attachmentIds,
      capabilities.delivery.imageInput===true,capabilities.provider):{ids:[] as string[]};
    const release=this.lock.acquire(projectId,sessionId);
    let provedBusy=false;
    try{
    // Qualification must precede reservation for an idle start. The PG lock chooses the final mode.
    let fingerprint="";
    if(!await this.deps.store.hasPrimary(projectId,sessionId)){
      const qualification=await runtime.qualifyConversationThread(binding);
      if(!qualification.available||!qualification.fingerprint)
        throw new DomainError("NATIVE_ADMISSION_MISSING",qualification.reason);
      fingerprint=qualification.fingerprint;
    }
    const reserved=await this.deps.store.reserve(projectId,sessionId,principal.actorId,command,grant,fingerprint,principal.origin,caller.claim,
      binding.resumeProfile?.executionProfileRevisionId);
    const record=reserved.record;
    this.requireSameIntent(principal,sessionId,command,record);
    if(!reserved.created)await this.requireSameAttachments(projectId,command);
    // Never replay an uncertain native attempt. The only exception is an identical intent the adapter
    // refused before writing; it still carries the same operation ID and has no native attempt.
    if(record.state!=="attempted"||!reserved.created&&!retrying)return publicDirectInput(record);
    if(record.mode==="steer"&&!capabilities.delivery.midTurnInput)
      return publicDirectInput(await this.deps.store.reject(projectId,record.inputId,
        "This runtime cannot add input to an active Turn"));
    if(record.mode==="start"&&!capabilities.delivery.idleTurnStart)
      return publicDirectInput(await this.deps.store.reject(projectId,record.inputId,
        "This runtime cannot start an idle Turn directly"));
    try{
      let input = await this.deps.answers?.(projectId,record.sessionId,record.actorId,record.inputId)??"";
      input += record.context ? `Fixed Task context: ${record.context.taskId}@${record.context.taskRevisionId}\n${record.content}` : record.content;
      if(record.mode==="start"){
        // Name the sender before making the final authorization check.
        const sender=await this.deps.senderClass?.(principal,projectId,record.sessionId)??{kind:"unknown" as const,actorId:principal.actorId};
        input=`${marker(record.operationId)}\n${senderPreamble(sender)} A reply does not itself record Task delivery or acceptance.\n${input}`;
      }
      // A grant for the other action does not authorize the action already reserved on this input.
      const current=await this.deps.admission(principal,projectId,sessionId,record.context)
        .catch((error:unknown)=>({grant:null,wrong:configurationWrong(error)}));
      const allowed=record.mode==="start"?current.grant?.canStart:current.grant?.canSteer, wrong="wrong" in current?current.wrong:null;
      // Without the code: the desktop app shows the reason of a message that was not sent as it is written.
      if(!allowed)
        return this.deps.store.reject(projectId,record.inputId,wrong?`${record.fromMessageId?"这次没有提前送到，原来那句还排着。":"这句话没有送出去。"}${wrong.words}`
          :"Authorization changed before native send").then(publicDirectInput);
      // Reserved and authorized: only now are files copied. A refused or repeated input leaves nothing behind.
      let prepared:{imagePaths:string[];note:string;ids:string[]}={imagePaths:[],note:"",ids:[]};
      if(this.deps.attachments&&checked.ids.length){
        try{prepared=await this.deps.attachments.place(projectId,sessionId,checked.ids);}
        catch(error){
          return publicDirectInput(await this.deps.store.reject(projectId,record.inputId,error instanceof DomainError?error.message:
            `Attachments could not be prepared: ${error instanceof Error?error.message.slice(0,200):"unknown"}`));
        }
      }
      input+=prepared.note;
      const extra:TurnExtra=prepared.imagePaths.length?{images:prepared.imagePaths}:{};
      if(record.mode==="steer"){
        const turnId=record.expectedTurnId!;
        // The native runtime validates expectedTurnId. A review/start Turn and its execution child
        // can have different IDs in history, so a local history lookup cannot decide steerability.
        // Counted as used before it is sent, here and below: an answer that is lost must not leave the files looking unused, and be swept.
        await this.deps.attachments?.consumed(projectId,prepared.ids,record.inputId).catch(()=>undefined);
        caller.sending?.();
        const receipt=await runtime.steerTurn(binding,turnId,input,record.inputId,extra);
        return publicDirectInput(await this.deps.store.accept(projectId,record.inputId,receipt.turnId,receipt.itemId));
      }
      await this.deps.attachments?.consumed(projectId,prepared.ids,record.inputId).catch(()=>undefined);
      caller.sending?.();
      const turn=await runtime.startConversationTurn(binding,input,record.inputId,extra);
      const accepted=publicDirectInput(await this.deps.store.accept(projectId,record.inputId,turn.id,null));
      await this.deps.observeEffort?.(projectId,record.sessionId,record.inputId,turn,binding.resumeProfile?.reasoningEffort??null).catch(()=>undefined);
      return accepted;
    }catch(error){
      if(error instanceof RuntimeLocalBusyError){
        // Adapter-level in-flight admission refused before writing; keep the durable intent retryable.
        provedBusy=true;this.provedUnsent.add(key);
        throw new DomainError("SESSION_INPUT_BUSY","该会话正在开始另一轮或接收另一条输入；稍后用同一输入编号重试");
      }
      // An interjection is never queued a second time: the message it carries is still queued, in its place.
      if(record.fromMessageId&&record.mode==="steer"&&(error instanceof RuntimeServerError&&
        (error.steerRejection==="non_steerable_turn"||error.method==="turn/steer"&&error.code===-32600)))
        return publicDirectInput(await this.deps.store.reject(projectId,record.inputId,
          "TURN_CHANGED: the runtime refused the input; the queued message stays in its place"));
      // Queued, it keeps its ID, and by that what it carries: the queue sends both together (see the message pump).
      if(error instanceof RuntimeServerError&&error.steerRejection==="non_steerable_turn"&&record.mode==="steer")
        return publicDirectInput(await this.deps.store.rejectSteerAndQueue(projectId,record.inputId,
          "Native Turn kind cannot accept input; saved as a queued ordinary message",{provedUnsent:true}));
      // Only an error that proves the steer was not applied is queued. -32600 (invalid request: no active Turn, or another one) says the Turn ended
      // or changed in the window before the database knew; nothing was applied, so the text is saved as one queued message.
      if(error instanceof RuntimeServerError&&error.method==="turn/steer"&&record.mode==="steer"&&error.code===-32600)
        return publicDirectInput(await this.deps.store.rejectSteerAndQueue(projectId,record.inputId,
          "TURN_CHANGED: the runtime refused the input because the Turn is no longer current; saved as a queued ordinary message",{provedUnsent:true}));
      // Any other error of a steer cannot be told apart from one that applied it (-32603 internal error, a server-defined -32000..-32099 error):
      // it is unknown, to be reconciled, and never queued, or the text could reach the Leader twice. Method-not-found and invalid-params
      // answers (-32601, -32602) are refused before anything runs: a plain refusal.
      if(error instanceof RuntimeServerError&&error.method==="turn/steer"&&record.mode==="steer"&&![-32601,-32602].includes(error.code)&&!error.preTurnWriterConflict)
        return publicDirectInput(await this.deps.store.unknown(projectId,record.inputId,"Native steer error does not prove the input was not applied; reconcile the original input"));
      if(error instanceof RuntimeProtocolError&&!(error instanceof RuntimeUnknownError)&&
        !(error instanceof RuntimeServerError&&error.preTurnWriterConflict))
        return publicDirectInput(await this.deps.store.reject(projectId,record.inputId,"Native request was explicitly rejected"));
      return publicDirectInput(await this.deps.store.unknown(projectId,record.inputId,"Native acknowledgement unavailable; reconcile original input"));
    }
    }finally{release();if(!provedBusy)this.provedUnsent.delete(key);}
  }
  /** For the caller that reserved an input and can prove it never left: the record then says so, and it is not tried again. */
  async abandon(projectId:string,inputId:string,reason:string):Promise<void>{
    await this.deps.store.reject(projectId,inputId,reason);
    this.provedUnsent.delete(`${projectId}\u0000${inputId}`);
  }
  /** Read only: a crash or lost reply never causes a second native send. */
  async reconcile(principal:Principal,projectId:string,inputId:string):Promise<DirectInputReceipt>{
    if(!this.deps.canWrite())throw new DomainError("FORBIDDEN","Current writer is required to reconcile direct input");
    const record=await this.deps.store.get(projectId,inputId);
    if(!record)throw new DomainError("NOT_FOUND","Direct input was not found");
    this.requireReader(principal,record);
    if(!["attempted","unknown","accepted"].includes(record.state)||record.state==="accepted"&&record.nativeItemId)
      return publicDirectInput(record);
    const binding=await this.deps.bindingFor(projectId,record.sessionId);
    const runtime=this.deps.runtime();
    await runtime.registerBinding(binding);
    let matches:{turnId:string;itemId:string|null}[];
    try{matches=await this.matchOriginal(runtime,binding,record);}
    catch(error){
      // Zero-Turn history can be unmaterialized; other native history reads may be unsupported.
      // Neither condition proves that the original send was rejected.
      if(error instanceof RuntimeServerError&&
        (error.method==="thread/turns/list"&&error.code===-32600||
          error.method==="thread/items/list"&&error.code===-32601))
        return publicDirectInput(record.state==="attempted"?
          await this.deps.store.unknown(projectId,inputId,"Native history unavailable; original input remains unresolved"):record);
      throw error;
    }
    if(matches.length===1)return publicDirectInput(await this.deps.store.accept(projectId,inputId,matches[0]!.turnId,matches[0]!.itemId));
    if(record.state==="attempted")return publicDirectInput(await this.deps.store.unknown(projectId,inputId,"No unique original input in bounded native history"));
    return publicDirectInput(record);
  }
  /** The Items of the bounded native history that are this input: by exact client ID, or for a start by its operation marker. */
  private async matchOriginal(runtime:Native,binding:RuntimeBinding,record:DirectInputRecord):Promise<{turnId:string;itemId:string|null}[]>{
    const matches:{turnId:string;itemId:string|null}[]=[];
    const turns=(record.actualTurnId??record.expectedTurnId)?
      [await this.findTurn(runtime,binding,(record.actualTurnId??record.expectedTurnId)!)].filter(Boolean) as RuntimeTurn[]:
      (await runtime.listTurns(binding)).data.slice(0,20);
    for(const turn of turns){
      let cursor:string|undefined;
      for(let page=0;page<10;page++){
        const items=await runtime.listItems(binding,turn.id,cursor);
        for(const item of items.data){
          const x=object(item);
          if(x?.type!=="userMessage")continue;
          // Materialized alpha.6 Items use clientId for clientUserMessageId.
          const clientId=x.clientUserMessageId??x.client_user_message_id??x.clientId;
          if(clientId===record.inputId||record.mode==="start"&&textOf(item).startsWith(marker(record.operationId)))
            matches.push({turnId:turn.id,itemId:typeof x.id==="string"?x.id:null});
        }
        if(!items.nextCursor)break;
        cursor=items.nextCursor;
      }
    }
    return matches;
  }
  /**
   * After a Turn has ended, read its history once (read only, never a send) and record the native Item of every accepted input that
   * does not have one yet. A start learns its Item only this way; a steer whose acknowledgement carried none does too. Nothing here
   * claims the agent read or adopted the input: it records which native Item the runtime holds for it.
   */
  async backfillItems(limit=20):Promise<number>{
    if(!this.deps.canWrite())return 0;
    const runtime=this.deps.runtime();
    if(!runtime.isReady())return 0;
    let recorded=0;
    for(const record of await this.deps.store.unboundAccepted(limit)){
      try{
        const binding=await this.deps.bindingFor(record.projectId,record.sessionId);
        await runtime.registerBinding(binding);
        const turn=await this.findTurn(runtime,binding,record.actualTurnId!);
        // Only a finished Turn has a settled history; an unfinished one is looked at again later.
        if(!turn||turn.completedAtUtc==null||!["completed","failed","interrupted"].includes(turn.status))continue;
        const matches=await this.matchOriginal(runtime,binding,record);
        if(matches.length===1&&matches[0]!.itemId&&matches[0]!.turnId===record.actualTurnId){
          await this.deps.store.accept(record.projectId,record.inputId,matches[0]!.turnId,matches[0]!.itemId);recorded++;
        }
      }catch{ /* a read that fails is tried again next time; it proves nothing */ }
    }
    return recorded;
  }
  private async findTurn(runtime:Native,binding:RuntimeBinding,id:string):Promise<RuntimeTurn|null>{
    const first=await runtime.listTurns(binding);
    const found=first.data.find(x=>x.id===id);
    if(found)return found;
    return first.nextCursor?(await runtime.listTurns(binding,first.nextCursor)).data.find(x=>x.id===id)??null:null;
  }
  private requireReader(principal:Principal,record:DirectInputRecord){
    if(!hasPermission(principal,record.projectId,"session")||!mayAccessSession(principal,record.projectId,record.sessionId)||
      record.actorId!==principal.actorId&&!hasDecisionAuthority(principal,record.projectId,"session"))
      throw new DomainError("FORBIDDEN","Input belongs to another actor");
  }
  /** A queued message said early goes with what it carries; a request that names something else is about other words. */
  private async withSourceAttachments(projectId:string,command:DirectInputCommand):Promise<DirectInputCommand>{
    const ids=command.fromMessageId?await this.deps.attachments?.idsOf(projectId,command.fromMessageId)??[]:[];
    if(!command.fromMessageId||!ids.length&&!command.attachmentIds?.length)return command;
    if(command.attachmentIds&&!sameIds(ids,command.attachmentIds))
      throw new DomainError("INTERJECT_SOURCE_INVALID","the queued message carries other attachments than the ones named; nothing was sent");
    return {...command,attachmentIds:ids};
  }
  /** The attachments named now must be the ones the input was reserved with. */
  private async requireSameAttachments(projectId:string,command:DirectInputCommand){
    if(!this.deps.attachments)return;
    if(!sameIds(await this.deps.attachments.idsOf(projectId,command.inputId),command.attachmentIds??[]))
      throw new DomainError("INPUT_ID_CONFLICT","Read the original input intent before retrying");
  }
  private requireSameIntent(principal:Principal,sessionId:string,command:DirectInputCommand,old:DirectInputRecord){
    this.requireReader(principal,old);
    if(old.actorId!==principal.actorId||old.senderOrigin!==principal.origin||old.sessionId!==sessionId||old.inputId!==command.inputId||
      old.operationId!==command.operationId||old.content!==command.content||old.expectedTurnId!==command.expectedTurnId||
      old.context?.taskId!==command.context?.taskId||old.context?.taskRevisionId!==command.context?.taskRevisionId||
      (old.fromMessageId??null)!==(command.fromMessageId??null))
      throw new DomainError("INPUT_ID_CONFLICT","Read the original input intent before retrying");
  }
}
