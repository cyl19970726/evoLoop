import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { UnitOfWork } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";
import { loadIntegrations } from "../src/configuration.js";
import { createCommunicationAuthority } from "../src/session-messages/communication.js";
import { createDirectInputAdmission } from "../src/direct-input/integration.js";
import { DirectInputService } from "../src/direct-input/service.js";

const projectId=randomUUID(),sessionId=randomUUID(),roleId=randomUUID(),cwd="/tmp/direct-input-admission";
const bookingActor="session-booking-agent",businessActor="session-business-agent",senderActor="human-sender";

const session:RuntimeSessionRecord={
  projectId,id:sessionId,roleId,cwd,authorizationScope:"test-scope",model:"gpt-6-sol",
  sandbox:"danger-full-access",approvalPolicy:"never",state:"ready",version:1,
  nativeThreadId:"thread-fixture",nativeSessionId:"thread-fixture",operationId:randomUUID(),
  actorId:bookingActor,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
  executionProfile:{activationState:"active",revision:{revisionId:randomUUID(),reasoningEffort:null},
    activeRevisionId:null,activationOperationId:null,attemptedAt:null,activationEvidence:null} as never,
};
const principal={actorId:senderActor,projectIds:[projectId],permissions:["task","document","session"] as ('task'|'document'|'session'|'management')[]};

function configuration(receiverActorId:string){
  return {
    runtime:{enabled:true,grants:[],materialCli:[{projectId,sessionId,sessionActorId:bookingActor,
      cliActorId:businessActor,command:"/bin/true"}]},
    residentQueue:{enabled:true,roleActors:[{projectId,roleId,actorId:businessActor}]},
    sessionMessages:{enabled:true,grants:[{projectId,sessionId,senderActorId:senderActor,
      receiverActorId,receiverRoleId:roleId,cwd,enabled:true}]},
    directInputs:{enabled:true,grants:[{projectId,sessionId,senderActorId:senderActor,
      canSteer:true,canStart:true}]},
  };
}

async function admissionFor(value:ReturnType<typeof configuration>, taskOnly = false){
  const root=await mkdtemp(join(tmpdir(),"direct-input-admission-")),file=join(root,"integrations.json");
  await writeFile(file,JSON.stringify(value));
  const uow={read:async(_projectId:string,run:(reader:{getRuntimeSession(id:string):Promise<RuntimeSessionRecord|null>})=>unknown)=>
    run({getRuntimeSession:async (id:string)=>id===sessionId?session:null,
      ...(taskOnly ? {team:{current:async()=>({spec:{
        members:[{name:"sender",actorId:senderActor,roleId},{name:"receiver",actorId:businessActor,roleId,sessionId}],
        routes:[{from:"sender",to:"receiver",via:"task"}]}})}} : {})})} as unknown as UnitOfWork;
  const pool={query:async()=>({rows:[{binding:1}],rowCount:1})};
  const result=createDirectInputAdmission({uow,pool,configuration:()=>loadIntegrations(file),
    currentProjectWriter:async(_project,actor)=>actor===businessActor||actor===senderActor,
    currentSessionExecutionAuthority:async()=>true,allowedCwd:async(_project,value)=>value===cwd});
  return {result,file,cleanup:()=>rm(root,{recursive:true,force:true})};
}

test("a historical task-only team edge does not veto explicit ordinary and direct grants", async()=>{
  const {result,cleanup}=await admissionFor(configuration(businessActor),true);
  try {
    assert.equal((await result.admission(principal,projectId,sessionId)).grant.canSteer,true);
  } finally {await cleanup();}
});

test("a grant written with the Session business identity is admitted although another actor booked it", async()=>{
  const {result,cleanup}=await admissionFor(configuration(businessActor));
  try{
    const admitted=await result.admission(principal,projectId,sessionId);
    assert.equal(admitted.grant.receiverActorId,businessActor);
    assert.equal(admitted.grant.canSteer,true);
    assert.equal(admitted.grant.canStart,true);
    assert.equal(admitted.binding.sessionId,sessionId);
  }finally{await cleanup();}
});

test("a grant still written with the booking identity is refused", async()=>{
  const {result,cleanup}=await admissionFor(configuration(bookingActor));
  try{
    await assert.rejects(result.admission(principal,projectId,sessionId),(error:unknown)=>
      error instanceof DomainError&&error.code==="DIRECT_GRANT_MISSING");
  }finally{await cleanup();}
});

test("a refusal names the item that is missing, and a grant written for the business identity is never reported as a missing ordinary grant", async()=>{
  const refusal=async(value:ReturnType<typeof configuration>)=>{
    const {result,cleanup}=await admissionFor(value);
    try{
      const error=await result.admission(principal,projectId,sessionId).then(()=>null,(cause:unknown)=>cause);
      assert.ok(error instanceof DomainError&&error.code==="DIRECT_GRANT_MISSING",String(error));
      return error.message;
    }finally{await cleanup();}
  };
  const noOrdinary=configuration(businessActor);
  noOrdinary.sessionMessages={enabled:true,grants:[]};
  const missingOrdinary=await refusal(noOrdinary);
  assert.match(missingOrdinary,/missing: ordinary message grant/); assert.doesNotMatch(missingOrdinary,/direct input grant/);
  const noDirect=configuration(businessActor);
  noDirect.directInputs={enabled:true,grants:[]};
  const missingDirect=await refusal(noDirect);
  assert.match(missingDirect,/missing: direct input grant/); assert.doesNotMatch(missingDirect,/ordinary message grant/);
  const bookingIdentity=await refusal(configuration(bookingActor));
  assert.match(bookingIdentity,/business actor/); assert.doesNotMatch(bookingIdentity,/ordinary message grant/,
    "an ordinary grant exists; only the identity it names is not a current writer");
  const none=configuration(businessActor);
  none.sessionMessages={enabled:true,grants:[]}; none.directInputs={enabled:true,grants:[]};
  const both=await refusal(none);
  assert.match(both,/direct input grant[\s\S]*ordinary message grant/, "both are named when both are missing");
});

test("a mistake in the private configuration is not told as an authorization that is missing or was taken away, before the words are taken and right before they are sent", async()=>{
  const {result,file,cleanup}=await admissionFor(configuration(businessActor));
  try{
    const right=await readFile(file,"utf8"), wrong=JSON.stringify({...configuration(businessActor),directInputs:{enabled:true,grants:[{projectId}]}});
    let sent=0,said:string|null=null,then=right,reserved:Record<string,unknown>={};
    const command={inputId:randomUUID(),operationId:randomUUID(),content:"look at this too",expectedTurnId:"turn"};
    const steer={...command,projectId,sessionId,actorId:senderActor,mode:"steer",state:"attempted",reason:null};
    const service=new DirectInputService({canWrite:()=>true,admission:result.admission,bindingFor:async()=>({}) as never,
      runtime:()=>({isReady:()=>true,registerBinding:async()=>{},capabilities:()=>({provider:"codex",delivery:{midTurnInput:true,idleTurnStart:true}}),
        steerTurn:async()=>{sent++;return {turnId:"turn",itemId:null};},startConversationTurn:async()=>{sent++;return {id:"turn"};}}) as never,
      store:{inspect:async()=>({state:"running",turnId:"turn",used:0}),get:async()=>null,hasPrimary:async()=>true,
        reserve:async()=>{await writeFile(file,then);return {record:reserved,created:true};},
        reject:async(_project:string,_id:string,reason:string)=>{said=reason;return {...reserved,state:"rejected",reason};}} as never});
    const cases=[[wrong,"CONFIGURATION_SECTION_CLOSED","实例的私有配置里“directInputs”这一段写错了，请实例管理员改好。"],
      ["{","CONFIGURATION_REFUSED","实例的私有配置现在读不了，请实例管理员改好。"]] as const;
    for(const [text,code,words] of cases){
      await writeFile(file,text);
      const capability=await service.capability(principal,projectId,sessionId);
      assert.deepEqual([capability.available,capability.reasonCode,capability.detail],[false,code,words]);
      then=text;
      for(const [record,first] of [[steer,"这句话没有送出去。"],[{...steer,mode:"start"},"这句话没有送出去。"],[{...steer,fromMessageId:randomUUID()},"这次没有提前送到，原来那句还排着。"]] as const){
        reserved=record;await writeFile(file,right);
        const receipt=await service.submit(principal,projectId,sessionId,"fromMessageId" in record?{...command,fromMessageId:record.fromMessageId}:command);
        assert.deepEqual([receipt.state,said,sent],["rejected",first+words,0]);
        // The desktop app shows a sentence with one of these in words of its own, and any other as it is, a code in it too.
        assert.doesNotMatch(first+words,/会话|放行|插话|[A-Z_]{4}/);
      }
    }
    // Taken away in a file that is right: said as before.
    then=JSON.stringify({...configuration(businessActor),directInputs:{enabled:true,grants:[]}});reserved=steer;await writeFile(file,right);
    await service.submit(principal,projectId,sessionId,command);
    assert.deepEqual([said,sent],["Authorization changed before native send",0]);
    assert.equal((await service.capability(principal,projectId,sessionId)).reasonCode,"DIRECT_GRANT_MISSING");
  }finally{await cleanup();}
});

test("task-scoped insertion requires the fixed project revision, both participants and the separate direct grant", async () => {
  const context = {taskId:randomUUID(),taskRevisionId:randomUUID()};
  const value = {...configuration(businessActor),projectOwners:[]};
  value.sessionMessages.grants = [];
  const settings = async () => value as unknown as Awaited<ReturnType<typeof loadIntegrations>>;
  const auth = createCommunicationAuthority(settings, async () => [senderActor,businessActor].map(actorId => ({
    ...principal,actorId,token:"unused",identityKind:"agent" as const,decisions:false,
  })));
  const reader = {
    getRuntimeSession:async () => session,
    getTaskRevision:async (task:string,rev:string) => task === context.taskId && rev === context.taskRevisionId ? context : null,
    openTaskCommunicationParticipants:async () => [{actorId:senderActor,sessionId:null},{actorId:businessActor,sessionId}],
  };
  const adapter = createDirectInputAdmission({configuration:settings, ordinaryGrant:auth.ordinaryGrant,
    uow:{read:async (_p:string,fn:(r:typeof reader)=>unknown)=>fn(reader)} as UnitOfWork,
    pool:{query:async()=>({rows:[{}]})} as never,currentProjectWriter:async()=>true,
    currentSessionExecutionAuthority:async()=>true,allowedCwd:async()=>true});
  const admit = (scope?:typeof context) => adapter.admission(principal,projectId,sessionId,scope);
  await assert.rejects(admit(),/规则三/);
  await assert.rejects(admit({...context,taskRevisionId:randomUUID()}),/固定修订/);
  assert.equal((await admit(context)).grant.receiverActorId,businessActor);
  value.directInputs.grants = [];
  await assert.rejects(admit(context),/direct input grant/);
});
