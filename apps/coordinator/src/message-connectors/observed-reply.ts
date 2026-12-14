import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ConnectorRouteRecord } from "@evoloop/contracts/message-connectors";
import type { ConnectorIngressPumpDeps, DeliveryDecision, DeliveryMessage } from "./pump.js";
import type { ObservedPolicy } from "./observed-config.js";
import { ConnectorIngressError } from "./blockage.js";
import { readInbox } from "./inbox-status.js";

type Row=Record<string,unknown>;
type Route=ConnectorRouteRecord;
export type Pin={applicationId:string;connectionId:string;conversationId:string;threadId:string;policyHash:string;
  routePolicy:Pick<Route,"targetSessionId"|"senderActorId"|"targetActorId"|"sendTargets"|"senderIds"|"internalTargets">
    & {sendText:boolean;subscribe:boolean}};
export type Claim={routeVersion:number;observed:boolean;retryAllowed?:boolean;owner?:string|null;epoch?:number|null;
  cursorStart?:number|null;cursorEnd?:number|null;pin?:Pin;tokenHash?:string};
export type Origin={applicationId:string;creationId:string;turnId:string;threadId:string;policyHash:string;
  claimTokenHash:string;transportTokenHash:string;sourcesHash:string};
export type Transition="attempted"|"observed"|"complete_attempted"|"finish"|"completed";
type Candidate={id:number;start:number;end:number;routeVersion:number};
type Context={
  deps:ConnectorIngressPumpDeps; route:Route; delivery:Candidate; policy:ObservedPolicy;
  saved:DeliveryDecision|null; sourceIds:Map<number,string>;
  canCall():boolean;
  authorized(create:boolean):Promise<boolean>;
};

export const sha=(text:string)=>createHash("sha256").update(text,"utf8").digest("hex");
function requireMatch(ok:unknown):asserts ok{
  if(!ok)throw new ConnectorIngressError("reply_unconfirmed", "Observed reply evidence is incomplete or inconsistent; inspect original delivery");
}
function token(value:unknown):string{
  requireMatch(typeof value==="string"&&/^[0-9a-f]{48}$/.test(value));return value;
}
export function replyPin(route:Route,policy:ObservedPolicy):Pin{
  return {applicationId:policy.applicationId,connectionId:route.source.connectionId,conversationId:route.source.conversationId,
    threadId:route.targetThreadId,policyHash:route.policyHash,
    routePolicy:{targetSessionId:route.targetSessionId,senderActorId:route.senderActorId,targetActorId:route.targetActorId,
      sendTargets:[...route.sendTargets],senderIds:[...route.senderIds],internalTargets:[...route.internalTargets],
      sendText:route.capabilities.sendText,subscribe:route.capabilities.subscribe}};
}
export function verifyBinding(binding:Row,route:Route,policy:ObservedPolicy){
  if(binding.observed_reply!==true||binding.application_id===undefined||binding.reply_policy===undefined)
    throw new ConnectorIngressError("observed_capability_missing", "wx gateway does not advertise observed reply capability");
  requireMatch(binding.observed_reply===true&&binding.application_id===policy.applicationId&&
    binding.reply_policy==="authorized"&&
    binding.conversation_id===route.source.conversationId&&binding.control==="active"&&binding.owner===route.owner&&
    binding.epoch===route.epoch&&binding.owner_session_ref===route.sessionRef&&binding.thread_id===route.targetThreadId);
}
export function verifyClaim(claim:Claim|null|undefined,route:Route,delivery:Candidate,policy:ObservedPolicy){
  const pin=replyPin(route,policy);
  requireMatch(claim?.observed&&claim.pin&&claim.routeVersion===delivery.routeVersion&&claim.owner===route.owner&&
    claim.epoch===route.epoch&&claim.cursorStart===delivery.start&&claim.cursorEnd===delivery.end&&
    claim.tokenHash&&/^[0-9a-f]{64}$/.test(claim.tokenHash)&&
    (Object.keys(pin) as Array<keyof Pin>).every(k=>isDeepStrictEqual(claim.pin![k],pin[k])));
  return claim.tokenHash;
}

export function responseFor(route:Route,messages:DeliveryMessage[],review:boolean){
  const response=messages.map(value=>value.response?.trim()).filter(Boolean).join("\n\n");
  const bytes=Buffer.byteLength(response,"utf8");
  const failed=messages.some(value=>value.messageState==="failed"||value.messageState==="cancelled");
  const bounded=messages.some(value=>value.responseKind==="bounded_unread");
  const sendable=route.capabilities.sendText&&route.sendTargets.includes(route.source.conversationId)&&
    Array.from(response).length<=2000&&bytes<=16000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(response);
  const action=failed||bytes>65536||review||bounded?"defer":response?(sendable?"reply":"draft"):"skip";
  return {action,response} as const;
}
type UnhandledEvent = {eventKind?:string};
export function requiresReview(events:UnhandledEvent[], messages:DeliveryMessage[]) {
  return events.some(event => messages.length===0 ||
    event.eventKind!=="message_updated");
}

function originalMessages(route:Route,messages:DeliveryMessage[],sources:Map<number,string>,turn:string){
  const {action,response}=responseFor(route,messages,false);
  requireMatch(action==="reply"&&Buffer.from(response).toString()===response&&messages.length===sources.size&&
    messages[0]?.nativeTurnId===turn&&messages.every((m,i)=>
      (m.messageState==="replied"||m.messageState==="completed_without_reply")&&m.processingState==="completed"&&
      m.responseKind==="native"&&!!m.nativeTurnId&&sources.get(m.eventCursor)===m.messageId&&
      (i===0||messages[i-1]!.eventCursor<m.eventCursor)));
  const sourcesHash=sha(JSON.stringify(messages.map(m=>[m.eventCursor,m.messageId,m.messageState,m.nativeTurnId,m.response])));
  return {content:response,sourcesHash};
}

/** Reconstruct the original claim and transports. No token is exposed outside this tick. */
async function observe(ctx:Context){
  const {deps,route,delivery,policy,sourceIds,saved}=ctx;
  const store=deps.decisions!;
  const {projectId,bindingId}=route;
  const args=[projectId,bindingId,delivery.id] as const;
  const cid=route.source.conversationId, scope={conversation_id:cid};
  const claimHash=verifyClaim(await store.claim!(...args),route,delivery,policy);
  const attempt=await store.transport(...args);
  requireMatch(attempt?.recordTurnId&&attempt.routeVersion===delivery.routeVersion);
  const turn=attempt.recordTurnId;
  const messages=await store.messages(...args);
  requireMatch(!requiresReview(await store.unhandled(...args),messages));
  const original=originalMessages(route,messages,sourceIds,turn);
  const rows=await readInbox(deps.gateway,route,true);
  const matched=rows.filter(r=>r.delivery_id===delivery.id), row=matched[0];
  const identity=(r:Row)=>r.delivery_id===delivery.id&&r.owner===route.owner&&r.epoch===route.epoch&&
    r.session_ref===route.sessionRef&&r.thread_id===route.targetThreadId&&r.turn_id===turn;
  const range=(r:Row)=>r.cursor_start===delivery.start&&r.cursor_end===delivery.end;
  requireMatch(row&&matched.length===1&&identity(row)&&range(row)&&
    (row.conversation_id===undefined||row.conversation_id===cid)&&!rows.some(r=>r!==row&&r.status==="claimed"));
  const key=`reply-${cid}-${delivery.id}`,full=`${policy.applicationId}.${key}`;
  const replied=row.status==="replied";
  const final=row.turn_state==="completed";
  requireMatch((replied&&row.request_id===full&&(row.turn_state==="recorded"||final))||
    (row.status==="claimed"&&row.request_id===null&&row.turn_state==="recorded"));
  const transport=await deps.gateway.call("transport_status",scope);
  requireMatch(transport.state==="ok"&&transport.result.conversation_id===cid&&Array.isArray(transport.result.deliveries));
  const active=transport.result.deliveries as Row[];
  let claimToken="",transportToken="";
  if(final){
    requireMatch(active.length===0&&attempt.finishStatus==="completed"&&saved?.observed);
  }else{
    const current=active[0];
    requireMatch(active.length===1&&current&&identity(current)&&current.status===row.status&&
      current.conversation_id===cid&&current.turn_state==="recorded");
    transportToken=token(current.transport_token);
    requireMatch(sha(transportToken)===claimHash);
    if(!replied){
      const shown=await deps.gateway.call("inbox_show",{...scope,delivery_id:delivery.id});
      requireMatch(shown.state==="ok"&&identity(shown.result)&&range(shown.result)&&
        shown.result.conversation_id===cid&&shown.result.status==="claimed"&&shown.result.turn_state==="recorded"&&
        shown.result.transport_token===transportToken&&shown.result.request_id===null&&attempt.finishStatus===null);
      claimToken=token(shown.result.token);
      requireMatch(sha(claimToken)===claimHash);
    }
  }
  const transportHash=final?claimHash:sha(transportToken);
  const shared={applicationId:policy.applicationId,turnId:turn,threadId:route.targetThreadId,
    policyHash:route.policyHash,claimTokenHash:claimHash,transportTokenHash:transportHash,sourcesHash:original.sourcesHash};
  if(saved){
    requireMatch(saved.observed&&saved.decision==="reply"&&saved.requestId===key&&saved.content===original.content&&
      /^[0-9a-f]{32}$/.test(saved.observed.creationId)&&
      (Object.keys(shared) as Array<keyof typeof shared>).every(k=>saved.observed![k]===shared[k]));
  }
  return {key,full,shared,original,claimToken,transportToken,replied,final,finish:attempt.finishStatus};
}

/** One external write per tick, using the original immutable intent. */
export async function driveObserved(ctx:Context):Promise<boolean>{
  const {route,delivery,policy,deps,saved}=ctx;
  const store=deps.decisions!;
  const createPending=!saved||saved.state==="prepared";
  requireMatch(store.advanceObserved&&store.prepareObserved&&store.claim&&route.mode==="standard"&&
    route.conversationKind==="group"&&route.source.provider==="wechat"&&await ctx.authorized(createPending));
  const seen=await observe(ctx);
  const scope={conversation_id:route.source.conversationId,delivery_id:delivery.id};
  const base={...scope,turn_id:seen.shared.turnId,request_id:seen.key};
  const create=async(creationId:string)=>{
    if(!ctx.canCall())return;
    const result=await deps.gateway.call("create_reply_once",{...base,creation_id:creationId,
      token:seen.claimToken,text:seen.original.content});
    if(result.state==="ok"|| (result.state==="rejected"&&result.code==="already_created"))return;
    if(result.state==="rejected"&&result.code==="creation_conflict")
      throw new ConnectorIngressError("reply_conflict","The original wx reply key belongs to another creation");
    throw new ConnectorIngressError("reply_unconfirmed","The original wx reply creation must be read back");
  };
  if(createPending){
    requireMatch(!seen.replied&&policy.enabled&&seen.finish===null);
    const creationId=saved?.observed?.creationId??randomBytes(16).toString("hex");
    const intent={projectId:route.projectId,bindingId:route.bindingId,deliveryId:delivery.id,
      routeVersion:delivery.routeVersion,routeOwner:route.owner,routeEpoch:route.epoch,routeSessionRef:route.sessionRef,
      conversationId:scope.conversation_id,cursorStart:delivery.start,cursorEnd:delivery.end,
      decision:"reply" as const,requestId:seen.key,content:seen.original.content,observed:{...seen.shared,creationId}};
    if(!saved)requireMatch(await ctx.authorized(true)&&await store.prepareObserved(intent));
    requireMatch(await ctx.authorized(true)&&await store.advanceObserved({...intent,state:"prepared"},"attempted"));
    await create(creationId);
    return false; // Even a successful create is not an observed send.
  }
  requireMatch(saved?.observed&&saved.state!=="completed");
  const completing=saved.state==="complete_attempted"||saved.state==="complete_unknown";
  requireMatch(!seen.replied||completing);
  const params={...base,creation_id:saved.observed.creationId};
  const result=await deps.gateway.call("reply_result",params);
  if(result.state==="rejected"&&result.code==="not_found"&&saved.state==="attempted"&&!seen.replied){
    // The upstream transaction proves no creation and no occupation of the fixed key.
    requireMatch(await ctx.authorized(true));
    await create(params.creation_id);
    return false;
  }
  if(result.state==="rejected"&&result.code==="creation_conflict")
    throw new ConnectorIngressError("reply_conflict","The original wx reply key belongs to another creation");
  if(result.state!=="ok")
    throw new ConnectorIngressError("reply_unconfirmed","The original wx reply result could not be confirmed");
  const r=result.result;
  requireMatch(r.application_id===policy.applicationId&&r.conversation_id===scope.conversation_id&&
    r.request_id===seen.full&&r.creation_id===params.creation_id&&r.text_sha256===sha(seen.original.content));
  if((r.status==="managed_queued"&&r.attempt_number===0)||(r.status==="attempt_recorded"&&r.attempt_number===1))return false;
  requireMatch((r.status==="ui_observed"||r.status==="recipient_confirmed")&&r.attempt_number===1&&await ctx.authorized(false));
  if(saved.state==="attempted"){
    requireMatch(await store.advanceObserved(saved,"observed"));
  }else if(!seen.replied){
    requireMatch(seen.claimToken&&(completing||await store.advanceObserved(saved,"complete_attempted")));
    if(!ctx.canCall())return false;
    const completed=await deps.gateway.call("complete_observed_reply",{...params,token:seen.claimToken,
      reason:"Original reply observed for the recorded Turn"});
    if(completed.state!=="ok")
      throw new ConnectorIngressError("reply_unconfirmed","The original wx reply association must be read back");
  }else if(seen.final){
    requireMatch(await store.advanceObserved(saved,"completed"));
    return true;
  }else{
    requireMatch(seen.finish==="completed"||(seen.finish===null&&await store.advanceObserved(saved,"finish")));
    if(!ctx.canCall())return false;
    const finished=await deps.gateway.call("finish_turn",{...scope,token:seen.transportToken,status:"completed"});
    if(finished.state!=="ok")
      throw new ConnectorIngressError("finish_unconfirmed","The original wx Turn finish must be read back");
  }
  return false;
}
