import { spawn } from "node:child_process";
import { closeSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "normal";
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const thread = { id: mode === 'resume-writer-conflict' ? '01a19c3b-2123-74d1-918e-0add8d529455' : "thread-owned",
  sessionId: "thread-owned", cwd: "/tmp/evoloop-fixture", source: "appServer" };
const lines = createInterface({ input: process.stdin });
let initialized = false;
let approvalId = 800;
let toolId = 801;
let pendingCreateId = null;
let turnListReads = 0;
let archived = mode === "already-archived";
let turnStarts = 0;
let observedResumes = 0;
let writerConflicts = 0;
let lastTurnModel = null;
let lastTurnSummary = null;
let threadName = null;
let modelListReads = 0;
let selectedModel = mode==='model-effort-active'?'new-model':'old-model';
let selectedEffort = mode==='model-effort-active'?'max':'high';
const sequenceInputs = [];
const catalogFault = mode.startsWith('capability-lists-fault-');
const ownedTurnFixture = catalogFault || mode === 'execution-loss';
const catalogTurns = new Map();
if (catalogFault) {
  process.on('SIGTERM', () => {
    process.stderr.write('failed to record rollout items: thread fixture not found\n', () => process.exit(0));
  });
}
if (mode === 'execution-loss') process.on('SIGUSR2', () => process.stdout.end());
let unloaded = mode.startsWith('full-unloaded')||mode==='model-effort-unloaded';
if (mode === "grandchild") {
  // A tool process the App Server started; close must reach it through the process group.
  const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
  writeFileSync(process.argv[3], String(sleeper.pid));
}
for await (const line of lines) {
  const message = JSON.parse(line);
  if (message.method === "initialized") {
    initialized = true;
    if (mode === "warnings") for (const threadId of [null, "a-thread-nobody-registered"]) for (const method of ["warning", "turn/started"])
      send({ method, params: { threadId, message: `about ${threadId}`, turn: { id: "turn-1" } } });
    if(mode==='exit-private-stderr'){
      process.stderr.write('private fixture credential and user body\n');
      process.exit(23);
    }
    if(mode==='exit-noisy-stderr'){
      process.stderr.write('first line\n');
      for(let index=0;index<2000;index++)process.stderr.write(`noise ${index} ${'x'.repeat(40)}\n`);
      // Exit only once the pipe has taken everything: an exit with writes pending may drop the end of the output.
      process.stderr.write('last line\n',()=>process.exit(1));
    }
    if(mode==='stdout-eof-live'){
      process.on('SIGTERM',()=>{});
      process.stdout.end();
    }
    continue;
  }
  if (mode === "invalid-server-request" && message.id === null && message.error) {
    send({ method: "fixture/invalidRequestAnswered", params: { threadId: thread.id, code: message.error.code } });
    send({ method: "turn/completed", params: { threadId: thread.id, turn: { id: "turn-1", status: "completed", completedAt: 1792498484 } } });
    continue;
  }
  if (message.id === approvalId && pendingCreateId !== null) {
    const expected = mode === "prebind-unsupported" ? message.error?.code === -32000 : message.result?.decision === "decline";
    if (!expected) { process.exit(2); }
    send({ id: pendingCreateId, result: { thread:{...thread,model:"gpt-6-sol"},model:"gpt-6-sol",modelProvider:"openai",cwd:thread.cwd,approvalPolicy:"never",sandbox:{type:"dangerFullAccess"} } });
    pendingCreateId = null;
    continue;
  }
  if (message.id === approvalId) { send({ method: "fixture/approvalDecision", params: { threadId: thread.id, decision: message.result?.decision ?? null } }); continue; }
  if (message.id === toolId || message.id === toolId+1 ||
    (mode === "dynamic-persisted-resume" && message.id >= toolId+2 && message.id <= toolId+5)) {
    send({method:"fixture/toolDecision",params:{threadId:thread.id,turnId:"turn-1",requestId:message.id,result:message.result}});
    if (mode==="dynamic-replay" && message.id===toolId) send({id:toolId+1,method:"item/tool/call",params:{threadId:thread.id,turnId:"turn-1",callId:"call-1",tool:"browser_snapshot",arguments:{}}});
    continue;
  }
  if (mode === "protocol-0164" && [850, 851, 852, 853].includes(message.id)) {
    send({ method: "fixture/timeDecision", params: { threadId: thread.id, requestId: message.id,
      ...(message.result ? { result: message.result } : {}), ...(message.error ? { error: message.error } : {}) } });
    continue;
  }
  const { id, method, params } = message;
  if (method === "initialize") {
    if ((mode.startsWith("dynamic") || mode==='full-dynamic' || mode==='workspace-timeline') && params.capabilities?.experimentalApi !== true) process.exit(2);
    if (!mode.startsWith("dynamic") && mode!=='full-dynamic' && mode!=='workspace-timeline' && mode!=='workspace-history' && mode!=='connector-host-shell' && !mode.startsWith("zero-turn") && params.capabilities?.experimentalApi === true) process.exit(2);
    send({ id, result: { userAgent: "fixture", platformFamily: "unix" } }); continue;
  }
  if (!initialized) { send({ id, error: { code: -32000, message: "not initialized" } }); continue; }
  if ((mode === 'workspace-history'||mode==='workspace-timeline') && method === 'thread/read') {
    send({id,result:{thread:{...thread,historyMode:'paginated'},observedTurnStarts:turnStarts,observedResumes}});continue;
  }
  if (mode === 'workspace-history' && method === 'thread/timeline/list') {
    send({id,error:{code:-32000,message:'timeline was not explicitly enabled'}});continue;
  }
  if (mode === 'workspace-timeline' && method === 'thread/timeline/list') {
    send({id,result:{data:[
      {type:'turnStarted',position:1,turnId:'turn-1',startedAt:1700000000},
      {type:'item',position:1,turnId:'turn-1',item:{id:'reply-1',type:'agentMessage',phase:'final_answer',text:'public reply'}},
      {type:'turnCompleted',position:2,turnId:'turn-1',status:'failed',completedAt:1700000001},
    ],nextCursor:null,activeRealtimeSessionAtPageStart:null}});continue;
  }
  if (mode === 'workspace-history' && method === 'thread/items/list') {
    send({id,result:{data:[{turnId:'turn-1',item:{id:'message-1',type:'agentMessage',phase:'commentary',text:'public update'},startedAtMs:1700000000000},
      {turnId:'turn-1',item:{id:'input-1',type:'userMessage',clientId:'client-1',content:[{type:'text',text:'private handoff credential'}]}}],nextCursor:null}});
    send({method:'thread/status/changed',params:{threadId:thread.id,status:'active'}});
    send({method:'item/started',params:{threadId:thread.id,turnId:'turn-1',item:{id:'message-1',type:'agentMessage',phase:'commentary',text:''}}});
    send({method:'item/agentMessage/delta',params:{threadId:thread.id,turnId:'turn-1',itemId:'message-1',delta:' public'}});
    send({method:'item/completed',params:{threadId:thread.id,turnId:'turn-1',item:{id:'message-1',type:'agentMessage',phase:'commentary',text:'public update'}}});
    send({method:'thread/status/changed',params:{threadId:thread.id,status:'idle'}});
    send({method:'item/commandExecution/outputDelta',params:{threadId:thread.id,turnId:'turn-1',itemId:'tool-1',delta:'private output'}});
    continue;
  }
  if (mode === 'workspace-history' && method === 'thread/turns/list') {
    send({id,result:{data:[{id:'turn-1',status:'completed',startedAt:1700000000,completedAt:1700000001,items:[]}],nextCursor:null}});continue;
  }
  if (ownedTurnFixture && method === 'thread/start') {
    const idForThread = (mode === 'execution-loss' ? process.argv[3] : 'fixture-thread') + '-' + (catalogTurns.size + 1);
    catalogTurns.set(idForThread, []);
    send({ id, result: { thread: { ...thread, id: idForThread, sessionId: idForThread },
      model: params.model, modelProvider: 'openai', cwd: thread.cwd, approvalPolicy: params.approvalPolicy, sandbox: { type: 'dangerFullAccess' } } });
    continue;
  }
  if (ownedTurnFixture && method === 'turn/start') {
    const turns = catalogTurns.get(params.threadId);
    const turn = { id: params.threadId + '-turn-' + (turns.length + 1), status: 'inProgress' };
    turns.push(turn);
    send({ id, result: { turn } });
    continue;
  }
  if (mode === 'execution-loss' && method === 'thread/resume') {
    send({ id, result: { thread: { ...thread, id: params.threadId, sessionId: params.threadId, model: params.model, status: { type: 'idle' } },
      model: params.model, modelProvider: 'openai', cwd: thread.cwd, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } } });
    continue;
  }
  if (ownedTurnFixture && method === 'thread/read') {
    send({ id, result: { thread: { ...thread, id: params.threadId, sessionId: params.threadId,
      ...(mode === 'execution-loss' ? { model: 'gpt-6-sol', status: { type: 'idle' } } : {}),
      turns: params.includeTurns ? catalogTurns.get(params.threadId) : [] } } });
    continue;
  }
  if (ownedTurnFixture && method === 'thread/turns/list') {
    send({ id, result: { data: catalogTurns.get(params.threadId) ?? [], nextCursor: null } });
    continue;
  }
  if (mode.startsWith("capability-lists") && method === "skills/list") {
    if (JSON.stringify(params) !== JSON.stringify({ cwds: ["/tmp/evoloop-fixture"], forceReload: true })) {
      send({ id, error: { code: -32602, message: "unexpected skills/list params" } }); continue;
    }
    send({ id, result: { data: [{ cwd: "/private/tmp/evoloop-fixture", errors: [], skills: [
      { name: "alpha", path: "/tmp/evoloop-fixture/.agents/skills/alpha/SKILL.md", scope: "repo", enabled: true, description: "Alpha skill" },
      { name: "mine", path: "/home/fixture/.agents/skills/mine/SKILL.md", scope: "user", enabled: true, description: "x".repeat(900), pluginId: "tools@local" },
      { name: "skill-installer", path: "/home/fixture/.codex/skills/.system/skill-installer/SKILL.md", scope: "system", enabled: true, description: "" },
      { name: "bad\nname", path: "/x/SKILL.md", scope: "repo", enabled: true, description: "" },
      { name: "relative", path: "skills/relative/SKILL.md", scope: "repo", enabled: true, description: "" },
      { name: "odd-scope", path: "/x/odd/SKILL.md", scope: "team", enabled: true, description: "" },
    ] }] } });
    continue;
  }
  if (mode.startsWith("capability-lists") && method === "plugin/list") {
    if (mode === 'capability-lists-fault-malformed') { process.stdout.write('{broken\n'); continue; }
    if (mode === 'capability-lists-fault-overlong') { send({ id, result: { oversized: 'x'.repeat(8192) } }); continue; }
    if (mode === 'capability-lists-fault-exit') { process.exit(0); }
    if (mode === "capability-lists-partial") { send({ id, error: { code: -32000, message: "private marketplace path" } }); continue; }
    send({ id, result: { marketplaces: [{ name: "local", plugins: [
      { id: "tools@local", name: "tools", installed: true, enabled: true },
      { id: "other@local", name: "other", installed: false, enabled: false },
      { id: "off@local", name: "off", installed: true, enabled: false },
    ] }] } });
    continue;
  }
  if (mode.startsWith("capability-lists") && method === "mcpServerStatus/list") {
    if (mode === "capability-lists-partial") continue;
    send({ id, result: { data: [{ name: "docs", authStatus: "oAuth", tools: {}, resources: [], resourceTemplates: [] },
      { name: 7, authStatus: "unknown" }], nextCursor: null } });
    continue;
  }
  if (method === "model/list") {
    modelListReads++;
    if (params.limit !== 100) { send({id,error:{code:-32602,message:"wrong page size"}}); continue; }
    if (mode === "model-timeout") continue;
    if (mode === "model-reject") { send({id,error:{code:-32000,message:"private token and path"}}); continue; }
    if (mode === "model-invalid") { send({id,result:{data:[{id:"display-only"}],nextCursor:null}}); continue; }
    if (mode === "model-empty") { send({id,result:{data:[],nextCursor:null}}); continue; }
    if (mode === "model-effort") { send({id,result:{data:[{model:'new-model',
      supportedReasoningEfforts:[{reasoningEffort:'high'},{reasoningEffort:'max'}],
      defaultReasoningEffort:'high'}],nextCursor:null}});continue; }
    if (mode === "model-loop") { send({id,result:{data:[{model:"gpt-6-astra"}],nextCursor:"again"}}); continue; }
    if (mode === "model-overflow") { send({id,result:{data:[{model:`slug-${modelListReads}`}],nextCursor:`page-${modelListReads}`}}); continue; }
    if (mode === "model-page") {
      send({id,result:params.cursor==="next"?
        {data:[{id:"different-id",model:"gpt-6-luna",displayName:"Luna"},{model:"gpt-6-astra"}],nextCursor:null}:
        {data:[{id:"different-id",model:"gpt-6-astra",displayName:"Astra"}],nextCursor:"next"}}); continue;
    }
    send({id,result:{data:[{model:`gpt-6-astra-${modelListReads}`,displayName:"Astra"}],nextCursor:null}}); continue;
  }
  // Takes the model but stays on its old restricted policy, as thread/resume then reports.
  if(mode==='full-loaded-old'&&method==='thread/settings/update'){send({id,result:{}});continue;}
  if(mode.startsWith('model-effort')&&method==='thread/settings/update'){
    if(unloaded){send({id,error:{code:-32602,message:'thread is not loaded'}});continue;}
    if(mode==='model-effort-reject'){send({id,error:{code:-32602,message:'unsupported effort'}});continue;}
    if(mode==='model-effort-lost')continue;
    selectedModel=params.model;selectedEffort=params.effort;
    send({id,result:{}});continue;
  }
  if(mode.startsWith('model-effort')&&method==='thread/read'){
    send({id,result:{thread:{...thread,model:selectedModel,reasoningEffort:selectedEffort,
      status:{type:unloaded?'notLoaded':'idle',activeFlags:[]}},observedTurnStarts:turnStarts,observedResumes,lastTurnModel,
      lastTurnEffort:selectedEffort}});continue;
  }
  if (mode === "malformed" && method === "turn/start") { process.stdout.write("{broken\n"); continue; }
  if (mode === "disconnect" && method === "turn/start") { process.exit(0); }
  if (mode === "overlong-line" && method === "turn/start") {
    // One line split across writes, larger than the adapter's per-line ceiling.
    process.stdout.write(`{"id":${id},"result":{"pad":"${"x".repeat(3000)}`);
    setTimeout(() => process.stdout.write(`${"y".repeat(3000)}"}}\n`), 20);
    continue;
  }
  if ((mode === "timeout" || mode === "zero-turn-timeout") && method === "turn/start") continue;
  if (mode === "reject-start" && method === "turn/start") { send({ id, error: { code: -32602, message: "invalid params: private fixture detail" } }); continue; }
  if (method === "thread/start") {
    if (mode.startsWith("dynamic") && (!Array.isArray(params.dynamicTools) || !params.dynamicTools.some(tool=>tool.name==="browser_snapshot"))) process.exit(2);
    if (mode.startsWith("prebind-")) {
      pendingCreateId = id;
      send({ id: approvalId, method: mode === "prebind-unsupported" ? "fixture/unsupportedRequest" : "item/commandExecution/requestApproval",
        params: { threadId: thread.id, command: "echo fixture" } });
      continue;
    }
    if(mode.startsWith('connector-')&&params.sandbox==='read-only'){
      if(params.approvalPolicy!=='never'||params.config!==undefined||params.dynamicTools!==undefined){
        send({id,error:{code:-32602,message:'connector launch policy mismatch'}});continue;
      }
      send({id,result:{thread:{...thread,model:params.model??'gpt-6-sol'},
        model:params.model??'gpt-6-sol',modelProvider:'openai',cwd:thread.cwd,
        approvalPolicy:mode==='connector-wrong-approval'?'on-request':'never',
        sandbox:mode==='connector-wrong-sandbox'?{type:'dangerFullAccess'}:
          {type:'readOnly',networkAccess:mode==='connector-wrong-network'}}});continue;
    }
    if(params.sandbox==='danger-full-access'){
      const nativeThread={...thread,model:params.model??'gpt-6-sol'};
      send({id,result:{thread:nativeThread,model:nativeThread.model,modelProvider:'openai',cwd:thread.cwd,
        approvalPolicy:params.approvalPolicy,
        sandbox:mode==='full-start-wrong'?{type:'readOnly',networkAccess:false}:{type:'dangerFullAccess'}}});
      if(mode==='stdin-closed-live'){
        // Stop reading while staying alive: the adapter's next write meets a closed pipe.
        // libuv never closes stdio descriptors on destroy, so close fd 0 explicitly.
        setInterval(()=>{},1000);
        process.stdin.destroy();
        closeSync(0);
      }
      continue;
    }
    send({id,error:{code:-32602,message:"new fixture Session requires full policy"}});continue;
  }
  if (method === "thread/resume" && mode.startsWith("zero-turn")) {
    observedResumes++;
    send({id,error:{code:-32600,message:"no rollout found for new thread"}});continue;
  }
  if(method==='thread/resume'&&mode.startsWith('connector-')){
    observedResumes++;
    if(params.threadId!==thread.id||params.cwd!==thread.cwd||params.sandbox!=='read-only'||
      params.approvalPolicy!=='never'||params.config!==undefined||params.dynamicTools!==undefined){
      send({id,error:{code:-32602,message:'connector resume policy mismatch'}});continue;
    }
    send({id,result:{thread:{...thread,model:params.model??'gpt-6-sol'},
      model:params.model??'gpt-6-sol',modelProvider:'openai',cwd:thread.cwd,
      approvalPolicy:'never',sandbox:mode==='connector-resume-wrong'?{type:'dangerFullAccess'}:
        {type:'readOnly',networkAccess:false}}});continue;
  }
  if (method === "thread/resume" && mode === "dynamic-persisted-resume") {
    if (params.dynamicTools !== undefined) {send({id,error:{code:-32602,message:"resume must not redeclare native tools"}});continue;}
  }
  if (method === "thread/resume" && mode === "resume-rejected") { send({ id, error: { code: -32000, message: "thread resume unavailable: private fixture detail" } }); continue; }
  if (method === "thread/resume" && mode === "resume-writer-conflict") {
    if(writerConflicts++===0){
      send({id,error:{code:-32600,message:`thread ${params.threadId} already has an active writer`}});continue;
    }
  }
  if (method === "thread/resume" && mode.startsWith("profile-transition")) {
    observedResumes++;
    if(params.threadId!==thread.id||params.cwd!==thread.cwd||params.model!=="new-model"||
      params.sandbox!=="danger-full-access"||params.approvalPolicy!=="never"){
      send({id,error:{code:-32602,message:"profile transition was not exact"}});continue;
    }
    thread.model=params.model;
    if(mode==="profile-transition-lost")continue;
    send({id,result:{thread:{...thread,status:{type:"idle",activeFlags:[]}},
      model:mode==="profile-transition-wrong-model"?"old-model":params.model,
      modelProvider:"openai",cwd:thread.cwd,approvalPolicy:params.approvalPolicy,
      sandbox:{type:mode==="profile-transition-wrong-policy"?"readOnly":"dangerFullAccess"}}});continue;
  }
  if(method==='thread/resume'&&params.sandbox==='danger-full-access'){
    observedResumes++;
    if(mode==='model-effort-unloaded'){
      if(params.model!=='old-model'||params.threadId!==thread.id||params.excludeTurns!==true){
        send({id,error:{code:-32602,message:'old profile required to load'}});continue;
      }
      unloaded=false;
    }
    if(mode.startsWith('full-unloaded')){
      if(params.threadId!==thread.id||params.cwd!==thread.cwd||
        (mode==='full-unloaded-default'?params.model!=null:params.model!=='gpt-6-sol')||
        params.approvalPolicy!=='never'||params.excludeTurns!==true){
        send({id,error:{code:-32602,message:'full recovery profile mismatch'}});continue;
      }
      unloaded=false;
      if(mode==='full-unloaded-lost-resume')continue;
    }
    const nativeModel=mode==='full-resume-wrong-model'||mode==='full-resume-thread-model-mismatch'?'other-model':params.model??'gpt-6-sol';
    // Pinned App Server reattaches a loaded systemError Thread; only turn/start clears the flag.
    const nativeThread={...thread,model:nativeModel,status:{type:mode.startsWith('full-network-')?'systemError':mode==='full-active'?'active':'idle',activeFlags:[]},...(mode==='changed-session'?{sessionId:'different-session'}:{})};
    if(mode==='full-network-lost-resume')continue;
    send({id,result:{thread:nativeThread,model:mode==='full-resume-thread-model-mismatch'?'gpt-6-sol':nativeModel,modelProvider:'openai',cwd:thread.cwd,
      approvalPolicy:params.approvalPolicy,
      sandbox:mode==='full-resume-wrong'||mode==='full-loaded-old'||mode==='full-unloaded-wrong-policy'?
        {type:'readOnly',networkAccess:false}:{type:'dangerFullAccess'}}});continue;
  }
  if (method === "thread/archive") {
    if (params.threadId !== thread.id) { send({ id, error: { code: -32602, message: "foreign thread" } }); continue; }
    archived = true;
    if (mode === "lost-archive-ack") continue;
    send({ id, result: {} }); continue;
  }
  if (method === "thread/name/set" && mode === "zero-turn-disconnect") process.exit(0);
  if (method === "thread/name/set") {
    if (params.threadId !== thread.id || typeof params.name !== "string" || !params.name.trim()) {
      send({ id, error: { code: -32602, message: "invalid name target" } }); continue;
    }
    if (mode === "name-sync-reject") { send({ id, error: { code: -32000, message: "name rejected" } }); continue; }
    threadName = params.name;
    if(mode==='zero-turn-active-event')send({method:'thread/status/changed',params:{threadId:thread.id,status:{type:'active',activeFlags:[]}}});
    if (mode !== "name-sync-lost") send({ id, result: {} });
    continue;
  }
  if (method === "thread/list") {
    if (typeof params.archived !== "boolean" || params.cwd !== thread.cwd || params.sourceKinds !== undefined ||
      params.useStateDbOnly !== true || params.limit !== 100) {
      send({ id, error: { code: -32602, message: "unsafe listing" } }); continue;
    }
    const foreign = { id: "other-thread", sessionId: "other-session", cwd: thread.cwd, source: "vscode" };
    const owned = { ...thread, source: mode === "vscode-archive" ? "vscode" : "appServer",
      ...(mode === "foreign-archive" ? { sessionId: "different-session" } : {}) };
    if (params.archived === false) { send({ id, result: { data: archived || mode === "thread-gone" ? [] : [{ ...thread, source: "appServer" }], nextCursor: null } }); continue; }
    send({ id, result: { data: archived ? mode === "foreign-only" ? [foreign] :
      mode === "foreign-samecwd" ? [foreign, owned] : [owned] : [], nextCursor: null } }); continue;
  }
  if (method === "thread/resume" || method === "thread/read") {
    const observedEnvironment = mode === "env-observe" && method === "thread/read" ? {
      HOME: process.env.HOME ?? null, CODEX_HOME: process.env.CODEX_HOME ?? null,
      PATH: process.env.PATH ?? null, HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
      SSL_CERT_FILE: process.env.SSL_CERT_FILE ?? null,
      EVOLOOP_DATABASE_URL: process.env.EVOLOOP_DATABASE_URL ?? null,
      EVOLOOP_AUTH_FILE: process.env.EVOLOOP_AUTH_FILE ?? null,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY ?? null,
      NODE_OPTIONS: process.env.NODE_OPTIONS ?? null,
      ARBITRARY_SECRET: process.env.ARBITRARY_SECRET ?? null,
    } : null;
    const networkFailure=mode.startsWith('full-network-')&&turnStarts===0;
    const nativeThread={...thread,...(mode.startsWith('name-sync')?{name:threadName}:{}),...(mode.startsWith('full-')||mode.startsWith('zero-turn')||mode==='full-sequence'||mode==='resume-writer-conflict'?{model:mode==='zero-turn-not-loaded'?null:mode==='full-network-model-mismatch'?'other-model':mode==='full-network-model-missing'||unloaded?null:'gpt-6-sol'}:{}),status:{type:(mode==='zero-turn-not-loaded'&&turnStarts===0)||(mode.startsWith('profile-transition')&&observedResumes===0)?'notLoaded':networkFailure?(mode==='full-network-active'?'active':mode==='full-network-unknown-status'?'unknown':'systemError'):unloaded?'notLoaded':mode==='full-active'?'active':'idle',activeFlags:[]}};
    send({ id, result: { thread: mode === "changed-session" ? { ...nativeThread, sessionId: "different-session" } : nativeThread,
      observedTurnStarts:turnStarts,observedResumes,lastTurnModel,lastTurnSummary,
      ...(observedEnvironment ? { observedEnvironment } : {}) } });
    if(mode==='connector-host-shell'&&method==='thread/read'){
      send({id:toolId,method:'item/tool/call',params:{threadId:thread.id,turnId:'turn-1',callId:'shell-1',tool:'shell',arguments:{command:'echo unsafe'}}});
      send({id:approvalId,method:'item/commandExecution/requestApproval',params:{threadId:thread.id,turnId:'turn-1',command:'echo unsafe'}});
    }
    continue;
  }
  if (method === "thread/turns/list" && mode.startsWith("zero-turn") && turnStarts===0) {
    send({id,error:{code:-32600,message:mode==='zero-turn-generic-reject'?"unclassified native rejection":"no rollout found for new thread"}});continue;
  }
  if (method === "thread/turns/list") {
    turnListReads++;
    if(mode.startsWith('full-network-')){
      send({id,result:{data:[{id:mode==='full-network-turn-changed'&&observedResumes>0?'different-failed-turn':'failed-network-turn',
        status:mode==='full-network-unsettled'?'inProgress':mode==='full-network-completed'?'completed':'failed',
        completedAt:mode==='full-network-no-completion'||mode==='full-network-unsettled'?null:1792498484}],nextCursor:null}});
      continue;
    }
    if (mode.startsWith("turn-cursor-") && mode !== "turn-cursor-legacy-missing") {
      const nextCursor = mode === "turn-cursor-missing" ? {} :
        { nextCursor: mode === "turn-cursor-empty" ? "" : mode === "turn-cursor-number" ? 7 : null };
      send({id,result:{data:[{id:"turn-1",status:"completed",completedAt:1792498484}],...nextCursor}});
      continue;
    }
    if (mode === "turn-cursor-legacy-missing") {
      send({id,result:{data:[{id:"turn-1",status:"completed",completedAt:1792498484}]}});
      continue;
    }
    if (mode === "full-sequence") {
      send({id,result:{data:sequenceInputs.map((_,index)=>({id:`turn-${index+1}`,status:"completed",completedAt:1792498484+index})).reverse(),nextCursor:null}});
      continue;
    }
    if (mode === "history-newest" || mode === "history-newest-0164") {
      if (params.sortDirection !== "desc" || params.limit !== 100 ||
          (mode === "history-newest-0164" ? params.itemsView !== "notLoaded" : "itemsView" in params)) {
        send({id,error:{code:-32602,message:"ordinary history did not request newest first"}});continue;
      }
      const data=params.cursor ? [{id:"older-100",status:"completed",completedAt:1792498484}] :
        Array.from({length:100},(_,index)=>({id:index===0?"turn-1":`older-${index}`,status:"completed",completedAt:1792498484-index}));
      send({id,result:{data,nextCursor:params.cursor?null:"older-page"}});continue;
    }
    send({ id, result: { data: [{ id: "turn-1",
      status: mode === "transient-interrupted" && turnListReads === 1 ? "interrupted" : mode === "failed-turn" ? "failed" : "completed",
      completedAt: mode === "transient-interrupted" && turnListReads === 1 ? null : mode === "invalid-completed-at" ? "not-a-timestamp" : 1792498484,
      ...(mode === "failed-turn" ? { error: { message: JSON.stringify({ status: 400, error: { type: "invalid_request_error", message: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account. Private fixture detail" } }) } } : {}),
      ...(mode === "context-window-turn" ? { status: "failed", error: { message: "private overflow detail", codexErrorInfo: "contextWindowExceeded" } } : {}),
      ...(mode === "context-window-object" ? { status: "failed", error: { message: JSON.stringify({ status: 400 }), codexErrorInfo: { contextWindowExceeded: null } } } : {})
    }], nextCursor: null } }); continue;
  }
  if (method === "thread/items/list") {
    if (mode === "full-sequence") {
      const index=Number(/^turn-(\d+)$/.exec(params.turnId)?.[1])-1;
      if(!Number.isInteger(index)||index<0||index>=sequenceInputs.length){send({id,error:{code:-32602,message:"unknown fixture turn"}});continue;}
      send({id,result:{data:[{turnId:params.turnId,item:{id:`input-${index+1}`,type:"userMessage",text:sequenceInputs[index]}},
        {turnId:params.turnId,item:{id:`reply-${index+1}`,type:"agentMessage",phase:"final_answer",text:`reply-${index+1}`}}],nextCursor:null}});continue;
    }
    if (mode === "work-trace") {
      const items = params.cursor ? [
        { id: "mcp-1", type: "mcpToolCall", server: "files", tool: "read", status: "completed", result: { content: [{ type: "text", text: "read output" }] }, error: null, durationMs: 7 },
        { id: "file-1", type: "fileChange", status: "completed", changes: [{ path: "/tmp/output.txt", diff: "private diff", kind: "add" }] },
        { id: "answer-1", type: "agentMessage", phase: "final_answer", text: "finished" },
      ] : [
        { id: "reason-1", type: "reasoning", content: ["private thought"] },
        { id: "cmd-1", type: "commandExecution", command: "echo hello", cwd: "/tmp", status: "completed", exitCode: 0, aggregatedOutput: "hello", durationMs: 12 },
        { id: "unknown-1", type: "newType", text: "private future content" },
      ];
      send({ id, result: { data: items.map(item => ({ turnId: params.turnId, item })), nextCursor: params.cursor ? null : "page-2" } }); continue;
    }
    send({ id, result: { data: [{ turnId: mode === "wrong-turn-items" ? "foreign-turn" : params.turnId, item: { id: "item-1", type: "agentMessage", text: "fixture final answer" } }], nextCursor: null } }); continue;
  }
  // Helpers at work beside the Session's own Turn: each ends only when it is itself asked to; with "helpers-stuck" the second never does, with "helpers-over" it had ended and nobody said so.
  if (mode.startsWith("helpers") && method === "turn/interrupt" && params.threadId !== thread.id) {
    if (mode === "helpers-over" && params.threadId === "helper-2") { send({ method: "warning", params: { threadId: null, message: `asked ${params.threadId}/${params.turnId}` } }); send({ id, error: { code: -32600, message: "no active turn to interrupt" } }); continue; }
    send({ id, result: {} }); send({ method: "warning", params: { threadId: null, message: `asked ${params.threadId}/${params.turnId}` } });
    if (mode !== "helpers-stuck" || params.threadId !== "helper-2") send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    continue;
  }
  if (method === "turn/interrupt") { send({ id, result: {} }); send({ method: "turn/completed", params: { threadId: thread.id, turn: { id: params.turnId, status: "interrupted" } } }); continue; }
  if (method === "turn/start") {
    lastTurnSummary = params.summary ?? null;
    turnStarts++;
    if(unloaded){send({id,error:{code:-32000,message:'ThreadNotLoaded'}});continue;}
    if(mode==='full-initial-effort' && params.effort!=='high'){
      send({id,error:{code:-32602,message:'reserved effort missing on first Turn'}});continue;
    }
    if(mode.startsWith('model-effort')&&(params.model!=='new-model'||params.effort!=='max')){
      send({id,error:{code:-32602,message:'model and effort missing'}});continue;
    }
    if(mode.startsWith('full-')){
      if(params.sandboxPolicy?.type!=='dangerFullAccess'||params.approvalPolicy!=='never'||
        params.cwd!==thread.cwd||
        (mode==='full-default'||mode==='full-unloaded-default'?params.model!=null&&params.model!=='gpt-6-sol':params.model!=='gpt-6-sol')){
        send({id,error:{code:-32602,message:'full Turn policy missing'}});continue;
      }
      if(mode==='full-lost')continue;
    }
    if(mode==='full-sequence'){
      if(params.sandboxPolicy?.type!=='dangerFullAccess'||params.approvalPolicy!=='never'||
        params.cwd!==thread.cwd||params.model!=='gpt-6-sol'||!Array.isArray(params.input)||
        params.input.length!==1||params.input[0]?.type!=='text'){
        send({id,error:{code:-32602,message:'full sequence Turn policy or input missing'}});continue;
      }
      sequenceInputs.push(params.input[0].text);lastTurnModel=params.model;
    }
    if(mode.startsWith("profile-transition")){
      lastTurnModel=params.model;
      if(params.model!=="new-model") {send({id,error:{code:-32602,message:"new model absent from Turn start"}});continue;}
    }
    const startedTurnId=mode==="dynamic-persisted-resume"||mode==="full-sequence"||mode==='full-unloaded'?`turn-${turnStarts}`:"turn-1";
    send({ id, result: { turn: { id: startedTurnId, status: "inProgress" } } });
    send({ method: "item/started", params: { threadId: "unowned", turnId: "x" } });
    send({ method: "turn/started", params: { threadId: thread.id, turn: { id: startedTurnId, status: "inProgress" } } });
    if (mode.startsWith("helpers")) for (const n of [1, 2]) {
      send({ method: "item/completed", params: { threadId: thread.id, turnId: startedTurnId, item: { id: `open-${n}`, type: "subAgentActivity", kind: "started", agentThreadId: `helper-${n}`, agentPath: `/root/${n}` } } });
      send({ method: "turn/started", params: { threadId: `helper-${n}`, turn: { id: `h-${n}`, status: "inProgress" } } });
      if (n === 1) for (const threadId of ["helper-1", thread.id]) send({ method: "item/started", params: { threadId, turnId: "t", item: { type: "commandExecution", id: `of-${threadId}`, command: "sleep 600", cwd: "/tmp", status: "inProgress" } } });
    }
    if(mode==='full-sequence')send({method:"turn/completed",params:{threadId:thread.id,turn:{id:startedTurnId,status:"completed",completedAt:1792498484+turnStarts-1}}});
    if (mode === "protocol-0164") {
      send({ id: 850, method: "currentTime/read", params: { threadId: thread.id } });
      send({ id: 851, method: "currentTime/read", params: { threadId: "foreign-thread" } });
      send({ id: 852, method: "currentTime/read", params: {} });
      send({ id: 853, method: "unreviewed/serverRequest", params: { threadId: thread.id } });
    }
    if (mode === "approval") send({ id: approvalId, method: "item/commandExecution/requestApproval", params: { threadId: thread.id, turnId: "turn-1", command: "echo fixture" } });
    if (mode === "invalid-server-request") send({ id: { invalid: true }, method: "item/commandExecution/requestApproval", params: { threadId: thread.id, turnId: "turn-1" } });
    if(mode==='full-dynamic')send({id:toolId,method:'item/tool/call',params:{
      threadId:thread.id,turnId:startedTurnId,callId:'full-call',tool:'browser_snapshot',arguments:{}}});
    if (mode==="dynamic-persisted-resume") {
      const id=toolId+(turnStarts-1)*2;
      send({id,method:"item/tool/call",params:{threadId:thread.id,turnId:startedTurnId,
        callId:`trusted-${turnStarts}`,tool:"browser_snapshot",arguments:{}}});
      send({id:id+1,method:"item/tool/call",params:{threadId:thread.id,turnId:startedTurnId,
        callId:`stale-${turnStarts}`,tool:"legacy_write",arguments:{}}});
    } else if (mode.startsWith("dynamic")) send({id:toolId,method:"item/tool/call",params:{
      threadId:mode==="dynamic-foreign"?"other-thread":thread.id,
      turnId:mode==="dynamic-wrong-turn"?"other-turn":"turn-1",callId:"call-1",
      tool:mode==="dynamic-unknown-tool"?"shell":"browser_snapshot",arguments:mode==="dynamic-url"?{url:"https://example.com"}:{}}});
    continue;
  }
  send({ id, error: { code: -32601, message: "unknown method" } });
}
