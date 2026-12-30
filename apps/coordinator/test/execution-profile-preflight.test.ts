import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { RuntimeSessionSpec } from "@evoloop/contracts/runtime";
import type { Command, Principal, RuntimeSessionRecord } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { CodexAppServerAdapter, RuntimeProtocolError, RuntimeServerError } from "@evoloop/adapter-codex-app-server";
import { RuntimeRunner } from "../src/runtime/runner.js";
import { buildServer } from "../src/server.js";

function fixture() {
  const projectId=randomUUID(),sessionId=randomUUID(),revisionId=randomUUID();
  const principal:Principal={actorId:"reviewer",projectIds:[projectId],permissions:['task','document','session','management'],decisions:true};
  const revision={projectId,sessionId,revisionId,version:1,model:"old-model",reasoningEffort:"low",
    sandbox:"danger-full-access" as const,approvalPolicy:"never" as const,cwd:"/tmp/profile-preflight",
    authorizationScope:"bounded",provenance:"reserved" as const,previousRevisionId:null,
    operationId:randomUUID(),actorId:principal.actorId,reason:"initial",evidenceRef:null,createdAt:new Date().toISOString()};
  const session:RuntimeSessionRecord={projectId,id:sessionId,roleId:randomUUID(),cwd:revision.cwd,
    authorizationScope:revision.authorizationScope,model:revision.model,sandbox:revision.sandbox,
    approvalPolicy:revision.approvalPolicy,state:"ready",version:3,nativeThreadId:"owned-thread",
    nativeSessionId:"owned-native-session",operationId:revision.operationId,actorId:principal.actorId,
    createdAt:revision.createdAt,updatedAt:revision.createdAt,executionProfile:{revision,activeRevisionId:revisionId,
      activeModel:revision.model,activeReasoningEffort:"low",activationState:"active",activationOperationId:null,
      attemptedAt:null,activationEvidence:null}};
  const command:Extract<Command,{type:"runtime.session.executionProfile.revise"}>={
    type:"runtime.session.executionProfile.revise",projectId,operationId:randomUUID(),sessionId,
    expectedVersion:3,expectedExecutionProfileRevisionId:revisionId,model:"new-model",reasoningEffort:"high",
    sandbox:"danger-full-access",approvalPolicy:"never",reason:"approved",evidenceRef:"document:approved"};
  let status="notLoaded", failure:Error|null=new RuntimeServerError("thread/turns/list",1,-32600,"rollout not found"),
    grant=true, prior=false, writes=0, conflict=false, empty=false;
  const calls:string[]=[],trusted:Record<string,unknown>={};
  const native={isReady:()=>true,registerBinding:async(binding:{nativeThreadId:string;nativeSessionId:string})=>{
    calls.push("register");assert.equal(binding.nativeThreadId,session.nativeThreadId);
    assert.equal(binding.nativeSessionId,session.nativeSessionId);},
    inspect:async()=>{calls.push("inspect");return {thread:{id:session.nativeThreadId,
      sessionId:session.nativeSessionId,cwd:session.cwd,status:{type:status}}};},
    listTurns:async()=>{calls.push("listTurns");if(failure)throw failure;return {data:empty?[]:[{id:"old-turn",status:"completed"}],nextCursor:null};},
    resume:async()=>{assert.fail("preflight must not resume");},
    activateExecutionProfile:async()=>{assert.fail("preflight must not activate");},
    startTurn:async()=>{assert.fail("preflight must not start a Turn");}};
  const workflow={listRoles:async()=>({items:[],nextCursor:null}),listRoleRevisions:async()=>[],
    listRoleReviews:async()=>[],listRoleHandoffs:async()=>[],listRoleSessionBindings:async()=>[],
    listSchedules:async()=>[],listScheduleRevisions:async()=>[],listScheduleOccurrences:async()=>[],getRuntimeSession:async()=>session,getOperation:async()=>prior?{id:command.operationId}:null,
    execute:async(_p:Principal,c:Command)=>{calls.push("execute");if(conflict)throw new DomainError("OPERATION_REUSED","actor/hash differs");
      if(!prior){writes++;session.version++;session.executionProfile!.activationState="pending";}
      return {status:"applied",operationId:c.operationId,entityId:sessionId,version:4};},
  } as unknown as WorkflowService;
  const runner=new RuntimeRunner({runtimeFactory:()=>native as unknown as ReturnType<RuntimeRunner["nativeAdapter"]>,
    workflow,trusted:trusted as never,principals:[principal],canWrite:()=>true,allowedCwd:async()=>true,hasGrant:()=>grant});
  runner.status=()=>({available:true,error:null,faults:[]});
  return {principal,session,command,runner,workflow,trusted,calls,native:native as Record<string,unknown>,get writes(){return writes;},
    setEmpty:()=>{empty=true;},setStatus:(s:string)=>{status=s;},setFailure:(e:Error|null)=>{failure=e;},setGrant:(g:boolean)=>{grant=g;},
    setPrior:()=>{prior=true;},setConflict:()=>{conflict=true;}};
}

test("HTTP rejects zero-Turn unloaded profile before persistence and retains the active revision",async()=>{
  const f=fixture(),before=structuredClone(f.session),token="a".repeat(40);
  const app=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:f.runner,
    listRuntimeModels:async()=>({status:"available",models:["new-model"],options:[{model:"new-model",
      supportedReasoningEfforts:["high"],defaultReasoningEffort:"high"}],error:null,observedAtUtc:new Date().toISOString()})});
  try {
    const result=await app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload:f.command});
    assert.equal(result.statusCode,409,result.body);
    assert.equal(result.json().code,"EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED");
    assert.match(result.json().message,/旧|原/);
    assert.equal(f.writes,0);assert.deepEqual(f.session,before);
    assert.deepEqual(f.calls,["register","inspect","listTurns"]);
  } finally {await app.close();}
});

for(const scenario of ["notLoaded with history","loaded with history","running with history","idle zero Turn","empty history","unrelated RPC rejection","unrelated -32600","transport failure"]){
  test(`read-only profile preflight distinguishes ${scenario}`,async()=>{
    const f=fixture();
    if(scenario==="notLoaded with history")f.setFailure(null);
    if(scenario==="loaded with history"){f.setStatus("idle");f.setFailure(null);}
    if(scenario==="running with history"){f.setStatus("active");f.setFailure(null);}
    if(scenario==="idle zero Turn")f.setStatus("idle");
    if(scenario==="unrelated RPC rejection")f.setFailure(new RuntimeServerError("thread/turns/list",1,-32602,"bad params"));
    if(scenario==="empty history"){f.setFailure(null);f.setEmpty();}
    if(scenario==="unrelated -32600")f.setFailure(new RuntimeServerError("thread/turns/list",1,-32600,"bad request"));
    if(scenario==="transport failure")f.setFailure(new RuntimeProtocolError("connection lost"));
    if(scenario==="empty history"||scenario==="idle zero Turn")
      await assert.rejects(()=>f.runner.preflightExecutionProfileRevision(f.principal,f.command),
        (error:unknown)=>error instanceof DomainError&&error.code==="EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED");
    else if(scenario==="unrelated RPC rejection"||scenario==="unrelated -32600"||scenario==="transport failure")
      await assert.rejects(()=>f.runner.preflightExecutionProfileRevision(f.principal,f.command),
        (error:unknown)=>error instanceof DomainError&&error.code==="RUNTIME_READ_UNAVAILABLE");
    else await f.runner.preflightExecutionProfileRevision(f.principal,f.command);
    assert.equal(f.writes,0);assert.equal(f.session.executionProfile!.activationState,"active");
    assert.deepEqual(f.calls,["register","inspect","listTurns"]);
  });
}

test("profile preflight checks caller permission, exact binding grant and both versions before native reads",async()=>{
  for(const kind of ["permission","grant","version","revision"]){
    const f=fixture();let p=f.principal,c=f.command;
    if(kind==="permission")p={...p,permissions:['management'],decisions:true};
    if(kind==="grant")f.setGrant(false);
    if(kind==="version")c={...c,expectedVersion:2};
    if(kind==="revision")c={...c,expectedExecutionProfileRevisionId:randomUUID()};
    await assert.rejects(()=>f.runner.preflightExecutionProfileRevision(p,c),(e:unknown)=>e instanceof DomainError&&
      e.code===(kind==="version"?"VERSION_CONFLICT":kind==="revision"?"EXECUTION_PROFILE_CONFLICT":"FORBIDDEN"));
    assert.deepEqual(f.calls,[]);assert.equal(f.writes,0);
  }
});

test("HTTP original operation reaches actor/hash validation without catalog or native preflight after drift",async()=>{
  const f=fixture(),token="a".repeat(40);f.setPrior();f.setGrant(false);
  const app=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:f.runner,
    listRuntimeModels:async()=>{assert.fail("replay must not read catalog");}});
  try {
    const send=()=>app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload:f.command});
    assert.equal((await send()).statusCode,200);assert.deepEqual(f.calls,["execute"]);
    f.setConflict();const reused=await send();assert.equal(reused.statusCode,409);
    assert.equal(reused.json().code,"OPERATION_REUSED");assert.equal(f.writes,0);
  }finally{await app.close();}
});


for(const mode of ["zero-turn-not-loaded","zero-turn","zero-turn-generic-reject"])
test(`coordinator preflight preserves first-start proof for ${mode}`,async t=>{
  const f=fixture();
  f.session.cwd="/tmp/evoloop-fixture";
  f.session.model="gpt-6-sol";
  f.session.executionProfile!.revision={...f.session.executionProfile!.revision,
    cwd:f.session.cwd,model:f.session.model,reasoningEffort:null};
  f.session.executionProfile!.activeModel=f.session.model;
  f.session.executionProfile!.activeReasoningEffort=null;
  const adapter=new CodexAppServerAdapter({executable:process.execPath,
    spawnArgs:[resolve(import.meta.dirname,"../../../packages/adapter-codex-app-server/test/fixture.mjs"),mode],
    expectedVersion:"codex-cli 0.166.0-alpha.6",verifyBinding:async()=>true,initializationTimeoutMs:5000});
  t.after(()=>adapter.close());await adapter.open();
  const spec:RuntimeSessionSpec={actorId:f.session.actorId,sessionId:f.session.id,roleId:f.session.roleId,
    projectId:f.session.projectId,cwd:f.session.cwd,authorizationScope:f.session.authorizationScope,
    model:f.session.model!,sandbox:f.session.sandbox,approvalPolicy:f.session.approvalPolicy,
    executionProfileRevisionId:f.command.expectedExecutionProfileRevisionId};
  const binding=await adapter.create(spec);
  assert.equal(adapter.hasFreshStartProof(binding),true);
  if(mode==="zero-turn-generic-reject"){
    await assert.rejects(()=>adapter.listTurns(binding),(error:unknown)=>
      error instanceof RuntimeServerError&&error.method==="thread/turns/list"&&
      error.code===-32600&&error.category==="server_rejected");
    assert.equal(adapter.hasFreshStartProof(binding),true);
  }
  f.session.nativeThreadId=binding.nativeThreadId;f.session.nativeSessionId=binding.nativeSessionId;
  const runner=new RuntimeRunner({runtimeFactory:()=>adapter,workflow:f.workflow,trusted:{} as never,
    principals:[f.principal],canWrite:()=>true,allowedCwd:async()=>true,hasGrant:()=>true});
  const before=structuredClone(f.session);
  await assert.rejects(()=>runner.preflightExecutionProfileRevision(f.principal,f.command),
    (e:unknown)=>e instanceof DomainError&&e.code==="EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED");
  assert.deepEqual(f.session,before);assert.equal(f.writes,0);
  if(mode==="zero-turn-generic-reject"){
    const token="b".repeat(40);
    const app=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:runner,
      listRuntimeModels:async()=>{assert.fail("zero-Turn preflight must run before model catalog");}});
    try{
      const response=await app.inject({method:"POST",url:"/api/commands",
        headers:{authorization:`Bearer ${token}`},payload:f.command});
      assert.equal(response.statusCode,409,response.body);
      assert.equal(response.json().code,"EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED");
      assert.equal(f.writes,0);
    }finally{await app.close();}
  }
  await adapter.resume(binding,spec);
  await adapter.startTurn(binding,"first authorized Turn under the original profile","first-operation",
    f.session.executionProfile!.revision);
  const observed=await adapter.inspect(binding) as {observedTurnStarts:number;observedResumes:number};
  assert.equal(observed.observedTurnStarts,1);assert.equal(observed.observedResumes,0);
});

for(const denied of [false,true])test(`HTTP historical notLoaded Thread reaches core ${denied?"authorization rejection":"save"}`,async()=>{
  const f=fixture(),token="a".repeat(40);f.setFailure(null);
  const execute=f.workflow.execute.bind(f.workflow);
  f.workflow.execute=async(principal,command)=>{
    if(denied)throw new DomainError("FORBIDDEN","current transactional authority denied");
    return execute(principal,command);
  };
  const app=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:f.runner,
    listRuntimeModels:async()=>({status:"available",models:["new-model"],options:[{model:"new-model",
      supportedReasoningEfforts:["high"],defaultReasoningEffort:"high"}],error:null,observedAtUtc:new Date().toISOString()})});
  try{
    const result=await app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload:f.command});
    assert.equal(result.statusCode,denied?403:200,result.body);assert.equal(f.writes,denied?0:1);
    assert.equal(f.session.executionProfile!.activationState,denied?"active":"pending");
  }finally{await app.close();}
});

test("an effort-only change on a runtime that applies effort with each turn/start needs no Turn before it",async()=>{
  const f=fixture(),token="a".repeat(40);
  f.native.appliesEffortWithNextTurn=()=>true;
  const app=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:f.runner});
  try {
    // Zero-Turn and unloaded: there is nothing to activate, and nothing of its history to read.
    const effortOnly={...f.command,model:"old-model",reasoningEffort:"max"};
    const send=()=>app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload:effortOnly});
    const result=await send();
    assert.equal(result.statusCode,200,result.body);
    assert.deepEqual(f.calls,["register","inspect","execute"]);
    assert.equal(f.runner.effortAppliesNextTurn(f.session),true);
    // A catalog that lists the model is binding; one that is empty or lacks it did not block the change above.
    const listed=await buildServer({service:f.workflow,credentials:[{token,...f.principal}],runtime:f.runner,
      listRuntimeModels:async()=>({status:"available",models:["old-model"],options:[{model:"old-model",supportedReasoningEfforts:["low","high"],
        defaultReasoningEffort:"high"}],error:null,observedAtUtc:new Date().toISOString()})});
    try {
      f.calls.length=0;
      const unsupported=await listed.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},
        payload:{...effortOnly,operationId:randomUUID(),expectedVersion:f.session.version}});
      assert.equal(unsupported.statusCode,409,unsupported.body);
      assert.equal(unsupported.json().code,"REASONING_EFFORT_UNSUPPORTED");
    } finally {await listed.close();}
    // Another model goes the same way, with another effort or with the same one: its next Turn carries both.
    f.calls.length=0;
    const both=await app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload:{...f.command,operationId:randomUUID(),expectedVersion:f.session.version}});
    assert.equal(both.statusCode,200,both.body);
    assert.deepEqual(f.calls,["register","inspect","execute"],"only the Thread itself was read");
    f.calls.length=0;
    const modelOnly=await app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},
      payload:{...f.command,operationId:randomUUID(),expectedVersion:f.session.version,reasoningEffort:f.session.executionProfile!.revision.reasoningEffort}});
    assert.equal(modelOnly.statusCode,200,modelOnly.body);
    assert.deepEqual(f.calls,["register","inspect","execute"]);
  } finally {await app.close();}
});

test("a Session whose Turns failed can be given another model where the next Turn carries it, and only there",async()=>{
  for(const nextTurn of [true,false])for(const status of ["systemError","idle"]){
    const f=fixture();f.native.appliesEffortWithNextTurn=()=>nextTurn;f.setFailure(null);f.setStatus(status);
    f.native.listTurns=async()=>({data:[{id:"turn-2",status:"failed",completedAtUtc:"2026-12-01T00:00:00.000Z"},{id:"turn-1",status:"interrupted",completedAtUtc:"2026-12-01T00:00:00.000Z"}],nextCursor:null});
    const check=()=>f.runner.preflightExecutionProfileRevision(f.principal,f.command);
    if(nextTurn){await check();
      // Asked for more than it works under, and that not in force: the Session's own policy already is the one asked for.
      const profile=f.session.executionProfile!,now=profile.activeRevisionId;profile.activeRevisionId=randomUUID();profile.activationState="rejected";
      f.trusted.getExecutionProfileRevision=async(_p:string,_s:string,id:string)=>{assert.equal(id,profile.activeRevisionId);return {...profile.revision,revisionId:id,sandbox:"workspace-write"};};
      await assert.rejects(check(),(error:unknown)=>(error as {code:string}).code===(status==="idle"?"EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED":"RUNTIME_READ_UNAVAILABLE"),"another policy is told to the Thread itself, as before");
      profile.activeRevisionId=now;profile.activationState="active";}
    else await assert.rejects(check(),(error:unknown)=>(error as {code:string}).code===(status==="idle"?"EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED":"RUNTIME_READ_UNAVAILABLE"));
    // The first one that still runs, or of which only its state says that it is over: enough where the next Turn carries the change, and only there.
    f.setStatus("active");
    const refused=(error:unknown)=>(error as {code:string}).code==="EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED";
    for(const status of ["inProgress","failed","interrupted"]){
      f.native.listTurns=async()=>({data:[{id:"turn-1",status}],nextCursor:null});
      if(nextTurn)await check();else await assert.rejects(check(),refused);
    }
    // Nothing begun yet, and no history that could be read.
    f.setStatus("idle");
    f.native.listTurns=async()=>{throw new RuntimeServerError("thread/turns/list",1,-32600,"no rollout found for thread id x");};
    for(const proof of [true,false]){f.native.hasFreshStartProof=()=>proof;if(nextTurn)await check();else await assert.rejects(check(),refused);}
  }
});
