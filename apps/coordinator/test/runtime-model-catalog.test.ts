import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { buildServer } from "../src/server.js";
import { grantAllowsModel, type RuntimeGrant } from "../src/configuration.js";
import type { RuntimeRunner } from "../src/runtime/runner.js";
import { runCli } from "../../cli/src/application.js";

const projectId=randomUUID(),sessionId=randomUUID(),token="m".repeat(40);
const grant:RuntimeGrant={projectId,actorId:"reviewer",roleId:"model-role",authorizationScope:"isolated",
  cwd:process.cwd(),sandbox:"danger-full-access",approvalPolicy:"never",networkAccess:true,
  model:"gpt-6",models:["deepseek/deepseek-flash","kimi-code-cn/k3.1-pro"]};
const headers={authorization:`Bearer ${token}`};
const command=(model?:string)=>({type:"runtime.session.reserve",projectId,operationId:randomUUID(),sessionId:randomUUID(),
  roleId:grant.roleId,authorizationScope:grant.authorizationScope,cwd:grant.cwd,
  sandbox:"danger-full-access",approvalPolicy:"never",...(model?{model}:{})});

test("model catalog and reservation apply the same exact authorization and active directory",async()=>{
  let calls=0;
  let active=["gpt-6","deepseek/deepseek-flash","deepseek/deepseek-v4-pro","kimi-code-cn/k3.1-pro"];
  let state:"available"|"empty"|"unavailable"="available";
  const service={getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,runtimeProviderSettings:()=>({defaultProvider:"codex" as const,availableProviders:["codex" as const]}),getOperation:async()=>null,listRuntimeSessions:async()=>[],
    execute:async()=>{calls++;return {status:"applied",version:1};},
    getRuntimeSession:async()=>({id:sessionId,projectId,actorId:"reviewer",roleId:grant.roleId,
      authorizationScope:grant.authorizationScope,cwd:grant.cwd,sandbox:grant.sandbox,
      approvalPolicy:grant.approvalPolicy,model:"deepseek/deepseek-flash"}),
    listRoles:async()=>({items:[],nextCursor:null}),listRoleRevisions:async()=>[],listRoleReviews:async()=>[],
    listRoleHandoffs:async()=>[],listRoleSessionBindings:async()=>[],listSchedules:async()=>[],
    listScheduleRevisions:async()=>[],listScheduleOccurrences:async()=>[]} as unknown as WorkflowService;
  const app=await buildServer({service,credentials:[{token,actorId:"reviewer",projectIds:[projectId],permissions:['task','document','session','management'],decisions:true}],
    runtime:{status:()=>({available:true,error:null})} as RuntimeRunner,
    runtimeGrants:()=>[grant],hasRuntimeGrant:scope=>scope.roleId===grant.roleId&&scope.cwd===grant.cwd&&
      scope.authorizationScope===grant.authorizationScope&&scope.sandbox===grant.sandbox&&grantAllowsModel(grant,scope.model),
    allowedRuntimeCwd:async()=>true,
    listRuntimeModels:async()=>({status:state,models:active,error:state==="unavailable"?"model_list_timeout":null,observedAtUtc:new Date().toISOString()})});
  try{
    const read=await app.inject({method:"GET",url:`/api/projects/${projectId}/runtime/models`,headers});
    assert.equal(read.statusCode,200);
    const catalog=JSON.parse(read.body);
    assert.deepEqual(catalog.models,active,"the catalog must expose models the caller cannot yet authorize");
    assert.deepEqual(catalog.authorizedModels,["gpt-6","deepseek/deepseek-flash","kimi-code-cn/k3.1-pro"]);
    assert.deepEqual(catalog.modelStatus,[
      {model:"gpt-6",authorized:true},
      {model:"deepseek/deepseek-flash",authorized:true},
      {model:"deepseek/deepseek-v4-pro",authorized:false},
      {model:"kimi-code-cn/k3.1-pro",authorized:true},
    ]);
    assert.deepEqual(catalog.environments[0].models,["gpt-6","deepseek/deepseek-flash","kimi-code-cn/k3.1-pro"]);
    const origin=await app.listen({host:"127.0.0.1",port:0});
    let stdout="",stderr="";
    const code=await runCli(["models","--project",projectId],{EVOLOOP_API_URL:origin,EVOLOOP_TOKEN:token},
      {stdout:value=>{stdout+=value;},stderr:value=>{stderr+=value;}});
    assert.equal(code,0,stderr);
    const cliCatalog=JSON.parse(stdout);
    assert.deepEqual({...cliCatalog,observedAtUtc:null},{...catalog,observedAtUtc:null},"CLI must read the real service route");
    const omitted=await app.inject({method:"POST",url:"/api/commands",headers,payload:command()});
    assert.equal(JSON.parse(omitted.body).code,"MODEL_SELECTION_REQUIRED");
    assert.equal(calls,0,"an omitted slug cannot reach the reservation write");
    const unauthorized=await app.inject({method:"POST",url:"/api/commands",headers,payload:command("deepseek/deepseek-v4-pro")});
    assert.equal(JSON.parse(unauthorized.body).code,"MODEL_NOT_AUTHORIZED");
    active=["gpt-6","kimi-code-cn/k3.1-pro"];
    const inactive=await app.inject({method:"POST",url:"/api/commands",headers,payload:command("deepseek/deepseek-flash")});
    assert.equal(JSON.parse(inactive.body).code,"MODEL_NOT_ACTIVE");
    state="empty";active=[];
    const empty=await app.inject({method:"POST",url:"/api/commands",headers,payload:command("kimi-code-cn/k3.1-pro")});
    assert.equal(JSON.parse(empty.body).code,"MODEL_CATALOG_EMPTY");
    state="unavailable";
    const unavailable=await app.inject({method:"POST",url:"/api/commands",headers,payload:command("gpt-6")});
    assert.equal(JSON.parse(unavailable.body).code,"MODEL_CATALOG_UNAVAILABLE");
    assert.equal(calls,0,"denied or unknown catalog must not reserve a Session");
    state="available";active=["gpt-6","deepseek/deepseek-flash","kimi-code-cn/k3.1-pro"];
    for(const model of active){
      const created=await app.inject({method:"POST",url:"/api/commands",headers,payload:command(model)});
      assert.equal(created.statusCode,200,created.body);
    }
    assert.equal(calls,3);
    const run={type:"runtime.run.reserve",projectId,operationId:randomUUID(),runId:randomUUID(),
      taskId:randomUUID(),sessionId,expectedVersion:1,input:"small fixed turn"};
    active=["gpt-6","kimi-code-cn/k3.1-pro"];
    const stopped=await app.inject({method:"POST",url:"/api/commands",headers,payload:run});
    assert.equal(JSON.parse(stopped.body).code,"MODEL_NOT_ACTIVE","a changed catalog blocks later execution");
    assert.equal(calls,3);
  }finally{await app.close();}
});

test("CLI preparation reaches the coordinator with the exact selected slug",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"evoloop-model-cli-service-"));
  let calls=0,received:Record<string,unknown>|null=null;
  const roleId=randomUUID(),newSessionId=randomUUID(),operationId=randomUUID();
  const service={getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,runtimeProviderSettings:()=>({defaultProvider:"codex" as const,availableProviders:["codex" as const]}),getRole:async()=>({version:1,currentRevisionId:randomUUID(),state:"active",
    proposal:{goal:"test",independentResponsibility:"test",workflow:"test",handoffBoundary:"test"}}),
    getRuntimeSession:async()=>{throw new DomainError("NOT_FOUND","missing");},
    listRoleSessionBindings:async()=>[],execute:async(_principal:unknown,body:Record<string,unknown>)=>{
      calls++;received=body;return {status:"applied",operationId,entityId:newSessionId,version:1};},
    listRoles:async()=>({items:[],nextCursor:null}),listRoleRevisions:async()=>[],listRoleReviews:async()=>[],
    listRoleHandoffs:async()=>[],listSchedules:async()=>[],listScheduleRevisions:async()=>[],
    listScheduleOccurrences:async()=>[]} as unknown as WorkflowService;
  const scopedGrant={...grant,roleId};
  const app=await buildServer({service,credentials:[{token,actorId:"reviewer",projectIds:[projectId],permissions:['task','document','session','management'],decisions:true}],
    runtime:{status:()=>({available:true,error:null})} as RuntimeRunner,runtimeGrants:()=>[scopedGrant],
    hasRuntimeGrant:scope=>scope.roleId===roleId&&grantAllowsModel(scopedGrant,scope.model),
    allowedRuntimeCwd:async()=>true,
    listRuntimeModels:async()=>({status:"available" as const,models:["deepseek/deepseek-flash"],error:null,observedAtUtc:new Date().toISOString()}),
    sessionPreparation:async()=>({runtimeAvailable:true,grantReady:true,cwdReady:true,
      materialCli:{actorId:"reviewer",command:"/private/cli",ready:true},roleActorId:"reviewer",
      skills:[{path:".agents/skills/evoloop-workflow/SKILL.md",commit:"a".repeat(40),contentHash:"b".repeat(64),readSubcommand:"get /fixed"}]})});
  try{
    const file=join(directory,"prepare.json");
    await writeFile(file,JSON.stringify({projectId,sessionId:newSessionId,operationId,roleId,mode:"create",
      cwd:grant.cwd,authorizationScope:grant.authorizationScope,displayName:"Flash",model:"deepseek/deepseek-flash"}));
    const origin=await app.listen({host:"127.0.0.1",port:0});
    let stdout="",stderr="";
    const code=await runCli(["session","prepare","--file",file],
      {EVOLOOP_API_URL:origin,EVOLOOP_TOKEN:token,EVOLOOP_STATE_DIR:join(directory,"receipts")},
      {stdout:value=>{stdout+=value;},stderr:value=>{stderr+=value;}});
    assert.equal(code,0,stderr);
    assert.equal(JSON.parse(stdout).status,"waiting_for_native_thread");
    assert.equal(calls,1);
    assert.equal(received?.model,"deepseek/deepseek-flash");
  }finally{await app.close();await rm(directory,{recursive:true,force:true});}
});

test("a legacy grant without exact models cannot create a new Session even when the catalog is available",async()=>{
  let calls=0;
  const legacy={...grant,model:undefined,models:undefined};
  const app=await buildServer({
    service:{getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,runtimeProviderSettings:()=>({defaultProvider:"codex" as const,availableProviders:["codex" as const]}),getOperation:async()=>null,listRuntimeSessions:async()=>[],
      execute:async()=>{calls++;return {status:"applied",version:1};},
      listRoles:async()=>({items:[],nextCursor:null}),listRoleRevisions:async()=>[],listRoleReviews:async()=>[],
      listRoleHandoffs:async()=>[],listRoleSessionBindings:async()=>[],listSchedules:async()=>[],
      listScheduleRevisions:async()=>[],listScheduleOccurrences:async()=>[]} as unknown as WorkflowService,
    credentials:[{token,actorId:"reviewer",projectIds:[projectId],permissions:['task','document','session','management'],decisions:true}],
    runtime:{status:()=>({available:true,error:null})} as RuntimeRunner,
    runtimeGrants:()=>[legacy],hasRuntimeGrant:scope=>grantAllowsModel(legacy,scope.model),
    allowedRuntimeCwd:async()=>true,
    listRuntimeModels:async()=>({status:"available" as const,models:["gpt-6","deepseek/deepseek-flash"],
      error:null,observedAtUtc:new Date().toISOString()})});
  try{
    const read=await app.inject({method:"GET",url:`/api/projects/${projectId}/runtime/models`,headers});
    const catalog=JSON.parse(read.body);
    assert.deepEqual(catalog.models,["gpt-6","deepseek/deepseek-flash"]);
    assert.deepEqual(catalog.authorizedModels,[]);
    assert.deepEqual(catalog.modelStatus,[
      {model:"gpt-6",authorized:false},
      {model:"deepseek/deepseek-flash",authorized:false},
    ]);
    const noSlug=await app.inject({method:"POST",url:"/api/commands",headers,payload:command()});
    assert.equal(JSON.parse(noSlug.body).code,"MODEL_SELECTION_REQUIRED");
    const arbitrary=await app.inject({method:"POST",url:"/api/commands",headers,payload:command("gpt-6")});
    assert.equal(JSON.parse(arbitrary.body).code,"MODEL_NOT_AUTHORIZED");
    assert.equal(calls,0);
  }finally{await app.close();}
});

test("the models in use that the engine's catalog does not have, by their exact names, and only when the catalog was read",async()=>{
  let state:"available"|"empty"|"unavailable"="available",provider:"codex"|"claude"="codex";
  const session=(actualModel:string|null,more:Record<string,unknown>={})=>({id:randomUUID(),projectId,state:"ready",runtimeProvider:"codex",model:"configured",authorizationScope:"project",actualModel,...more});
  const theirs=session("their-own-model");
  const sessions=[session("gpt-6"),session("gpt-6.2-astra"),session("gpt-6.2-astra"),session("a-retired-model"),session(null),
    session("closed-long-ago",{state:"closed"}),session("claude-model",{runtimeProvider:"claude"}),theirs];
  const app=await buildServer({
    service:{getProject:async()=>({id:projectId}),runtimeProviderSettings:()=>({defaultProvider:provider,availableProviders:["codex","claude"]}),
      listRuntimeSessions:async()=>sessions,listRoles:async()=>({items:[],nextCursor:null}),listRoleRevisions:async()=>[],listRoleReviews:async()=>[],
      listRoleHandoffs:async()=>[],listRoleSessionBindings:async()=>[],listSchedules:async()=>[],
      listScheduleRevisions:async()=>[],listScheduleOccurrences:async()=>[]} as unknown as WorkflowService,
    credentials:[{token,actorId:"reviewer",projectIds:[projectId],permissions:['task','document','session','management'],decisions:true}],
    runtime:{status:()=>({available:true,error:null})} as RuntimeRunner,runtimeGrants:()=>[{...grant,models:["gpt-6.2-astra"]}],
    ownSessions:new Proxy({hidden:async(_project:string,ids:string[],actorId:string)=>{assert.equal(actorId,"reviewer");return ids.filter(id=>id===theirs.id);}},
      {get:(target,name)=>name==="hidden"?target.hidden:()=>undefined}) as never,
    listRuntimeModels:async()=>({status:state,models:state==="available"?["gpt-6","codex/gpt-6.2-astra"]:[],error:null,observedAtUtc:new Date().toISOString()})});
  try{
    const read=async()=>JSON.parse((await app.inject({method:"GET",url:`/api/projects/${projectId}/runtime/models`,headers})).body);
    const catalog=await read();
    assert.deepEqual(catalog.inUseNotListed,["a-retired-model","gpt-6.2-astra"],"a model that may be used is not one the engine knows; somebody's own Session is not told of");
    assert.deepEqual(catalog.authorizedModels,["gpt-6","gpt-6.2-astra"]);
    for(state of ["unavailable","empty"] as const)assert.equal("inUseNotListed" in await read(),false,state);
    state="available";provider="claude";assert.equal("inUseNotListed" in await read(),false,"Claude's catalog has names that stand for others");
    provider="codex";sessions.length=1;assert.deepEqual((await read()).inUseNotListed,[]);
  }finally{await app.close();}
});
