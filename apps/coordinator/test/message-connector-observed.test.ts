import {test} from "node:test";
import {writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {loadIntegrations} from "../src/configuration.ts";
import {closes} from "./configuration-sections-fixture.js";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {ConnectorIngressPump,type ConnectorIngressPumpDeps,type DeliveryDecision} from "../src/message-connectors/pump.ts";
import {observedPolicy} from "../src/message-connectors/observed-config.ts";
import type {ConnectorRouteRecord,ConnectorTrustedAdmission} from "@evoloop/contracts/message-connectors";

const cid="a".repeat(32),token="b".repeat(48),applicationId="synthetic";
const route:ConnectorRouteRecord={projectId:randomUUID(),bindingId:randomUUID(),version:3,state:"active",
  source:{provider:"wechat",connectionId:"synthetic",conversationId:cid},conversationKind:"group",conversationLabel:"test",
  targetThreadId:"thread",targetSessionId:randomUUID(),sessionRef:"session",owner:"owner",epoch:3,
  targetActorId:"member",senderActorId:"gateway",senderIds:["peer"],sendTargets:[cid],internalTargets:[],
  mode:"standard",readScope:"project",policyHash:"a".repeat(64),createdAt:"",updatedAt:"",
  capabilities:{sendText:true,sendMedia:false,history:true,search:false,subscribe:true,receipt:"none"}};

test("enrollment pins the exact application and route across reloads",()=>{
  const item={protocol:"observed-v1" as const,projectId:route.projectId,bindingId:route.bindingId,applicationId,
    enabled:true,connectionId:route.source.connectionId,conversationId:cid};
  const config={gateway:{executable:"/synthetic",configPath:"/private"},enabled:true,pollIntervalMs:500,observedReplies:[item]};
  assert.equal(observedPolicy(undefined,undefined,route),null);
  assert.deepEqual(observedPolicy(config,config,route),{applicationId,enabled:true});
  assert.equal(observedPolicy(config,{...config,observedReplies:[{...item,enabled:false}]},route)?.enabled,false);
  assert.throws(()=>observedPolicy(config,undefined,route));
  assert.throws(()=>observedPolicy(config,{...config,observedReplies:[{...item,applicationId:"other"}]},route));
  assert.throws(()=>observedPolicy(config,config,{...route,bindingId:randomUUID()}));
});

test("private configuration defaults to legacy and rejects ambiguous enrollments",async()=>{
  const file=join(tmpdir(),"observed-"+randomUUID()+".json");
  const entry={protocol:"observed-v1",projectId:route.projectId,bindingId:route.bindingId,
    connectionId:route.source.connectionId,conversationId:cid,applicationId,enabled:false};
  const read=async(rows?:unknown[])=>{
    await writeFile(file,JSON.stringify({messageConnectors:{enabled:true,observedReplies:rows,
      gateway:{executable:"/synthetic",configPath:"/private"}}}),{mode:0o600});
    return loadIntegrations(file,{allowedRoots:null});
  };
  try {
    assert.equal((await read()).messageConnectors?.observedReplies,undefined);
    assert.deepEqual((await read([entry])).messageConnectors?.observedReplies,[entry]);
    for(const rows of [[entry,entry],[{...entry,protocol:"unspecified"}],[{...entry,applicationId:"bad.id"}],
      [entry,{...entry,bindingId:randomUUID()}],[{...entry,enabled:undefined}]])
      await closes(read(rows),"messageConnectors",JSON.stringify(rows));
  }finally{await rm(file,{force:true});}
});

type Row=Record<string,unknown>;
function fixture(fault=""){
  const writes:string[]=[],errors:unknown[]=[], history:string[]=[],creationIds:unknown[]=[];
  let status="pending",turn:string|null=null;
  let link:ConnectorTrustedAdmission|undefined,claim:Row|undefined,attempt:Row|undefined;
  let decision:DeliveryDecision|null=null;
  let enabled=true,authorized=true,current=route,lease=true,created=false;
  const call=async(method:string,p:Row)=>{
    history.push(method);
    const row={owner:route.owner,epoch:route.epoch,session_ref:route.sessionRef,delivery_id:8,cursor_start:2,cursor_end:2,
      status,thread_id:turn==="recorded"||turn==="completed"?"thread":null,turn_id:turn==="recorded"||turn==="completed"?"turn":null,
      turn_state:turn,request_id:status==="replied"?applicationId+"."+decision?.requestId:null};
    const ok=(result:Row)=>({state:"ok",result});
    const unknown={state:"unknown",reason:"timeout"};
    if(method==="binding" && history.filter(x=>x==="binding").length===(fault==="early-read"?1:2)
        && (fault==="early-read"||fault==="late-read"))return unknown;
    if(method==="binding"&&fault==="old-binding")return ok({conversation_id:cid,owner:"owner",epoch:3,control:"active",
      owner_session_ref:"session",thread_id:"thread"});
    if(method==="binding"&&fault==="read-gap"&&decision?.state==="attempted"&&!created)return unknown;
    if(method==="binding")return ok({conversation_id:cid,owner:"owner",epoch:3,control:"active",owner_session_ref:"session",
      thread_id:"thread",observed_reply:authorized,reply_policy:"authorized",application_id:applicationId});
    if(method==="inbox_status"){
      const meta={conversation_id:cid,owner:"owner",epoch:3};
      if(p.after_delivery_id===undefined)return ok({...meta,deliveries:[row]});
      if(fault==="second-page-claim"&&p.after_delivery_id===0)
        return ok({...meta,deliveries:[row],has_more:true,next_after_delivery_id:8});
      if(fault==="second-page-claim")
        return ok({...meta,deliveries:[{...row,delivery_id:9,status:"claimed"}],has_more:false,next_after_delivery_id:9});
      return ok({...meta,deliveries:[row],has_more:false,next_after_delivery_id:8});
    }
    if(method==="inbox_show")return ok({...row,conversation_id:cid,token,transport_token:token});
    if(method==="events")return ok({conversation_id:cid,delivery_id:8,events:[{kind:"message_observed",cursor:2,
      direction:"incoming",message:{sender:"peer",content:{Text:fault==="changed-text"&&turn==="recorded"?"different":"hello"}}}],
      next_cursor:2,has_more:false});
    if(method==="transport_status")return ok({conversation_id:cid,deliveries:turn==="reserved"||turn==="recorded"
      ?[{...row,conversation_id:cid,transport_token:token}]:[]});
    if(method==="reply_result"){
      if(fault==="creation-conflict")return {state:"rejected",code:"creation_conflict"};
      if(!created)return {state:"rejected",code:"not_found"};
      const r={conversation_id:cid,application_id:applicationId,creation_id:decision?.observed?.creationId,
        request_id:applicationId+"."+decision?.requestId,attempt_number:1,status:"ui_observed",
        text_sha256:createHash("sha256").update("合成回复").digest("hex")};
      if(fault==="wrong-origin")r.creation_id="e".repeat(32);
      if(fault==="waiting")return ok({...r,status:"managed_queued",attempt_number:0});
      if(fault==="missing-result")return unknown;
      return ok(r);
    }
    writes.push(method);
    if(method==="inbox_claim"&&fault==="lost-claim")return unknown;
    if(method==="inbox_claim"&&(fault==="claim-busy"||fault==="claim-empty")&&writes.filter(x=>x===method).length===1)
      return ok({status:fault==="claim-busy"?"session_busy":"empty"});
    if(method==="inbox_claim"){status="claimed";return ok({...row,status,conversation_id:cid,token});}
    if(method==="reserve_turn"){turn="reserved";return ok({delivery_id:8});}
    if(method==="record_turn"){turn="recorded";return ok({delivery_id:8,turn_id:"turn"});}
    if(method==="create_reply_once"){
      assert.equal(decision?.state,"attempted");
      assert.equal(p.request_id,"reply-"+cid+"-8");assert.equal(p.text,"合成回复");
      creationIds.push(p.creation_id);
      if(fault==="off-after-create")enabled=false;
      if(fault==="revoke")authorized=false;
      if(fault==="loss-before-create"&&writes.filter(x=>x===method).length===1)return unknown;
      if(fault==="create-race"&&creationIds.length===1)return unknown;
      if(fault==="create-race"&&creationIds.length===2){created=true;return {state:"rejected",code:"already_created"};}
      if(created)return {state:"rejected",code:"already_created"};
      created=true;
      return unknown;
    }
    if(method==="complete_observed_reply"){
      assert.equal(decision?.state,"complete_attempted");
      assert.equal(p.creation_id,decision?.observed?.creationId);
      if(fault!=="missing-reply"&&!(fault==="loss-before-complete"&&writes.filter(x=>x===method).length===1))status="replied";
      return unknown;
    }
    if(method==="finish_turn"){
      assert.equal(status,"replied");assert.equal(attempt?.finishStatus,"completed");
      if(fault!=="missing-finish"&&!(fault==="loss-before-finish"&&writes.filter(x=>x===method).length===1))turn="completed";
      return unknown;
    }
    throw new Error("Unexpected operation");
  };
  const store={
    pendingObservedClaims:async()=>claim&&!claim.retryAllowed&&decision?.state!=="completed"?[8]:[],
    unresolved:async()=>decision&&decision.state!=="completed"?[decision]:[],
    get:async()=>decision,claim:async()=>claim,
    markClaimAttempted:async(_p:string,_b:string,_d:number,routeVersion:number,pin:Row)=>{
      history.push("markClaimAttempted");
      if(fault==="lease-after-mark")lease=false;
      claim={routeVersion,pin,observed:false};return true;},
    markClaimObserved:async(_p:string,_b:string,_d:number,_v:number,value:Row)=>{claim={...claim,...value,observed:true};return true;},
    markClaimNotAcquired:async()=>{claim={...claim,retryAllowed:true};return true;},
    transport:async()=>attempt,
    markReserve:async(_p:string,_b:string,_d:number,routeVersion:number)=>{
      attempt={routeVersion,recordTurnId:null,finishStatus:null};return true;},
    markRecord:async()=>{attempt!.recordTurnId="turn";return true;},
    unhandled:async()=>[],
    messages:async()=>link?[{eventCursor:2,messageId:link.messageId,messageState:"replied",processingState:"completed",
      nativeTurnId:"turn",responseKind:"native",response:"合成回复"}]:[],
    prepareObserved:async(input:DeliveryDecision)=>{decision={...input,state:"prepared"};return fault!=="lost-prepare";},
    advanceObserved:async(input:DeliveryDecision,action:string)=>{
      assert.equal(input.state,decision?.state);
      if(fault==="cas-"+action)return false;
      if(action==="finish")attempt!.finishStatus="completed";
      else decision={...decision!,state:action as DeliveryDecision["state"]};
      if(fault==="lease-after-create-mark"&&action==="attempted")lease=false;
      return true;
    }
  };
  const deps={gateway:{call},projects:async()=>[route.projectId],routes:{list:async()=>({items:[current],nextCursor:null}),get:async()=>current},
    decisions:store,links:{getBySource:async(_project:string,_source:unknown,expected?:string)=>
      link&&(expected===undefined||link.content===expected)?{...link,routeOwner:"owner",routeEpoch:3,
      routeSessionRef:"session",routePolicyHash:route.policyHash}:null,getUnhandledBySource:async()=>false,
      admitTrusted:async(input:ConnectorTrustedAdmission)=>{link=input;return input;}},
    canWrite:()=>lease,enabled:async()=>true,qualifyReceiver:async()=>true,pollIntervalMs:500,onError:(e:unknown)=>errors.push(e),
    observedReply:async()=>({applicationId,enabled})} as unknown as ConnectorIngressPumpDeps;
  const live=new ConnectorIngressPump(deps);
  return {tick:()=>new ConnectorIngressPump(deps).tick(),live:()=>live.tick(),writes,history,errors,creationIds,state:()=>decision?.state,
    blockage:()=>live.blockage?.(route.projectId,route.bindingId,route.version),
    version:()=>decision?.routeVersion,restoreLease:()=>{lease=true;},disable:()=>{enabled=false;},
    route:(patch:Partial<ConnectorRouteRecord>)=>{current={...route,...patch};}};

}
const sequence=["inbox_claim","reserve_turn","record_turn","create_reply_once","complete_observed_reply","finish_turn"];
for(const [fault,method] of Object.entries({
  "claim-busy":"inbox_claim","claim-empty":"inbox_claim","loss-before-create":"create_reply_once",
  "create-race":"create_reply_once",
  "loss-before-complete":"complete_observed_reply","loss-before-finish":"finish_turn",
})){
  test(`recovers the original delivery across restart after ${fault}`,async()=>{
    const f=fixture(fault);
    for(let tick=0;tick<12;tick++)await f.tick();
    assert.equal(f.state(),"completed");
    assert.equal(f.writes.filter(value=>value===method).length,2);
    for(const other of sequence.filter(value=>value!==method))
      assert.equal(f.writes.filter(value=>value===other).length,1);
    assert.equal(new Set(f.creationIds).size,1);
  });
}

test("an older gateway's missing reply capability is visible without making a claim",async()=>{
  const f=fixture("old-binding");
  await f.live();
  assert.equal(f.blockage()?.reason,"observed_capability_missing");
  assert.deepEqual(f.writes,[]);
});

test("a later inbox page can prevent a claim",async()=>{
  const f=fixture("second-page-claim");
  await f.live();
  assert.ok(f.history.filter(value=>value==="inbox_status").length>=2);
  assert.deepEqual(f.writes,[]);
});

test("reply creation follows its durable mark while a later binding read is unavailable",async()=>{
  const f=fixture("read-gap");
  for(let tick=0;tick<12;tick++)await f.tick();
  assert.equal(f.state(),"completed");
  assert.equal(f.creationIds.length,1);
});

test("local lease loss after marking a create fences the gateway until readback",async()=>{
  const f=fixture("lease-after-create-mark");
  for(let tick=0;tick<6;tick++)await f.live();
  assert.equal(f.state(),"attempted");
  assert.deepEqual(f.writes,sequence.slice(0,3));
  f.restoreLease();
  for(let tick=0;tick<10;tick++)await f.tick();
  assert.equal(f.state(),"completed");
  assert.deepEqual(f.writes,sequence);
  assert.equal(f.creationIds.length,1);
});

test("a reply conflict stays on its original batch for review",async()=>{
  const f=fixture("creation-conflict");
  for(let tick=0;tick<9;tick++)await f.live();
  assert.deepEqual(f.writes,sequence.slice(0,4));
  assert.deepEqual(f.blockage(),{deliveryId:8,reason:"reply_conflict"});
});

for(const [fault,count] of Object.entries({"":6,"off-after-create":6,"lost-prepare":6,"cas-attempted":3,
  "cas-observed":4,"cas-complete_attempted":4,"cas-finish":5,"cas-completed":6,"wrong-origin":4,
  "changed-text":3,waiting:4,"missing-result":4,revoke:4})){
  test("restarting at every observed reply checkpoint: "+(fault||"lost write responses"),async()=>{
    const f=fixture(fault);
    for(let tick=0;tick<12;tick++)await f.tick();
    assert.deepEqual(f.writes,sequence.slice(0,count),String(f.errors[0]));
    const complete=!fault||fault==="off-after-create"||fault==="lost-prepare";
    assert.equal(f.state()==="completed",complete);
    if(complete){
      assert.equal(f.creationIds.length,1);
      assert.ok(f.history.filter(x=>x==="reply_result").length>=4);
    }
  });
}

for(const [fault,method,reason] of [
  ["missing-reply","complete_observed_reply","reply_unconfirmed"],
  ["missing-finish","finish_turn","finish_unconfirmed"],
]){
  test(`unconfirmed non-send step retries only the original ${method}`,async()=>{
    const f=fixture(fault);
    for(let tick=0;tick<12;tick++)await f.live();
    assert.equal(f.creationIds.length,1);
    assert.ok(f.writes.filter(value=>value===method).length>1);
    assert.deepEqual(f.blockage(),{deliveryId:8,reason});
    assert.notEqual(f.state(),"completed");
  });
}

for(const fault of ["early-read","late-read"]){
  test("read failure before claim is recoverable without an attempt: "+fault,async()=>{
    const f=fixture(fault);
    await f.live();
    assert.deepEqual(f.writes,[]);
    assert.equal(f.history.includes("markClaimAttempted"),false);
    for(let i=0;i<9;i++)await f.live();
    assert.deepEqual(f.writes,sequence);
    assert.equal(f.history[f.history.indexOf("markClaimAttempted")+1],"inbox_claim");
  });
}

for(const fault of ["lost-claim","lease-after-mark"]){
  test("a committed claim attempt is never replayed: "+fault,async()=>{
    const f=fixture(fault);await f.live();f.restoreLease();
    await f.live();await f.tick();await f.tick();
    assert.equal(f.history.filter(x=>x==="markClaimAttempted").length,1);
    assert.deepEqual(f.writes,fault==="lost-claim"?["inbox_claim"]:[]);
  });
}

for(const restart of [false,true]){
  test("resume a recorded Turn against its original version only when reactivated: "+restart,async()=>{
    const f=fixture();
    await f.live();assert.deepEqual(f.writes,sequence.slice(0,3));
    f.route({state:"paused",version:4});
    await f.live();await f.live();assert.deepEqual(f.writes,sequence.slice(0,3));
    f.route({state:"active",version:5});
    for(let i=0;i<9;i++)await (restart?f.tick():f.live());
    assert.deepEqual(f.writes,sequence);
    assert.equal(f.state(),"completed");
    assert.equal(f.version(),3);
  });
}

test("an observed no-claim receipt can restart after pause without replacing the reply identity",async()=>{
  const f=fixture("claim-empty");
  await f.live();
  assert.deepEqual(f.writes,["inbox_claim"]);
  f.route({state:"paused",version:4});
  await f.tick();
  assert.deepEqual(f.writes,["inbox_claim"]);
  f.route({state:"active",version:5});
  for(let i=0;i<9;i++)await f.tick();
  assert.deepEqual(f.writes,["inbox_claim",...sequence]);
  assert.equal(f.state(),"completed");
  assert.equal(f.version(),5);
  assert.equal(f.creationIds.length,1);
});

test("changed authority cannot create an original reply after a route revision",async()=>{
  for(const change of [{policyHash:"b".repeat(64)},{sendTargets:[cid,"other"]},{owner:"other"},
    {senderIds:["peer","other"]},{targetSessionId:randomUUID()},{targetActorId:"other"},
    {targetThreadId:"other"},{sessionRef:"other"},{epoch:4},{state:"disabled" as const},{}]){
    const f=fixture();
    await f.live();f.route({version:5,...change});
    if(!Object.keys(change).length)f.disable();
    await f.tick();await f.tick();
    assert.equal(f.writes.includes("create_reply_once"),false,JSON.stringify(change));
    assert.equal(f.writes.includes("send_text"),false);
  }
});
