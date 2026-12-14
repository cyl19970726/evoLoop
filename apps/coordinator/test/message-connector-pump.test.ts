import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import Fastify from "fastify";
import type { WorkflowService } from "@evoloop/core";
import type { ConnectorMessageLink, ConnectorRouteRecord, ConnectorSource,
  ConnectorTrustedAdmission, ConnectorUnhandledEvent } from "@evoloop/contracts/message-connectors";
import { ConnectorIngressPump, type ConnectorIngressPumpDeps } from "../src/message-connectors/pump.ts";
import { registerConnectorRouteReads } from "../src/message-connectors/routes.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const conversationId = "a".repeat(32);
const sourceUuid=(source:ConnectorSource,purpose:string)=>{
  const bytes=createHash("sha256").update(JSON.stringify([purpose,source.source.provider,
    source.source.connectionId,source.source.conversationId,source.deliveryId,source.eventCursor])).digest();
  bytes[6]=(bytes[6]!&0x0f)|0x40;bytes[8]=(bytes[8]!&0x3f)|0x80;
  const hex=bytes.subarray(0,16).toString("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};
const route: ConnectorRouteRecord = {projectId: id(1), bindingId: id(2),
  source: {provider: "wechat", connectionId: "synthetic", conversationId},
  conversationLabel: "Synthetic conversation", conversationKind: "group", targetSessionId: id(3),
  targetThreadId: "synthetic-thread", targetActorId: "receiver", senderActorId: "sender",
  owner: "owner", epoch: 7, sessionRef: "restricted-session", mode: "restricted",
  readScope: "project", sendTargets: [], senderIds: ["peer"], internalTargets: [], state: "active",
  capabilities: {history: true, search: false, subscribe: true, sendText: false,
    sendMedia: false, receipt: "none"}, policyHash: "b".repeat(64), version: 3,
  createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString()};

function fixture(total = 2, alreadyClaimed = false,
  bodyFor:(cursor:number)=>unknown=(cursor)=>`message ${cursor}`,
  senderFor:(cursor:number)=>string=(_cursor)=>"peer") {
  let current = route, qualified = true, enabled = true, write = true;
  let claimed = alreadyClaimed, decision: string | null = null, nextPending = false, nextClaimed = false;
  let decisionRowPatch: Record<string, unknown> = {};
  const calls: string[] = [], admissions: ConnectorTrustedAdmission[] = [], errors: unknown[] = [];
  const unhandled: ConnectorUnhandledEvent[] = [];
  const saved = new Map<number, ConnectorMessageLink>();
  let failAdmission = false, failEvents = false;
  let onCall: ((method: string) => void) | null = null;
  const gateway = {call: async (method: string, params: Record<string, unknown>) => {
    calls.push(method);
    onCall?.(method);
    const common = {method, businessRequestId: null, correlationId: "synthetic"};
    if (method === "binding") return {...common, state: "ok", result: {conversation_id: conversationId,
      owner: "owner", epoch: 7, control: "active", owner_session_ref: route.sessionRef,
      thread_id: route.targetThreadId}};
    if (method === "inbox_status") return {...common, state: "ok", result: {conversation_id: conversationId,
      owner: "owner", epoch: 7, deliveries: [{delivery_id: 12, owner: "owner", epoch: 7,
        cursor_start: 2, cursor_end: total + 1, status: decision ?? (claimed ? "claimed" : "pending"),
        ...(decision ? decisionRowPatch : {})},
      ...(nextPending ? [{delivery_id: 13, owner: "owner", epoch: 7, cursor_start: total + 2,
        cursor_end: total + 2, status: nextClaimed ? "claimed" : "pending"}] : [])]}};
    if (method === "inbox_claim") {
      const next = nextPending && decision !== null;
      if (next) nextClaimed = true; else claimed = true;
      return {...common, state: "ok", result: {conversation_id: conversationId,
        status: "claimed", delivery_id: next ? 13 : 12, owner: "owner", epoch: 7, token: "private",
        cursor_start: next ? total + 2 : 2, cursor_end: next ? total + 2 : total + 1}};
    }
    if (method === "inbox_show") return {...common, state: "ok", result: {conversation_id: conversationId,
      delivery_id: params.delivery_id, owner: "owner", epoch: 7, status: "claimed",
      session_ref: route.sessionRef, cursor_start: params.delivery_id === 13 ? total + 2 : 2,
      cursor_end: params.delivery_id === 13 ? total + 2 : total + 1}};
    assert.equal(method, "events");
    assert.ok(typeof params.after === "number" && params.after >= 1);
    if (failEvents) return {...common, state: "unknown", reason: "response_unknown"};
    if (params.delivery_id === 13) return {...common, state: "ok", result: {
      conversation_id: conversationId, delivery_id: 13,
      events: [{cursor: total + 2, kind: "message_observed", direction: "incoming",
        message: {sender: "peer", content: {Text: "next message"}}}],
      next_cursor: total + 2, has_more: false}};
    const first = (params.after as number) + 1;
    const last = Math.min(total + 1, first + (params.limit as number) - 1);
    return {...common, state: "ok", result: {conversation_id: conversationId, delivery_id: 12,
      events: Array.from({length: Math.max(0, last - first + 1)}, (_, n) => first + n).map(cursor =>
        ({cursor, kind: "message_observed", direction: "incoming",
          message: {sender: senderFor(cursor), content: {Text: bodyFor(cursor)}}})),
      next_cursor: last, has_more: last < total + 1}};
  }};
  const deps: ConnectorIngressPumpDeps = {
    gateway: gateway as unknown as ConnectorIngressPumpDeps["gateway"],
    projects: async () => [route.projectId],
    routes: {list: async () => ({items: [current], nextCursor: null}), get: async () => current},
    links: {getBySource: async (_projectId: string, source: ConnectorSource) => saved.get(source.eventCursor) ?? null,
      getUnhandledBySource:async(_projectId:string,source:ConnectorSource)=>
        unhandled.some(value=>value.source.eventCursor===source.eventCursor),
      recordUnhandled:async input=>{unhandled.push(input);},
      admitTrusted: async input => {
        admissions.push(input);
        if (failAdmission) throw new Error("commit outcome unknown");
        const link = { ...input, decision: "admitted", routeOwner: input.gateway.owner,
          routeEpoch: input.gateway.epoch, routeSessionRef: input.gateway.sessionRef } as unknown as ConnectorMessageLink;
        saved.set(input.source.eventCursor, link);
        return link;
      }},
    canWrite: () => write, enabled: async () => enabled, qualifyReceiver: async () => qualified,
    pollIntervalMs: 1000, onError: error => { errors.push(error); }
  };
  return {pump: new ConnectorIngressPump(deps), calls, admissions, unhandled, errors,
    setRoute: (value: ConnectorRouteRecord) => { current = value; },
    setQualified: (value: boolean) => { qualified = value; },
    setEnabled: (value: boolean) => { enabled = value; },
    setWrite: (value: boolean) => { write = value; },
    setDecision: (value: string) => { decision = value; },
    setDecisionRowPatch: (value: Record<string, unknown>) => { decisionRowPatch = value; },
    setNextPending: () => { nextPending = true; },
    setOnCall: (callback: (method: string) => void) => { onCall = callback; },
    failAdmission: () => { failAdmission = true; }, failEvents: () => { failEvents = true; },
    restoreEvents: () => { failEvents = false; },
    seedLinks: () => { for(let cursor=2;cursor<=total+1;cursor++){
      const source:ConnectorSource={source:route.source,deliveryId:12,cursorStart:2,cursorEnd:total+1,
        eventCursor:cursor,participantId:"peer",replyToEventCursor:null};
      saved.set(cursor,{projectId:route.projectId,bindingId:route.bindingId,routeVersion:route.version,
        source,messageId:sourceUuid(source,"message"),messageOperationId:sourceUuid(source,"operation"),
        decisionId:sourceUuid(source,"decision"),decision:"admitted"} as ConnectorMessageLink);
    }}};
}

test("qualified active ingress uses stable source IDs and the original platform admission", async () => {
  const f = fixture();
  await f.pump.tick();
  assert.deepEqual(f.calls, ["binding", "inbox_status", "inbox_claim", "inbox_show", "events"]);
  assert.equal(f.admissions.length, 2);
  assert.deepEqual(f.admissions.map(x => x.source.eventCursor), [2, 3]);
  assert.deepEqual(f.admissions[0]?.gateway, {owner: "owner", epoch: 7, sessionRef: "restricted-session"});
  assert.equal(f.admissions[0]?.source.participantId, "peer");
  assert.notEqual(f.admissions[0]?.messageId, f.admissions[0]?.messageOperationId);
  await f.pump.tick();
  assert.equal(f.admissions.length, 2, "saved source links prevent a second platform write");
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1,
    "without an explicit wx decision the original delivery prevents another claim");
  assert.deepEqual(f.errors, []);
});

test("unsupported incoming events are durably classified instead of disappearing with the cursor", async()=>{
  for(const [body,reason] of [
    [()=>null,"unsupported_content"],
    [()=>"   ","empty_text"],
    [()=>"x".repeat(16_001),"text_too_large"],
  ] as const){
    const f=fixture(1,false,body);
    await f.pump.tick();
    assert.equal(f.admissions.length,0,reason);
    assert.deepEqual(f.unhandled.map(value=>value.reason),[reason]);
    assert.deepEqual(f.errors,[]);
  }
});

test("mixed text and unsupported content preserves both outcomes",async()=>{
  const f=fixture(2,false,cursor=>cursor===3?undefined:`message ${cursor}`);
  await f.pump.tick();
  assert.deepEqual(f.admissions.map(value=>value.source.eventCursor),[2]);
  assert.deepEqual(f.unhandled.map(value=>[value.source.eventCursor,value.reason]),[[3,"unsupported_content"]]);
});

test("an incoming sender outside the reviewed allowlist is recorded and denied",async()=>{
  const f=fixture(1,false,cursor=>`message ${cursor}`,()=> "unapproved-person");
  await f.pump.tick();
  assert.deepEqual(f.admissions,[]);
  assert.deepEqual(f.unhandled.map(value=>[value.source.participantId,value.reason]),
    [["unapproved-person","sender_not_allowed"]]);
});

type ConnectorReplyKind='native'|'bounded_unread';
function standardDeliveryFixture(sendOutcome:'ok'|'unknown'|'managed_queued'='ok', kinds=['message_observed'], missingEditSender=false){
  const end=kinds.length+1;
  const pendingReview=new Map<number,ConnectorUnhandledEvent>();
  let admissions=0;
  let terminalRows:Record<string,unknown>[]|null=null;
  let completeUnknown=false,completeLostBeforeWrite=false,cas=true,casAttempts=0,ambiguous=false;
  let qualified=true,claimToken='claim-token',tokenEvidence=true,claimPolicyMatches=true;
  let qualificationChecksLeft=Infinity;
  let notAcquiredOnce=false;
  let resultApp='app',resultStatus:string|undefined,shownTurnId='native-turn',eventCursor=2;
  const resultKeys:unknown[]=[];
  let resultPatch:Record<string,unknown>={};
  const standard={...route,mode:'standard' as const,sessionRef:'standard-session',
    sendTargets:[conversationId],capabilities:{...route.capabilities,sendText:true}};
  let currentRoute=standard,claimed=false,turnState:string|null=null,decisionStatus:string|null=null;
  let messageState='queued',processingState:string|null=null,nativeTurnId:string|null=null;
  let response:string|null=null,responseKind:ConnectorReplyKind|null=null;
  let savedDecision:Record<string,unknown>|null=null,resultCalls=0;
  let sentText:string|null=null,completeParams:Record<string,unknown>|null=null;
  let transportAttempt:{routeVersion:number;recordTurnId:string|null;finishStatus:string|null}|null=null;
  let claimAttempt:Record<string,unknown>|null=null;
  const calls:string[]=[],errors:unknown[]=[],admitted=new Map<number,ConnectorMessageLink>();
  const incidents: Parameters<ConnectorIngressPumpDeps["onError"]>[1][]=[];
  const result=(method:string,value:Record<string,unknown>)=>({state:'ok' as const,method,
    businessRequestId:null,correlationId:'fixture',result:value});
  const gateway={call:async(method:string,params:Record<string,unknown>)=>{
    calls.push(method);
    if(method==='binding')return result(method,{conversation_id:conversationId,control:'active',owner:'owner',epoch:7,
      owner_session_ref:standard.sessionRef,thread_id:standard.targetThreadId});
    if(method==='inbox_status')return result(method,{conversation_id:conversationId,owner:'owner',epoch:7,
      deliveries:terminalRows??[{delivery_id:12,owner:'owner',epoch:7,cursor_start:2,cursor_end:end,
        request_id:decisionStatus==='replied'?'app.'+savedDecision?.requestId:null,
        session_ref:'standard-session',status:decisionStatus??(claimed?'claimed':'pending')}]});
    if(method==='inbox_claim'){assert.equal(claimAttempt?.routeVersion,currentRoute.version);
      if(notAcquiredOnce){notAcquiredOnce=false;return result(method,{status:'session_busy'});}
      assert.equal(claimAttempt?.observed,false);claimed=true;return result(method,{conversation_id:conversationId,
      status:'claimed',delivery_id:12,owner:'owner',epoch:7,token:'claim-token',cursor_start:2,cursor_end:end});}
    if(method==='inbox_show')return result(method,{conversation_id:conversationId,delivery_id:12,
      owner:'owner',epoch:7,status:'claimed',session_ref:'standard-session',
      cursor_start:2,cursor_end:end,token:claimToken,turn_state:turnState,
      ...(turnState==='completed'?{turn_id:shownTurnId,thread_id:standard.targetThreadId}:{})});
    if(method==='transport_status')return result(method,{conversation_id:conversationId,
      deliveries:turnState==='reserved'||turnState==='recorded'?[{delivery_id:12,
        conversation_id:conversationId,owner:'owner',epoch:7,status:'claimed',turn_state:turnState,
        session_ref:'standard-session',thread_id:turnState==='recorded'?'thread':null,
        turn_id:turnState==='recorded'?'native-turn':null,transport_token:'transport-token'}]:[]});
    if(method==='reserve_turn'){turnState='reserved';return result(method,{delivery_id:12,turn_state:'reserved',
      session_ref:'standard-session',already_reserved:false});}
    if(method==='events')return result(method,{conversation_id:conversationId,delivery_id:12,
      events:kinds.map((kind,index)=>({cursor:index+2,kind:kind==='image'?'message_observed':kind,
        direction:'incoming',message:{sender:missingEditSender&&kind==='message_updated'?null:'peer',
          content:kind==='image'?{Image:{}}:{Text:'hello'}}})),
      next_cursor:end,has_more:false});
    if(method==='record_turn'){assert.equal(params.turn_id,'native-turn');turnState='recorded';
      return result(method,{delivery_id:12,turn_state:'recorded',thread_id:'thread',turn_id:'native-turn'});}
    if(method==='finish_turn'){turnState=String(params.status);return result(method,{delivery_id:12,turn_state:turnState});}
    if(method==='send_text'){
      sentText=String(params.text);
      if(sendOutcome==='unknown')return{state:'unknown' as const,method,businessRequestId:params.request_id,
        correlationId:null,reason:'response_unknown' as const};
      return result(method,{status:sendOutcome==='managed_queued'?'managed_queued':'ui_observed'});
    }
    if(method==='result')resultKeys.push(params.request_id);
    if(method==='result'&&resultStatus==='unknown')return {state:'unknown',method,reason:'response_unknown'};
    if(method==='result')return result(method,{application_id:resultApp,conversation_id:conversationId,
      request_id:resultApp+'.'+params.request_id,status:resultStatus??(resultCalls++===0?'pending':'ui_observed'),
      text_sha256:createHash('sha256').update(sentText??'','utf8').digest('hex'),attempt_number:1,...resultPatch});
    if(method==='complete'){assert.equal(savedDecision?.state,'complete_attempted');
      assert.equal(params.token,claimToken);
      completeParams=params;
      if(completeLostBeforeWrite)return {state:'unknown',method,reason:'response_unknown'};
      decisionStatus=params.decision==='reply'?'replied':params.decision==='defer'?'deferred':
        params.decision==='draft'?'draft':'skipped';
      if(completeUnknown)return {state:'unknown',method,reason:'response_unknown'};
      return result(method,{delivery_id:12,status:decisionStatus});}
    throw new Error(`unexpected ${method}`);
  }};
  const decisions={unhandled:async()=>[...pendingReview.values()],messages:async()=>admitted.size===0?[]:[{eventCursor,messageId:admitted.get(2)?.messageId,messageState,processingState,
    nativeTurnId,response,responseKind}],
    claim:async()=>claimAttempt&&{...claimAttempt,tokenHash:tokenEvidence?claimAttempt.tokenHash:undefined},
    markClaimAttempted:async(_project:string,_binding:string,_delivery:number,routeVersion:number)=>{
      if(claimAttempt&&!claimAttempt.retryAllowed)return false;
      claimAttempt={routeVersion,observed:false};return true;},
    markClaimNotAcquired:async()=>{claimAttempt={...claimAttempt,retryAllowed:true};return true;},
    markClaimObserved:async(_p:string,_b:string,_d:number,_v:number,value:Record<string,unknown>)=>{
      if(!claimAttempt||claimAttempt.observed)return false;
      claimAttempt={...claimAttempt,...value,observed:true};return true;},
    matchesClaimPolicy:async()=>claimPolicyMatches,
    pendingClaimedDeliveries:async()=>claimAttempt?.observed&&savedDecision?.state!=='completed'?[12]:[],
    transport:async()=>transportAttempt,
    markReserve:async(_p:string,_b:string,_d:number,routeVersion:number)=>{if(transportAttempt)return false;
      transportAttempt={routeVersion,recordTurnId:null,finishStatus:null};return true;},
    markRecord:async(_project:string,_binding:string,_delivery:number,_version:number,turnId:string)=>{
      if(!transportAttempt||transportAttempt.recordTurnId)return false;
      transportAttempt.recordTurnId=turnId;return true;},
    markFinish:async(_project:string,_binding:string,_delivery:number,_version:number,status:string)=>{
      if(!transportAttempt||transportAttempt.finishStatus)return false;
      transportAttempt.finishStatus=status;return true;},
    unresolved:async()=>!savedDecision||savedDecision.state==='completed'?[]:
      ambiguous?[savedDecision,{...savedDecision,deliveryId:99}]:[savedDecision],
    get:async(_project:string,_binding:string,delivery:number)=>delivery===12?savedDecision:null,prepare:async(input:Record<string,unknown>)=>{
      savedDecision={...input,state:'prepared'};return savedDecision;},
    markAttempted:async()=>{savedDecision={...savedDecision,state:'attempted'};return true;},
    markObserved:async()=>{savedDecision={...savedDecision,state:'observed'};},
    markCompleteAttempted:async()=>{savedDecision={...savedDecision,state:'complete_attempted'};return true;},
    markCompleteUnknown:async()=>{savedDecision={...savedDecision,state:'complete_unknown'};},
    markCompleted:async(_input:unknown,terminal:Record<string,unknown>)=>{
      casAttempts++;
      if(!cas)return false;
      if(savedDecision?.routeOwner!==terminal.owner||savedDecision?.routeEpoch!==terminal.epoch||
        savedDecision?.routeSessionRef!==terminal.sessionRef||
        savedDecision?.conversationId!==terminal.conversationId||
        savedDecision?.cursorStart!==terminal.cursorStart||savedDecision?.cursorEnd!==terminal.cursorEnd)
        return false;
      savedDecision={...savedDecision,state:'completed'};return true;}};
  const createPump=()=>new ConnectorIngressPump({gateway:gateway as unknown as ConnectorIngressPumpDeps['gateway'],
    projects:async()=>[route.projectId],routes:{list:async()=>({items:[currentRoute],nextCursor:null}),
      get:async()=>currentRoute},
    links:{getBySource:async(_project:string,source:ConnectorSource)=>admitted.get(source.eventCursor)??null,
      admitTrusted:async input=>{const link=input as unknown as ConnectorMessageLink;
        admissions++;
        admitted.set(input.source.eventCursor,link);return link;},
      recordUnhandled:async input=>{
        const prior=pendingReview.get(input.source.eventCursor);
        if(prior)assert.deepEqual(input,prior);
        pendingReview.set(input.source.eventCursor,input);
      },
      getUnhandledBySource:async(_project,source)=>pendingReview.has(source.eventCursor)},
    decisions:decisions as unknown as NonNullable<ConnectorIngressPumpDeps['decisions']>,
    canWrite:()=>true,enabled:async()=>true,qualifyReceiver:async()=>qualified&&qualificationChecksLeft-- > 0,pollIntervalMs:1000,
    onError:(error,incident)=>{errors.push(error);incidents.push(incident);}});
  return {pump:createPump(),createPump,calls,errors,incidents,pendingReview,admitted,admissions:()=>admissions,
    currentRoute:()=>currentRoute,loseCompleteBeforeWrite:()=>{completeLostBeforeWrite=true;},
    restoreComplete:()=>{completeLostBeforeWrite=false;},qualify:(value:boolean)=>{qualified=value;},
    limitQualificationChecks:(count:number)=>{qualificationChecksLeft=count;},
    changeClaimToken:()=>{claimToken='another-claim-token';},omitTokenEvidence:()=>{tokenEvidence=false;},changeClaimPolicy:()=>{claimPolicyMatches=false;},
    refuseFirstClaim:()=>{notAcquiredOnce=true;},pause:()=>{currentRoute={...standard,state:'paused',version:4};},
    finishReply:(text:string|null,kind:ConnectorReplyKind)=>{
      currentRoute={...standard,state:'paused',version:4};
      messageState='replied';processingState='completed';nativeTurnId='native-turn';
      response=text;responseKind=kind;},
    seedDecision:(decision:string)=>{savedDecision={projectId:standard.projectId,bindingId:standard.bindingId,
      deliveryId:12,routeVersion:standard.version,routeOwner:standard.owner,routeEpoch:standard.epoch,
      routeSessionRef:standard.sessionRef,conversationId,cursorStart:2,cursorEnd:end,
      decision,state:'prepared',requestId:null,content:null};},
    setTerminal:(rows:Record<string,unknown>[])=>{terminalRows=rows;},
    loseComplete:()=>{completeUnknown=true;},rejectCas:()=>{cas=false;},casAttempts:()=>casAttempts,
    setResult:(status:string)=>{resultStatus=status;},resultKeys,
    patchResult:(patch:Record<string,unknown>)=>{resultPatch=patch;},
    driftTurn:()=>{shownTurnId='different-turn';},
    rollBackTurn:()=>{turnState='reserved';transportAttempt=null;},
    dropTurn:()=>{if(transportAttempt)transportAttempt.recordTurnId=null;},
    moveMessage:()=>{eventCursor=3;},unfinish:()=>{processingState='running';},
    makeAmbiguous:()=>{ambiguous=true;},originalApp:(app:string)=>{resultApp=app;},
    resume:()=>{currentRoute={...standard,version:5};},
    response:()=>response,savedDecision:()=>savedDecision,sentText:()=>sentText,
    sends:()=>calls.filter(value=>value==='send_text').length,completeParams:()=>completeParams};
}

const terminalRow={delivery_id:12,owner:'owner',epoch:7,session_ref:'standard-session',
  cursor_start:2,cursor_end:2,status:'deferred',request_id:null};
const nextRow={...terminalRow,delivery_id:13,cursor_start:3,cursor_end:3,status:'pending'};
test('an explicitly unacquired standard batch uses the reactivated route version after restart',async()=>{
  const f=standardDeliveryFixture('ok',['message_updated']);
  f.refuseFirstClaim();
  await f.pump.tick();
  assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
  f.pause();
  const restarted=f.createPump();
  await restarted.tick();
  assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
  f.resume();
  for(let i=0;i<4;i++)await restarted.tick();
  assert.equal(f.calls.filter(x=>x==='inbox_claim').length,2);
  assert.equal(f.savedDecision()?.routeVersion,5);
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.sends(),0);
});

for(const recovery of ['live','restart','unknown','unknown-restart']){
  test('terminal conflicts block both completion and the next claim: '+recovery,async()=>{
    for(const fault of ['skipped','replied','draft','duplicate','missing','session','epoch','cursor','conversation',
      'request','thread','stale-skip','cas','two-open','other-claim']){
      const f=standardDeliveryFixture('ok',['message_updated']);
      if(recovery.startsWith('unknown'))f.loseComplete();
      await f.pump.tick();await f.pump.tick();
      assert.equal(f.savedDecision()?.state,'complete_attempted');
      const row:Record<string,unknown>={...terminalRow};
      if(['skipped','replied','draft'].includes(fault))row.status=fault;
      if(fault==='session')row.session_ref=null;
      if(fault==='epoch')row.epoch=8;
      if(fault==='thread')row.thread_id='different-thread';
      if(fault==='cursor')row.cursor_end=3;
      if(fault==='conversation')row.conversation_id='b'.repeat(32);
      if(fault==='request')row.request_id='app.extra';
      if(fault==='stale-skip'){f.savedDecision()!.decision='skip';row.status='skipped';}
      if(fault==='cas')f.rejectCas();
      if(fault==='two-open')f.makeAmbiguous();
      f.setTerminal([...(fault==='missing'?[]:[row]),...(fault==='duplicate'?[{...row}]:[]),
        {...nextRow,status:fault==='other-claim'?'claimed':'pending'}]);
      const pump=recovery.endsWith('restart')?f.createPump():f.pump;
      for(let tick=0;tick<3;tick++)await pump.tick();
      assert.equal(f.savedDecision()?.state,'complete_attempted',fault);
      assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1,fault);
      assert.equal(f.calls.filter(x=>x==='complete').length,1,fault);
      assert.equal(f.sends(),0,fault);
      if(fault!=='cas')assert.equal(f.casAttempts(),0,fault);
      else assert.ok(f.casAttempts()>0);
    }
  });
  test('a unique deferred observation releases only the original update: '+recovery,async()=>{
    const f=standardDeliveryFixture('ok',['message_updated']);
    if(recovery.startsWith('unknown'))f.loseComplete();
    await f.pump.tick();await f.pump.tick();
    f.savedDecision()!.state='complete_unknown';
    f.setTerminal([{...terminalRow,delivery_id:8,session_ref:null,status:'skipped'},terminalRow,nextRow]);
    const pump=recovery.endsWith('restart')?f.createPump():f.pump;
    await pump.tick();
    assert.equal(f.savedDecision()?.state,'completed');
    assert.equal(f.casAttempts(),1);
    assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
    assert.equal(f.sends(),0);
  });
}
test('an unconfirmed defer remains visible after restart until the original batch is settled',async t=>{
  const f=standardDeliveryFixture('ok',['message_updated']);
  f.loseCompleteBeforeWrite();
  await f.pump.tick();await f.pump.tick();
  f.omitTokenEvidence();
  assert.equal(f.savedDecision()?.state,'complete_attempted');
  assert.equal(f.completeParams()?.decision,'defer');
  f.setTerminal([{...terminalRow,status:'claimed'},nextRow]);

  const restarted=f.createPump();
  const {projectId,bindingId,version}=f.currentRoute();
  const app=Fastify();
  t.after(()=>app.close());
  app.decorateRequest("principal",null);
  app.addHook("onRequest",async request=>{
    request.principal={actorId:"reader",projectIds:[projectId],permissions:[]};
  });
  registerConnectorRouteReads(app,{getProject:async()=>({})} as unknown as WorkflowService,{
    list:async()=>({items:[f.currentRoute()],nextCursor:null}),get:async()=>f.currentRoute(),
    operation:async()=>null,create:async()=>f.currentRoute(),update:async()=>f.currentRoute(),
  },()=>true,undefined,undefined,undefined,restarted.blockage.bind(restarted));
  const listed=async()=>(await app.inject({url:`/api/projects/${projectId}/message-connectors/routes`})).json().items[0];

  const blockage={deliveryId:12,reason:'completion_unconfirmed'};
  for(let tick=0;tick<8;tick++){
    await restarted.tick();
    assert.deepEqual((await listed()).blockage,blockage);
  }
  assert.equal(f.savedDecision()?.state,'complete_attempted');
  assert.deepEqual(f.incidents,Array.from({length:9},()=>({projectId,bindingId,...blockage})));
  f.qualify(false);
  await restarted.tick();
  assert.deepEqual((await listed()).blockage,{deliveryId:12,reason:'binding_unavailable'});
  assert.equal(f.savedDecision()?.state,'complete_attempted');
  assert.equal(f.casAttempts(),0);
  f.qualify(true);
  assert.equal(restarted.blockage(projectId,bindingId,version+1),undefined);
  assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
  assert.equal(f.calls.filter(x=>x==='complete').length,1);
  assert.equal(f.sends(),0);

  f.setTerminal([terminalRow,nextRow]);
  await restarted.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal((await listed()).blockage,undefined);
  assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
  assert.equal(f.calls.filter(x=>x==='complete').length,1);
});

test('a durable claim without a decision identifies the original batch after a restart',async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  assert.equal(f.admissions(),1);
  assert.equal(f.savedDecision(),null);
  f.qualify(false);
  const restarted=f.createPump();
  await restarted.tick();
  let {projectId,bindingId,version}=f.currentRoute();
  assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'binding_unavailable'});
  f.pause();
  version=f.currentRoute().version;
  await restarted.tick();
  assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'binding_unavailable'});
  assert.equal(f.admissions(),1);
  assert.equal(f.calls.filter(method=>method==='inbox_claim').length,1);
});

test('a paused route reads back the original terminal batch after restart without claiming again',async t=>{
  const f=standardDeliveryFixture('ok',['message_updated']);
  f.loseComplete();
  await f.pump.tick();
  await f.pump.tick();
  assert.equal(f.savedDecision()?.state,'complete_attempted');
  f.pause();
  f.qualify(false);
  f.setTerminal([terminalRow,nextRow]);
  const restarted=f.createPump();
  const {projectId}=f.currentRoute();
  const app=Fastify();
  t.after(()=>app.close());
  app.decorateRequest("principal",null);
  app.addHook("onRequest",async request=>{
    request.principal={actorId:"reader",projectIds:[projectId],permissions:[]};
  });
  registerConnectorRouteReads(app,{getProject:async()=>({})} as unknown as WorkflowService,{
    list:async()=>({items:[f.currentRoute()],nextCursor:null}),get:async()=>f.currentRoute(),
    operation:async()=>null,create:async()=>f.currentRoute(),update:async()=>f.currentRoute(),
  },()=>true,undefined,undefined,undefined,restarted.blockage.bind(restarted));
  const listed=async()=>(await app.inject({url:`/api/projects/${projectId}/message-connectors/routes`})).json().items[0];
  await restarted.tick();
  assert.deepEqual((await listed()).blockage,{deliveryId:12,reason:'binding_unavailable'});
  assert.equal(f.casAttempts(),0);
  f.qualify(true);
  await restarted.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal((await listed()).blockage,undefined);
  assert.equal((await listed()).state,'paused');
  await restarted.tick();
  assert.equal(f.casAttempts(),1);
  assert.equal(f.calls.filter(method=>method==='inbox_claim').length,1);
  assert.equal(f.calls.filter(method=>method==='complete').length,1);
  assert.equal(f.sends(),0);
});

for(const resultStatus of ['unknown','managed_queued','pending']){
  test('paused restart reports the original reply while its result is '+resultStatus,async()=>{
    const f=standardDeliveryFixture();
    await f.pump.tick();
    f.finishReply('answer','native');
    f.loseComplete();
    for(let i=0;i<8&&!f.completeParams();i++)await f.pump.tick();
    assert.equal(f.savedDecision()?.state,'complete_attempted');
    const original=f.savedDecision()?.requestId;
    assert.ok(original);
    const restarted=f.createPump();
    const {projectId,bindingId,version}=f.currentRoute();
    f.setResult(resultStatus);
    await restarted.tick();
    assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'reply_unconfirmed'});
    assert.deepEqual(f.incidents.at(-1),{projectId,bindingId,deliveryId:12,reason:'reply_unconfirmed'});
    f.qualify(false);
    await restarted.tick();
    assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'binding_unavailable'});
    f.qualify(true);
    await restarted.tick();
    assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'reply_unconfirmed'});
    assert.deepEqual(f.incidents.at(-1),{projectId,bindingId,deliveryId:12,reason:'reply_unconfirmed'});
    assert.equal(f.savedDecision()?.state,'complete_attempted');
    assert.equal(f.casAttempts(),0);
    f.setResult('ui_observed');
    await restarted.tick();
    assert.equal(f.savedDecision()?.state,'completed');
    assert.equal(restarted.blockage(projectId,bindingId,version),undefined);
    assert.deepEqual(new Set(f.resultKeys),new Set([original]));
    assert.equal(f.casAttempts(),1);
    assert.equal(f.calls.filter(method=>method==='inbox_claim').length,1);
    assert.equal(f.calls.filter(method=>method==='complete').length,1);
    assert.equal(f.sends(),1);
  });
}

test('failed final qualification leaves the paused terminal batch visible until it can be recorded',async()=>{
  const f=standardDeliveryFixture('ok',['message_updated']);
  f.loseComplete();
  await f.pump.tick();
  await f.pump.tick();
  f.pause();
  const {projectId,bindingId,version}=f.currentRoute();
  const restarted=f.createPump();
  f.limitQualificationChecks(2);
  await restarted.tick();
  assert.equal(f.savedDecision()?.state,'complete_attempted');
  assert.equal(f.casAttempts(),0);
  assert.deepEqual(restarted.blockage(projectId,bindingId,version),{deliveryId:12,reason:'binding_unavailable'});
  assert.deepEqual(f.incidents.at(-1),{projectId,bindingId,deliveryId:12,reason:'binding_unavailable'});
  f.limitQualificationChecks(Infinity);
  await restarted.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(restarted.blockage(projectId,bindingId,version),undefined);
  assert.equal(f.casAttempts(),1);
  assert.equal(f.sends(),0);
});

for(const drift of ['token','missing evidence','policy','qualification'] as const){
  test('a prepared non-sending decision keeps its original checkpoint when the '+drift+' changes',async()=>{
    const f=standardDeliveryFixture();
    await f.pump.tick();f.finishReply(null,'native');
    for(let i=0;i<4&&!f.calls.includes('finish_turn');i++)await f.pump.tick();
    assert.ok(f.calls.includes('finish_turn'));
    f.seedDecision('skip');
    f.resume();
    if(drift==='token')f.changeClaimToken();
    if(drift==='missing evidence')f.omitTokenEvidence();
    if(drift==='policy')f.changeClaimPolicy();
    if(drift==='qualification')f.qualify(false);
    const restarted=f.createPump();
    await restarted.tick();
    await restarted.tick();
    const {projectId,bindingId,version}=f.currentRoute();
    assert.equal(f.savedDecision()?.state,'prepared');
    assert.deepEqual(restarted.blockage(projectId,bindingId,version),
      {deliveryId:12,reason:drift==='qualification'?'binding_unavailable':'completion_unconfirmed'});
    assert.equal(f.calls.filter(method=>method==='complete').length,0);
    assert.equal(f.calls.filter(method=>method==='inbox_claim').length,1);
    assert.equal(f.sends(),0);
  });
}

for(const interruption of ['before write','after write','changed token'] as const){
  test('non-sending completion recovers only the original attempt: '+interruption,async()=>{
    const f=standardDeliveryFixture('ok',['message_updated']);
    if(interruption==='after write')f.loseComplete();
    else f.loseCompleteBeforeWrite();
    await f.pump.tick();await f.pump.tick();
    assert.equal(f.savedDecision()?.state,'complete_attempted');
    const original=f.completeParams();
    f.restoreComplete();
    if(interruption==='changed token')f.changeClaimToken();
    const restarted=f.createPump();
    await restarted.tick();
    if(interruption==='before write')assert.equal(f.savedDecision()?.state,'complete_attempted');
    await restarted.tick();
    assert.equal(f.savedDecision()?.state,interruption==='changed token'?'complete_attempted':'completed');
    assert.deepEqual(f.completeParams(),original);
    assert.equal(f.calls.filter(x=>x==='complete').length,interruption==='before write'?2:1);
    assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
    assert.equal(f.sends(),0);
  });
}

test('reply terminal recovery reconciles the full request against the original result',async()=>{
  for(const fault of ['wrong-app','wrong-key','missing','bounded','queued','none']){
    const f=standardDeliveryFixture();
    await f.pump.tick();f.finishReply('answer','native');
    for(let i=0;i<8&&!f.completeParams();i++)await f.pump.tick();
    assert.equal(f.savedDecision()?.state,'complete_attempted');
    const key=f.savedDecision()?.requestId;
    f.resume();
    f.setTerminal([{...terminalRow,status:'replied',request_id:fault==='missing'?null:
      fault==='wrong-key'?'app.other':'app.'+key},nextRow]);
    if(fault==='wrong-app')f.originalApp('other_app');
    if(fault==='bounded'){f.finishReply('unread response','bounded_unread');f.resume();}
    if(fault==='queued')f.setResult('managed_queued');
    const pump=f.createPump();await pump.tick();
    assert.equal(f.savedDecision()?.state,fault==='none'?'completed':'complete_attempted',fault);
    assert.equal(f.sends(),1);
    assert.equal(f.calls.filter(x=>x==='complete').length,1);
    assert.equal(f.calls.filter(x=>x==='inbox_claim').length,1);
  }
});

for(const sent of ['ok','unknown'] as const){
  test('restart after '+sent+' send reads only its saved key and never replays a write',async()=>{
    for(const fault of ['none','unknown','managed_queued','prepared','missing-source','turn','missing-turn','regressed','content','key','cursor','running']){
      const f=standardDeliveryFixture(sent);
      await f.pump.tick();f.finishReply('answer','native');f.resume();
      for(let i=0;i<5&&!f.sends();i++)await f.pump.tick();
      assert.equal(f.sends(),1);
      const original=f.savedDecision()!;
      assert.equal(original.state,sent==='ok'?'observed':'attempted');
      if(fault==='unknown'||fault==='managed_queued')f.setResult(fault);
      if(fault==='prepared')original.state='prepared';
      if(fault==='missing-source')f.admitted.clear();
      if(fault==='turn')f.driftTurn();
      if(fault==='regressed')f.rollBackTurn();
      if(fault==='missing-turn')f.dropTurn();
      if(fault==='content')original.content='changed';
      if(fault==='key')original.requestId='other';
      if(fault==='cursor')f.moveMessage();
      if(fault==='running')f.unfinish();
      const restarted=f.createPump();
      for(let i=0;i<7;i++)await restarted.tick();
      assert.equal(f.sends(),1,fault);
      for(const method of ['inbox_claim','record_turn','finish_turn','reserve_turn'])
        assert.equal(f.calls.filter(x=>x===method).length,1,method);
      assert.equal(f.calls.filter(x=>x==='complete').length,fault==='none'?1:0,fault);
      assert.equal(f.savedDecision()?.state==='completed',fault==='none',fault);
      assert.equal(f.resultKeys.length>0,['none','unknown','managed_queued'].includes(fault),fault);
      assert.ok(f.resultKeys.every(value=>value===original.requestId),fault);
    }
  });
}

for(const afterComplete of [false,true]){
  test('original result requires the exact text digest and one observed attempt, after complete: '+afterComplete,async()=>{
    for(const patch of [{text_sha256:undefined},{text_sha256:'0'.repeat(64)},
      {attempt_number:undefined},{attempt_number:0},{attempt_number:2},{attempt_number:'1'},
      {status:'recipient_confirmed'}]){
      const f=standardDeliveryFixture();
      await f.pump.tick();f.finishReply('是原回复 🌿','native');f.resume();
      for(let i=0;i<8&&!(afterComplete?f.completeParams():f.sends());i++)await f.pump.tick();
      f.patchResult(patch);
      const pump=f.createPump();
      for(let i=0;i<5;i++)await pump.tick();
      const valid=patch.status==='recipient_confirmed';
      assert.equal(f.savedDecision()?.state==='completed',valid);
      assert.equal(f.calls.filter(x=>x==='complete').length,afterComplete||valid?1:0);
      assert.equal(f.sends(),1);
    }
  });
}

test('skip can close an ordinary empty response with no pending review',async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();f.finishReply(null,'native');
  for(let i=0;i<6;i++)await f.pump.tick();
  assert.deepEqual(f.errors,[]);
  assert.equal(f.completeParams()?.decision,'skip');
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.sends(),0);
});

test('an unsendable response completes only as a draft with a fixed reason',async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  const draft='synthetic private response'.repeat(100);
  f.finishReply(draft,'native');
  for(let i=0;i<6;i++)await f.pump.tick();
  assert.deepEqual(f.errors,[]);
  assert.equal(f.completeParams()?.decision,'draft');
  assert.equal(f.completeParams()?.text,draft);
  assert.equal(f.completeParams()?.reason,'Reply requires review before sending');
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.sends(),0);
});

test('queued result stays on the original request without completing or resending',async()=>{
  const f=standardDeliveryFixture('managed_queued');
  f.setResult('managed_queued');
  await f.pump.tick();f.finishReply('answer','native');
  for(let i=0;i<8;i++)await f.pump.tick();
  assert.deepEqual(f.errors,[]);
  assert.equal(f.sends(),1);
  assert.equal(f.completeParams(),null);
  assert.equal(f.savedDecision()?.state,'attempted');
  assert.ok(f.calls.filter(x=>x==='result').length>=2);
  f.setResult('ui_observed');
  for(let i=0;i<3;i++)await f.pump.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.sends(),1);
});

test('incoming update alone remains reviewable after restart without a new message',async()=>{
  const fixture=standardDeliveryFixture('ok',['message_updated']);
  await fixture.pump.tick();
  const restarted=fixture.createPump();
  for(let tick=0;tick<4;tick++)await restarted.tick();
  assert.deepEqual(fixture.errors,[]);
  assert.equal(fixture.admitted.size,0);
  assert.equal(fixture.pendingReview.size,1);
  const review=fixture.pendingReview.get(2)!;
  assert.equal(review.eventKind,'message_updated');
  assert.equal(review.reason,'unsupported_content');
  assert.equal(review.source.replyToEventCursor,null);
  assert.equal(JSON.stringify(review).includes('hello'),false);
  assert.equal(fixture.completeParams()?.decision,'defer');
  assert.equal(fixture.sends(),0);
  assert.equal(fixture.calls.filter(method=>method==='inbox_claim').length,1);
});

for (const kind of ['image']) {
  test(`text mixed with ${kind} retains review across replay and suppresses automatic reply`,async()=>{
    const fixture=standardDeliveryFixture('ok',['message_observed',kind]);
    await fixture.pump.tick();
    const restarted=fixture.createPump();
    await restarted.tick();
    fixture.finishReply('not for sending','native');
    for(let tick=0;tick<5;tick++)await restarted.tick();
    assert.deepEqual(fixture.errors,[]);
    assert.deepEqual([...fixture.admitted.keys()],[2]);
    assert.equal(fixture.admissions(),1);
    assert.deepEqual([...fixture.pendingReview.keys()],[3]);
    assert.equal(fixture.completeParams()?.decision,'defer');
    assert.equal(fixture.sends(),0);
    assert.equal(fixture.calls.filter(method=>method==='inbox_claim').length,1);
  });
}

test('a mixed edit stays inspectable while the reply to a fresh message can finish',async()=>{
  const f=standardDeliveryFixture('ok',['message_observed','message_updated'],true);
  await f.pump.tick();
  f.finishReply('answer to the fresh message','native');
  for(let tick=0;tick<8;tick++)await f.pump.tick();
  assert.deepEqual([...f.admitted.keys()],[2]);
  assert.equal(f.pendingReview.get(3)?.eventKind,'message_updated');
  assert.equal(f.sends(),1);
  assert.equal(f.completeParams()?.decision,'reply');
  assert.deepEqual(f.errors,[]);
});

test('restart after finishing the transport and before saving its decision recovers once',async()=>{
  const f=standardDeliveryFixture('ok',['message_observed']);
  await f.pump.tick();
  f.finishReply('answer','native');
  for(let tick=0;tick<4&&!f.calls.includes('finish_turn');tick++)await f.pump.tick();
  assert.ok(f.calls.includes('finish_turn'));
  assert.equal(f.savedDecision(),null);
  f.resume();
  const restarted=f.createPump();
  for(let tick=0;tick<8;tick++)await restarted.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.sends(),1);
  assert.equal(f.admissions(),1);
  assert.equal(f.calls.filter(method=>method==='finish_turn').length,1);
  assert.deepEqual(f.errors,[]);
});

test('restart after preparing a skip completes the original finished batch',async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  f.finishReply(null,'native');
  for(let tick=0;tick<4&&!f.calls.includes('finish_turn');tick++)await f.pump.tick();
  assert.ok(f.calls.includes('finish_turn'));
  f.seedDecision('skip');
  f.resume();
  const restarted=f.createPump();
  for(let tick=0;tick<6;tick++)await restarted.tick();
  assert.equal(f.savedDecision()?.state,'completed');
  assert.equal(f.completeParams()?.decision,'skip');
  assert.equal(f.sends(),0);
  assert.equal(f.admissions(),1);
  assert.equal(f.calls.filter(method=>method==='finish_turn').length,1);
  assert.deepEqual(f.errors,[]);
});

test('an update without a restart cannot be silently skipped or converted to a reply',async()=>{
  const fixture=standardDeliveryFixture('ok',['message_updated']);
  for(let tick=0;tick<4;tick++)await fixture.pump.tick();
  assert.deepEqual(fixture.errors,[]);
  assert.deepEqual([...fixture.pendingReview.keys()],[2]);
  assert.equal(fixture.admissions(),0);
  assert.equal(fixture.completeParams()?.decision,'defer');
  assert.equal(fixture.sends(),0);
});

test('a terminal batch must retain a disposition for every update',async()=>{
  const fixture=standardDeliveryFixture('ok',['message_updated','message_updated']);
  await fixture.pump.tick();
  fixture.pendingReview.delete(3);
  await fixture.createPump().tick();
  assert.match(String(fixture.errors[0]),/no saved disposition/);
  assert.equal(fixture.completeParams(),null);
  assert.equal(fixture.sends(),0);
  assert.equal(fixture.calls.filter(method=>method==='reserve_turn').length,1);
});

test('partial text replay cannot erase an image or complete the frozen batch',async()=>{
  const kinds=['message_observed','image'];
  const fixture=standardDeliveryFixture('ok',kinds);
  await fixture.pump.tick();
  kinds.pop();
  await fixture.createPump().tick();
  assert.match(String(fixture.errors[0]),/page end differs/);
  assert.deepEqual([...fixture.pendingReview.keys()],[3]);
  assert.equal(fixture.admissions(),1);
  assert.equal(fixture.completeParams(),null);
  assert.equal(fixture.sends(),0);
});

test('a prior skip decision cannot override a pending update',async()=>{
  const fixture=standardDeliveryFixture('ok',['message_updated']);
  await fixture.pump.tick();
  fixture.seedDecision('skip');
  await fixture.createPump().tick();
  assert.match(String(fixture.errors[0]),/conflicts with pending review/);
  assert.equal(fixture.completeParams(),null);
  assert.equal(fixture.sends(),0);
});

test('terminal recovery cannot complete an update without its saved review',async()=>{
  const fixture=standardDeliveryFixture('ok',['message_updated']);
  await fixture.pump.tick();
  fixture.pendingReview.clear();
  await fixture.createPump().tick();
  assert.match(String(fixture.errors[0]),/no saved disposition/);
  assert.equal(fixture.completeParams(),null);
  assert.equal(fixture.admissions(),0);
  assert.equal(fixture.sends(),0);
});

test("standard delivery reserves one Turn, sends one saved reply, and post-finish readback never replays it", async()=>{
  const f=standardDeliveryFixture('unknown');
  await f.pump.tick();assert.equal(f.calls.filter(value=>value==='reserve_turn').length,1);
  f.finishReply('answer','native');
  for(let index=0;index<6;index++)await f.pump.tick();
  assert.equal(f.errors.length,1);assert.equal(f.sends(),1,'unknown send is reconciled by original result, never replayed');
  assert.equal(f.calls.filter(value=>value==='record_turn').length,1);
  assert.equal(f.calls.filter(value=>value==='finish_turn').length,1);
  assert.ok(f.calls.filter(value=>value==='result').length>=2,"pending is polled by the original key");
  assert.equal(f.calls.filter(value=>value==='complete').length,1);
  assert.equal(f.savedDecision()?.state,'completed');
});

test("a bounded-unread system note is deferred and never sent",async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  const note='（本轮已结束，但它的原生记录超过 50 页，回复没有在有界读取内读出；完整回复见该 Session 的原生会话记录。）';
  f.finishReply(note,'bounded_unread');
  for(let index=0;index<6;index++)await f.pump.tick();
  assert.equal(f.sends(),0);
  assert.equal(f.savedDecision()?.decision,'defer');
  assert.equal(f.savedDecision()?.content,null);
  assert.equal(f.completeParams()?.decision,'defer');
  assert.match(String(f.completeParams()?.reason),/bounded read/);
  assert.equal(f.response(),note,'the original system note remains available for audit');
  assert.deepEqual(f.errors,[]);
});

test("a normal reply within the bounded read is still sent unchanged",async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  f.finishReply('the result of 5000 records','native');
  for(let index=0;index<6;index++)await f.pump.tick();
  assert.equal(f.sends(),1);
  assert.equal(f.sentText(),'the result of 5000 records');
  assert.equal(f.savedDecision()?.decision,'reply');
  assert.equal(f.completeParams()?.decision,'reply');
  assert.deepEqual(f.errors,[]);
});

test("similar user text is not mistaken for the bounded-unread system note",async()=>{
  const f=standardDeliveryFixture();
  await f.pump.tick();
  const userText='我读到了“回复没有在有界读取内读出”这句话。这是用户自己的正常答复。';
  f.finishReply(userText,'native');
  for(let index=0;index<6;index++)await f.pump.tick();
  assert.equal(f.sends(),1);
  assert.equal(f.sentText(),userText);
  assert.equal(f.savedDecision()?.decision,'reply');
  assert.deepEqual(f.errors,[]);
});

test("disabled route, unavailable qualifier, and lost coordinator lease block wx ingress", async () => {
  const f = fixture();
  f.setRoute({...route, state: "disabled"});
  await f.pump.tick();
  f.setRoute(route);
  f.setQualified(false);
  await f.pump.tick();
  f.setQualified(true);
  f.setEnabled(false);
  await f.pump.tick();
  f.setEnabled(true);
  f.setWrite(false);
  await f.pump.tick();
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.admissions, []);
});

test("a gateway binding pinned to another native Thread cannot ingest",async()=>{
  const f=fixture();
  f.setRoute({...route,targetThreadId:'different-thread'});
  await f.pump.tick();
  assert.deepEqual(f.calls,['binding']);
  assert.deepEqual(f.admissions,[]);
});

test("route deactivation after the original claim freezes and finishes that delivery without a new claim", async () => {
  const f = fixture();
  f.setOnCall(method => { if (method === "inbox_claim") f.setRoute({...route, state: "disabled"}); });
  await f.pump.tick();
  assert.deepEqual(f.calls, ["binding", "inbox_status", "inbox_claim", "inbox_show", "events"]);
  assert.equal(f.admissions.length, 2);
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1);
});

test("an unknown event read or admission stalls the binding without replaying the claim or write", async () => {
  for (const failure of ["events", "admission"]) {
    const f = fixture();
    if (failure === "events") f.failEvents(); else f.failAdmission();
    await f.pump.tick();
    const originalCalls = [...f.calls], originalAdmissions = [...f.admissions];
    assert.equal(f.errors.length, 1);
    await f.pump.tick();
    assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1);
    assert.deepEqual(f.admissions, originalAdmissions);
  }
});

test("a decided delivery stays pinned until recovery has checked every frozen page",async()=>{
  const f=fixture(301);
  f.failEvents();
  await f.pump.tick();
  f.restoreEvents();
  f.setDecision("skipped");
  f.seedLinks();
  f.setNextPending();
  await f.pump.tick();
  await f.pump.tick();
  assert.equal(f.calls.filter(method=>method==="inbox_claim").length,1);
  await f.pump.tick();
  assert.equal(f.calls.filter(method=>method==="inbox_claim").length,2);
  assert.deepEqual(f.admissions.map(value=>value.source.deliveryId),[13]);
});

test("an explicit decision on the original unknown delivery releases only a later delivery", async () => {
  const f = fixture();
  f.failEvents();
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1);
  f.restoreEvents();
  f.setDecision("skipped");
  f.seedLinks();
  f.setNextPending();
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1,
    "observe the original decision before considering the next claim");
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 2);
  assert.deepEqual(f.admissions.map(value => value.source.deliveryId), [13]);
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 2);
});

test("a terminal delivery without every original link never releases the next claim", async()=>{
  const f=fixture();
  f.failEvents();
  await f.pump.tick();
  f.restoreEvents();
  f.setDecision("skipped");
  f.setNextPending();
  await f.pump.tick();
  await f.pump.tick();
  assert.equal(f.calls.filter(method=>method==="inbox_claim").length,1,
    "the original source outcomes must be present before later work can start");
});

test("a terminal row with changed source identity cannot release an unknown claim", async () => {
  for (const changed of [{owner: "other"}, {epoch: 8}, {cursor_start: 3}, {cursor_end: 4}]) {
    const f = fixture();
    f.failEvents();
    await f.pump.tick();
    f.restoreEvents();
    f.setDecision("skipped");
    f.setDecisionRowPatch(changed);
    f.setNextPending();
    await f.pump.tick();
    await f.pump.tick();
    assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1,
      `changed ${Object.keys(changed)[0]} must retain the original uncertainty`);
  }
});

test("large frozen delivery advances across bounded pages and ticks without another claim", async () => {
  const f = fixture(320);
  await f.pump.tick();
  assert.equal(f.admissions.length, 300);
  assert.equal(f.calls.filter(method => method === "events").length, 10);
  await f.pump.tick();
  assert.equal(f.admissions.length, 320);
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 1);
  assert.deepEqual(f.errors, []);
});

test("restart with an original claimed delivery reconciles its source without a new claim or admission", async () => {
  const f = fixture(320, true);
  f.seedLinks();
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "events").length, 10);
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "events").length, 11);
  assert.equal(f.admissions.length, 0);
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 0);
});

test("a config disable observed after status prevents the claim", async () => {
  const f = fixture();
  f.setOnCall(method => { if (method === "inbox_status") f.setEnabled(false); });
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 0);
  assert.equal(f.admissions.length, 0);
});

test("stop during a busy tick prevents its later claim", async () => {
  const f = fixture();
  f.setOnCall(method => { if (method === "inbox_status") f.pump.stop(); });
  await f.pump.tick();
  await f.pump.tick();
  assert.equal(f.calls.filter(method => method === "inbox_claim").length, 0);
  assert.equal(f.admissions.length, 0);
});
