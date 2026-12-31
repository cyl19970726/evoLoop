import assert from 'node:assert/strict';
import test from 'node:test';
import type { Principal, RuntimeSessionRecord } from '@evoloop/contracts';
import type { NativeInputSource } from '@evoloop/contracts/native-input';
import type { DirectInputRecord } from '@evoloop/contracts/direct-input';
import type { SessionMessageRecord, SessionMessageProcessing } from '@evoloop/contracts/session-messages';
import type { NativeWorkspacePage, RunDispatch, WorkspaceEntry, WorkspaceMessage, WorkspaceRuntimeUpdate } from '@evoloop/contracts/session-timeline';
import { DomainError } from '@evoloop/contracts/ports';
import type { UnitOfWork } from '@evoloop/contracts/ports';
import type { SessionObservationService } from '@evoloop/core/session-observation';
import type { RuntimeRunner } from '../src/runtime/runner.js';
import { messageEntry, publicEntry, SessionTimelineService } from '../src/session-timeline/index.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const project=id(1),sessionId=id(2),key=`owned:${sessionId}`,thread='native-thread',now='2026-11-01T00:00:00.000Z';
const reader:Principal={actorId:'reader',projectIds:[project],permissions:['session']};
const reviewer:Principal={...reader,actorId:'reviewer',permissions:['session'],decisions:true};
const member:Principal={actorId:'member',projectIds:[project],permissions:[]};
const nativeInput=(itemId:string,turnId:string,clientId:string|null=null,body='private dispatch credential'):WorkspaceMessage=>({id:`native:${thread}:${turnId}:${itemId}`,
  kind:'message',role:'input',phase:'unknown',body,clientId,state:'completed',
  turnId,nativeItemId:itemId,nativeKind:'userMessage',author:{kind:'native',id:null,label:'Native input'},origin:null,
  occurredAt:null,observedAt:now,freshness:'persisted',truncated:false,
  order:{kind:'native-item',key:`${turnId}:${itemId}`,position:1,generation:'test-history'}});
const agent=(itemId:string,turnId:string):WorkspaceMessage=>({id:`native:${thread}:${turnId}:${itemId}`,
  kind:'message',role:'assistant',phase:'final_answer',body:'Public answer',clientId:null,state:'completed',
  turnId,nativeItemId:itemId,nativeKind:'agentMessage',author:{kind:'session',id:sessionId,label:'Agent'},origin:null,
  occurredAt:null,observedAt:now,freshness:'persisted',truncated:false});
const tool:WorkspaceEntry={id:`native:${thread}:turn-run:tool-1`,kind:'tool',turnId:'turn-run',nativeItemId:'tool-1',
  nativeKind:'commandExecution',author:{kind:'session',id:sessionId,label:'Agent'},origin:null,occurredAt:null,
  observedAt:now,freshness:'persisted',truncated:false,name:'command',summary:'Read 2 files',state:'completed',
  durationMs:10,exitCode:0,detailAvailable:true,detailReason:null,preview:'evoloop work list',
  detail:{input:'private command',output:'private output',error:null,resources:[]}};
const pg=(n:number,state:SessionMessageRecord['state'],sender:string):SessionMessageRecord=>({projectId:project,id:id(n),
  operationId:id(n+100),target:{kind:'owned',sessionId},senderActorId:sender,content:`Message ${n} from ${sender}`,
  context:null,replyToMessageId:null,state,version:1,blockedReason:null,readReceipt:null,createdAt:now,updatedAt:now});
const sourceMessage:NativeInputSource={kind:'message',messageId:id(10),processingId:id(110),operationId:id(210),actorId:'human-a'};
let noDispatch=false;
const runDispatch:RunDispatch={source:'schedule',actorId:'scheduler-actor',viaController:false,scheduleId:id(60),scheduleTitle:'每日评估',reworkObservationId:null,reworkDeliveryId:null};
const sourceRun:NativeInputSource={kind:'run',runId:id(30),operationId:id(130),actorId:'dispatcher',taskId:id(40),taskRevisionId:id(41)};
const session:RuntimeSessionRecord={projectId:project,id:sessionId,roleId:'role',cwd:'/tmp',authorizationScope:'scope',
  model:null,sandbox:'read-only',approvalPolicy:'on-request',state:'ready',version:1,nativeThreadId:thread,
  nativeSessionId:'native-session',operationId:id(99),actorId:'agent',createdAt:now,updatedAt:now};
function harness(readOnly=false){
  const directRecords:DirectInputRecord[]=[];
  const messages=[pg(10,'replied','human-a'),pg(11,'queued','other-agent')];
  const process:SessionMessageProcessing={projectId:project,id:id(110),messageId:id(10),sessionId,
    operationId:id(210),state:'completed',nativeTurnId:'turn-message',response:'Public answer',failure:null,
    version:1,startedAt:now,updatedAt:now};
  let revoked=false,historyAvailable=true,historicalRunning=false,ambiguous=false,historyCalls=0,starts=0,withoutProof=false,
    lateBinding=false,conflictingProof=false,duplicateInput=false;
  let update:((event:WorkspaceRuntimeUpdate)=>void)|null=null,disconnect:(()=>void)|null=null;
  const sources=new Map([['turn-message',sourceMessage],['turn-run',sourceRun]]);
  const uow={read:async (_project:string,fn:(r:unknown)=>Promise<unknown>)=>fn({
    getRuntimeSession:async()=>revoked?null:session,
    sessionLines:{listRunDispatches:async (ids:string[])=>ids.includes(sourceRun.runId)&&!noDispatch?new Map([[sourceRun.runId,runDispatch]]):new Map()},
    nativeInputs:{findSource:async (_p:string,_s:string,turnId:string)=>{
      if(ambiguous&&turnId==='turn-message')throw new DomainError('INPUT_SOURCE_AMBIGUOUS','two sources');
      return sources.get(turnId)??null;
    },findSources:async (_p:string,_s:string,turnIds:string[])=>{
      if(ambiguous&&turnIds.includes('turn-message'))throw new DomainError('INPUT_SOURCE_AMBIGUOUS','two sources');
      return new Map(turnIds.flatMap(turnId=>sources.has(turnId)?[[turnId,sources.get(turnId)!]]:[]));}},
    sessionMessages:{listSessionMessages:async (_target:unknown,limit:number,cursor?:string)=>{
      const start=cursor?messages.findIndex(m=>m.id===cursor)+1:0;
      return {items:messages.slice(start,start+limit),nextCursor:start+limit<messages.length?messages[start+limit-1]!.id:null};},
      listSessionMessageProcessing:async(ids:string[])=>ids.includes(process.messageId)?[process]:[],
      getSessionMessages:async(ids:string[])=>messages.filter(m=>ids.includes(m.id))}
  })} as unknown as UnitOfWork;
  const observation={snapshot:async(p:Principal,projectId:string,requestKey:string)=>{
    if(revoked||!p.projectIds.includes(projectId)||requestKey!==key)
      throw new DomainError('FORBIDDEN','scope');
    return {session:{key,target:{kind:'owned',sessionId},title:'Session'}};
  }} as unknown as SessionObservationService;
  const runner={workspaceBinding:async()=>{
    if(revoked)throw new DomainError('FORBIDDEN','binding revoked');
    return {nativeThreadId:thread,nativeSessionId:'native-session'};},
    workspaceHistory:async(_p:Principal,_project:string,_session:string,options:{cursor?:string;turnId?:string;itemId?:string;detail?:boolean})=>{
      historyCalls++;
      if(!historyAvailable)throw new DomainError('RUNTIME_READ_UNAVAILABLE','offline');
      const firstInput={...nativeInput('input-1','turn-message',withoutProof?null:
        conflictingProof?id(211):sourceMessage.operationId,
        withoutProof?'Message 10 from human-a':'private dispatch credential'),
        ...(conflictingProof?{inputReference:{kind:'operation-marker' as const,source:'message' as const,
          operationId:sourceMessage.operationId}}:{})};
      const duplicate=nativeInput('input-duplicate','turn-message',sourceMessage.operationId);
      const inputs=duplicateInput?[firstInput,duplicate]:[firstInput];
      if(options.turnId&&!options.itemId){
        const entries=options.turnId==='turn-message'?[...inputs,nativeInput('input-other','turn-message'),agent('answer-1','turn-message')]:
          [nativeInput('input-2','turn-run',sourceRun.operationId),tool,agent('answer-2','turn-run')];
        return {entries,turns:[{id:options.turnId,state:historicalRunning?'running':'completed',startedAt:now,
          completedAt:historicalRunning?null:now,origin:null}],nextCursor:null,observedAt:now,historyMode:'paginated',
          method:'items',partial:false,limitations:[],unsupportedKinds:[]} satisfies NativeWorkspacePage;
      }
      const entries=options.itemId?[tool,...inputs,nativeInput('input-other','turn-message'),agent('answer-1','turn-message')]
        .filter(e=>e.nativeItemId===options.itemId):
        lateBinding?options.cursor?[firstInput]:[{
          ...tool,id:`native:${thread}:turn-message:tool-source`,turnId:'turn-message',nativeItemId:'tool-source'}]:
        options.cursor?[nativeInput('input-2','turn-run',sourceRun.operationId),tool,agent('answer-2','turn-run')]:
        [...inputs,nativeInput('input-other','turn-message'),agent('answer-1','turn-message')];
      const turnId=options.itemId?'turn-run':lateBinding?'turn-message':options.cursor?'turn-run':'turn-message';
      return {entries,turns:[{id:turnId,state:historicalRunning?'running':'completed',startedAt:now,completedAt:now,origin:null}],
        nextCursor:options.itemId||options.cursor?null:'native-next',observedAt:now,historyMode:'paginated',
        method:'items',partial:false,limitations:[],unsupportedKinds:[]} satisfies NativeWorkspacePage;
    },
    nativeAdapter:()=>({onWorkspaceUpdate:true,startTurn:()=>{starts++}}),
    status:()=>({available:true}),
    onWorkspaceUpdate:(fn:(event:WorkspaceRuntimeUpdate)=>void)=>{update=fn;return()=>{update=null}},
    onWorkspaceDisconnect:(fn:()=>void)=>{disconnect=fn;return()=>{disconnect=null}},
  } as unknown as RuntimeRunner;
  const service=new SessionTimelineService({uow,observation,runner,readOnly,directInputs:{acceptedForInputs:async(p,s,ids)=>
    directRecords.filter(record=>record.projectId===p&&record.sessionId===s&&ids.includes(record.inputId))} as never});
  return {service,messages,runner,directRecords,emit:(event:WorkspaceRuntimeUpdate)=>update?.(event),
    disconnect:()=>disconnect?.(),setHistory:(v:boolean)=>{historyAvailable=v},revoke:()=>{revoked=true},
    historicalRunning:()=>{historicalRunning=true},
    ambiguous:()=>{ambiguous=true},unlink:()=>{sources.delete('turn-message')},
    withoutProof:()=>{withoutProof=true},lateBinding:()=>{lateBinding=true},
    conflictingProof:()=>{conflictingProof=true},duplicateInput:()=>{duplicateInput=true},
    calls:()=>({historyCalls,starts})};
}

function inputProofHarness(kind:'message'|'run',options:{unique?:boolean;unsettled?:boolean;spill?:boolean}={}){
  const h=harness(),source=kind==='message'?sourceMessage:sourceRun;
  const turnId=kind==='message'?'turn-message':'turn-run';
  const a=nativeInput('proof-a',turnId,source.operationId);
  const b=nativeInput('proof-b',turnId,options.unique?id(999):source.operationId);
  const items:WorkspaceEntry[]=options.spill?[...Array.from({length:501},(_,n)=>({...tool,
    id:`native:${thread}:${turnId}:tool-${n}`,turnId,nativeItemId:`tool-${n}`})),a]:[a,b];
  let proofReads=0;
  h.runner.workspaceHistory=async(_principal,_project,_session,query)=>{
    if(query.turnId&&!query.itemId)proofReads++;
    const offset=query.cursor?Number(query.cursor):0,limit=query.limit??50;
    const descending=[...items].reverse();
    const entries=query.itemId?items.filter(e=>e.nativeItemId===query.itemId):descending.slice(offset,offset+limit).reverse();
    const nextCursor=!query.itemId&&offset+limit<items.length?String(offset+limit):null;
    return {entries,turns:[{id:turnId,state:options.unsettled?'running':'completed',startedAt:now,
      completedAt:options.unsettled?null:now,origin:null}],nextCursor,observedAt:now,historyMode:'paginated',
      method:'items',partial:!!nextCursor,limitations:[],unsupportedKinds:[]};
  };
  return {...h,a,b,turnId,proofReads:()=>proofReads};
}

function enumerationProofHarness(complete:boolean|undefined,partial:boolean,body='Public answer'){
  const h=inputProofHarness('message',{unique:true});
  const answer={...agent('preview-answer',h.turnId),body:body.slice(0,4096),truncated:body.length>4096};
  h.runner.workspaceHistory=async(_principal,_project,_session,query)=>({
    entries:query.itemId?[h.a,answer].filter(e=>e.nativeItemId===query.itemId):[h.a,answer],
    turns:[{id:h.turnId,state:'completed',startedAt:now,completedAt:now,origin:null}],nextCursor:null,
    observedAt:now,historyMode:'paginated',method:'items',partial,limitations:[],unsupportedKinds:[],
    ...(complete===undefined?{}:{itemEnumerationComplete:complete}),
  });
  return h;
}

test('a 5000 character assistant preview does not invalidate complete Item enumeration',async()=>{
  const h=enumerationProofHarness(true,true,'x'.repeat(5000));
  try{
    const page=await h.service.page(reader,project,key,{limit:25});
    assert.equal(page.partial,true,'public text preview is still visibly partial');
    assert.equal(page.entries[1]?.truncated,true);
    assert.equal(page.entries[1]?.kind==='message'&&page.entries[1].body.length,4096);
    assert.equal(page.entries[0]?.id,`message:${id(10)}`);
    assert.equal(page.entries[0]?.nativeItemId,'proof-a');
    assert.equal((await h.service.item(reader,project,key,h.turnId,'proof-a')).id,`message:${id(10)}`);
    h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:h.a});
    assert.equal((await h.service.updates(reader,project,key)).entries[0]?.id,`message:${id(10)}`);
  }finally{h.service.close()}
});

test('explicitly incomplete Item enumeration shows the saved message without proving its native identity',async()=>{
  const h=enumerationProofHarness(false,false);
  try{
    const page=await h.service.page(reader,project,key,{limit:25});
    const entry=page.entries[0];
    assert.ok(entry?.kind==='message');
    assert.equal(entry.inputBinding,'unchecked');
    assert.equal(entry.body,'Message 10 from human-a');
    assert.ok(page.pending.every(message=>message.id!==entry.id));
    assert.equal((await h.service.item(reader,project,key,h.turnId,'proof-a')).kind,'notice');
    h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:h.a});
    const live=(await h.service.updates(reader,project,key)).entries[0];
    assert.ok(live?.kind==='message');
    assert.equal(live.inputBinding,'unchecked');
  }finally{h.service.close()}
});

test('legacy pages without enumeration evidence conservatively retain the partial fallback',async()=>{
  for(const partial of [true,false]){
    const h=enumerationProofHarness(undefined,partial);
    try{
      const page=await h.service.page(reader,project,key,{limit:25});
      const entry=page.entries[0];
      assert.ok(entry?.kind==='message');
      assert.equal(entry.inputBinding,partial?'unchecked':undefined);
      assert.equal(entry.author.id,'human-a');
    }finally{h.service.close()}
  }
});

for(const kind of ['message','run'] as const)test(`${kind} duplicate exact inputs stay unassociated across pages, fresh reads, detail and live`,async()=>{
  const h=inputProofHarness(kind);
  try{
    const first=await h.service.page(reader,project,key,{limit:1,source:'native'});
    assert.equal(first.entries[0]?.nativeItemId,'proof-b');
    assert.equal(first.entries[0]?.kind,'notice');
    assert.equal(first.entries[0]?.author.id,null);
    assert.ok(first.nextCursor);
    const second=await h.service.page(reader,project,key,{limit:1,source:'native',cursor:first.nextCursor});
    assert.equal(second.entries[0]?.nativeItemId,'proof-a');
    assert.equal(second.entries[0]?.kind,'notice');
    assert.equal(second.entries[0]?.origin,null);
    if(kind==='message')for(const page of [first,second]){
      assert.equal(page.pending[0]?.id,`message:${id(10)}`);
      assert.equal(page.pending[0]?.body,'Message 10 from human-a');
      assert.equal(page.pending[0]?.nativeItemId,null);
    }
    const fresh=inputProofHarness(kind);
    try{
      const refreshed=await fresh.service.page(reader,project,key,{limit:1,source:'native',cursor:first.nextCursor});
      assert.deepEqual(refreshed.entries,second.entries,'the older page needs no previously seen Item or process cache');
    }finally{fresh.service.close()}
    const freshLive=inputProofHarness(kind);
    try{
      freshLive.emit({projectId:project,sessionId,threadId:thread,turnId:freshLive.turnId,observedAt:now,
        kind:'entry',entry:freshLive.b});
      const live=await freshLive.service.updates(reader,project,key);
      assert.equal(live.entries[0]?.id,freshLive.b.id);
      assert.equal(live.entries[0]?.kind,'notice','live cannot choose an input before either history page was read');
    }finally{freshLive.service.close()}
    for(const raw of [h.a,h.b]){
      const detail=await h.service.item(reader,project,key,h.turnId,raw.nativeItemId!);
      assert.equal(detail.id,raw.id);assert.equal(detail.kind,'notice');assert.equal(detail.author.id,null);
      h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:raw});
      const live=await h.service.updates(reader,project,key);
      assert.ok(live.entries.every(e=>e.kind==='notice'&&e.author.id===null&&e.origin===null));
    }
    assert.equal(h.calls().starts,0);
  }finally{h.service.close()}
});

test('one exact input is bound consistently only after a complete settled Turn read',async()=>{
  const h=inputProofHarness('message',{unique:true});
  try{
    const first=await h.service.page(reader,project,key,{limit:1,source:'native'});
    const second=await h.service.page(reader,project,key,{limit:1,source:'native',cursor:first.nextCursor!});
    assert.equal(first.entries[0]?.kind,'notice');
    assert.equal(second.entries[0]?.id,`message:${id(10)}`);
    assert.equal(second.entries[0]?.nativeItemId,'proof-a');
    const detail=await h.service.item(reader,project,key,h.turnId,'proof-a');
    assert.equal(detail.id,second.entries[0]?.id);assert.equal(detail.nativeItemId,'proof-a');
    h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:h.a});
    assert.equal((await h.service.updates(reader,project,key)).entries[0]?.id,detail.id);
  }finally{h.service.close()}
});

test('unsettled or bounded incomplete Turn reads show the saved message with an unchecked binding',async()=>{
  for(const options of [{unique:true,unsettled:true},{unique:true,spill:true}]){
    const h=inputProofHarness('message',options);
    try{
      h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:h.a});
      const first=await h.service.page(reader,project,key,{limit:1,source:'native'});
      if(options.unsettled)assert.equal(first.entries[0]?.kind,'notice','the other native input does not match');
      const page=options.unsettled?await h.service.page(reader,project,key,{limit:1,source:'native',cursor:first.nextCursor!}):first;
      const entry=page.entries[0];
      assert.ok(entry?.kind==='message');
      assert.equal(entry.inputBinding,'unchecked');
      assert.equal(entry.author.id,'human-a');
      assert.ok(page.pending.every(saved=>saved.id!==entry.id));
      assert.ok(h.proofReads()<=10,'input proof has a fixed request read budget');
      const detail=await h.service.item(reader,project,key,h.turnId,entry.nativeItemId!);
      assert.equal(detail.kind,'notice');
      const live=(await h.service.updates(reader,project,key)).entries[0];
      assert.ok(live?.kind==='message');
      assert.equal(live.inputBinding,'unchecked');
    }finally{h.service.close()}
  }
});

test('without a settled proof, an unreadable Turn still shows the saved message and native denial propagates',async()=>{
  const h=inputProofHarness('message',{unique:true});
  const history=h.runner.workspaceHistory.bind(h.runner);
  let forbidden=false;
  h.runner.workspaceHistory=async(principal,projectId,sessionId,query)=>{
    if(query.turnId&&!query.itemId)throw new DomainError(forbidden?'FORBIDDEN':'RUNTIME_READ_UNAVAILABLE','proof read unavailable');
    return history(principal,projectId,sessionId,query);
  };
  try{
    const item=await h.service.item(reader,project,key,h.turnId,'proof-a');
    assert.ok(item.kind==='notice');
    assert.equal(item.label,'未核对的原生输入');
    const edge=await h.service.page(reader,project,key,{limit:1,source:'native'});
    assert.equal(edge.partial,true);
    const entry=edge.entries.find(entry=>entry.nativeItemId==='proof-b');
    assert.ok(entry?.kind==='notice','a marker that does not match still stays unassociated');
    h.emit({projectId:project,sessionId,threadId:thread,turnId:h.turnId,observedAt:now,kind:'entry',entry:h.a});
    const live=(await h.service.updates(reader,project,key)).entries[0];
    assert.ok(live?.kind==='message');
    assert.equal(live.inputBinding,'unchecked');
    forbidden=true;
    const denied=(error:unknown)=>error instanceof DomainError&&error.code==='FORBIDDEN';
    await assert.rejects(h.service.item(reader,project,key,h.turnId,'proof-a'),denied);
    await assert.rejects(h.service.updates(reader,project,key),denied);
  }finally{h.service.close()}
});

test('exact PG sender replaces native input, Run context hides envelope, and paging advances independently',async()=>{
  const h=harness();
  const first=await h.service.page(reader,project,key,{limit:1});
  assert.equal(first.entries[0]?.kind,'message');
  assert.equal((first.entries[0] as {body:string}).body,'Message 10 from human-a');
  assert.equal(first.entries[0]?.author.id,'human-a');
  assert.equal(first.entries[1]?.kind,'notice');
  assert.equal(first.entries[1]?.id,`native:${thread}:turn-message:input-other`);
  assert.equal(first.entries[1]?.origin,null);
  assert.equal(first.entries.filter(e=>e.id===`message:${id(10)}`).length,1);
  const exactDetail=await h.service.item(reader,project,key,'turn-message','input-1');
  assert.equal(exactDetail.id,`message:${id(10)}`);
  const unrelatedDetail=await h.service.item(reader,project,key,'turn-message','input-other');
  assert.equal(unrelatedDetail.kind,'notice');
  assert.equal(unrelatedDetail.author.id,null);
  assert.equal(first.pending.length,0);
  assert.ok(first.nextCursor&&first.messagesCursor);
  const second=await h.service.page(reader,project,key,{limit:1,cursor:first.nextCursor!,messagesCursor:first.messagesCursor!});
  assert.equal((second.entries[0] as {body:string}).body,'项目派发任务');
  assert.equal(second.entries[0]?.author.id,'dispatcher');
  assert.equal(second.entries[0]?.origin?.kind,'run');
  assert.equal(second.entries[0]?.origin?.taskId,id(40));
  assert.equal(second.pending[0]?.author.id,'other-agent');
  assert.equal(second.pending[0]?.state,'pending');
  assert.equal(second.nextCursor,null);
  assert.equal(second.messagesCursor,null);
  const nativeOnly=await h.service.page(reader,project,key,{limit:1,source:'native',cursor:first.nextCursor!});
  assert.equal(nativeOnly.pending.length,0);
  assert.equal(nativeOnly.messagesCursor,null);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:nativeInput('input-1','turn-message',sourceMessage.operationId)});
  const readsBeforeMessages=h.calls().historyCalls;
  const messagesOnly=await h.service.page(reader,project,key,{limit:1,source:'messages',messagesCursor:first.messagesCursor!});
  assert.equal(h.calls().historyCalls,readsBeforeMessages,'message continuation never reopens native history');
  assert.equal(messagesOnly.entries.length,0);
  assert.equal(messagesOnly.nextCursor,null);
  assert.equal(messagesOnly.pending[0]?.id,`message:${id(11)}`);
  assert.equal(h.calls().starts,0);
  h.service.close();
});

for(const kind of ['run','message'] as const)test(`accepted ${kind} steer uses exact native Item and keeps its primary source`,async()=>{
  const h=harness(),inputId=id(kind==='run'?501:502),itemId='steer-item';
  const source=kind==='run'?sourceRun:sourceMessage,turnId=kind==='run'?'turn-run':'turn-message';
  const record:DirectInputRecord={projectId:project,sessionId,inputId,operationId:id(601),
    actorId:'human-steer',content:'Private authorized supplement',mode:'steer',
    source:{kind,id:kind==='run'?sourceRun.runId:sourceMessage.messageId,
      processingId:kind==='run'?null:sourceMessage.processingId},
    expectedTurnId:turnId,actualTurnId:turnId,nativeItemId:itemId,state:'accepted',reason:null,
    version:2,createdAt:now,updatedAt:now};
  h.directRecords.push(record);
  const raw=nativeInput(itemId,turnId,inputId);
  h.runner.workspaceHistory=async()=>({entries:[raw],turns:[{id:turnId,state:'completed',startedAt:now,
    completedAt:now,origin:null}],nextCursor:null,observedAt:now,historyMode:'paginated',method:'items',
    partial:false,limitations:[],unsupportedKinds:[]});
  try{
    const page=await h.service.page(reader,project,key,{limit:5,source:'native'});
    const entry=page.entries[0];
    assert.equal(entry?.kind,'message');assert.equal(entry?.author.id,'human-steer');
    assert.equal(entry?.origin?.kind,kind);assert.equal(entry?.origin?.id,record.source.id);
    assert.equal((entry as WorkspaceMessage).body,'Private authorized supplement');
    assert.equal((await h.service.item(reviewer,project,key,turnId,itemId) as WorkspaceMessage).body,
      'Private authorized supplement');
    h.emit({projectId:project,sessionId,threadId:thread,turnId,observedAt:now,kind:'entry',entry:raw});
    assert.equal((await h.service.updates(reader,project,key)).entries[0]?.author.id,'human-steer');
    h.directRecords[0]={...record,nativeItemId:null};
    assert.equal((await h.service.page(reader,project,key,{limit:5,source:'native'})).entries[0]?.author.id,
      'human-steer','a settled, completely enumerated Turn can prove an accepted steer before PG Item backfill');
    h.directRecords[0]={...record,nativeItemId:itemId};
    h.directRecords[0]={...record,nativeItemId:'different-item'};
    assert.equal((await h.service.page(reader,project,key,{limit:5,source:'native'})).entries[0]?.kind,'notice');
    h.directRecords[0]={...record,source:{...record.source,id:id(999)}};
    assert.equal((await h.service.page(reader,project,key,{limit:5,source:'native'})).entries[0]?.kind,'notice');
  }finally{h.service.close()}
});

test('preview uses the original tool detail permission for each Session',async t=>{
  const h=harness();
  t.after(()=>h.service.close());
  const image:WorkspaceEntry={id:'image',kind:'notice',turnId:'turn-run',nativeItemId:'image',nativeKind:'imageView',
    label:'Image',body:'',imageName:'fixture.png',state:'unknown',author:tool.author,origin:null,
    occurredAt:null,observedAt:now,freshness:'persisted',truncated:false};
  for(const who of [member,{...reader,sessionIds:[id(999)]}] satisfies Principal[]){
    const projected=publicEntry(tool,who,project,sessionId);
    assert.equal(projected.kind,'tool');
    if(projected.kind!=='tool')assert.fail('expected a tool');
    assert.equal(projected.preview,undefined);
    assert.equal(projected.detail,undefined);
    assert.equal(projected.detailAvailable,false);
    assert.ok(!('imageName' in publicEntry(image,who,project,sessionId)));
  }
  assert.equal('imageName' in publicEntry(image,reader,project,sessionId),true);
  assert.equal((await h.service.updates(member,project,key)).entries.length,0);
  for(const item of [tool,image])if(item.nativeItemId)
    await assert.rejects(h.service.item(member,project,key,'turn-run',item.nativeItemId),
      (error:unknown)=>error instanceof DomainError&&error.code==='FORBIDDEN');
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-run',observedAt:now,kind:'entry',entry:tool});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-run',observedAt:now,kind:'entry',entry:image});
  const live=await h.service.updates(reader,project,key);
  assert.equal(live.entries.find(e=>e.kind==='tool')?.preview,'evoloop work list');
  assert.equal(live.entries.find(e=>e.kind==='notice')?.imageName,'fixture.png');
  const cut:WorkspaceEntry={...tool,preview:'apply_patch a.ts',commandStart:'apply_patch <<P\n…'};
  for(const [who,seen] of [[reader,'apply_patch <<P\n…'],[member,undefined]] as const){
    const projected=publicEntry(cut,who,project,sessionId);
    assert.equal(projected.kind==='tool'&&projected.commandStart,seen,'how the command starts goes where its preview goes');
  }
  // The whole text goes to the terminal's list alone, and only to those who may read the original.
  const whole:WorkspaceEntry={...tool,commandText:'evoloop work list --all',commandTextCut:true};
  for(const [who,asked,seen] of [[reader,true,['evoloop work list --all',true]],[reader,false,[undefined,undefined]],[member,true,[undefined,undefined]]] as const){
    const projected=publicEntry(whole,who,project,sessionId,asked);
    assert.deepEqual(projected.kind==='tool'&&[projected.commandText,projected.commandTextCut],seen);
  }
  assert.ok(!JSON.stringify(live).includes('private output'));
  assert.ok(!JSON.stringify(await h.service.updates(member,project,key)).includes('fixture.png'));
});

test('a page asked with the whole commands asks the engine for them, and any other does not',async()=>{
  const h=harness(),history=h.runner.workspaceHistory.bind(h.runner),asked:unknown[]=[];
  h.runner.workspaceHistory=async(principal,projectId,sessionId,query)=>{
    asked.push(query.commandTexts);
    const page=await history(principal,projectId,sessionId,query);
    return {...page,entries:page.entries.map(entry=>entry.kind==='tool'?{...entry,commandText:'whole',commandTextCut:true as const}:entry)};
  };
  try{
    const seen=async(more:{commandTexts?:true})=>(await h.service.page(reader,project,key,{limit:25,source:'native',turnId:'turn-run',...more})).entries.flatMap(entry=>entry.kind==='tool'?[entry.commandText]:[]);
    assert.deepEqual([await seen({commandTexts:true}),asked.includes(true)],[["whole"],true]);asked.length=0;
    assert.deepEqual([await seen({}),asked.length>0,asked.includes(true)],[[undefined],true,false]);
  }finally{h.service.close()}
});

test('source ambiguity, cursor scope, revoked binding and original detail remain fenced',async()=>{
  const h=harness();
  const page=await h.service.page(reader,project,key,{limit:1});
  await assert.rejects(h.service.page({...reader,actorId:'someone-else'},project,key,{limit:1,cursor:page.nextCursor!}),
    (error:unknown)=>error instanceof DomainError&&error.code==='INVALID_CURSOR');
  await assert.rejects(h.service.page(reader,id(9),key,{limit:1}),DomainError);
  await assert.rejects(h.service.page(reader,project,`owned:${id(9)}`,{limit:1,cursor:page.nextCursor!}),DomainError);
  assert.equal((await h.service.page(member,project,key,{limit:1})).sessionKey,key,
    'project membership keeps the ordinary saved-message view');
  await assert.rejects(h.service.item(member,project,key,'turn-run','tool-1'),
    (error:unknown)=>error instanceof DomainError&&error.code==='FORBIDDEN');
  const publicAnswer=await h.service.item(reader,project,key,'turn-message','answer-1');
  assert.equal((publicAnswer as {body:string}).body,'Public answer');
  const detail=await h.service.item(reviewer,project,key,'turn-run','tool-1');
  assert.equal(detail.kind,'tool');if(detail.kind==='tool')assert.equal(detail.detail?.output,'private output');
  const reviewerPage=await h.service.page(reviewer,project,key,{limit:1,cursor:(await h.service.page(reviewer,project,key,{limit:1})).nextCursor!});
  const reviewedTool=reviewerPage.entries.find(e=>e.kind==='tool');
  assert.equal(reviewedTool?.kind,'tool');
  if(reviewedTool?.kind==='tool'){
    assert.equal(reviewedTool.detailAvailable,true);assert.equal(reviewedTool.detail,undefined);
    assert.equal(reviewedTool.preview,'evoloop work list');assert.equal(reviewedTool.summary,'Read 2 files');
  }
  await assert.rejects(h.service.item(reviewer,project,key,'turn-run','tool-1',id(999)),DomainError);
  h.ambiguous();
  const ambiguousPage=await h.service.page(reader,project,key,{limit:1});
  const ambiguousInput=ambiguousPage.entries.find(entry=>entry.nativeItemId==='input-1');
  assert.ok(ambiguousInput?.kind==='notice');
  assert.equal(ambiguousInput.label,'原生输入对应多个业务来源');
  assert.equal(ambiguousInput.author.id,null);
  h.revoke();
  await assert.rejects(h.service.updates(reader,project,key),DomainError);
  h.service.close();
});

test('JSON cursors must decode to objects and valid continuation still resumes',async()=>{
  const h=harness();
  const first=await h.service.page(reader,project,key,{limit:1});
  assert.ok(first.nextCursor&&first.messagesCursor);
  for(const invalid of ['bnVsbA','MA','W10']){
    for(const query of [{source:'native' as const,cursor:invalid},
      {source:'messages' as const,messagesCursor:invalid}]){
      await assert.rejects(h.service.page(reader,project,key,{limit:1,...query}),
        (error:unknown)=>error instanceof DomainError&&error.code==='INVALID_CURSOR');
    }
    await assert.rejects(h.service.updates(reader,project,key,invalid),
      (error:unknown)=>error instanceof DomainError&&error.code==='INVALID_CURSOR');
  }
  const next=await h.service.page(reader,project,key,{limit:1,cursor:first.nextCursor,
    messagesCursor:first.messagesCursor});
  assert.equal(next.nextCursor,null);
  assert.equal(next.messagesCursor,null);
  assert.equal(h.calls().starts,0);
  h.service.close();
});

test('unavailable native history retains saved messages and reply fallback with explicit partial status',async()=>{
  const h=harness();h.setHistory(false);
  const page=await h.service.page(reader,project,key,{limit:2});
  assert.equal(page.capabilities.history,false);
  assert.equal(page.partial,true);
  assert.equal(page.pending.length,2);
  assert.equal(page.entries[0]?.id,`message-response:${id(10)}`);
  assert.equal((page.entries[0] as {body:string}).body,'Public answer');
  const messagesOnly=await h.service.page(reader,project,key,{limit:1,source:'messages'});
  assert.equal(messagesOnly.nextCursor,null);
  assert.equal(messagesOnly.entries[0]?.id,`message-response:${id(10)}`);
  h.service.close();
});

test('unlinked native input stays native and never exposes the injected dispatch body',async()=>{
  const h=harness();h.unlink();
  const page=await h.service.page(reader,project,key,{limit:1});
  assert.equal(page.entries[0]?.author.kind,'native');
  assert.equal(page.entries[0]?.origin,null);
  assert.equal(page.entries[0]?.kind,'notice');
  assert.equal((page.entries[0] as {body:string}).body,'未能核实此原生输入的业务发送者。');
  assert.equal(page.pending[0]?.author.id,'human-a');
  h.service.close();
});

test('a matching Turn and identical text never prove native input ownership without an Item marker',async()=>{
  const h=harness();h.withoutProof();
  const page=await h.service.page(reader,project,key,{limit:1});
  assert.equal(page.pending[0]?.id,`message:${id(10)}`,'saved message stays separate from unproved native Items');
  assert.equal(page.pending[0]?.nativeItemId,null);
  assert.equal(page.pending[0]?.turnId,'turn-message');
  assert.equal(page.entries[0]?.id,`native:${thread}:turn-message:input-1`);
  assert.equal(page.entries[0]?.kind,'notice');
  assert.equal(page.entries[0]?.author.id,null);
  assert.equal(page.entries[0]?.origin,null);
  const detail=await h.service.item(reader,project,key,'turn-message','input-1');
  assert.equal(detail.kind,'notice');
  assert.equal(detail.id,`native:${thread}:turn-message:input-1`);
  assert.equal((detail as {body:string}).body.includes('Message 10'),false);
  h.service.close();
});

test('a direct idle start and a later supplement on its Turn both show their verified sender (the start sends its input ID as client ID and names the operation in the marker)',async()=>{
  const h=harness();
  const turnId='turn-message',steerId=id(701),steerItem='steer-item';
  const startMarker={kind:'operation-marker' as const,source:'message' as const,operationId:sourceMessage.operationId};
  const history=(startClient:string,marker:typeof startMarker|null)=>async()=>({
    entries:[{...nativeInput('start-item',turnId,startClient),...(marker?{inputReference:marker}:{})},nativeInput(steerItem,turnId,steerId),agent('answer-1',turnId)],
    turns:[{id:turnId,state:'completed' as const,startedAt:now,completedAt:now,origin:null}],nextCursor:null,observedAt:now,historyMode:'paginated' as const,
    method:'items' as const,partial:false,limitations:[],unsupportedKinds:[]});
  h.directRecords.push({projectId:project,sessionId,inputId:steerId,operationId:id(702),actorId:'human-steer',content:'Supplement',mode:'steer',
    source:{kind:'message',id:sourceMessage.messageId,processingId:sourceMessage.processingId},expectedTurnId:turnId,actualTurnId:turnId,nativeItemId:steerItem,
    state:'accepted',reason:null,version:2,createdAt:now,updatedAt:now});
  try{
    // The real shape: client ID = the saved message's ID (the direct input ID), marker = that message's operation.
    h.runner.workspaceHistory=history(sourceMessage.messageId,startMarker);
    const page=await h.service.page(reader,project,key,{limit:5,source:'native'});
    const inputs=page.entries.filter(e=>e.kind==='message'&&e.nativeKind==='userMessage'||e.kind==='notice');
    assert.equal(inputs.length,2);
    assert.deepEqual(inputs.map(e=>e.kind),['message','message'],'neither input is a notice about conflicting identity');
    assert.deepEqual(inputs.map(e=>e.author.id),['human-a','human-steer'],'both senders are verified');
    assert.equal(inputs[0]!.origin?.kind,'message');assert.equal(inputs[0]!.origin?.id,sourceMessage.messageId);
    assert.ok(!page.entries.some(e=>e.kind==='notice'&&/冲突/.test(e.label)));
    const detail=await h.service.item(reader,project,key,turnId,'start-item');
    assert.equal(detail.kind,'message');assert.equal(detail.author.id,'human-a');
    // Not a way to hide the warning: an input whose marker names another operation, or that has no marker, still fails closed.
    h.runner.workspaceHistory=history(sourceMessage.messageId,{...startMarker,operationId:id(999)});
    const wrongMarker=(await h.service.page(reader,project,key,{limit:5,source:'native'})).entries.find(e=>e.nativeItemId==='start-item');
    assert.equal(wrongMarker?.kind,'notice');
    h.runner.workspaceHistory=history(sourceMessage.messageId,null);
    const noMarker=(await h.service.page(reader,project,key,{limit:5,source:'native'})).entries.find(e=>e.nativeItemId==='start-item');
    assert.equal(noMarker?.kind,'notice','the message ID alone proves nothing without the marker naming its operation');
    h.runner.workspaceHistory=history(id(998),startMarker);
    const otherClient=(await h.service.page(reader,project,key,{limit:5,source:'native'})).entries.find(e=>e.nativeItemId==='start-item');
    assert.equal(otherClient?.kind==='notice'&&otherClient.label,'标识冲突的原生输入');
  }finally{h.service.close()}
});

test('contradictory client ID and operation marker fail closed on page, detail and live',async()=>{
  const h=harness();h.conflictingProof();
  const page=await h.service.page(reader,project,key,{limit:1});
  assert.equal(page.entries[0]?.kind,'notice');
  assert.equal(page.entries[0]?.id,`native:${thread}:turn-message:input-1`);
  assert.equal(page.entries[0]?.author.id,null);
  assert.equal(page.entries[0]?.origin,null);
  assert.equal(page.entries[0]?.kind==='notice'&&page.entries[0].label,'标识冲突的原生输入');
  assert.equal(page.pending[0]?.id,`message:${id(10)}`);
  const detail=await h.service.item(reader,project,key,'turn-message','input-1');
  assert.equal(detail.kind,'notice');
  assert.equal(detail.id,`native:${thread}:turn-message:input-1`);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,kind:'entry',
    entry:{...nativeInput('live-conflict','turn-message',sourceMessage.operationId),
      inputReference:{kind:'operation-marker',source:'run',operationId:sourceRun.operationId}}});
  const live=await h.service.updates(reader,project,key);
  assert.equal(live.entries[0]?.kind,'notice');
  assert.equal(live.entries[0]?.id,`native:${thread}:turn-message:live-conflict`);
  assert.equal(live.entries[0]?.author.id,null);
  h.service.close();
});

test('ambiguous exact native Items both stay visible as notices while the PG message remains separate',async()=>{
  const h=harness();h.duplicateInput();
  const page=await h.service.page(reader,project,key,{limit:1});
  assert.equal(page.entries.filter(entry=>entry.id===`message:${id(10)}`).length,0);
  assert.equal(page.entries[0]?.kind,'notice');
  assert.equal(page.entries[0]?.id,`native:${thread}:turn-message:input-1`);
  assert.equal(page.pending[0]?.id,`message:${id(10)}`);
  assert.equal(page.entries[1]?.kind,'notice');
  assert.equal(page.entries[1]?.id,`native:${thread}:turn-message:input-duplicate`);
  assert.equal(page.entries[1]?.nativeItemId,'input-duplicate');
  assert.equal(page.entries[1]?.kind==='notice'&&page.entries[1].label,'重复的原生输入');
  assert.equal(page.entries[1]?.origin,null);
  assert.equal((page.entries[1] as {body:string}).body.includes('private dispatch credential'),false);
  const detail=await h.service.item(reader,project,key,'turn-message','input-duplicate');
  assert.equal(detail.kind,'notice');
  assert.equal(detail.id,`native:${thread}:turn-message:input-duplicate`);
  assert.equal(detail.kind==='notice'&&detail.label,'重复的原生输入');
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:nativeInput('live-first','turn-message',sourceMessage.operationId)});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:nativeInput('live-duplicate','turn-message',sourceMessage.operationId)});
  const live=await h.service.updates(reader,project,key);
  assert.equal(live.entries[0]?.id,`native:${thread}:turn-message:live-first`);
  assert.equal(live.entries[0]?.kind,'notice');
  assert.equal(live.entries[1]?.id,`native:${thread}:turn-message:live-duplicate`);
  assert.equal(live.entries[1]?.kind,'notice');
  h.service.close();
});

test('late native input proof moves the saved message from pending to its canonical Item position',async()=>{
  const h=harness();h.lateBinding();
  const first=await h.service.page(reader,project,key,{limit:1});
  assert.equal(first.entries[0]?.id,`native:${thread}:turn-message:tool-source`);
  assert.equal(first.entries[0]?.kind,'tool');
  assert.equal(first.pending[0]?.id,`message:${id(10)}`);
  assert.equal(first.pending[0]?.turnId,'turn-message');
  const later=await h.service.page(reader,project,key,{limit:1,cursor:first.nextCursor!,messagesCursor:first.messagesCursor!});
  assert.equal(later.entries[0]?.id,`message:${id(10)}`);
  assert.equal(later.entries[0]?.nativeItemId,'input-1');
  assert.equal(later.entries[0]?.order?.kind,'native-item');
  assert.equal(later.pending.filter(m=>m.id===`message:${id(10)}`).length,0);
  h.service.close();
});

test('live delta completes one stable Item; disconnect and bounded overflow force reset',async()=>{
  const h=harness();
  const initial=await h.service.updates(reader,project,key);
  assert.equal(initial.freshness,'unavailable','global adapter readiness does not prove this Thread is live');
  assert.equal(initial.entries.length,0);
  const entry=agent('live-1','turn-live');
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'entry',entry:{...entry,body:'A'}});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,
    kind:'text-delta',itemId:'live-1',delta:'B',truncated:true});
  const clipped=await h.service.updates(reader,project,key,initial.cursor);
  assert.equal(clipped.freshness,'live');
  assert.equal(clipped.entries[0]?.truncated,true);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'entry',entry:{...entry,body:'ABC'}});
  const changed=await h.service.updates(reader,project,key,initial.cursor);
  assert.equal(changed.entries.length,1);
  assert.equal((changed.entries[0] as {body:string}).body,'ABC');
  h.disconnect();
  const stale=await h.service.updates(reader,project,key,changed.cursor);
  assert.equal(stale.resetRequired,true);
  assert.equal(stale.entries[0]?.freshness,'stale');
  const cursor=stale.cursor;
  for(let i=0;i<270;i++)h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,
    kind:'text-delta',itemId:'live-1',delta:'x'});
  const overflow=await h.service.updates(reader,project,key,cursor);
  assert.equal(overflow.resetRequired,true);
  assert.equal(overflow.entries.length,1);
  h.service.close();
});

test('a change given up while it was written is told to those who have it and to nobody after',async()=>{
  const h=harness(),initial=await h.service.updates(reader,project,key);
  const {kind:_kind,role:_role,phase:_phase,body:_body,clientId:_client,...base}=agent('patch','turn-live') as WorkspaceMessage;
  const say=(state:'running'|'interrupted')=>h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'entry',
    entry:{...base,kind:'tool',name:'File change',summary:'File change',state,onlyWritten:true,durationMs:null,exitCode:null,detailAvailable:false,detailReason:null}});
  say('running');const begun=await h.service.updates(reader,project,key,initial.cursor);
  assert.deepEqual(begun.entries.map(entry=>entry.state),['running']);
  say('interrupted');const over=await h.service.updates(reader,project,key,begun.cursor);
  assert.deepEqual(over.entries.map(entry=>entry.state),['interrupted']);
  assert.deepEqual((await h.service.updates(reader,project,key)).entries,[],'one who comes later');
  h.service.close();
});

test('only a current scoped start owns active Turn identity across terminal, late events and disconnect',async()=>{
  const h=harness();h.historicalRunning();
  const turn=(turnId:string,state:'running'|'completed',boundary:'start'|'complete'):WorkspaceRuntimeUpdate=>({
    projectId:project,sessionId,threadId:thread,turnId,observedAt:now,kind:'turn',
    turn:{id:turnId,state,startedAt:now,completedAt:state==='completed'?now:null,origin:null,
      order:{kind:'turn-boundary',key:`boundary:${thread}:${turnId}:${boundary}`,position:null,generation:'connection-a'}}});
  const initial=await h.service.updates(reader,project,key);
  assert.equal(initial.activeTurnId,null);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'tool-only',observedAt:now,
    kind:'entry',entry:{...tool,turnId:'tool-only',state:'running'}});
  const toolOnly=await h.service.updates(reader,project,key);
  assert.equal(toolOnly.activeTurnId,null);
  assert.equal(toolOnly.entries[0]?.kind,'tool');
  assert.equal(toolOnly.entries[0]?.state,'running','a tool remains visible without inferred Turn activity');
  h.emit(turn('current','running','start'));
  const started=await h.service.updates(reader,project,key);
  assert.equal(started.activeTurnId,'current');
  assert.equal((await h.service.updates(reader,project,key,started.cursor)).activeTurnId,'current',
    'empty updates retain the current scoped Turn');
  h.emit(turn('current','completed','complete'));
  const completed=await h.service.page(reader,project,key,{limit:1});
  assert.equal(completed.turns[0]?.state,'running','historical metadata remains visibly uncertain');
  assert.equal(completed.live.freshness,'live');
  assert.equal(completed.live.activeTurnId,null,'qualified connection does not revive historical running metadata');
  h.emit(turn('current','running','start'));
  const lateStart=await h.service.updates(reader,project,key);
  assert.equal(lateStart.activeTurnId,null);
  assert.equal(lateStart.turns.find(t=>t.id==='current')?.state,'completed');
  h.emit(turn('new','running','start'));
  assert.equal((await h.service.updates(reader,project,key)).activeTurnId,'new');
  h.emit(turn('current','completed','complete'));
  assert.equal((await h.service.updates(reader,project,key)).activeTurnId,'new',
    'an older terminal event cannot clear the newer active Turn');
  h.disconnect();
  const stale=await h.service.updates(reader,project,key);
  assert.equal(stale.activeTurnId,null);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'new',observedAt:now,
    kind:'entry',entry:{...tool,turnId:'new',state:'running'}});
  assert.equal((await h.service.updates(reader,project,key)).activeTurnId,null,
    'new connection tool activity alone cannot prove a current Turn start');
  h.emit(turn('after-disconnect','running','start'));
  assert.equal((await h.service.updates(reader,project,key)).activeTurnId,'after-disconnect');
  h.emit({projectId:project,sessionId,threadId:thread,turnId:null,observedAt:now,
    kind:'reset',reason:'connection generation changed'});
  const reset=await h.service.updates(reader,project,key);
  assert.equal(reset.activeTurnId,null);
  assert.equal(reset.freshness,'stale');
  h.service.close();
});

test('live native input is attributed only after exact PG source lookup',async()=>{
  const h=harness();
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:nativeInput('input-1','turn-message',sourceMessage.operationId)});
  const live=await h.service.updates(reader,project,key);
  assert.equal(live.entries[0]?.author.id,'human-a');
  assert.equal((live.entries[0] as {body:string}).body,'Message 10 from human-a');
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:nativeInput('live-other','turn-message')});
  const second=await h.service.updates(reader,project,key,live.cursor);
  assert.equal(second.entries[0]?.kind,'notice');
  assert.equal(second.entries[0]?.id,`native:${thread}:turn-message:live-other`);
  assert.equal(second.entries[0]?.origin,null);
  h.service.close();
});

test('exact operation marker binds live input; source mismatch remains unknown',async()=>{
  const h=harness();
  const marker={kind:'operation-marker' as const,source:'message' as const,operationId:sourceMessage.operationId};
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:{...nativeInput('input-1','turn-message'),inputReference:marker}});
  const exact=await h.service.updates(reader,project,key);
  assert.equal(exact.entries[0]?.id,`message:${id(10)}`);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-message',observedAt:now,
    kind:'entry',entry:{...nativeInput('wrong-marker','turn-message'),
      inputReference:{...marker,source:'run' as const}}});
  const wrong=await h.service.updates(reader,project,key,exact.cursor);
  assert.equal(wrong.entries[0]?.kind,'notice');
  assert.equal(wrong.entries[0]?.id,`native:${thread}:turn-message:wrong-marker`);
  h.service.close();
});

test('public plan without native Item ID is retained by its stable order key',async()=>{
  const h=harness();
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-plan',observedAt:now,kind:'entry',
    entry:{id:'plan:stable',kind:'plan',turnId:'turn-plan',nativeItemId:null,nativeKind:'plan',
      author:{kind:'session',id:sessionId,label:'Agent'},origin:null,occurredAt:null,observedAt:now,
      freshness:'live',truncated:false,label:'Plan',body:'Public plan',state:'running',
      order:{kind:'live-item',key:'plan:stable',position:null,generation:'g1'}}});
  const read=await h.service.updates(reader,project,key);
  assert.equal(read.entries[0]?.id,'plan:stable');
  assert.equal((read.entries[0] as {body:string}).body,'Public plan');
  h.service.close();
});

test('bounded JSON update wait wakes on a native event',async()=>{
  const h=harness();const cursor=(await h.service.updates(reader,project,key)).cursor;
  const started=Date.now();
  const pending=h.service.updates(reader,project,key,cursor,500);
  setTimeout(()=>h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,
    kind:'entry',entry:agent('live-wait','turn-live')}),10);
  const result=await pending;
  assert.equal(result.entries[0]?.nativeItemId,'live-wait');
  assert.ok(Date.now()-started<450);
  h.service.close();
});

test('owner live tools retain detail availability for reviewers without inlining originals',async()=>{
  const h=harness();
  const failed={...tool,state:'failed' as const,exitCode:1,freshness:'live' as const};
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-run',observedAt:now,kind:'entry',entry:failed});
  const first=await h.service.page(reviewer,project,key,{limit:1,source:'native'});
  const page=await h.service.page(reviewer,project,key,{limit:1,source:'native',cursor:first.nextCursor!});
  const historical=page.entries.find(e=>e.nativeItemId==='tool-1');
  const live=page.live.entries.find(e=>e.nativeItemId==='tool-1');
  assert.equal(historical?.kind,'tool');assert.equal(live?.kind,'tool');
  if(historical?.kind!=='tool'||live?.kind!=='tool')throw new Error('tool projection missing');
  assert.equal(page.capabilities.originalToolDetail,true);
  assert.equal(historical.detailAvailable,true);
  assert.equal(live.detailAvailable,true,'an owner live overlay must not downgrade the same readable historical Item');
  assert.equal(live.detailReason,null);
  assert.equal(live.detail,undefined,'review permission enables an on-demand read, not inline originals');
  const ordinary=await h.service.updates(member,project,key);
  assert.equal(ordinary.entries.length,0,'a project member without Session permission gets no native live entries');
  assert.ok(ordinary.limitations.includes('完整原生实时记录需要此 Session 的 Session 权限'));
  const reviewedAgain=await h.service.updates(reviewer,project,key);
  const reviewedTool=reviewedAgain.entries.find(e=>e.nativeItemId==='tool-1');
  assert.equal(reviewedTool?.kind==='tool'&&reviewedTool.detailAvailable,true,'one reader cannot poison capability metadata for another');
  for(const response of [page,ordinary,reviewedAgain])assert.doesNotMatch(JSON.stringify(response),/private command|private output/);
  const original=await h.service.item(reviewer,project,key,'turn-run','tool-1');
  assert.equal(original.kind==='tool'&&original.detail?.output,'private output');
  await assert.rejects(h.service.item(member,project,key,'turn-run','tool-1'),e=>e instanceof DomainError&&e.code==='FORBIDDEN');
  assert.equal(h.calls().starts,0);h.service.close();
});

test('live projection keeps an unsupported original-detail reason instead of inventing availability',async()=>{
  const h=harness();
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-run',observedAt:now,kind:'entry',
    entry:{...tool,detailAvailable:false,detailReason:'Original detail is unsupported for this native tool kind.'}});
  const live=await h.service.updates(reviewer,project,key);
  const item=live.entries[0];assert.equal(item?.kind,'tool');
  if(item?.kind!=='tool')throw new Error('tool projection missing');
  assert.equal(item.detailAvailable,false);
  assert.equal(item.detailReason,'Original detail is unsupported for this native tool kind.');
  assert.equal(item.detail,undefined);h.service.close();
});

const compaction=(turnId:string):WorkspaceEntry=>({id:`native:${thread}:${turnId}:compaction-1`,kind:'notice',turnId,nativeItemId:'compaction-1',
  nativeKind:'contextCompaction',author:{kind:'session',id:sessionId,label:'Agent'},origin:null,occurredAt:null,observedAt:now,
  freshness:'persisted',truncated:false,label:'Context compacted',body:'',state:'unknown'});
/** The saved message started `turn-message`; native history is reshaped to what the runtime kept after compaction. */
function compactedHarness(shape:(inputs:WorkspaceMessage[])=>WorkspaceEntry[]){
  const h=harness();h.withoutProof();
  const original=h.runner.workspaceHistory.bind(h.runner);
  h.runner.workspaceHistory=async(principal,projectId,session,query)=>{
    const page=await original(principal,projectId,session,query);
    if(query.itemId)return page;
    const inputs=page.entries.filter((e):e is WorkspaceMessage=>e.kind==='message'&&e.role==='input'&&e.turnId==='turn-message');
    return {...page,entries:[...shape(inputs),...page.entries.filter(e=>e.turnId!=='turn-message')]};
  };
  return h;
}

test('after context compaction a Turn started by a saved message still attributes its single input to that message',async()=>{
  const h=compactedHarness(inputs=>[{...inputs[0]!,clientId:null},compaction('turn-message'),agent('answer-1','turn-message')]);
  const page=await h.service.page(reader,project,key,{limit:1});
  const input=page.entries.find(e=>e.nativeItemId==='input-1');
  assert.equal(input?.kind,'message','a compacted Turn is not shown as an unknown input');
  assert.equal(input?.origin?.id,id(10));
  assert.equal(input?.author.id,'human-a');
  assert.doesNotMatch(JSON.stringify(input),/未关联|未能核实|private dispatch credential/);
  h.service.close();
});

test('without compaction the same unmarked input stays unverified, and ambiguity after compaction says so instead of guessing',async()=>{
  const plain=harness();plain.withoutProof();
  const plainPage=await plain.service.page(reader,project,key,{limit:1});
  assert.equal(plainPage.entries[0]?.kind,'notice');
  assert.match((plainPage.entries[0] as {body:string}).body,/未能核实此原生输入的业务发送者/,'no compaction: the old wording and rule stay');
  plain.service.close();
  // Compaction ran, but the Turn holds two inputs: which one is the business input cannot be told.
  const two=compactedHarness(inputs=>[{...inputs[0]!,clientId:null},nativeInput('input-other','turn-message'),compaction('turn-message')]);
  const twoPage=await two.service.page(reader,project,key,{limit:1});
  const notices=twoPage.entries.filter(e=>e.kind==='notice'&&e.nativeKind==='userMessage') as {label:string;body:string}[];
  assert.equal(notices.length,2);
  for(const notice of notices){
    assert.equal(notice.label,'压缩后无法对应的原生输入');
    assert.match(notice.body,/上下文压缩后/);
    assert.match(notice.body,/不表示来源不明/);
  }
  two.service.close();
});

test('compaction never overrides a conflicting identity on the input',async()=>{
  const h=compactedHarness(inputs=>[{...inputs[0]!,clientId:id(999)},compaction('turn-message')]);
  const page=await h.service.page(reader,project,key,{limit:1});
  const input=page.entries.find(e=>e.nativeItemId==='input-1');
  assert.equal(input?.kind,'notice');
  assert.equal(input?.origin,null);
  h.service.close();
});

test('after compaction a Turn with no saved business source keeps the plain unverified wording',async()=>{
  const h=compactedHarness(inputs=>[{...inputs[0]!,clientId:null},compaction('turn-message'),agent('answer-1','turn-message')]);
  h.unlink();
  const page=await h.service.page(reader,project,key,{limit:1});
  const input=page.entries.find(e=>e.nativeItemId==='input-1') as {kind:string;label:string;body:string;origin:unknown}|undefined;
  assert.equal(input?.kind,'notice');
  assert.equal(input?.label,'未关联的原生输入','no business message exists, so the sender is genuinely unverified');
  assert.match(input!.body,/未能核实此原生输入的业务发送者/);
  assert.doesNotMatch(input!.body,/不表示来源不明|业务消息仍可独立读取/);
  assert.equal(input?.origin,null);
  h.service.close();
});

test('a queued message blocked for a missing grant carries its reason to the page; one not blocked carries none',async()=>{
  const h=harness();
  try{
    h.messages[1]!.blockedReason='MESSAGE_GRANT_MISSING: 没有发送这条消息的授权：没有 other-agent → 这个 Session 的授权。';
    const page=await h.service.page(reader,project,key,{limit:25});
    const queued=page.pending.find(entry=>entry.id===`message:${id(11)}`);
    assert.ok(queued&&queued.kind==='message');
    assert.equal(queued.state,'pending');
    assert.match(String(queued.blockedReason),/^MESSAGE_GRANT_MISSING: /);
    h.messages[1]!.blockedReason=null;
    const clear=await h.service.page(reader,project,key,{limit:25});
    assert.equal('blockedReason' in clear.pending.find(entry=>entry.id===`message:${id(11)}`)!,false,'nothing is added when nothing blocks');
  }finally{h.service.close()}
});

test('words the service had no room for wait where they were said, with when they are sent again; a service that only reads sends nothing',async()=>{
  const again='2026-07-23T00:05:00.000Z';
  for(const readOnly of [false,true]){
    const h=harness(readOnly);
    try{
      Object.assign(h.messages[0]!,{state:'queued',retryAt:again,blockedReason:'RATE_LIMITED: 模型服务暂时没有容量（第 2 次，最多再试 12 次），1 分钟后自动重发，不用处理。'});
      const page=await h.service.page(reader,project,key,{limit:25}),of=(entry:WorkspaceEntry)=>entry.id===`message:${id(10)}`;
      const words=page.entries.find(of);
      assert.ok(words&&words.kind==='message');
      assert.equal(words.turnId,'turn-message');assert.equal(words.state,'pending');
      assert.equal(page.pending.some(of),false,'they are not there twice');
      assert.equal(words.retryAt,readOnly?undefined:again);
      assert.equal(words.blockedCode,'RATE_LIMITED');assert.match(words.blockedReason??'',readOnly?/只能看/:/自动重发/);
      // What brought the Turn is said of the Turn as well: by that the tries of the same words are known to be one.
      const origin=page.turns.find(turn=>turn.id==='turn-message')?.origin;
      assert.equal(origin?.kind==='message'&&origin.id,id(10));
      // The same of words that never got a Turn, which wait at the end.
      Object.assign(h.messages[1]!,{state:'queued',retryAt:again,blockedReason:h.messages[0]!.blockedReason});
      const last=(await h.service.page(reader,project,key,{limit:25})).pending.find(entry=>entry.id===`message:${id(11)}`);
      assert.ok(last&&last.kind==='message');
      assert.equal(last.retryAt,readOnly?undefined:again);assert.match(last.blockedReason??'',readOnly?/只能看/:/自动重发/);
    }finally{h.service.close()}
  }
});

test('a Run turn carries how the line took it in; a Run no entry names says so with null, never a guess (Task c58b83e2)',async()=>{
  const h=harness();
  try{
    noDispatch=false;
    const first=await h.service.page(reader,project,key,{limit:1});
    const second=await h.service.page(reader,project,key,{limit:1,cursor:first.nextCursor!,messagesCursor:first.messagesCursor!});
    const run=second.turns.find(turn=>turn.id==='turn-run');
    assert.deepEqual(run?.origin?.dispatch,runDispatch);
    assert.equal(run?.origin?.initiatingActorId,'dispatcher');
    assert.deepEqual((second.entries[0] as {origin:{dispatch:unknown}}).origin.dispatch,runDispatch);
  }finally{h.service.close()}
  const bare=harness();
  try{
    noDispatch=true;
    const first=await bare.service.page(reader,project,key,{limit:1});
    const second=await bare.service.page(reader,project,key,{limit:1,cursor:first.nextCursor!,messagesCursor:first.messagesCursor!});
    assert.equal(second.turns.find(turn=>turn.id==='turn-run')?.origin?.dispatch,null);
  }finally{noDispatch=false;bare.service.close()}
});

// Item 18: "replied" and "finished without a reply" are told apart; item 16/17: the wait has a code.
test('a saved message says whether it was replied to, finished without a reply, failed, withdrawn or said into the running Turn',()=>{
  const base=pg(1,'queued','sender');
  assert.equal(messageEntry({...base,state:'replied'}).outcome,'replied');
  assert.equal(messageEntry({...base,state:'completed_without_reply'}).outcome,'completed_without_reply');
  assert.equal(messageEntry({...base,state:'replied'}).state,'completed','state alone cannot tell them apart');
  assert.equal(messageEntry({...base,state:'completed_without_reply'}).state,'completed');
  assert.equal(messageEntry({...base,state:'cancelled'}).outcome,'cancelled');
  assert.equal(messageEntry({...base,state:'cancelled',blockedReason:'INTERJECTED: 已作为插话送入正在进行的这一轮（输入 x）'}).outcome,'interjected');
  assert.equal(messageEntry({...base,state:'queued'}).outcome,undefined,'a pending message has no outcome yet');
  const failed=messageEntry({...base,state:'failed'},'turn-1',{state:'failed',failureCategory:'quota_exhausted',failure:'provider quota used up'} as SessionMessageProcessing);
  assert.equal(failed.outcome,'failed');
  assert.equal(failed.failureReason,'quota_exhausted：provider quota used up');
});

test('a queued message carries its waiting reason and the code that leads it',()=>{
  const waiting=messageEntry({...pg(2,'queued','sender'),blockedReason:'RUNTIME_NOT_READY: 会话运行器尚未就绪，就绪后自动按顺序送达。'});
  assert.equal(waiting.blockedCode,'RUNTIME_NOT_READY');
  assert.match(waiting.blockedReason??'',/尚未就绪/);
  assert.equal(messageEntry({...pg(3,'queued','sender'),blockedReason:'DAILY_BUDGET_EXHAUSTED：今日普通结果通知已暂停'}).blockedCode,'DAILY_BUDGET_EXHAUSTED');
  assert.equal(messageEntry({...pg(4,'queued','sender'),blockedReason:'free text without a code'}).blockedCode,null);
  for(const state of ['processing','failed','cancelled'] as const)
    assert.equal('retryAt' in messageEntry({...pg(5,state,'sender'),retryAt:'2026-07-23T00:05:00.000Z'}),false,`${state}: it waits for no time any more`);
  assert.equal('blockedCode' in messageEntry(pg(5,'queued','sender')),false);
});

// Item 21: counts are public to a session reader, the diff itself is original tool evidence; item 23: the live end of a command's output is shown like the preview.
test('file counts, search terms and the live output tail reach a Session reader; the unified diff does not leave the detail read',()=>{
  const withFiles:WorkspaceEntry={...tool,nativeKind:'fileChange',name:'File change',summary:'Changed a.ts',
    files:[{path:'src/a.ts',kind:'update',added:3,removed:1,diff:'@@ -1 +1,3 @@\n+secret diff body',diffTruncated:false}],
    changeTotals:{files:1,added:3,removed:1},outputTail:'building…\nok',outputTruncated:true,
    search:{action:'search',query:'node 24 release date'}};
  const shown=publicEntry(withFiles,reader,project,sessionId);
  if(shown.kind!=='tool')assert.fail('tool expected');
  assert.deepEqual(shown.files,[{path:'src/a.ts',kind:'update',added:3,removed:1}]);
  assert.equal(shown.changeTotals?.added,3);
  assert.equal(shown.outputTail,'building…\nok');
  assert.equal(shown.outputTruncated,true);
  assert.equal(shown.search?.query,'node 24 release date');
  assert.equal(JSON.stringify(shown).includes('secret diff body'),false);
  const outsider=publicEntry(withFiles,member,project,sessionId);
  if(outsider.kind!=='tool')assert.fail('tool expected');
  assert.equal(outsider.outputTail,undefined,'a project member without Session permission sees no output');
  assert.equal(outsider.preview,undefined);
  assert.equal(JSON.stringify(outsider).includes('secret diff body'),false);
});

// Owner-approved 2026-12-15 ("同意，只给能看详情的人"): search terms and live output are shown only to a reader who may open this step's detail.
test('search terms and the live output tail go only to a reader who may open the step detail; Session permission scoped to other Sessions sees neither',()=>{
  const searched:WorkspaceEntry={...tool,id:`native:${thread}:turn-run:search-1`,nativeItemId:'search-1',nativeKind:'webSearch',name:'Web search',
    summary:'Web search: node 24 release date',preview:'node 24 release date',detailAvailable:false,detail:undefined as never,
    search:{action:'search',query:'node 24 release date'},outputTail:'building…',outputTruncated:false};
  const full=publicEntry(searched,reader,project,sessionId);
  if(full.kind!=='tool')assert.fail('tool expected');
  assert.equal(full.summary,'Web search: node 24 release date');
  assert.equal(full.search?.query,'node 24 release date');
  assert.equal(full.outputTail,'building…');
  const scopedOut:Principal={actorId:'scoped',projectIds:[project],permissions:['session'],sessionIds:[id(999)]};
  for(const lesser of [scopedOut,member]){
    const hidden=publicEntry(searched,lesser,project,sessionId);
    if(hidden.kind!=='tool')assert.fail('tool expected');
    assert.equal(hidden.summary,'Web search');
    assert.equal(hidden.search,undefined);
    assert.equal(hidden.outputTail,undefined);
    assert.equal(hidden.preview,undefined);
    assert.equal(JSON.stringify(hidden).includes('node 24'),false,'no term of the search leaves through any field');
  }
});

test('a running command whose connection was lost and came back goes on where it was: no rest of a secret, and no word is lost',async()=>{
  const h=harness(),at={projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now};
  const {detail:_detail,preview:_preview,...bare}={...tool,id:`native:${thread}:turn-live:cmd-2`,turnId:'turn-live',nativeItemId:'cmd-2',state:'running'} as unknown as Record<string,unknown>;
  const write=(delta:string)=>h.emit({...at,kind:'output-delta',itemId:'cmd-2',delta});
  h.emit({...at,kind:'entry',entry:bare as unknown as WorkspaceEntry});write('open http://a.example/?q=eyJ and ghp_aB3aB3aB3aB3');
  h.disconnect();const again=await h.service.updates(reader,project,key);write('aB3aB3aB3aB3aB3 http://localhost:3000?a');h.disconnect();write('=1\n');
  const step=(await h.service.updates(reader,project,key,again.cursor)).entries.find(entry=>entry.nativeItemId==='cmd-2');if(step?.kind!=='tool')assert.fail('tool expected');
  assert.equal(step.outputTail,'open http://a.example/?q=eyJ and [redacted] http://localhost:3000?a=1\n');
});
test('a running command keeps the redacted end of its output; reasoning text grows into a readable step',async()=>{
  const h=harness();
  const initial=await h.service.updates(reader,project,key);
  const command:WorkspaceEntry={...tool,id:`native:${thread}:turn-live:cmd-1`,turnId:'turn-live',nativeItemId:'cmd-1',state:'running',detail:undefined as never};
  const {detail:_detail,preview:_preview,...bare}=command as unknown as Record<string,unknown>;
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'entry',entry:bare as unknown as WorkspaceEntry});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'output-delta',itemId:'cmd-1',delta:'line one\nTOKEN=abc'});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'output-delta',itemId:'cmd-1',delta:'123 and sk-live1234567890abcdef ghp_aB3aB3aB3aB3aB3aB3aB3aB3'});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'output-delta',itemId:'cmd-1',delta:'xY9xY9\n'});
  const first=await h.service.updates(reader,project,key,initial.cursor);
  const step=first.entries.find(entry=>entry.nativeItemId==='cmd-1');
  if(step?.kind!=='tool')assert.fail('tool expected');
  assert.match(step.outputTail??'',/line one/);
  assert.equal((step.outputTail??'').includes('abc123'),false,'a secret split across two chunks is still removed');
  assert.equal((step.outputTail??'').includes('sk-live1234567890abcdef'),false);
  assert.doesNotMatch(step.outputTail??'',/aB3|xY9/,'nor the rest of one that was known before it was all there');
  assert.equal(step.state,'running');
  const reasoning:WorkspaceEntry={id:`native:${thread}:turn-live:think-1`,kind:'reasoning',turnId:'turn-live',nativeItemId:'think-1',nativeKind:'reasoning',
    author:{kind:'session',id:sessionId,label:'Agent'},origin:null,occurredAt:null,observedAt:now,freshness:'live',truncated:false,
    source:'none',readable:false,body:'',state:'running',unavailableReason:null};
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'entry',entry:reasoning});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'reasoning-delta',itemId:'think-1',delta:'先读',source:'summary'});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'reasoning-delta',itemId:'think-1',delta:'任务',source:'summary'});
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-live',observedAt:now,kind:'reasoning-delta',itemId:'think-1',delta:'raw words',source:'raw'});
  const second=await h.service.updates(reader,project,key,first.cursor);
  const thought=second.entries.find(entry=>entry.nativeItemId==='think-1');
  if(thought?.kind!=='reasoning')assert.fail('reasoning expected');
  assert.equal(thought.body,'先读任务','summary text accumulates; raw text is not mixed in after a summary began');
  assert.equal(thought.readable,true);
  assert.equal(thought.source,'summary');
  h.service.close();
});

// Item 24: a failed Turn's reason is carried to the reader as the adapter gave it.
test('a failed Turn keeps its reason through the live and page projections',async()=>{
  const h=harness();
  const initial=await h.service.updates(reader,project,key);
  h.emit({projectId:project,sessionId,threadId:thread,turnId:'turn-bad',observedAt:now,kind:'turn',turn:{id:'turn-bad',state:'failed',startedAt:null,completedAt:now,origin:null,
    order:{kind:'turn-boundary',key:`boundary:${thread}:turn-bad:complete`,position:null,generation:null},
    failure:{category:'quota_exhausted',summary:'Model provider quota or balance exhausted',message:'You exceeded your current quota',httpStatus:429,providerCode:'insufficient_quota'}}});
  const live=await h.service.updates(reader,project,key,initial.cursor);
  assert.equal(live.turns[0]?.failure?.category,'quota_exhausted');
  assert.equal(live.turns[0]?.failure?.message,'You exceeded your current quota');
  h.service.close();
});

// Requirement 12 through item 21: the files one Turn changed, with counts and diffs, for a reader who may open the step detail.
test('a Turn’s changes sum the files over its file-change steps and over pages; diffs are original evidence', async()=>{
  const h=harness();
  const step=(n:number,files:NonNullable<Extract<WorkspaceEntry,{kind:'tool'}>['files']>,turnId='turn-run'):WorkspaceEntry=>({...tool,id:`native:${thread}:${turnId}:fc-${n}`,
    turnId,nativeItemId:`fc-${n}`,nativeKind:'fileChange',name:'File change',summary:'Changed',files,
    changeTotals:{files:files.length,added:files.reduce((a,f)=>a+f.added,0),removed:files.reduce((a,f)=>a+f.removed,0)}});
  const entries=[
    step(1,[{path:'a.ts',kind:'update',added:2,removed:1,diff:'@@ -1 +1,2 @@\n+x'}]),
    step(2,[{path:'a.ts',kind:'update',added:1,removed:0,diff:'@@ -9 +9 @@\n+y'},{path:'b.ts',kind:'add',added:3,removed:0,diff:'+1\n+2\n+3'}]),
    step(3,[{path:'elsewhere.ts',kind:'add',added:99,removed:0}],'other-turn'),
    {...tool,id:`native:${thread}:turn-run:cmd`,nativeItemId:'cmd'} as WorkspaceEntry,
  ];
  const asked:Array<{cursor?:string;detail?:boolean}>=[];
  h.runner.workspaceHistory=async(_p,_pr,_s,query)=>{
    asked.push({...(query.cursor?{cursor:query.cursor}:{}),...(query.detail!==undefined?{detail:query.detail}:{})});
    const second=query.cursor==='2';
    return {entries:second?entries.slice(2):entries.slice(0,2),turns:[],nextCursor:second?null:'2',observedAt:now,historyMode:'paginated',
      method:'items',partial:false,limitations:[],unsupportedKinds:[]};
  };
  const changes=await h.service.changes(reader,project,key,'turn-run');
  assert.deepEqual(changes.totals,{files:2,added:6,removed:1});
  assert.deepEqual(changes.files.map(file=>[file.path,file.added,file.removed]),[['a.ts',3,1],['b.ts',3,0]]);
  assert.match(changes.files[0]!.diff??'',/\+x[\s\S]*\+y/,'the two patches to one file are both in its diff');
  assert.equal(changes.scope,'patch-steps');
  assert.ok(changes.limitations.some(text=>text.includes('命令')),'it says shell commands, pulls and merges are not covered');
  assert.equal(changes.truncated,false);
  assert.deepEqual(asked.map(call=>call.detail),[true,true]);
  await assert.rejects(h.service.changes(member,project,key,'turn-run'),(error:{code?:string})=>error.code==='FORBIDDEN');
  const scopedOut:Principal={actorId:'scoped',projectIds:[project],permissions:['session'],sessionIds:[id(999)]};
  await assert.rejects(h.service.changes(scopedOut,project,key,'turn-run'),(error:{code?:string})=>error.code==='FORBIDDEN');
  h.service.close();
});

test('a failed message carries its native category as before, and none of the two codes that say it never began',()=>{
  const failed=(failureCategory:string|null)=>messageEntry({...pg(77,'failed','sender')},null,{state:'failed',failure:'what happened',failureCategory} as SessionMessageProcessing).failureReason;
  assert.equal(failed('quota_exhausted'),'quota_exhausted：what happened');
  for(const own of ['never_started','refused_at_start',null])assert.equal(failed(own),'what happened');
});
