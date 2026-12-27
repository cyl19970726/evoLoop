import test from "node:test";
import assert from "node:assert/strict";
import type { WorkflowService } from "@evoloop/core";
import { buildServer, HASHED_ASSET_CACHE, isHashedAsset } from "../src/server.js";
import { authenticate, authConfigSchema, hasCurrentStudyReviewer } from "../src/auth.js";
import type { SchedulingPump } from "../src/scheduling/pump.js";
import { DomainError } from "@evoloop/contracts/ports";

const projectId = "00000000-0000-4000-8000-000000000001";
const token = "a".repeat(40);
const credentials = authConfigSchema.parse([{ token, actorId: "local-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }]);
const workManagementQueries = {
  listRoles: async (principal: { actorId: string }) => ({ actorId: principal.actorId, items: [], nextCursor: null }),
  listRoleRevisions: async () => [], listRoleReviews: async () => [], listRoleHandoffs: async () => [],
  listRoleSessionBindings: async () => [], listSchedules: async () => [],
  listScheduleRevisions: async () => [], listScheduleOccurrences: async () => [],
};

test("runtime status tells missing configuration from a disconnected execution service", async () => {
  const service = { ...workManagementQueries, getProject: async () => ({ id: projectId }) } as unknown as WorkflowService;
  for (const status of [null, { available: false, error: "offline", faults: [] }, { available: true, error: null, faults: [] }]) {
    const runtime = { status: () => status } as unknown as NonNullable<Parameters<typeof buildServer>[0]["runtime"]>;
    const app = await buildServer({ credentials, service, ...(status ? { runtime } : {}) });
    try {
      const response = await app.inject({ url: `/api/projects/${projectId}/runtime`, headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.statusCode, 200, response.body);
      const { configured, available, error } = response.json();
      assert.deepEqual({ configured, available, error },
        { configured: status !== null, available: status?.available ?? false, error: status ? status.error : "尚未配置 Codex 执行服务" });
    } finally { await app.close(); }
  }
});

test("identity comes from configured token and is not editable by the request", async () => {
  let calls = 0;
  const app = await buildServer({ credentials, service: { ...workManagementQueries, execute: async () => { calls++; throw Error("unexpected"); } } as unknown as WorkflowService });
  try {
    const noAuth = await app.inject({ method: "POST", url: "/api/commands", payload: { type: "project.create" } });
    assert.equal(noAuth.statusCode, 401);
    const forged = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` }, payload: { type: "project.create", projectId, operationId: "00000000-0000-4000-8000-000000000002", title: "Project", actorId: "admin" } });
    assert.equal(forged.statusCode, 400);
    assert.equal(calls, 0);
    const session = await app.inject({ url: "/api/session", headers: { authorization: `Bearer ${token}` } });
    assert.equal(session.json().principal.actorId, "local-owner");
    const roles = await app.inject({ url: `/api/projects/${projectId}/roles`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(roles.statusCode, 200);
    assert.equal(roles.json().actorId, "local-owner");
    assert.equal(session.json().capabilities.wiki, false);
    assert.equal(JSON.stringify(session.json()).includes(token), false);
  } finally { await app.close(); }
});

test("document list passes kind and lifecycle filters to the service", async () => {
  const calls: unknown[][] = [];
  const app = await buildServer({ credentials, service: { ...workManagementQueries,
    listDocuments: async (...args: unknown[]) => { calls.push(args); return { items: [], nextCursor: null }; },
  } as unknown as WorkflowService });
  const headers = { authorization: `Bearer ${token}` };
  try {
    const response = await app.inject({ url: `/api/projects/${projectId}/documents?limit=50&kind=report&status=active`, headers });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(calls[0]?.slice(1), [projectId, 50, undefined, "report", "active", undefined]);
    for (const kind of ["daily_report", "delivery_report", "other_report", "unkinded", "brief"]) {
      assert.equal((await app.inject({ url: `/api/projects/${projectId}/documents?kind=${kind}&search=%E7%AE%80%E6%8A%A5`, headers })).statusCode, 200, kind);
      assert.deepEqual(calls.at(-1)?.slice(3), [undefined, kind, undefined, "简报"]);
    }
    assert.equal((await app.inject({ url: `/api/projects/${projectId}/documents?kind=digest`, headers })).statusCode, 400);
    for (const status of ["all", "unknown"]) {
      const invalid = await app.inject({ url: `/api/projects/${projectId}/documents?status=${status}`, headers });
      assert.equal(invalid.statusCode, 400, status);
    }
  } finally { await app.close(); }
});

test("document list accepts the opaque cursor it issued; other lists still take ids (Task 69eefefa)", async () => {
  const calls: unknown[][] = [];
  const app = await buildServer({ credentials, service: { ...workManagementQueries,
    listDocuments: async (...args: unknown[]) => { calls.push(args); return { items: [], nextCursor: null }; },
    listTasks: async () => ({ items: [], nextCursor: null }),
  } as unknown as WorkflowService });
  const headers = { authorization: `Bearer ${token}` };
  const cursor = Buffer.from(JSON.stringify({ v: 1, t: "2026-11-23T05:57:00.123456Z", id: "00000000-0000-4000-8000-000000000009" })).toString("base64url");
  try {
    for (const filter of ["", "&kind=brief", "&kind=delivery_report&status=active"]) {
      const response = await app.inject({ url: `/api/projects/${projectId}/documents?limit=50&cursor=${cursor}${filter}`, headers });
      assert.equal(response.statusCode, 200, filter);
      assert.equal(calls.at(-1)?.[3], cursor, "the service gets the cursor unchanged");
    }
    assert.equal((await app.inject({ url: `/api/projects/${projectId}/documents?cursor=${"x".repeat(513)}`, headers })).statusCode, 400, "bounded");
    assert.equal((await app.inject({ url: `/api/projects/${projectId}/tasks?cursor=${cursor}`, headers })).statusCode, 400, "a Task list cursor is still an id");
  } finally { await app.close(); }
});

test("lost coordinator ownership refuses new writes before core executes", async () => {
  let calls = 0;
  const app = await buildServer({ credentials, service: { ...workManagementQueries, execute: async () => { calls++; throw Error("write reached core"); } } as unknown as WorkflowService, canWrite: () => false });
  try {
    const response = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` }, payload: {} });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().code, "UNAVAILABLE");
    assert.equal(response.json().message, "服务现在只能看，不能写。正在自己恢复，过一会儿再试。");
    assert.equal(calls, 0);
    // Whoever watches the service from outside goes by the status, not by a word in the text.
    const health = await app.inject({ url: "/health" }); assert.equal(health.statusCode, 503); assert.equal(health.json().status, "unavailable"); assert.ok(health.json().capabilities);
  } finally { await app.close(); }
});

test("what /health says of the work is beside its status and changes nothing of it", async () => {
  const work = { state: "no", why: ["provider_held"], since: "2026-01-01T00:00:00.000Z", lastFinishedAt: null, checkedAt: "2026-01-01T03:00:00.000Z" };
  for (const [writable, status] of [[true, 200], [false, 503]] as const) {
    const app = await buildServer({ credentials, service: workManagementQueries as unknown as WorkflowService, canWrite: () => writable, moreHealth: async () => ({ work }) as never });
    try { const health = await app.inject({ url: "/health" }); assert.deepEqual([health.statusCode, health.json().status, health.json().work], [status, writable ? "ok" : "unavailable", work]); }
    finally { await app.close(); }
  }
});

test("auth rejects malformed, short and duplicate credentials", () => {
  assert.equal(authenticate(undefined, credentials), null);
  assert.equal(authenticate("Bearer wrong", credentials), null);
  assert.equal(authenticate(`Basic ${token}`, credentials), null);
  assert.equal(authConfigSchema.safeParse([...credentials, ...credentials]).success, false);
  assert.equal(authConfigSchema.safeParse([{ ...credentials[0], token: "short" }]).success, false);
  assert.equal(authConfigSchema.safeParse([...credentials, {...credentials[0]!,token:"h".repeat(40),identityKind:"human"}]).success,false);
  const human=authConfigSchema.parse([{...credentials[0]!,identityKind:"human"}]);
  assert.equal(authenticate(`Bearer ${token}`,human)?.identityKind,"human");
  assert.equal(authenticate(`Bearer ${token}`,credentials)?.identityKind,"agent");
});

test("current study reviewer accepts equivalent token rotation but never combines partial project grants", () => {
  const rotating=authConfigSchema.parse([...credentials,{...credentials[0]!,token:"b".repeat(40)}]);
  assert.equal(hasCurrentStudyReviewer(rotating,projectId,"local-owner"),true);
  assert.equal(hasCurrentStudyReviewer(rotating,projectId,"other-owner"),false);
  rotating[1]!.permissions=["task","document","session"];
  assert.equal(hasCurrentStudyReviewer(rotating,projectId,"local-owner"),false);
  rotating.splice(0);
  assert.equal(hasCurrentStudyReviewer(rotating,projectId,"local-owner"),false);
});

test("owner history and discussion queries preserve authenticated identity and project scope", async () => {
  const id = "00000000-0000-4000-8000-000000000003";
  const seen: unknown[][] = [];
  const query = async (...args: unknown[]) => { seen.push(args); return []; };
  const app = await buildServer({ credentials, service: { ...workManagementQueries,
    listTaskRevisions: query, listDiscussions: query, getDiscussion: query, listDiscussionEvents: query,
  } as unknown as WorkflowService });
  try {
    const paths = [`tasks/${id}/revisions`, "discussions?limit=10", `discussions/${id}`, `discussions/${id}/events`];
    for (const path of paths) {
      assert.equal((await app.inject({ url: `/api/projects/${projectId}/${path}` })).statusCode, 401);
      assert.equal((await app.inject({ url: `/api/projects/${projectId}/${path}`, headers: { authorization: `Bearer ${token}` } })).statusCode, 200);
    }
    assert.equal(seen.length, 4);
    for (const args of seen) {
      assert.equal((args[0] as { actorId: string }).actorId, "local-owner");
      assert.equal(args[1], projectId);
    }
    assert.equal(seen[1]![2], 10);
    assert.equal((await app.inject({ url: `/api/projects/${projectId}/tasks/not-an-id/revisions`, headers: { authorization: `Bearer ${token}` } })).statusCode, 400);
  } finally { await app.close(); }
});

test("Session recovery read remains available without a native runtime and keeps project read scope", async () => {
  const sessionId="00000000-0000-4000-8000-000000000014";
  const foreignProject="00000000-0000-4000-8000-000000000015";
  let calls=0;
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getSessionRecovery:async (principal:{actorId:string;projectIds:string[];permissions:string[]},project:string,id:string)=>{
      calls++;
      if(!principal.projectIds.includes(project)) throw new DomainError("FORBIDDEN","project membership required");
      assert.equal(principal.actorId,"local-owner");assert.equal(id,sessionId);
      return {sessionId:id,gate:{phase:"blocked"},nextAction:"review_original_run"};
    },
  } as unknown as WorkflowService});
  try{
    const path=`/api/projects/${projectId}/runtime/sessions/${sessionId}/recovery`;
    assert.equal((await app.inject({url:path})).statusCode,401);
    const read=await app.inject({url:path,headers:{authorization:`Bearer ${token}`}});
    assert.equal(read.statusCode,200,read.body);
    assert.equal(read.json().nextAction,"review_original_run");
    assert.equal((await app.inject({url:`/api/projects/${foreignProject}/runtime/sessions/${sessionId}/recovery`,
      headers:{authorization:`Bearer ${token}`}})).statusCode,403);
    assert.equal((await app.inject({url:`/api/projects/${projectId}/runtime/sessions/bad/recovery`,
      headers:{authorization:`Bearer ${token}`}})).statusCode,400);
    assert.equal(calls,2);
  }finally{await app.close();}
});

test("policy-only revision and recovery decision persist without enabling the native runner", async () => {
  const sessionId="00000000-0000-4000-8000-000000000021";
  const revisionId="00000000-0000-4000-8000-000000000022";
  const causeId="00000000-0000-4000-8000-000000000023";
  const seen:string[]=[];
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getOperation:async()=>null,
    getRuntimeSession:async()=>({executionProfile:{revision:{model:"old-model"}}}),
    execute:async (_principal:unknown,command:{type:string;operationId:string})=>{
      seen.push(command.type);return{status:"applied",operationId:command.operationId,entityId:sessionId,version:4};
    },
  } as unknown as WorkflowService});
  try{
    for(const payload of [
      {type:"runtime.session.executionProfile.revise",projectId,operationId:"00000000-0000-4000-8000-000000000024",
        sessionId,expectedVersion:3,expectedExecutionProfileRevisionId:revisionId,
        model:"old-model",evidenceRef:"document:approved",reason:"Keep the existing model"},
      {type:"runtime.session.recovery.resume",projectId,operationId:"00000000-0000-4000-8000-000000000025",
        sessionId,expectedVersion:4,expectedCauseId:causeId,resumeMessageId:null,
        evidenceRef:"document:reviewed",reason:"Original Thread configuration was verified"},
    ]){
      const result=await app.inject({method:"POST",url:"/api/commands",
        headers:{authorization:`Bearer ${token}`},payload});
      assert.equal(result.statusCode,200,result.body);
    }
    assert.deepEqual(seen,["runtime.session.executionProfile.revise","runtime.session.recovery.resume"]);
  }finally{await app.close();}
});

test("runtime Run reservation requires a grant for the Session's current model",async()=>{
  const sessionId="00000000-0000-4000-8000-000000000031";
  const taskId="00000000-0000-4000-8000-000000000032";
  let model="approved-model",writes=0;
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getRuntimeSession:async()=>({id:sessionId,roleId:"approved-role",authorizationScope:"task:approved",
      cwd:"/tmp/approved",sandbox:"read-only",approvalPolicy:"on-request",model}),
    execute:async(_principal:unknown,command:{operationId:string})=>{writes++;
      return{status:"applied",operationId:command.operationId,entityId:sessionId,version:1};},
  } as unknown as WorkflowService,
  runtime:{status:()=>({available:true,error:null,faults:[]})} as unknown as Parameters<typeof buildServer>[0]['runtime'],
  listRuntimeModels:async()=>({status:"available",models:["approved-model"],error:null,observedAtUtc:new Date().toISOString()}),
  hasRuntimeGrant:scope=>scope.model==="approved-model"&&scope.actorId==="local-owner"&&
    scope.approvalPolicy==="on-request"});
  try{
    const payload={type:"runtime.run.reserve",projectId,operationId:"00000000-0000-4000-8000-000000000033",
      runId:"00000000-0000-4000-8000-000000000034",taskId,sessionId,expectedVersion:1,input:"fixed input"};
    const url="/api/commands",headers={authorization:`Bearer ${token}`};
    assert.equal((await app.inject({method:"POST",url,headers,payload})).statusCode,200);
    model="unapproved-model";
    const denied=await app.inject({method:"POST",url,headers,payload:{...payload,
      operationId:"00000000-0000-4000-8000-000000000035"}});
    assert.equal(denied.statusCode,403,denied.body);
    assert.equal(writes,1);
  }finally{await app.close();}
});

test("a malformed executeAtUtc answers 400 INVALID_INPUT with the accepted form and an example, on task.create and task.timing.set alike", async () => {
  let calls = 0;
  const app = await buildServer({ credentials, service: { ...workManagementQueries, execute: async () => { calls++; throw Error("must not reach core"); } } as unknown as WorkflowService });
  try {
    const id = (n: number) => `40000004-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const timing = { executeAtUtc: "tomorrow 9am", timezone: "Asia/Shanghai", repeat: "none" };
    const commands = [
      { type: "task.create", projectId, operationId: id(1), taskId: id(2), title: "t", content: "c", acceptance: "a", owner: "o", timing },
      { type: "task.timing.set", projectId, operationId: id(3), taskId: id(2), expectedTaskVersion: 1, expectedTimingVersion: 0, ...timing, scope: "this", reason: "r" },
    ];
    for (const payload of commands) {
      const response = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` }, payload });
      assert.equal(response.statusCode, 400, response.body);
      const body = response.json() as { code: string; message: string; issues: { path: unknown[]; message: string }[] };
      assert.equal(body.code, "INVALID_INPUT");
      assert.match(body.message, /2026-11-12T04:00:00\.000Z/, "the user-visible message shows the example");
      assert.ok(body.issues.some(issue => issue.path.includes("executeAtUtc") && /2026-11-12T04:00:00\.000Z/.test(issue.message)));
    }
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("a Run reservation the recipient check refuses is rejected before the command is executed", async () => {
  const sessionId="00000000-0000-4000-8000-000000000031",taskId="00000000-0000-4000-8000-000000000032";
  let writes=0,refuse=true;
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getRuntimeSession:async()=>({id:sessionId,roleId:"approved-role",authorizationScope:"task:approved",
      cwd:"/tmp/approved",sandbox:"read-only",approvalPolicy:"on-request",model:"approved-model"}),
    execute:async(_principal:unknown,command:{operationId:string})=>{writes++;
      return{status:"applied",operationId:command.operationId,entityId:sessionId,version:1};},
  } as unknown as WorkflowService,
  runtime:{status:()=>({available:true,error:null,faults:[]})} as unknown as Parameters<typeof buildServer>[0]['runtime'],
  listRuntimeModels:async()=>({status:"available",models:["approved-model"],error:null,observedAtUtc:new Date().toISOString()}),
  hasRuntimeGrant:()=>true,
  requireRunRecipient:async()=>{ if(refuse) throw new DomainError("RECIPIENT_UNBOUND","分派没有固定执行接收者；未创建 Run。"); }});
  try{
    const payload={type:"runtime.run.reserve",projectId,operationId:"00000000-0000-4000-8000-000000000033",
      runId:"00000000-0000-4000-8000-000000000034",taskId,sessionId,expectedVersion:1,input:"fixed input"};
    const url="/api/commands",headers={authorization:`Bearer ${token}`};
    const denied=await app.inject({method:"POST",url,headers,payload});
    assert.notEqual(denied.statusCode,200,denied.body);
    assert.match(denied.body,/RECIPIENT_UNBOUND/);
    assert.equal(writes,0,"no Run is reserved");
    refuse=false;
    assert.equal((await app.inject({method:"POST",url,headers,payload})).statusCode,200);
    assert.equal(writes,1);
  }finally{await app.close();}
});

test("schedule status scopes grants to the caller and active commands require an exact current grant", async () => {
  const otherProject = "00000000-0000-4000-8000-000000000099";
  const otherToken = "b".repeat(40);
  const identities = authConfigSchema.parse([...credentials,
    { token: otherToken, actorId: "other-reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true }]);
  let enabled = true;
  const grant = { projectId, actorId: "local-owner", scopeId: "scope:daily", roleId: "temporary-role" };
  const grants = [grant, { ...grant, actorId: "other-reviewer" }, { ...grant, projectId: otherProject }];
  const executed: string[] = [];
  const service = { ...workManagementQueries,
    getProject: async (principal: { projectIds: string[] }, id: string) => {
      if (!principal.projectIds.includes(id)) throw new DomainError("FORBIDDEN", "foreign project");
      return { id };
    },
    execute: async (_principal: unknown, command: { type: string }) => {
      executed.push(command.type);
      return { status: "applied", operationId: "00000000-0000-4000-8000-000000000002", entityId: "00000000-0000-4000-8000-000000000003", version: 1 };
    },
  } as unknown as WorkflowService;
  const scheduling = { status: () => ({ state: enabled ? "idle" : "disabled", lastTickAt: null, lastError: null, lastCreated: 0 }) } as SchedulingPump;
  const app = await buildServer({ service, credentials: identities, scheduling,
    schedulingGrants: () => enabled ? grants : [] });
  const auth = { authorization: `Bearer ${token}` };
  const base = { type: "schedule.create", projectId, operationId: "00000000-0000-4000-8000-000000000002",
    scheduleId: "00000000-0000-4000-8000-000000000003", revisionId: "00000000-0000-4000-8000-000000000004",
    timezone: "UTC", rule: { kind: "daily", localTime: "09:00" }, misfire: { kind: "skip" }, overlap: "skip",
    template: { title: "Daily", content: "# Review", acceptance: "Evidence", owner: "temporary-role" },
    authorization: { scopeId: "scope:daily", roleId: "temporary-role", authorizedBy: "local-owner", expiresAtUtc: null },
    watermarkUtc: new Date().toISOString(), state: "active", reason: "reviewed" };
  try {
    const status = await app.inject({ url: `/api/projects/${projectId}/scheduling/status`, headers: auth });
    assert.equal(status.statusCode, 200);
    assert.deepEqual(status.json().grants, [grant]);
    const otherStatus = await app.inject({ url: `/api/projects/${projectId}/scheduling/status`,
      headers: { authorization: `Bearer ${otherToken}` } });
    assert.deepEqual(otherStatus.json().grants, [{ ...grant, actorId: "other-reviewer" }]);
    const foreign = await app.inject({ url: `/api/projects/${otherProject}/scheduling/status`, headers: auth });
    assert.equal(foreign.statusCode, 403);
    const active = await app.inject({ method: "POST", url: "/api/commands", headers: auth, payload: base });
    assert.equal(active.statusCode, 200);
    const wrongScope = await app.inject({ method: "POST", url: "/api/commands", headers: auth,
      payload: { ...base, authorization: { ...base.authorization, scopeId: "scope:other" } } });
    assert.equal(wrongScope.statusCode, 403);
    const { watermarkUtc: _watermarkUtc, ...revisable } = base;
    const revise = { ...revisable, type: "schedule.revise", expectedVersion: 1 };
    const wrongRole = await app.inject({ method: "POST", url: "/api/commands", headers: auth,
      payload: { ...revise, authorization: { ...base.authorization, roleId: "other-role" } } });
    assert.equal(wrongRole.statusCode, 403);
    enabled = false;
    const disabled = await app.inject({ url: `/api/projects/${projectId}/scheduling/status`, headers: auth });
    assert.deepEqual(disabled.json().grants, []);
    const denied = await app.inject({ method: "POST", url: "/api/commands", headers: auth, payload: base });
    assert.equal(denied.statusCode, 403);
    const pause = await app.inject({ method: "POST", url: "/api/commands", headers: auth,
      payload: { ...revise, state: "paused" } });
    assert.equal(pause.statusCode, 200);
    assert.deepEqual(executed, ["schedule.create", "schedule.revise"]);
  } finally { await app.close(); }
});

test("message recovery uses current dynamic Session authority and never falls back to a static grant", async () => {
  const sessionId="00000000-0000-4000-8000-000000000114",messageId="00000000-0000-4000-8000-000000000115";
  const payload={type:"session.message.reconcile",projectId,operationId:"00000000-0000-4000-8000-000000000116",
    messageId,sessionId,processingId:"00000000-0000-4000-8000-000000000117",nativeTurnId:"turn-exact",
    expectedMessageVersion:2,expectedProcessingVersion:2,reason:"Review original owned Turn"};
  let dynamicAllowed=true,staticCalls=0,dynamicCalls=0,executed=0;
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getOperation:async()=>null,
    getRuntimeSession:async()=>({projectId,id:sessionId,roleId:"role",cwd:"/tmp/owned",authorizationScope:"dynamic",
      model:"model",sandbox:"danger-full-access",approvalPolicy:"never",state:"ready"}),
    execute:async()=>{executed++;return{status:"applied",operationId:payload.operationId,entityId:messageId,version:2};},
  } as unknown as WorkflowService,
    isDynamicSession:async()=>true,
    authorizeDynamicMessageRecovery:async()=>{dynamicCalls++;return dynamicAllowed;},
    hasRuntimeGrant:async()=>{staticCalls++;return true;}});
  try{
    const request=()=>app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${token}`},payload});
    assert.equal((await request()).statusCode,200);
    dynamicAllowed=false;
    const denied=await request();assert.equal(denied.statusCode,403);
    assert.equal(denied.json().code,"FORBIDDEN");
    assert.deepEqual([dynamicCalls,staticCalls,executed],[2,0,1]);
  }finally{await app.close();}
});

test("manual stop previews the original Turn and verifies owner evidence before the command journal", async () => {
  const sessionId="00000000-0000-4000-8000-000000000121",messageId="00000000-0000-4000-8000-000000000122";
  const processingId="00000000-0000-4000-8000-000000000123";
  const preview={sessionId,nativeTurnId:"turn-original",nativeStatus:"interrupted",completedAtUtc:null,
    threadStatus:"idle",itemCount:1,itemIdsHash:"a".repeat(64),observedAt:new Date().toISOString(),eligible:true,reason:"stopped"};
  const payload={type:"session.message.manualStop",projectId,operationId:"00000000-0000-4000-8000-000000000124",
    messageId,sessionId,processingId,nativeTurnId:"turn-original",
    preflightId:"00000000-0000-4000-8000-000000000125",expectedMessageVersion:2,
    expectedProcessingVersion:3,oldCoordinatorPid:101,oldNativePid:102,
    oldCoordinatorStartIdentity:"old-coordinator",oldNativeStartIdentity:"old-native",
    exitEvidenceRef:"/private/owner-exit.json",exitEvidenceHash:"b".repeat(64),
    observedNativeStatus:"interrupted",observedThreadStatus:"idle",observedItemCount:1,
    observedItemIdsHash:"a".repeat(64),reason:"Reviewed old owner exit"};
  let allowed=true,proof=false,preflightAvailable=true,executed=0,previews=0;
  const app=await buildServer({credentials,service:{...workManagementQueries,
    getOperation:async()=>null,getRuntimeSession:async()=>({projectId,id:sessionId,roleId:"role",
      cwd:"/tmp/owned",authorizationScope:"project",model:"model",sandbox:"danger-full-access",
      approvalPolicy:"never",state:"ready"}),
    execute:async()=>{executed++;return{status:"applied",operationId:payload.operationId,entityId:messageId,version:3};},
  } as unknown as WorkflowService,
  sessionMessages:{manualStopPreflight:async()=>preflightAvailable?{preflightId:payload.preflightId}:null,
    detail:async()=>({message:{id:messageId,version:2,target:{kind:"owned",sessionId}},
    processing:{id:processingId,version:3,nativeTurnId:"turn-original"},manualStop:null})} as never,
  hasRuntimeGrant:async()=>allowed,
  manualStop:{execute:async()=>{executed++;return{status:"applied",operationId:payload.operationId,entityId:messageId,version:3};},
    preview:async()=>{previews++;return preview;},verify:async()=>{
    if(!proof)throw new DomainError("MANUAL_STOP_OWNER_LIVE","old owner remains");}}});
  try{
    const auth={authorization:`Bearer ${token}`};
    const read=()=>app.inject({url:`/api/projects/${projectId}/session-messages/${messageId}/manual-stop-preview`,headers:auth});
    assert.equal((await read()).json().preview.nativeTurnId,"turn-original");
    const write=()=>app.inject({method:"POST",url:"/api/commands",headers:auth,payload});
    preflightAvailable=false;
    assert.equal((await write()).json().code,"MANUAL_STOP_PREFLIGHT_MISSING");
    assert.equal(executed,0);
    preflightAvailable=true;
    assert.equal((await write()).json().code,"MANUAL_STOP_OWNER_LIVE");
    assert.equal(executed,0);
    proof=true;assert.equal((await write()).statusCode,200);assert.equal(executed,1);
    allowed=false;assert.equal((await read()).statusCode,403);
    assert.equal((await write()).statusCode,403);
    assert.equal(executed,1);assert.equal(previews,3);
  }finally{await app.close();}
});

test("workbench path addresses load the page; API and unknown files keep their own answers", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const webRoot = await mkdtemp(join(tmpdir(), "evoloop-web-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>workbench</title>");
  await writeFile(join(webRoot, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  const app = await buildServer({ credentials, service: workManagementQueries as unknown as WorkflowService, webRoot });
  try {
    for (const url of ["/", "/ui", `/p/${projectId}/work`, `/p/${projectId}/tasks/${projectId}?tab=runtime`]) {
      const page = await app.inject({ url });
      assert.equal(page.statusCode, 200, url);
      assert.match(page.body, /<title>workbench<\/title>/, url);
    }
    for (const url of ["/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]) {
      const icon = await app.inject({ url });
      assert.equal(icon.statusCode, 302, url);
      assert.equal(icon.headers.location, "/favicon.svg", url);
      const real = await app.inject({ url: icon.headers.location! });
      assert.equal(real.statusCode, 200, url);
      assert.match(String(real.headers["content-type"]), /^image\/svg\+xml/, url);
    }
    assert.equal((await app.inject({ url: "/api/session" })).statusCode, 401, "API stays behind the token");
    assert.equal((await app.inject({ url: "/assets/missing.css" })).statusCode, 404, "a missing non-script asset is not the page");
    assert.equal((await app.inject({ url: "/missing/other.js" })).statusCode, 404, "only /assets/ scripts get the old-tab answer");
    // Defect 581441ad: a missing page chunk answers an old tab with a notice module that fails the import with the known message.
    const stale = await app.inject({ url: "/assets/SchedulesPage-OLDHASH.js" });
    assert.equal(stale.statusCode, 200);
    assert.match(String(stale.headers["content-type"]), /^text\/javascript/);
    assert.equal(stale.headers["cache-control"], "no-store", "a later release can bring the real file back under that name");
    assert.match(stale.body, /工作台已经更新到新版本/);
    assert.match(stale.body, /throw new Error\("Failed to fetch dynamically imported module/);
    assert.equal((await app.inject({ method: "POST", url: "/assets/x.js" })).statusCode, 404);
    assert.equal((await app.inject({ url: "/assets/index.html-not-here" })).statusCode, 404);
  } finally { await app.close(); await rm(webRoot, { recursive: true, force: true }); }
});

test("the browser may keep only a workbench file named after its content; the page, unhashed files, API answers, errors and missing files are kept nowhere", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const webRoot = await mkdtemp(join(tmpdir(), "evoloop-web-"));
  const nested = "deeper-AbCdEf12.js";
  await mkdir(join(webRoot, "assets", nested), { recursive: true });
  await writeFile(join(webRoot, "index.html"), "<!doctype html><title>workbench</title>");
  await writeFile(join(webRoot, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  await writeFile(join(webRoot, "theme-init.js"), "// theme");
  // As the build names them: a page chunk, the stylesheet, a font (its hash holds a hyphen).
  const hashed = ["index-BFkRO_z-.js", "index-Dq3x9LmA.css", "barlow-latin-400-normal-qiz4-Cze.woff2"];
  for (const name of hashed) await writeFile(join(webRoot, "assets", name), `content of ${name}`);
  await writeFile(join(webRoot, "assets", "plain.js"), "export const plain = true;");                       // in assets/, but not named after its content
  await writeFile(join(webRoot, "assets", nested, "index-BFkRO_z-.js"), "export const deeper = true;");
  await writeFile(join(webRoot, "index-BFkRO_z-.js"), "export const outside = true;");                      // such a name outside assets/
  const app = await buildServer({ credentials, service: workManagementQueries as unknown as WorkflowService, webRoot });
  try {
    assert.equal(HASHED_ASSET_CACHE, "private, max-age=31536000, immutable", "kept by the browser only, never by a cache on the way");
    for (const name of hashed) {
      const file = await app.inject({ url: `/assets/${name}` });
      assert.equal(file.statusCode, 200, name);
      assert.equal(file.body, `content of ${name}`, name);
      assert.equal(file.headers["cache-control"], HASHED_ASSET_CACHE, name);
      assert.equal(file.headers["x-content-type-options"], "nosniff", `${name}: the other headers are still sent`);
      assert.match(String(file.headers["content-security-policy"]), /default-src 'self'/, name);
      assert.equal((await app.inject({ method: "HEAD", url: `/assets/${name}` })).headers["cache-control"], HASHED_ASSET_CACHE, `${name}: HEAD says the same`);
      assert.equal((await app.inject({ url: `/assets/${name}?v=2` })).headers["cache-control"], HASHED_ASSET_CACHE, `${name}: a query does not change which file it is`);
      // A browser that asks again anyway (an old copy, a forced reload) is told the copy is still good, and to keep it.
      const again = await app.inject({ url: `/assets/${name}`, headers: { "if-none-match": String(file.headers.etag) } });
      assert.equal(again.statusCode, 304, name);
      assert.equal(again.headers["cache-control"], HASHED_ASSET_CACHE, `${name}: 304`);
    }
    const kept = async (url: string, method: "GET" | "POST" = "GET") => { const answer = await app.inject({ method, url }); return [answer.statusCode, answer.headers["cache-control"]]; };
    // The page under every address, and the unhashed files beside it: a release must reach the next page load.
    for (const url of ["/", "/index.html", "/ui", `/p/${projectId}/work`, "/favicon.svg", "/theme-init.js"]) assert.deepEqual(await kept(url), [200, "no-store"], url);
    // A name that only looks like a built file, or a built-looking file where the build writes nothing.
    // Even a parent directory that matches the hash pattern must not make a nested file cacheable.
    for (const url of ["/assets/plain.js", `/assets/${nested}/index-BFkRO_z-.js`, "/index-BFkRO_z-.js"]) assert.deepEqual(await kept(url), [200, "no-store"], url);
    // Send the request targets as written. inject() normalizes dot segments before handing them to Fastify.
    const { get } = await import("node:http");
    const { hostname, port } = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    for (const path of ["/assets//index-BFkRO_z-.js", "/assets/./index-BFkRO_z-.js", "/Assets/index-BFkRO_z-.js", "/assets/.hidden.js"]) {
      const response = await new Promise((resolve, reject) => {
        get({ hostname, port, path, agent: false }, answer => {
          answer.once("error", reject).once("end", () => resolve([answer.statusCode, answer.headers["cache-control"]])).resume();
        }).once("error", reject);
      });
      assert.deepEqual(response, [404, "no-store"], path);
    }
    // Files that are not there. A missing script is answered 200 with the old-tab notice: that answer above all must not be kept under the file's name.
    assert.deepEqual(await kept("/assets/Gone-AbCdEf12.js"), [200, "no-store"]);
    assert.match((await app.inject({ url: "/assets/Gone-AbCdEf12.js" })).body, /工作台已经更新到新版本/);
    assert.deepEqual(await kept("/assets/Gone-AbCdEf12.css"), [404, "no-store"]);
    assert.deepEqual(await kept("/assets/Gone-AbCdEf12.woff2"), [404, "no-store"]);
    // Dot segments never reach a file under another name with the keeping header.
    for (const url of ["/assets/../index.html", "/assets/%2e%2e/index.html", "/assets/..%2Findex.html", "/assets/deeper/../index-BFkRO_z-.js/../../index.html"]) {
      const answer = await app.inject({ url });
      assert.ok(answer.headers["cache-control"] === "no-store" || (answer.statusCode === 200 && answer.body === "content of index-BFkRO_z-.js"), `${url} -> ${answer.statusCode} ${answer.headers["cache-control"]}`);
      assert.ok(answer.headers["cache-control"] === "no-store" || !/<title>workbench<\/title>/.test(answer.body), `${url}: the page is never kept`);
    }
    // A file that is there but cannot be read is answered with an error on the reply that was about to carry the file: the error is not kept, and
    // once the file can be read again it is the file, kept as before. (Root reads any file, so there the answer stays the file.)
    const { chmod } = await import("node:fs/promises");
    await chmod(join(webRoot, "assets", hashed[0]!), 0o000);
    try {
      const unreadable = await app.inject({ url: `/assets/${hashed[0]}` });
      if (process.getuid?.() !== 0) {
        assert.equal(unreadable.statusCode, 503, "an existing file that cannot be read is unavailable");
        assert.equal(unreadable.headers["cache-control"], "no-store", "an error sent in place of the file is kept nowhere");
      }
    } finally { await chmod(join(webRoot, "assets", hashed[0]!), 0o644); }
    assert.deepEqual(await kept(`/assets/${hashed[0]}`), [200, HASHED_ASSET_CACHE]);
    // A part of the file is the file. A range that cannot be met, or a condition that fails, is not.
    const part = await app.inject({ url: `/assets/${hashed[0]}`, headers: { range: "bytes=0-3" } });
    assert.deepEqual([part.statusCode, part.body, part.headers["cache-control"]], [206, "cont", HASHED_ASSET_CACHE]);
    const unsatisfiable = await app.inject({ url: `/assets/${hashed[0]}`, headers: { range: "bytes=9999-" } });
    assert.deepEqual([unsatisfiable.statusCode, unsatisfiable.headers["cache-control"]], [416, "no-store"]);
    assert.equal(unsatisfiable.headers["content-range"], `bytes */${Buffer.byteLength(`content of ${hashed[0]}`)}`);
    const failedCondition = await app.inject({ url: `/assets/${hashed[0]}`, headers: { "if-match": '"never"' } });
    assert.deepEqual([failedCondition.statusCode, failedCondition.headers["cache-control"]], [412, "no-store"]);
    // API answers and refusals.
    assert.deepEqual(await kept("/api/session"), [401, "no-store"]);
    assert.deepEqual(await kept("/health"), [200, "no-store"]);
    assert.deepEqual(await kept("/assets/index-BFkRO_z-.js", "POST"), [404, "no-store"]);
    // The rule itself: directly in assets/, and a name ending in a hyphen, eight characters of the hash alphabet and an extension.
    for (const [file, expected] of [["assets/index-BFkRO_z-.js", true], ["assets/a-12345678.css", true], ["assets/barlow-latin-400-normal-qiz4-Cze.woff2", true],
      ["assets/index.js", false], ["assets/index-1234567.js", false], ["assets/-12345678.js", false], ["assets/index-12345678", false], ["assets/.index-12345678.js", false],
      ["assets/deeper/index-12345678.js", false], ["index-12345678.js", false], ["other/index-12345678.js", false], ["../assets/index-12345678.js", false]] as const)
      assert.equal(isHashedAsset(webRoot, join(webRoot, file)), expected, file);
  } finally { await app.close(); await rm(webRoot, { recursive: true, force: true }); }
});

test("runtime.run.stop needs review permission and the Session's exact execution grant, needs no live runtime, and a replay survives grant drift", async () => {
  const sessionId="00000000-0000-4000-8000-000000000041",runId="00000000-0000-4000-8000-000000000042";
  let writes=0,granted=true,journalled=false;
  const readerToken="r".repeat(40);
  const identities=authConfigSchema.parse([...credentials,{token:readerToken,actorId:"writer",projectIds:[projectId],permissions:["session"]}]);
  const app=await buildServer({credentials:identities,service:{...workManagementQueries,
    getRuntimeRun:async()=>({id:runId,projectId,sessionId}),
    getRuntimeSession:async()=>({id:sessionId,roleId:"approved-role",authorizationScope:"task:approved",cwd:"/tmp/approved",sandbox:"danger-full-access",approvalPolicy:"never",model:"approved-model",state:"ready"}),
    getOperation:async()=>journalled?{id:"x"}:null,
    execute:async(_principal:unknown,command:{operationId:string})=>{writes++;return{status:"applied",operationId:command.operationId,entityId:runId,version:2};},
  } as unknown as WorkflowService,
  runtime:{status:()=>({available:false,error:"offline",faults:[]})} as unknown as Parameters<typeof buildServer>[0]['runtime'],
  hasRuntimeGrant:()=>granted});
  try{
    const post=(operationId:string,tokenValue=token)=>app.inject({method:"POST",url:"/api/commands",headers:{authorization:`Bearer ${tokenValue}`},
      payload:{type:"runtime.run.stop",projectId,operationId,runId,expectedVersion:1,reason:"Scope changed"}});
    const op="00000000-0000-4000-8000-000000000043";
    assert.equal((await post(op,readerToken)).statusCode,403,"a writer without review is refused");
    granted=false;
    const noGrant=await post(op);
    assert.equal(noGrant.statusCode,403,noGrant.body);
    assert.equal(writes,0,"nothing is written without the exact grant");
    granted=true;
    const ok=await post(op);
    assert.equal(ok.statusCode,200,ok.body);
    assert.equal(writes,1,"the stop goes through although the native runtime is offline");
    granted=false;journalled=true;
    assert.equal((await post(op)).statusCode,200,"the journalled stop can be replayed after the grant changed");
  }finally{await app.close();}
});
