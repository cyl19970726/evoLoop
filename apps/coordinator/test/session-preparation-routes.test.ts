import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { buildServer } from "../src/server.js";
import { readFixedSkill, roleSkillSourceReferences } from "../src/session-preparation/skills.js";

const projectId="00000000-0000-4000-8000-000000000001";
const roleId="00000000-0000-4000-8000-000000000002";
const sessionId="00000000-0000-4000-8000-000000000003";
const revisionId="00000000-0000-4000-8000-000000000004";
const token="r".repeat(40),readerToken="s".repeat(40);

test("preparation reports a real readiness snapshot only to the project reviewer",async()=>{
  const role={id:roleId,version:2,currentRevisionId:revisionId,state:"active",proposal:{goal:"Goal",independentResponsibility:"Responsibility",
    workflow:"Workflow",handoffBoundary:"Boundary"}};
  const empty=async()=>[];
  const service={getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,getRole:async()=>role,getRuntimeSession:async()=>{
    throw new DomainError("NOT_FOUND","missing");
  },listRoleSessionBindings:empty,listRoleRevisions:empty,listRoleReviews:empty,listRoleHandoffs:empty,
  listSchedules:empty,listScheduleRevisions:empty,listScheduleOccurrences:empty,
  listRoles:async()=>({items:[],nextCursor:null})} as unknown as WorkflowService;
  const app=await buildServer({service,credentials:[
    {token,actorId:"lead",projectIds:[projectId],permissions:["task","document","session","management"],decisions:true},
    {token:readerToken,actorId:"reader",projectIds:[projectId],permissions:[]}],
    sessionPreparation:async()=>({runtimeAvailable:true,grantReady:true,cwdReady:true,
      materialCli:{actorId:"agent",command:"/private/cli",ready:true},roleActorId:"agent",
      skills:[{path:".agents/skills/evoloop-workflow/SKILL.md",commit:"a".repeat(40),contentHash:"b".repeat(64),readSubcommand:"get /fixed"}]})});
  try {
    const path=`/api/projects/${projectId}/session-preparation/${sessionId}?roleId=${roleId}&cwd=%2Fprivate%2Fproject&authorizationScope=project`;
    assert.equal((await app.inject({url:path})).statusCode,401);
    assert.equal((await app.inject({url:path,headers:{authorization:`Bearer ${readerToken}`}})).statusCode,403);
    const response=await app.inject({url:path,headers:{authorization:`Bearer ${token}`}});
    assert.equal(response.statusCode,200);
    assert.equal(response.json().readyForTasks,false);
    assert.equal(response.json().roleRevisionId,revisionId);
    assert.equal(response.json().session,null);
    assert.ok(response.json().missing.includes("model_selection_required"));
  } finally {await app.close();}
});

test("existing Session requires its actual full profile, open recovery and matching queue CLI actor",async()=>{
  const role={id:roleId,version:2,currentRevisionId:revisionId,state:"active",proposal:{goal:"Goal",
    independentResponsibility:"Responsibility",workflow:"Workflow",handoffBoundary:"Boundary"}};
  const current={projectId,id:sessionId,roleId,actorId:"lead",cwd:"/private/project",authorizationScope:"project",
    model:null,sandbox:"danger-full-access",approvalPolicy:"never",state:"ready",version:3,
    nativeThreadId:"thread",nativeSessionId:"native",operationId:revisionId,
    executionProfile:null as Record<string,unknown>|null};
  const gate={phase:"open",version:1,causeId:null,decisionOperationId:null};
  let cliActor="agent",accepted=true,linked=true;
  let displayName: string | null = "Agent";
  const empty=async()=>[];
  const service={getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,getRole:async()=>role,getRuntimeSession:async()=>current,
    getLastStandingRoleRevision:async()=>accepted?{state:"active",proposal:role.proposal}:null,
    getSessionRecovery:async()=>({gate,executionProfile:current.executionProfile,partial:false,nextAction:"normal_work"}),
    getRuntimeSessionProfile:async()=>({version:1,displayName,purpose:"Work"}),
    listRoleSessionBindings:async()=>linked?[{sessionId}]:[],listRoleRevisions:empty,listRoleReviews:empty,listRoleHandoffs:empty,
    listSchedules:empty,listScheduleRevisions:empty,listScheduleOccurrences:empty,
    listRoles:async()=>({items:[],nextCursor:null})} as unknown as WorkflowService;
  const app=await buildServer({service,credentials:[{token,actorId:"lead",projectIds:[projectId],
    permissions:["task","document","session","management"],decisions:true}],
    sessionPreparation:async()=>({runtimeAvailable:true,grantReady:true,cwdReady:true,
      materialCli:{actorId:cliActor,command:"/private/cli",ready:true},roleActorId:"agent",
      skills:[{path:".agents/skills/evoloop-workflow/SKILL.md",commit:"a".repeat(40),
        contentHash:"b".repeat(64),readSubcommand:"get /fixed"}]})});
  const url=`/api/projects/${projectId}/session-preparation/${sessionId}?roleId=${roleId}`;
  const read=async()=>{
    const response=await app.inject({url,headers:{authorization:`Bearer ${token}`}});
    assert.equal(response.statusCode,200);
    return response.json() as {readyForTasks:boolean;missing:string[]};
  };
  try {
    assert.equal((await read()).readyForTasks,true);
    // A revision of the Role that nobody has accepted yet leaves it as it was.
    for(const [state,before,ready] of [["candidate",true,true],["deferred",true,true],["candidate",false,false],["retirement-pending",true,false],["retired",true,false]] as const){
      role.state=state;accepted=before;
      const now=await read();
      assert.deepEqual([now.readyForTasks,now.missing.includes("role_inactive")],[ready,!ready],`${state} ${before}`);
    }
    // One more Session is not taken on until the revision is decided (role.bindSession refuses it), so its preparation stops here and may be run again.
    accepted=true;linked=false;
    for(const [state,waits] of [["candidate",true],["deferred",true],["active",false],["trial",false]] as const){
      role.state=state;
      const {missing}=await read();
      assert.deepEqual([missing.includes("role_inactive"),missing.includes("role_binding")],[waits,true],state);
    }
    role.state="active";linked=true;
    displayName=null;
    const identityOnly=await read();
    assert.equal(identityOnly.readyForTasks,false);
    assert.ok(identityOnly.missing.includes("display_profile"));
    displayName="Agent";
    current.sandbox="read-only";current.approvalPolicy="on-request";
    assert.deepEqual((await read()).missing,["session_execution_profile_restricted"]);
    current.sandbox="danger-full-access";current.approvalPolicy="never";
    current.executionProfile={revision:{revisionId,model:null,sandbox:"danger-full-access",approvalPolicy:"never",
      cwd:current.cwd,authorizationScope:current.authorizationScope},activationState:"pending",activeRevisionId:null,
      activationOperationId:revisionId};
    assert.deepEqual((await read()).missing,["execution_profile_pending"]);
    current.executionProfile.activationState="unknown";
    assert.deepEqual((await read()).missing,["execution_profile_unknown"]);
    current.executionProfile.activationState="active";current.executionProfile.activeRevisionId=revisionId;
    gate.phase="blocked";
    assert.deepEqual((await read()).missing,["recovery_blocked"]);
    gate.phase="open";cliActor="other-agent";
    assert.deepEqual((await read()).missing,["material_cli_actor_mismatch"]);
    cliActor="agent";
    assert.equal((await read()).readyForTasks,true);
  } finally {await app.close();}
});

test("fixed skill child read requires project authority and a bounded source trail",async()=>{
  const empty=async()=>[];
  const service={getRole:async(principal:{projectIds:string[]},project:string)=>{
    if(!principal.projectIds.includes(project))throw new DomainError("FORBIDDEN","project read required");
    return {id:roleId};
  },listRoleRevisions:empty,listRoleReviews:empty,
    listRoleHandoffs:empty,listRoleSessionBindings:empty,listSchedules:empty,
    listScheduleRevisions:empty,listScheduleOccurrences:empty,
    listRoles:async()=>({items:[],nextCursor:null})} as unknown as WorkflowService;
  const skillPath=".agents/skills/evoloop-workflow/SKILL.md";
  const sourcePath=".agents/skills/evoloop-workflow/references/writing.md";
  let seen:string[]=[];
  const app=await buildServer({service,credentials:[{token:readerToken,actorId:"reader",projectIds:[projectId],permissions:[]}],
    readRoleSkillSource:async(_project,_role,_name,path,via,commit,hash)=>{
      seen=[path,via,commit,hash];
      if(via!==skillPath||path!==sourcePath)return null;
      return {path,commit,contentHash:hash,body:"fixed writing",references:[],cycleReferencesOmitted:0,referenceLimitReached:false};
    }});
  try {
    const url=`/api/projects/${projectId}/roles/${roleId}/skills/evoloop-workflow/source?path=${encodeURIComponent(sourcePath)}`+
      `&via=${encodeURIComponent(skillPath)}&commit=${"a".repeat(40)}&hash=${"b".repeat(64)}`;
    assert.equal((await app.inject({url})).statusCode,401);
    const response=await app.inject({url,headers:{authorization:`Bearer ${readerToken}`}});
    assert.equal(response.statusCode,200);
    assert.equal(response.json().body,"fixed writing");
    assert.deepEqual(seen,[sourcePath,skillPath,"a".repeat(40),"b".repeat(64)]);
    const foreign=url.replace(projectId,"00000000-0000-4000-8000-000000000099");
    assert.equal((await app.inject({url:foreign,headers:{authorization:`Bearer ${readerToken}`}})).statusCode,403);
  } finally {await app.close();}
});

test("ordinary Role skill HTTP read includes metadata for a large fixed child",async()=>{
  const root=await mkdtemp(join(tmpdir(),"evoloop-role-http-large-"));
  const skillPath=".agents/skills/example/SKILL.md";
  const sourcePath="docs/development/agent-cli.md";
  const body="界".repeat(34_000);
  const run=promisify(execFile);
  try {
    await run("git",["init","-q",root]);
    await mkdir(join(root,".agents/skills/example"),{recursive:true});
    await mkdir(join(root,"docs/development"),{recursive:true});
    await writeFile(join(root,skillPath),"[CLI](../../../docs/development/agent-cli.md)\n");
    await writeFile(join(root,sourcePath),body);
    await run("git",["-C",root,"add","."]);
    await run("git",["-C",root,"-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","source"]);
    const commit=(await run("git",["-C",root,"rev-parse","HEAD"])).stdout.trim();
    const fixed=await readFixedSkill(root,skillPath,commit);
    const empty=async()=>[];
    const service={getRole:async()=>({id:roleId}),listRoleRevisions:empty,listRoleReviews:empty,
      listRoleHandoffs:empty,listRoleSessionBindings:empty,listSchedules:empty,
      listScheduleRevisions:empty,listScheduleOccurrences:empty,
      listRoles:async()=>({items:[],nextCursor:null})} as unknown as WorkflowService;
    const app=await buildServer({service,credentials:[{token:readerToken,actorId:"reader",projectIds:[projectId],permissions:[]}],
      readRoleSkill:async(_project,_role,_name,readCommit,hash)=>({
        ...await readFixedSkill(root,skillPath,readCommit,hash),
        references:await roleSkillSourceReferences(root,skillPath,readCommit)})});
    try {
      const url=`/api/projects/${projectId}/roles/${roleId}/skills/example?commit=${commit}&hash=${fixed.contentHash}`;
      const response=await app.inject({url,headers:{authorization:`Bearer ${readerToken}`}});
      assert.equal(response.statusCode,200);
      const child=response.json().references[0];
      assert.equal(child.path,sourcePath);
      assert.equal(child.contentHash,createHash("sha256").update(body).digest("hex"));
      assert.equal(child.commit,commit);
      assert.equal((await app.inject({url:url.replace(fixed.contentHash,"0".repeat(64)),
        headers:{authorization:`Bearer ${readerToken}`}})).statusCode,409);
    } finally {await app.close();}
  } finally {await rm(root,{recursive:true,force:true});}
});

test("a missing Role→actor mapping is named as residentQueue.roleActors, with the entry to add and no restart needed",async()=>{
  const role={id:roleId,version:2,currentRevisionId:revisionId,state:"active",proposal:{goal:"Goal",independentResponsibility:"Responsibility",
    workflow:"Workflow",handoffBoundary:"Boundary"}};
  const empty=async()=>[];
  const service={getProject:async()=>({id:projectId}),roleRuntimeProvider:async()=>"codex" as const,getRole:async()=>role,getRuntimeSession:async()=>{
    throw new DomainError("NOT_FOUND","missing");
  },listRoleSessionBindings:empty,listRoleRevisions:empty,listRoleReviews:empty,listRoleHandoffs:empty,
  listSchedules:empty,listScheduleRevisions:empty,listScheduleOccurrences:empty,
  listRoles:async()=>({items:[],nextCursor:null})} as unknown as WorkflowService;
  let state:"no_entry"|"queue_disabled"|"actor_not_project_writer"="no_entry";
  const app=await buildServer({service,credentials:[{token,actorId:"lead",projectIds:[projectId],
    permissions:["task","document","session","management"],decisions:true}],
    sessionPreparation:async()=>({runtimeAvailable:true,grantReady:true,cwdReady:true,
      materialCli:{actorId:"recipient",command:"/private/cli",ready:true},roleActorId:null,roleActorState:state,
      roleActorConfiguredId:state==="actor_not_project_writer"?"recipient":null,
      skills:[{path:".agents/skills/evoloop-workflow/SKILL.md",commit:"a".repeat(40),contentHash:"b".repeat(64),readSubcommand:"get /fixed"}]})});
  const path=`/api/projects/${projectId}/session-preparation/${sessionId}?roleId=${roleId}&cwd=%2Fprivate%2Fproject&authorizationScope=project&model=m1`;
  const read=async()=>{
    const response=await app.inject({url:path,headers:{authorization:`Bearer ${token}`}});
    assert.equal(response.statusCode,200);
    return response.json() as {missing:string[];missingDetails:Array<{code:string;setting:string|null;problem:string;fix:string;reread:string;example?:Record<string,any>}>};
  };
  try {
    const body=await read();
    assert.ok(body.missing.includes("role_actor"),"the code is still there for callers that read codes");
    const detail=body.missingDetails.find(item=>item.code==="role_actor")!;
    assert.equal(detail.setting,"residentQueue.roleActors");
    assert.match(detail.fix,/residentQueue\.roleActors/);
    assert.match(detail.fix,/不需要重启/);
    assert.deepEqual(detail.example?.residentQueue.roleActors[0],{projectId,roleId,actorId:"<该 Role 的业务身份 actorId>"});
    assert.equal(detail.reread,"per_call");
    assert.deepEqual(body.missingDetails.map(item=>item.code),body.missing,"one detail per missing code, in order");
    state="queue_disabled";
    const disabled=(await read()).missingDetails.find(item=>item.code==="role_actor")!;
    assert.equal(disabled.setting,"residentQueue.enabled");
    assert.match(disabled.problem,/未启用/);
    state="actor_not_project_writer";
    const notWriter=(await read()).missingDetails.find(item=>item.code==="role_actor")!;
    assert.match(notWriter.problem,/actorId=recipient/);
    assert.match(notWriter.fix,/任务、文档或 Session 写权限/);
  } finally {await app.close();}
});
