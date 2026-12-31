import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession, type Principal } from '@evoloop/contracts';
import type { UnitOfWork } from '@evoloop/contracts/ports';
import { runningTail } from '@evoloop/adapter-codex-app-server';
import { DomainError } from '@evoloop/contracts/ports';
import type { NativeInputSource } from '@evoloop/contracts/native-input';
import { waitCodeOf, whileReadOnly, type SessionMessageRecord, type SessionMessageProcessing } from '@evoloop/contracts/session-messages';
import type { SessionTarget } from '@evoloop/contracts/session-work';
import type { NativeWorkspacePage, SessionTimelinePage, SessionTurnChanges, WorkspaceFileChange, WorkspaceEntry, WorkspaceLiveRead,
  WorkspaceMessage, WorkspaceOrigin, WorkspaceRuntimeUpdate, WorkspaceTurn, NativeWorkspaceReadOptions } from '@evoloop/contracts/session-timeline';
import { nativeFailureClass, type RuntimeBinding, type RuntimePort } from '@evoloop/contracts/runtime';
import type { DirectInputRecord } from '@evoloop/contracts/direct-input';
import type { SessionObservationService } from '@evoloop/core/session-observation';
import { turnUsageOf } from '@evoloop/core/native-observation';
import type { NativeObservationRecord } from '@evoloop/contracts/native-observation';
import type { GivenPages, TimelineEnricher } from '../chat-media/enrich.js';
import { saidForHelpers } from '../own-sessions/helpers-done.js';

/** A started runner or a separately opened read-only adapter can own these exact reads. */
export interface WorkspaceHistoryOwner {
  workspaceBinding(principal:Principal,projectId:string,sessionId:string):Promise<RuntimeBinding>;
  workspaceHistory(principal:Principal,projectId:string,sessionId:string,options:NativeWorkspaceReadOptions):Promise<NativeWorkspacePage>;
  onWorkspaceUpdate(listener:(event:WorkspaceRuntimeUpdate)=>void):()=>void;
  onWorkspaceDisconnect(listener:(reason:string)=>void):()=>void;
  /** With a binding, the runtime that drives that Session; a routed coordinator's composite has every provider's methods. */
  nativeAdapter(binding?:Pick<RuntimeBinding,'owner'>):Pick<RuntimePort,'readWorkspaceHistory'|'onWorkspaceUpdate'>;
  status(projectId?:string):{available:boolean};
}

type Query = {cursor?:string|undefined; messagesCursor?:string|undefined; limit:number;
  turnId?:string|undefined; itemId?:string|undefined; source?:'native'|'messages'|'both'|undefined;
  /** The commands as they were written as well: asked for by the terminal's list only, never by a request. */
  commandTexts?:true};
type Scope = {projectId:string; key:string; sessionId:string|null; threadId:string|null;
  nativeSessionId:string|null;target:SessionTarget; title:string; binding:RuntimeBinding|null;
  /** The Session's work directory no longer exists, so its native record cannot be opened; saved messages and replies still can. */
  recordGone?:boolean;closed?:boolean};
const GONE_RECORD='工作目录已经不在，原生记录读不到。已保存的消息和回复仍可读。';
/** The runtime reads no native record of a closed Session; say so instead of asking the reader to check a connection. */
const CLOSED_RECORD='会话已经关闭，原生记录读不到。已保存的消息和回复仍可读。';
async function directoryGone(path:string):Promise<boolean>{
  try{return !(await stat(path)).isDirectory()}
  catch(error){const code=(error as NodeJS.ErrnoException).code;return code==='ENOENT'||code==='ENOTDIR'}
}
type LiveEvent = {seq:number; entry?:WorkspaceEntry; turn?:WorkspaceTurn};
type LiveState = {generation:string; seq:number; events:LiveEvent[]; entries:Map<string,WorkspaceEntry>;
  turns:Map<string,WorkspaceTurn>; activeTurnId:string|null; terminalTurns:Set<string>;
  stale:boolean; qualified:boolean; resetReason:string|null};
type InputBinding = {itemId:string|null; ambiguous:boolean; completedAt?:string};
type InputRead = {remaining:number; proofs:Map<string,InputBinding>; limitations:Set<string>};
type DirectInputLookup = Pick<import('@evoloop/adapter-postgres/direct-input').PgDirectInputs,'acceptedForInputs'>;
// The remaining budget is shared by the page and its live projection.
const inputRead=():InputRead=>({remaining:10,proofs:new Map(),limitations:new Set()});
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url');
const decode=(value:string):Record<string,unknown>=>{
  let parsed:unknown;
  try{parsed=JSON.parse(Buffer.from(value,'base64url').toString())}
  catch{throw new DomainError('INVALID_CURSOR','读取位置无效或不属于当前会话。')}
  if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed)||Object.getPrototypeOf(parsed)!==Object.prototype)
    throw new DomainError('INVALID_CURSOR','读取位置无效或不属于当前会话。');
  return parsed as Record<string,unknown>;
};
const givenPages=(value:unknown):GivenPages|undefined=>{
  const {from,at}=(value??{}) as Partial<GivenPages>;
  return Number.isFinite(from)&&Number.isFinite(at)?{from:from!,at:at!}:undefined;
};
const bounded=(text:string,max=16000)=>text.length>max?text.slice(0,max):text;
/** Saved words keep their own time; everything else of a Turn follows the latest words it answers. */
const sentIn=<T extends {sentAt?:string}>(times:ReadonlyMap<string,string>,value:T,turnId:string|null):T=>{
  const at=value.sentAt??(turnId?times.get(turnId):undefined);
  return at?{...value,sentAt:at}:value;
};
const messageState=(state:SessionMessageRecord['state']):WorkspaceMessage['state']=>
  state==='queued'||state==='manual_pending'?'pending':state==='processing'?'running':
  state==='replied'||state==='completed_without_reply'?'completed':state==='failed'?'failed':
  state==='cancelled'?'declined':'unknown';
/** `state` says only completed for both a reply and a finished Turn with no reply; the outcome tells them apart (item 18). */
const outcomeOf=(m:SessionMessageRecord):WorkspaceMessage['outcome']=>
  m.state==='cancelled'?(waitCodeOf(m.blockedReason)==='INTERJECTED'?'interjected':'cancelled'):
  m.state==='replied'||m.state==='completed_without_reply'||m.state==='failed'?m.state:undefined;
const failureText=(p:SessionMessageProcessing|undefined):string|null=>{
  if(!p||p.state!=='failed')return null;
  // A category that is not a native error is our own code: no reader knows it, and the words already say what happened.
  const text=[nativeFailureClass(p.failureCategory)?p.failureCategory:null,p.failure].filter((part):part is string=>!!part).join('：');
  return text?text.slice(0,300):null;
};
export const messageEntry=(m:SessionMessageRecord,turnId:string|null=null,p?:SessionMessageProcessing):WorkspaceMessage=>({
  id:`message:${m.id}`,kind:'message',role:'input',phase:'unknown',body:m.content,
  clientId:null,state:messageState(m.state),turnId,nativeItemId:null,nativeKind:null,
  ...(saidForHelpers(m)?{said:'helpers_done' as const,author:{kind:'system' as const,id:null,label:'服务'}}:{author:{kind:'actor' as const,id:m.senderActorId,label:m.senderActorId}}),
  origin:{kind:'message',id:m.id,taskId:m.context?.taskId??null,taskRevisionId:m.context?.taskRevisionId??null,
    initiatingActorId:saidForHelpers(m)?null:m.senderActorId},occurredAt:m.createdAt,sentAt:m.createdAt,observedAt:m.updatedAt,freshness:'persisted',truncated:false,
  order:{kind:'saved-message',key:`message:${m.id}`,position:null,generation:null},
  ...(m.state==='queued'&&m.blockedReason?{blockedReason:m.blockedReason.slice(0,600),blockedCode:waitCodeOf(m.blockedReason)}:{}),
  ...(m.state==='queued'&&m.retryAt?{retryAt:m.retryAt}:{}),
  ...(outcomeOf(m)?{outcome:outcomeOf(m)!}:{}),
  ...(m.state==='failed'&&failureText(p)?{failureReason:failureText(p)}:{}),
});
/**
 * Each Turn's summary of the files its own file-change steps changed, drawn from the steps in this read. A Turn at the edge of a page that continues may have
 * more steps on the next page, so its summary says `complete: false`; the per-Turn changes read gives the exact numbers.
 */
const withChanges=(turns:WorkspaceTurn[],entries:readonly WorkspaceEntry[],partial:boolean,continues:boolean):WorkspaceTurn[]=>{
  const edge=new Set<string>();
  if(continues){const first=entries[0]?.turnId,last=entries.at(-1)?.turnId;if(first)edge.add(first);if(last)edge.add(last);}
  return turns.map(turn=>{
    let files=0,added=0,removed=0,truncated=false,any=false;
    for(const entry of entries)if(entry.kind==='tool'&&entry.turnId===turn.id&&entry.changeTotals){
      any=true;files+=entry.changeTotals.files;added+=entry.changeTotals.added;removed+=entry.changeTotals.removed;
      truncated=truncated||entry.filesTruncated===true;
    }
    return any?{...turn,changes:{files,added,removed,truncated,complete:!partial&&!edge.has(turn.id)}}:turn;
  });
};
const originOf=(source:NativeInputSource|null):WorkspaceOrigin|null=>source?.kind==='run'?{
  kind:'run',id:source.runId,taskId:source.taskId,taskRevisionId:source.taskRevisionId,initiatingActorId:source.actorId,dispatch:source.dispatch??null
}:source?.kind==='message'?{kind:'message',id:source.messageId,taskId:null,taskRevisionId:null,
  initiatingActorId:source.actorId}:null;
const toolDetailDenied='原始工具详情需要本项目读取与复核权限。';
const LIVE_OUTPUT_CHARS=4000;
/**
 * The client ID a native input carries for its business source. An ordinary message or Run sends its operation ID. A direct
 * idle start (the workbench's "send to an idle Session") saves a message whose ID is the direct input ID and sends that ID as the
 * client ID, while the text marker names the operation: both belong to the same source, so the input is exact only when the
 * client ID is the source's message ID AND the marker names the source's operation.
 */
const clientIdMatches=(raw:WorkspaceMessage,source:NativeInputSource,markerMatches:boolean):boolean=>
  raw.clientId===source.operationId||
  source.kind==='message'&&raw.clientId===source.messageId&&markerMatches;
const exactInput=(raw:WorkspaceEntry,source:NativeInputSource|null):raw is WorkspaceMessage=>{
  if(raw.kind!=='message'||raw.role!=='input'||!source)return false;
  const marker=raw.inputReference;
  const markerMatches=!!marker&&marker.kind==='operation-marker'&&marker.source===source.kind&&
    marker.operationId===source.operationId;
  if(raw.clientId!==null)return clientIdMatches(raw,source,markerMatches)&&(!marker||markerMatches);
  return markerMatches;
};
type InputNoticeReason='unassociated'|'duplicate'|'conflict'|'compacted'|'unchecked'|'multiple-sources';
const nativeInputNotice=(raw:WorkspaceMessage,reason:InputNoticeReason='unassociated'):WorkspaceEntry=>({
  id:raw.id,turnId:raw.turnId,nativeItemId:raw.nativeItemId,nativeKind:raw.nativeKind,
  author:{kind:'native',id:null,label:'原生输入'},origin:null,occurredAt:raw.occurredAt,
  observedAt:raw.observedAt,freshness:raw.freshness,truncated:false,
  ...(raw.order?{order:raw.order}:{}),kind:'notice',
  ...(reason==='unassociated'||reason==='unchecked'?{}:{inputBindingIssue:reason}),
  label:reason==='multiple-sources'?'原生输入对应多个业务来源':reason==='unchecked'?'未核对的原生输入':reason==='duplicate'?'重复的原生输入':reason==='conflict'?'标识冲突的原生输入':reason==='compacted'?'压缩后无法对应的原生输入':'未关联的原生输入',
  body:reason==='multiple-sources'?'同一原生轮次对应多条业务记录，无法核实这条输入的发送者。':reason==='unchecked'?'这条输入的绑定本次未核对，可展开核对。它的来源标记与处理记录一致，这不表示来源不明。':reason==='duplicate'?'此原生输入重复指向同一业务来源；其独立身份未核实。':
    reason==='conflict'?'原生输入的标识互相冲突，无法核实发送者。':reason==='compacted'?'上下文压缩后，此原生输入的业务标记已不在，无法对应到业务发送者；这不表示来源不明，业务消息仍可独立读取。':'未能核实此原生输入的业务发送者。',
  state:raw.state,
});
const inputNoticeReason=(raw:WorkspaceMessage,source:NativeInputSource|null,duplicate=false):'unassociated'|'duplicate'|'conflict'=>{
  if(duplicate)return 'duplicate';
  if(raw.clientId!==null&&raw.inputReference&&source&&
      (!clientIdMatches(raw,source,raw.inputReference.kind==='operation-marker'&&raw.inputReference.source===source.kind&&
        raw.inputReference.operationId===source.operationId)||raw.inputReference.source!==source.kind||
        raw.inputReference.operationId!==source.operationId))return 'conflict';
  return 'unassociated';
};
/** What one Turn's visible entries say about itself: whether native context compaction ran in it, and how many inputs it holds. */
interface TurnContext{compacted:boolean;inputs:number}
const turnContexts=(entries:readonly WorkspaceEntry[]):Map<string,TurnContext>=>{
  const contexts=new Map<string,TurnContext>();
  for(const entry of entries){
    if(!entry.turnId)continue;
    const context=contexts.get(entry.turnId)??{compacted:false,inputs:0};
    if(entry.nativeKind==='contextCompaction')context.compacted=true;
    if(entry.kind==='message'&&entry.role==='input')context.inputs+=1;
    contexts.set(entry.turnId,context);
  }
  return contexts;
};
const runInput=(raw:WorkspaceMessage,source:Extract<NativeInputSource,{kind:'run'}>):WorkspaceMessage=>{
  const {inputReference:_,...publicInput}=raw;
  return {...publicInput,body:'项目派发任务',clientId:null,
    author:{kind:'actor',id:source.actorId,label:source.actorId},origin:originOf(source),truncated:false};
};
const mayReadNative=(principal:Principal,projectId:string,sessionId:string|null):boolean=>
  !!sessionId&&hasPermission(principal,projectId,'session')&&mayAccessSession(principal,projectId,sessionId);
const safeEntry=(entry:WorkspaceEntry,allowDetail:boolean,allowPreview=allowDetail):WorkspaceEntry=>{
  if(entry.kind==='tool'){
    // Provider summaries are bounded public projections; original fields are never copied into the ordinary feed.
    // What a Session searched for or opened is original tool evidence (shown with the redacted terms only to a reader who may open this step's detail,
    // owner-approved 2026-12-15): everyone else sees only that a search happened.
    const generic=entry.search?(entry.search.action==='open_page'?'Open page':entry.search.action==='find_in_page'?'Find in page':'Web search'):null;
    const summary=bounded(!allowPreview&&generic?generic:entry.summary,300).replace(/(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+\S+)/gi,'[redacted]');
    const {detail:originalDetail,preview,commandStart,commandText:_text,commandTextCut:_cut,outputTail,outputTruncated,files,search,...publicTool}=entry;
    // The unified diff of a file change is original tool evidence; the live end of a command's output is shown like the preview.
    const publicFiles=files?.map(file=>{const {diff,diffTruncated,...counts}=file;
      return allowDetail&&diff!==undefined?file:counts;});
    return {...publicTool,origin:null,name:bounded(entry.name,120),summary,detailAvailable:allowDetail&&entry.detailAvailable,
      detailReason:allowDetail?entry.detailReason:toolDetailDenied,
      ...(publicFiles?{files:publicFiles}:{}),
      ...(allowPreview&&search?{search}:{}),
      ...(allowPreview&&outputTail?{outputTail:bounded(outputTail,LIVE_OUTPUT_CHARS),...(outputTruncated?{outputTruncated}:{})}:{}),
      ...(allowPreview&&preview?{preview}:{}),...(allowPreview&&commandStart?{commandStart}:{}),...(allowDetail&&originalDetail?{detail:originalDetail}:{})};
  }
  // Readable reasoning is shown only through project-read timeline reads; it never enters notices or notice packages.
  if(entry.kind==='reasoning')return {...entry,origin:null,body:entry.readable?bounded(entry.body):'',
    truncated:entry.truncated||entry.readable&&entry.body.length>16000};
  if(entry.kind==='message')return entry.role==='assistant'
    ? {...entry,origin:null,body:bounded(entry.body),truncated:entry.truncated||entry.body.length>16000}
    : nativeInputNotice(entry);
  const {imageName,...record}=entry;
  return {...record,origin:null,body:entry.kind==='plan'?bounded(entry.body):'',label:bounded(entry.label,120),
    ...(allowPreview&&imageName?{imageName}:{}),
    truncated:entry.truncated||entry.kind==='plan'&&entry.body.length>16000};
};
export const publicEntry=(entry:WorkspaceEntry,principal:Principal,projectId:string,sessionId:string,commandTexts=false):WorkspaceEntry=>{
  const authorized=mayReadNative(principal,projectId,sessionId);
  const projected=safeEntry(entry,false,authorized);
  if(entry.kind!=='tool'||projected.kind!=='tool')return projected;
  return {...projected,...(commandTexts&&authorized&&entry.commandText?{commandText:entry.commandText,...(entry.commandTextCut?{commandTextCut:true}:{})}:{}),detailAvailable:authorized&&entry.detailAvailable,
    detailReason:authorized?entry.detailReason:toolDetailDenied};
};
const bufferEntry=(entry:WorkspaceEntry):WorkspaceEntry=>{
  if(entry.kind==='message'&&entry.role==='input')
    return {...entry,body:'',origin:null,author:{kind:'native',id:null,label:'原生输入'},truncated:false};
  const projected=safeEntry(entry,false,true);
  // The internal buffer keeps the bounded preview. Each reader is checked again by publicEntry.
  return entry.kind==='tool'&&projected.kind==='tool'
    ? {...projected,detailAvailable:entry.detailAvailable,detailReason:entry.detailReason}:projected;
};
const liveKey=(p:string,s:string,t:string)=>`${p}:${s}:${t}`;
/** Codex reports usage per Thread; its observed per-Turn difference is attached to the matching Turn. An adapter's own
 * per-Turn usage (Claude) is kept as reported. */
const withUsage=(turn:WorkspaceTurn,observation:NativeObservationRecord|null):WorkspaceTurn=>{
  if(turn.usage)return turn;
  const recorded=observation?.turnUsage?.find(entry=>entry.turnId===turn.id);
  if(!recorded)return turn;
  const usage=turnUsageOf(recorded);
  return {...turn,usage:{outputTokens:usage.outputTokens,reasoningOutputTokens:usage.reasoningOutputTokens,source:'codex-token-usage',
    complete:recorded.base!==null}};
};

/** Project reads and exact owned binding checks occur on every request; the buffer grants no authority. */
export class SessionTimelineService {
  private readonly live=new Map<string,LiveState>();
  /** What each running command wrote, as it came. */
  private readonly written=new WeakMap<WorkspaceEntry,string>();
  private readonly waiters=new Map<string,Set<()=>void>>();
  // Only settled evidence is shared across requests, never message text or reader permissions.
  private readonly settledInputBindings=new Map<string,InputBinding>();
  private proofEpoch=0;
  private readonly historyAvailability=new Map<string,boolean>();
  private readonly instance=randomUUID();
  private unsubscribeUpdate:()=>void;
  private unsubscribeDisconnect:()=>void;
  constructor(private readonly deps:{uow:UnitOfWork; observation:SessionObservationService; runner?:WorkspaceHistoryOwner;
    directInputs?:DirectInputLookup; enrich?:TimelineEnricher; /** Only readable until another version is installed. */ readOnly?:boolean}){
    this.unsubscribeUpdate=deps.runner?.onWorkspaceUpdate(event=>this.accept(event))??(()=>{});
    this.unsubscribeDisconnect=deps.runner?.onWorkspaceDisconnect(()=>this.disconnect())??(()=>{});
  }
  close(){this.unsubscribeUpdate();this.unsubscribeDisconnect();for(const key of this.waiters.keys())this.wake(key);
    this.live.clear();this.historyAvailability.clear();this.resetInputProofs()}
  private resetInputProofs(){this.proofEpoch++;this.settledInputBindings.clear()}
  /** The service is stopping: every long poll answers now with what there is, and none waits any more. */
  stopWaiting(){this.waitingStopped=true;for(const key of [...this.waiters.keys()])this.wake(key)}
  private waitingStopped=false;
  private wake(key:string){const listeners=this.waiters.get(key);this.waiters.delete(key);
    for(const listener of listeners??[])listener()}
  private wait(key:string,ms:number):Promise<void>{return new Promise(resolve=>{
    if(this.waitingStopped)return resolve();
    const listeners=this.waiters.get(key)??new Set<()=>void>();this.waiters.set(key,listeners);
    let timer:ReturnType<typeof setTimeout>;
    const done=()=>{clearTimeout(timer);listeners.delete(done);if(!listeners.size)this.waiters.delete(key);resolve()};
    listeners.add(done);timer=setTimeout(done,ms);
  })}
  private state(key:string):LiveState{
    let state=this.live.get(key);
    if(!state){state={generation:`${this.instance}:${randomUUID()}`,seq:0,events:[],entries:new Map(),turns:new Map(),
      activeTurnId:null,terminalTurns:new Set(),stale:false,qualified:false,resetReason:null};this.live.set(key,state);
      while(this.live.size>64)this.live.delete(this.live.keys().next().value!);
    }else{this.live.delete(key);this.live.set(key,state)}
    return state;
  }
  private accept(event:WorkspaceRuntimeUpdate){
    if(!event.projectId||!event.sessionId||!event.threadId)return;
    const key=liveKey(event.projectId,event.sessionId,event.threadId),state=this.state(key);
    if(event.kind==='reset'){
      this.resetInputProofs();
      state.generation=`${this.instance}:${randomUUID()}`;state.seq=0;state.events=[];state.entries.clear();state.turns.clear();
      state.activeTurnId=null;state.terminalTurns.clear();
      state.stale=true;state.qualified=false;state.resetReason=event.reason;this.wake(key);return;
    }
    let entry:WorkspaceEntry|undefined,turn:WorkspaceTurn|undefined;
    if(event.kind==='entry'){
      if(event.entry.turnId!==event.turnId||!event.entry.id||
          !event.entry.nativeItemId&&!event.entry.order?.key)return;
      if(event.entry.nativeKind==='contextCompaction')this.resetInputProofs();
      entry=bufferEntry({...event.entry,freshness:'live'});
      state.entries.delete(entry.id);
      // A change that was given up while it was written: whoever has it hears so, and nobody else is told of it.
      if(!(entry.kind==='tool'&&entry.onlyWritten&&entry.state!=='running'))state.entries.set(entry.id,entry);
    }else if(event.kind==='text-delta'){
      const old=[...state.entries.values()].find(x=>x.turnId===event.turnId&&x.nativeItemId===event.itemId);
      if(old?.kind!=='message'||old.role!=='assistant')return;
      entry={...old,body:bounded(old.body+event.delta),truncated:old.truncated||event.truncated===true||
        old.body.length+event.delta.length>16000,
        observedAt:event.observedAt};state.entries.set(entry.id,entry);
    }else if(event.kind==='output-delta'){
      // A running command's output shows only its end. What it is made from stays beside it, as it was written: a secret cut across two chunks is still caught.
      const old=[...state.entries.values()].find(x=>x.turnId===event.turnId&&x.nativeItemId===event.itemId);
      if(old?.kind!=='tool'||old.nativeKind!=='commandExecution')return;
      const {written,shown,cut}=runningTail(this.written.get(old)??old.outputTail??'',event.delta,LIVE_OUTPUT_CHARS,event.truncated===true);
      entry={...old,outputTail:shown,
        outputTruncated:old.outputTruncated===true||event.truncated===true||cut,state:'running',observedAt:event.observedAt};
      this.written.delete(old);this.written.set(entry,written);
      state.entries.set(entry.id,entry);
    }else if(event.kind==='reasoning-delta'){
      const old=[...state.entries.values()].find(x=>x.turnId===event.turnId&&x.nativeItemId===event.itemId);
      if(old?.kind!=='reasoning')return;
      // Summary text wins over raw text once a summary is streaming; raw text is shown only while no summary has come.
      if(old.source==='summary'&&event.source==='raw')return;
      const body=old.source!==event.source&&old.source!=='none'?'':old.body;
      entry={...old,source:event.source,readable:true,unavailableReason:null,body:bounded(body+event.delta),
        truncated:old.truncated||event.truncated===true||body.length+event.delta.length>16000,state:'running',observedAt:event.observedAt};
      state.entries.set(entry.id,entry);
    }else if(event.kind==='turn'){
      if(event.turn.id!==event.turnId)return;
      turn=event.turn;
      const start=turn.state==='running'&&turn.order?.kind==='turn-boundary'&&
        turn.order.key===`boundary:${event.threadId}:${turn.id}:start`;
      if(start&&state.terminalTurns.has(turn.id))return;
      const terminal=['completed','failed','interrupted','declined'].includes(turn.state)||
        turn.order?.key===`boundary:${event.threadId}:${turn.id}:complete`;
      if(terminal){state.terminalTurns.add(turn.id);
        while(state.terminalTurns.size>128)state.terminalTurns.delete(state.terminalTurns.values().next().value!);
        if(state.activeTurnId===turn.id)state.activeTurnId=null;
      }else if(start)state.activeTurnId=turn.id;
      state.turns.set(turn.id,turn);
    }
    state.stale=false;state.qualified=true;state.seq++;state.events.push({seq:state.seq,...(entry?{entry}:{}),...(turn?{turn}:{})});
    if(state.events.length>256)state.events.shift();
    while(state.entries.size>128)state.entries.delete(state.entries.keys().next().value!);
    while(state.turns.size>64)state.turns.delete(state.turns.keys().next().value!);
    this.wake(key);
  }
  private disconnect(){this.resetInputProofs();for(const [key,state] of this.live){
    state.generation=`${this.instance}:${randomUUID()}`;state.seq=0;state.events=[];state.stale=true;state.qualified=false;
    state.activeTurnId=null;state.terminalTurns.clear();
    state.resetReason='Native connection disconnected';
    for(const [id,entry] of state.entries){
      const stale:WorkspaceEntry={...entry,freshness:'stale'},written=this.written.get(entry);state.entries.set(id,stale);
      if(written!==undefined)this.written.set(stale,written);
    }
    this.wake(key);
  }}
  private async scope(principal:Principal,projectId:string,key:string):Promise<Scope>{
    const snapshot=await this.deps.observation.snapshot(principal,projectId,key);
    if(snapshot.session.key!==key)throw new DomainError('FORBIDDEN','Session key changed');
    const target=snapshot.session.target;
    if(target.kind==='external')return {projectId,key,sessionId:null,threadId:null,nativeSessionId:null,target,
      title:snapshot.session.title,binding:null};
    const session=await this.deps.uow.read(projectId,r=>r.getRuntimeSession(target.sessionId));
    if(!session||session.projectId!==projectId||session.id!==target.sessionId)
      throw new DomainError('FORBIDDEN','Owned Session binding is missing');
    let binding:RuntimeBinding|null=null,recordGone=false;
    if(this.deps.runner&&session.nativeThreadId){
      try{binding=await this.deps.runner.workspaceBinding(principal,projectId,session.id)}
      catch(error){
        // A removed work directory (a finished worktree) is the only refusal that falls back to what evoLoop saved. A directory
        // that is still there but no longer authorized stays refused, and the reader's own access was checked above.
        if(!(error instanceof DomainError&&error.code==='FORBIDDEN')||!await directoryGone(session.cwd))throw error;
        recordGone=true;
      }
      if(binding&&(binding.nativeThreadId!==session.nativeThreadId||binding.nativeSessionId!==session.nativeSessionId))
        throw new DomainError('FORBIDDEN','Native binding changed');
    }
    return {projectId,key,sessionId:session.id,threadId:session.nativeThreadId,nativeSessionId:session.nativeSessionId,
      target,title:snapshot.session.title,binding,recordGone,closed:session.state==='closed'};
  }
  /** What this Session's own runtime supports. A routed composite has Codex's live updates and any runtime's history
   * reader, so asking it would report them for a Claude Session too; an unknown or disabled runtime supports neither. */
  private support(scope:Scope):{history:boolean;live:boolean}{
    if(!this.deps.runner||!scope.binding)return {history:false,live:false};
    try{
      const adapter=this.deps.runner.nativeAdapter(scope.binding);
      return {history:!!adapter.readWorkspaceHistory,live:!!adapter.onWorkspaceUpdate};
    }catch{return {history:false,live:false}}
  }
  private fence(principal:Principal,scope:Scope,mode:string,turnId?:string,itemId?:string){
    return hash([scope.projectId,principal.actorId,[...principal.permissions].sort(),scope.key,scope.sessionId,
      scope.threadId,scope.nativeSessionId,mode,turnId??null,itemId??null]);
  }
  private position(value:string|undefined,fence:string):string|undefined{
    if(!value)return undefined;
    const parsed=decode(value);
    if(parsed.v!==1||parsed.fence!==fence||typeof parsed.position!=='string'||parsed.position.length>4096)
      throw new DomainError('INVALID_CURSOR','读取位置与当前身份、项目、会话或读取范围不符。');
    return parsed.position;
  }
  /** `given`: what the pages read so far have of the published pages, for the next older one (TimelineEnricher). A place given out without it is still good. */
  private token(position:string|null,fence:string,given?:GivenPages){return position?encode({v:1,fence,position,...(given?{given}:{})}):null}
  private mayReadFullNative(principal:Principal,projectId:string,sessionId:string|null):boolean{
    return mayReadNative(principal,projectId,sessionId);
  }
  private liveRead(principal:Principal,scope:Scope,after?:string):WorkspaceLiveRead{
    if(!this.mayReadFullNative(principal,scope.projectId,scope.sessionId)||
      !scope.sessionId||!scope.threadId||!this.deps.runner||!this.support(scope).live)
      return {cursor:'',resetRequired:false,entries:[],turns:[],freshness:'unavailable',activeTurnId:null,
        limitations:[this.mayReadFullNative(principal,scope.projectId,scope.sessionId)?
          'Live native updates unavailable':'完整原生实时记录需要此 Session 的 Session 权限']};
    const state=this.state(liveKey(scope.projectId,scope.sessionId,scope.threadId));
    const fence=this.fence(principal,scope,'live');
    const current=this.token(`${state.generation}|${state.seq}`,fence)!;
    let resetRequired=!after,events=state.events;
    if(after){
      const position=this.position(after,fence)!;const separator=position.lastIndexOf('|');
      const generation=position.slice(0,separator),sequence=Number(position.slice(separator+1));
      if(separator<0||!Number.isSafeInteger(sequence)||sequence<0||generation!==state.generation||
        sequence>state.seq||sequence<(state.events[0]?.seq??state.seq+1)-1)resetRequired=true;
      else {resetRequired=false;events=state.events.filter(x=>x.seq>sequence)};
    }
    const entries=resetRequired?[...state.entries.values()]:[...new Map(events.flatMap(x=>x.entry?[[x.entry.id,x.entry] as const]:[])).values()];
    const turns=resetRequired?[...state.turns.values()]:[...new Map(events.flatMap(x=>x.turn?[[x.turn.id,x.turn] as const]:[])).values()];
    const connected=this.deps.runner.status(scope.projectId).available;
    return {cursor:current,resetRequired,entries,turns,freshness:state.stale?'stale':connected&&state.qualified?'live':'unavailable',
      activeTurnId:connected&&state.qualified&&!state.stale?state.activeTurnId:null,
      limitations:[...(state.resetReason?[state.resetReason]:[]),...(!connected?['Native connection is unavailable']:[]),
        ...(!state.qualified&&!state.stale?['No scoped native update has been observed for this Thread']:[]),
        'Live updates are bounded to this service process']};
  }
  async updates(principal:Principal,projectId:string,key:string,after?:string,waitMs=0):Promise<WorkspaceLiveRead>{
    const scope=await this.scope(principal,projectId,key);
    let view=this.liveRead(principal,scope,after);
    if(after&&!view.resetRequired&&!view.entries.length&&!view.turns.length&&view.freshness!=='stale'&&
        this.support(scope).live&&!!this.deps.runner?.status(projectId).available&&
        waitMs>0&&scope.sessionId&&scope.threadId){
      await this.wait(liveKey(projectId,scope.sessionId,scope.threadId),Math.min(waitMs,20000));
      view=this.liveRead(principal,scope,after);
    }
    const live=await this.decorateLive(principal,scope,view);
    const current=await this.scope(principal,projectId,key);
    if(current.threadId!==scope.threadId||current.nativeSessionId!==scope.nativeSessionId)
      throw new DomainError('FORBIDDEN','Session binding changed during live read');
    return live;
  }
  private async decorateLive(principal:Principal,scope:Scope,live:WorkspaceLiveRead,read:InputRead=inputRead()):Promise<WorkspaceLiveRead>{
    if(!scope.sessionId||!live.entries.length&&!live.turns.length)return live;
    const turns=[...new Set([...live.entries.flatMap(e=>e.turnId?[e.turnId]:[]),...live.turns.map(t=>t.id)])];
    const associations=await this.sources(scope.projectId,scope.sessionId,turns);
    const bindings=await this.inputBindings(principal,scope,live.entries,associations.found,read,live.turns);
    const direct=await this.directBindings(principal,scope,live.entries,read);
    const contexts=turnContexts(live.entries),said=new Map<string,string>();
    const entries=live.entries.map(raw=>{
      const source=raw.turnId?associations.found.get(raw.turnId)??null:null;
      const origin=originOf(source);
      if(raw.kind==='message'&&raw.role==='input'){
        if(raw.turnId&&associations.ambiguous.has(raw.turnId))return nativeInputNotice(raw,'multiple-sources');
        const steer=this.projectDirectInput(principal,scope,raw,source,direct.get(raw.clientId??''));
        if(steer){said.set(steer.id,raw.clientId!);return steer}
        const projected=this.projectInput(raw,source,source?.kind==='message'?associations.messages.get(source.messageId):undefined,
          raw.turnId?bindings.get(raw.turnId):undefined,raw.turnId?contexts.get(raw.turnId):undefined);
        if(projected.kind==='message'&&source?.kind==='message')said.set(projected.id,source.messageId);
        return projected;
      }
      return {...publicEntry(raw,principal,scope.projectId,scope.sessionId!),origin,...(raw.kind==='message'&&raw.role==='assistant'?{
        author:{kind:'session' as const,id:scope.sessionId,label:scope.title}}:{})};
    });
    const observation=await this.turnObservation(scope);
    const times=await this.wordTimes(scope,turns,associations);
    let outEntries:WorkspaceEntry[]=entries,outTurns=live.turns.map(turn=>withUsage({...turn,origin:originOf(associations.found.get(turn.id)??null)},observation));
    if(this.deps.enrich&&this.mayReadFullNative(principal,scope.projectId,scope.sessionId)){
      const more=await this.deps.enrich.enrich({projectId:scope.projectId,sessionId:scope.sessionId,title:scope.title,entries,turns:outTurns,pages:null,said})
        .catch(()=>null);
      if(more){outEntries=more.entries;outTurns=more.turns}
    }
    return {...live,entries:outEntries.map(entry=>sentIn(times,entry,entry.turnId)),turns:outTurns.map(turn=>sentIn(times,turn,turn.id)),
      limitations:[...live.limitations,...read.limitations]};
  }
  /** When the words each Turn answers entered this Session: the saved message that started it, or later words a seat said into it. */
  private async wordTimes(scope:Scope,turnIds:string[],
    associations:{found:ReadonlyMap<string,NativeInputSource>;messages:ReadonlyMap<string,SessionMessageRecord>}):Promise<Map<string,string>>{
    const times=new Map<string,string>();
    for(const [turnId,source] of associations.found){
      const message=source.kind==='message'?associations.messages.get(source.messageId):undefined;
      if(message)times.set(turnId,message.createdAt);
    }
    const sessionId=scope.sessionId;
    if(!sessionId||!turnIds.length)return times;
    const said=await this.deps.uow.read(scope.projectId,async r=>r.seats?.interjectedAt(sessionId,turnIds)??new Map<string,string>());
    for(const [turnId,at] of said){const known=times.get(turnId);if(!known||known<at)times.set(turnId,at)}
    return times;
  }
  /** The Session's saved native observation, read only for its per-Turn usage. */
  private async turnObservation(scope:Scope):Promise<NativeObservationRecord|null>{
    if(!scope.sessionId)return null;
    const record=await this.deps.uow.read(scope.projectId,r=>r.nativeObservation?.get(scope.projectId,scope.sessionId!)??Promise.resolve(null));
    return record&&record.threadId===scope.threadId?record:null;
  }
  private async sources(projectId:string,sessionId:string,turnIds:string[]){
    return this.deps.uow.read(projectId,async r=>{
      const native=r.nativeInputs;
      if(!native)throw new DomainError('CAPABILITY_UNAVAILABLE','Native source storage is unavailable');
      let found=new Map<string,NativeInputSource>(),ambiguous=new Set<string>();
      const readIndividually=async()=>{
        for(const turnId of turnIds)try{
          const source=await native.findSource(projectId,sessionId,turnId);
          if(source)found.set(turnId,source);
        }catch(error){
          if(!(error instanceof DomainError)||error.code!=='INPUT_SOURCE_AMBIGUOUS')throw error;
          ambiguous.add(turnId);
        }
      };
      if(native.findTimelineSources){
        ({found,ambiguous}=await native.findTimelineSources(projectId,sessionId,turnIds));
      }else if(native.findSources)try{
        found=await native.findSources(projectId,sessionId,turnIds);
      }catch(error){
        if(!(error instanceof DomainError)||error.code!=='INPUT_SOURCE_AMBIGUOUS')throw error;
        await readIndividually();
      }else await readIndividually();
      const runs=[...found.values()].filter((source):source is Extract<NativeInputSource,{kind:'run'}>=>source.kind==='run');
      const dispatches=r.sessionLines?.listRunDispatches&&runs.length?await r.sessionLines.listRunDispatches(runs.map(source=>source.runId)):new Map();
      for(const source of runs)source.dispatch=dispatches.get(source.runId)??null;
      const ids=[...found.values()].flatMap(source=>source.kind==='message'?[source.messageId]:[]);
      const messages=r.sessionMessages?.getSessionMessages?await r.sessionMessages.getSessionMessages(ids):
        (await Promise.all(ids.map(id=>r.sessionMessages?.getSessionMessage(id)))).filter((x):x is SessionMessageRecord=>!!x);
      const byId=new Map(messages.map(m=>[m.id,this.asItIs(m)]));
      for(const source of found.values())if(source.kind==='message'){
        const message=byId.get(source.messageId);
        if(!message||message.projectId!==projectId||message.target.kind!=='owned'||message.target.sessionId!==sessionId||
          message.senderActorId!==source.actorId)
          throw new DomainError('INPUT_SOURCE_INVALID','Native message source does not match its saved sender and Session');
      }
      return {found,ambiguous,messages:byId};
    });
  }
  async page(principal:Principal,projectId:string,key:string,query:Query):Promise<SessionTimelinePage>{
    const scope=await this.scope(principal,projectId,key),limit=Math.max(1,Math.min(50,query.limit));
    const inputReading=inputRead();
    const fullNative=this.mayReadFullNative(principal,projectId,scope.sessionId);
    if(query.source==='native'&&!fullNative)
      throw new DomainError('FORBIDDEN','读取完整原生记录需要对此 Session 的 Session 权限。');
    const readNative=query.source!=='messages'&&fullNative,readMessages=query.source!=='native';
    if(!readNative)inputReading.remaining=0;
    const nativeFence=this.fence(principal,scope,'history',query.turnId,query.itemId);
    const messageFence=this.fence(principal,scope,'messages');
    const nativeCursor=readNative?this.position(query.cursor,nativeFence):undefined;
    const messagesCursor=readMessages?this.position(query.messagesCursor,messageFence):undefined;
    const historyKey=scope.sessionId&&scope.threadId?liveKey(projectId,scope.sessionId,scope.threadId):null;
    const support=this.support(scope);
    const now=new Date().toISOString();let native:NativeWorkspacePage|null=null;
    const limitations:string[]=fullNative?[]:['完整原生记录需要此 Session 的 Session 权限'];
    if(!readNative){/* source-specific continuation leaves native history untouched */}
    else if(scope.recordGone)limitations.push(GONE_RECORD);
    else if(scope.sessionId&&scope.threadId&&this.deps.runner){
      try {native=await this.deps.runner.workspaceHistory(principal,projectId,scope.sessionId,{
        ...(nativeCursor?{cursor:nativeCursor}:{}),limit,...(query.turnId?{turnId:query.turnId}:{}),
        ...(query.itemId?{itemId:query.itemId}:{}),...(query.commandTexts?{commandTexts:true}:{})});
        if(historyKey)this.historyAvailability.set(historyKey,true);
      }
      catch(error){if(error instanceof DomainError&&error.code==='FORBIDDEN')throw error;
        if(historyKey)this.historyAvailability.set(historyKey,false);
        limitations.push(scope.closed?CLOSED_RECORD:error instanceof Error?error.message:'Native history unavailable');}
    }else limitations.push('Native history is unsupported for this Session');
    while(this.historyAvailability.size>64)this.historyAvailability.delete(this.historyAvailability.keys().next().value!);
    const turnIds=[...new Set([...(native?.turns.map(t=>t.id)??[]),...(native?.entries.flatMap(e=>e.turnId?[e.turnId]:[])??[])])];
    const associations=scope.sessionId?await this.sources(projectId,scope.sessionId,turnIds):
      {found:new Map<string,NativeInputSource>(),ambiguous:new Set<string>(),messages:new Map<string,SessionMessageRecord>()};
    const batch=this.batchBindings(native,nativeCursor!==undefined,!!(query.turnId||query.itemId),associations.found);
    const bindings=await this.inputBindings(principal,scope,native?.entries??[],associations.found,inputReading,native?.turns??[],batch);
    const direct=await this.directBindings(principal,scope,native?.entries??[],inputReading);
    const page=readMessages?await this.deps.uow.read(projectId,async r=>{
      if(!r.sessionMessages)throw new DomainError('CAPABILITY_UNAVAILABLE','Session message storage unavailable');
      const messages=await r.sessionMessages.listSessionMessages(scope.target,limit,messagesCursor);
      const processing=await r.sessionMessages.listSessionMessageProcessing?.(messages.items.map(m=>m.id))??
        (await Promise.all(messages.items.map(m=>r.sessionMessages!.getSessionMessageProcessing(m.id)))).filter((x):x is SessionMessageProcessing=>!!x);
      return {messages,processing};
    }):{messages:{items:[] as SessionMessageRecord[],nextCursor:null},processing:[] as SessionMessageProcessing[]};
    const processing=new Map(page.processing.map(p=>[p.messageId,p]));
    const displayed=new Set<string>();
    let entries:WorkspaceEntry[]=[],turns:WorkspaceTurn[]=[];
    const said=new Map<string,string>();
    if(native){
      const contexts=turnContexts(native.entries);
      entries=native.entries.flatMap((raw):WorkspaceEntry[]=>{
        const source=raw.turnId?associations.found.get(raw.turnId)??null:null;
        const origin=originOf(source);
        if(raw.kind==='message'&&raw.role==='input'){
          if(raw.turnId&&associations.ambiguous.has(raw.turnId))return [nativeInputNotice(raw,'multiple-sources')];
          const steer=this.projectDirectInput(principal,scope,raw,source,direct.get(raw.clientId??''));
          if(steer){said.set(steer.id,raw.clientId!);return [steer]}
          const projected=this.projectInput(raw,source,
            source?.kind==='message'?associations.messages.get(source.messageId):undefined,
            raw.turnId?bindings.get(raw.turnId):undefined,raw.turnId?contexts.get(raw.turnId):undefined);
          if(projected.kind==='message'&&source?.kind==='message'){displayed.add(source.messageId);said.set(projected.id,source.messageId)}
          return [projected];
        }
        const entry=publicEntry(raw,principal,scope.projectId,scope.sessionId!,query.commandTexts);
        return [{...entry,
          origin,...(entry.kind==='message'&&entry.role==='assistant'?{
            author:{kind:'session' as const,id:scope.sessionId,label:scope.title}}:{})}];
      });
      const observation=await this.turnObservation(scope);
      turns=withChanges(native.turns.map(turn=>withUsage({...turn,origin:originOf(associations.found.get(turn.id)??null)},observation)),
        native.entries,native.partial||false,nativeCursor!==undefined||!!native.nextCursor);
    }else if(readMessages&&(readNative||!scope.threadId||!this.deps.runner?.status(projectId).available||
      !support.history||historyKey&&this.historyAvailability.get(historyKey)===false))
      for(const m of [...page.messages.items].reverse()){
      const p=processing.get(m.id);
      if(p?.response&&p.nativeTurnId)entries.push({...messageEntry(m,p.nativeTurnId),id:`message-response:${m.id}`,
        role:'assistant',body:bounded(p.response),phase:'unknown',state:p.state==='completed'?'completed':'unknown',
        author:{kind:'session',id:scope.sessionId,label:scope.title},occurredAt:p.updatedAt,
        truncated:p.response.length>16000});
    }
    const live=await this.decorateLive(principal,scope,this.liveRead(principal,scope),inputReading);
    const pendingById=new Map<string,WorkspaceMessage>();
    for(const m of page.messages.items)if(!displayed.has(m.id))
      pendingById.set(m.id,messageEntry(this.asItIs(m),processing.get(m.id)?.nativeTurnId??null,processing.get(m.id)));
    for(const [turnId,source] of associations.found)if(source.kind==='message'&&!displayed.has(source.messageId)){
      const message=associations.messages.get(source.messageId);
      if(message)pendingById.set(message.id,messageEntry(message,turnId));
    }
    const times=await this.wordTimes(scope,[...new Set([...entries,...turns.map(turn=>({turnId:turn.id})),...pendingById.values()]
      .flatMap(value=>value.turnId?[value.turnId]:[]))],associations);
    let pending=[...pendingById.values()].map(entry=>sentIn(times,entry,entry.turnId));
    if(this.deps.enrich&&fullNative&&scope.sessionId)pending=await this.deps.enrich.waiting(projectId,scope.sessionId,pending);
    // Recheck project observation and the exact owned binding after asynchronous native and PG reads.
    const current=await this.scope(principal,projectId,key);
    if(current.sessionId!==scope.sessionId||current.threadId!==scope.threadId||
        current.nativeSessionId!==scope.nativeSessionId)
      throw new DomainError('FORBIDDEN','Session binding changed during read');
    // Until it is woven in, the newest page has given none.
    let outEntries=entries,outTurns=turns,given=nativeCursor===undefined?{from:Date.parse(now),at:Date.parse(now)}:givenPages(decode(query.cursor!).given);
    if(this.deps.enrich&&fullNative&&scope.sessionId){
      const more=await this.deps.enrich.enrich({projectId,sessionId:scope.sessionId,title:scope.title,entries,turns,said,
        pages:query.turnId||query.itemId||query.source==='messages'?null:query.cursor?'slice':'latest',
        given,last:!!native&&!native.nextCursor}).catch(()=>null);
      if(more){outEntries=more.entries;outTurns=more.turns;given=more.given}
    }
    return {sessionKey:key,sessionTitle:scope.title,entries:outEntries.map(entry=>sentIn(times,entry,entry.turnId)),pending,
      turns:outTurns.map(turn=>sentIn(times,turn,turn.id)),
      nextCursor:readNative?this.token(native?.nextCursor??null,nativeFence,given):null,
      messagesCursor:readMessages?this.token(page.messages.nextCursor,messageFence):null,
      observedAt:native?.observedAt??now,partial:(readNative&&(!native||native.partial||!!native.nextCursor))||
        (readMessages&&!!page.messages.nextCursor)||(readNative&&inputReading.limitations.size>0),
      limitations:[...limitations,...(native?.limitations??[]),...(readNative?[...inputReading.limitations]:[]),
        ...(scope.target.kind==='external'?['Manual handoff records do not prove native delivery or reading']:[])],
      ...(scope.recordGone?{recordGone:true as const}:{}),
      unsupportedKinds:native?.unsupportedKinds??[],live,
      capabilities:{history:!readNative?!!scope.threadId&&support.history&&
          this.historyAvailability.get(historyKey!)!==false:!!native,
        live:!!scope.threadId&&support.live,
        originalToolDetail:fullNative,
        reason:!readNative||native?null:'Native history unavailable or unsupported'}};
  }
  /**
   * The files one Turn changed through its own file-change steps, per file with added and removed lines and the unified diff (each file's diff cut at 20 KB, the Turn's
   * at 200 KB; `truncated` says so). Only the Turn's own patch steps are read, so changes that came in by a pull or a merge, or that a shell command made, are not in it.
   * The diffs are original tool evidence: reading them needs the same permission as an original tool detail.
   */
  async changes(principal:Principal,projectId:string,key:string,turnId:string):Promise<SessionTurnChanges>{
    const scope=await this.scope(principal,projectId,key);
    if(!scope.sessionId||!scope.threadId||!this.deps.runner||scope.recordGone)
      throw new DomainError('RUNTIME_READ_UNAVAILABLE',scope.recordGone?GONE_RECORD:'Native history unavailable');
    if(!this.mayReadFullNative(principal,projectId,scope.sessionId))
      throw new DomainError('FORBIDDEN','读取这一轮的文件改动需要对此 Session 的 Session 权限。');
    const merged=new Map<string,WorkspaceFileChange>();
    const limitations:string[]=[];
    let cursor:string|undefined,pages=0,truncated=false,complete=false,observedAt=new Date().toISOString();
    do{
      const native=await this.deps.runner.workspaceHistory(principal,projectId,scope.sessionId,
        {turnId,limit:50,detail:true,...(cursor?{cursor}:{})});
      observedAt=native.observedAt;
      for(const entry of native.entries){
        if(entry.turnId!==turnId||entry.kind!=='tool'||!entry.files)continue;
        truncated=truncated||entry.filesTruncated===true;
        for(const file of entry.files){
          const id=file.path??`(protected)#${merged.size}`;
          const old=file.path?merged.get(id):undefined;
          if(!old){merged.set(id,{...file});continue}
          old.added+=file.added;old.removed+=file.removed;old.kind=file.kind;
          if(file.movedTo!==undefined)old.movedTo=file.movedTo;
          if(file.diff!==undefined){
            const joined=`${old.diff??''}${old.diff?'\n':''}${file.diff}`;
            old.diff=bounded(joined,20000);old.diffTruncated=old.diffTruncated===true||file.diffTruncated===true||joined.length>20000;
          }
        }
      }
      limitations.push(...native.limitations.filter(text=>!limitations.includes(text)));
      cursor=native.nextCursor??undefined;pages+=1;complete=!cursor;
    }while(cursor&&pages<20);
    if(!complete)limitations.push('这一轮的步骤太多，只读了前 20 页；文件清单可能不全。');
    const files=[...merged.values()];
    const totals=files.reduce((sum,file)=>({files:sum.files+1,added:sum.added+file.added,removed:sum.removed+file.removed}),{files:0,added:0,removed:0});
    const current=await this.scope(principal,projectId,key);
    if(current.threadId!==scope.threadId||current.nativeSessionId!==scope.nativeSessionId)
      throw new DomainError('FORBIDDEN','Session binding changed during changes read');
    return {sessionKey:key,turnId,files:files.slice(0,200),totals,truncated:truncated||files.length>200||!complete||files.some(file=>file.diffTruncated===true),
      scope:'patch-steps',limitations:[...limitations,'只包含这一轮自己的文件改动步骤；命令（如 sed、git 拉取或合并）带来的改动不在其中。'],observedAt};
  }
  async item(principal:Principal,projectId:string,key:string,turnId:string,itemId:string,
    workerRunId?:string):Promise<WorkspaceEntry>{
    const scope=await this.scope(principal,projectId,key);
    if(!scope.sessionId||!scope.threadId||!this.deps.runner||scope.recordGone)
      throw new DomainError('RUNTIME_READ_UNAVAILABLE',scope.recordGone?GONE_RECORD:'Native Item unavailable');
    const associations=await this.sources(projectId,scope.sessionId,[turnId]);
    const source=associations.found.get(turnId)??null;
    const fullNativeReader=this.mayReadFullNative(principal,projectId,scope.sessionId)&&!workerRunId;
    const worker=!!workerRunId&&source?.kind==='run'&&source.runId===workerRunId;
    const detail=fullNativeReader||worker;
    if(!fullNativeReader&&!worker)
      throw new DomainError('FORBIDDEN','读取完整原生 Item 需要对此 Session 的 Session 权限。');
    if(workerRunId&&!worker)throw new DomainError('FORBIDDEN','Worker Run does not own this Turn');
    const native=await this.deps.runner.workspaceHistory(principal,projectId,scope.sessionId,{turnId,itemId,limit:1,detail});
    const raw=native.entries.find(e=>e.turnId===turnId&&e.nativeItemId===itemId);
    if(!raw)throw new DomainError('NOT_FOUND','Native Item was not found in the exact Turn');
    const direct=await this.directBindings(principal,scope,[raw],inputRead());
    const binding=source&&exactInput(raw,source)
      ? await this.inputBinding(principal,scope,turnId,source,inputRead(),{known:undefined,
        turn:native.turns.find(turn=>turn.id===turnId),exactIds:raw.nativeItemId?new Set([raw.nativeItemId]):undefined,compacted:false}):undefined;
    const current=await this.scope(principal,projectId,key);
    if(current.threadId!==scope.threadId||current.nativeSessionId!==scope.nativeSessionId)
      throw new DomainError('FORBIDDEN','Session binding changed during Item read');
    if(raw.kind==='tool'&&!detail)throw new DomainError('FORBIDDEN','Original tool detail requires project review access');
    const times=await this.wordTimes(scope,[turnId],associations),sent=(entry:WorkspaceEntry)=>sentIn(times,entry,turnId);
    if(raw.kind==='message'&&raw.role==='assistant')return sent({...raw,origin:originOf(source),
      author:{kind:'session',id:scope.sessionId,label:scope.title}});
    if(raw.kind==='message'&&raw.role==='input'&&associations.ambiguous.has(turnId))
      return sent(nativeInputNotice(raw,'multiple-sources'));
    if(raw.kind==='message'&&raw.role==='input')return sent(this.projectDirectInput(principal,scope,raw,source,direct.get(raw.clientId??''))??
      this.projectInput(raw,source,source?.kind==='message'?associations.messages.get(source.messageId):undefined,binding));
    return sent({...safeEntry(raw,detail),origin:originOf(source)});
  }
  private async directBindings(principal:Principal,scope:Scope,entries:WorkspaceEntry[],
    read:InputRead):Promise<Map<string,DirectInputRecord>>{
    if(!scope.sessionId||!this.deps.directInputs)return new Map();
    const ids=[...new Set(entries.flatMap(e=>e.kind==='message'&&e.role==='input'&&e.clientId&&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(e.clientId)?[e.clientId]:[]))];
    const records=await this.deps.directInputs.acceptedForInputs(scope.projectId,scope.sessionId,ids);
    const bound:DirectInputRecord[]=[];
    for(const record of records){
      if(record.nativeItemId){bound.push(record);continue}
      const proof=await this.proveDirectBinding(principal,scope,record,read);
      if(proof.itemId)bound.push({...record,nativeItemId:proof.itemId});
      else read.limitations.add('已接受的即时补充尚未核实唯一原生 Item；原输入 ID 保留。');
    }
    return new Map(bound.map(record=>[record.inputId,record]));
  }
  private async proveDirectBinding(principal:Principal,scope:Scope,record:DirectInputRecord,
    read:InputRead):Promise<InputBinding>{
    const cached=read.proofs.get(`direct:${record.inputId}`);if(cached)return cached;
    const unverified:InputBinding={itemId:null,ambiguous:false};
    if(!scope.sessionId||!this.deps.runner||!record.actualTurnId)return unverified;
    let cursor:string|undefined,itemId:string|null=null,completedAt:string|null=null;
    const seen=new Set<string>();
    while(read.remaining>0){
      read.remaining--;
      let page:NativeWorkspacePage;
      try{page=await this.deps.runner.workspaceHistory(principal,scope.projectId,scope.sessionId,
        {turnId:record.actualTurnId,limit:50,...(cursor?{cursor}:{})})}
      catch(error){if(error instanceof DomainError&&error.code==='FORBIDDEN')throw error;return unverified}
      const turns=page.turns.filter(turn=>turn.id===record.actualTurnId),turn=turns[0];
      if(turns.length!==1||!turn?.completedAt||!['completed','failed','interrupted'].includes(turn.state)||
        completedAt!==null&&completedAt!==turn.completedAt||page.entries.length>50||
        page.entries.some(entry=>entry.turnId!==record.actualTurnId)||
        page.limitations.length||page.unsupportedKinds.length)return unverified;
      completedAt=turn.completedAt;
      for(const entry of page.entries)if(entry.kind==='message'&&entry.role==='input'&&
          entry.clientId===record.inputId&&!entry.inputReference){
        if(!entry.nativeItemId)return unverified;
        if(itemId&&itemId!==entry.nativeItemId)return {itemId:null,ambiguous:true};
        itemId=entry.nativeItemId;
      }
      if(!page.nextCursor){
        const proof=(page.itemEnumerationComplete??!page.partial)?{itemId,ambiguous:false}:unverified;
        read.proofs.set(`direct:${record.inputId}`,proof);return proof;
      }
      if(!page.entries.length||seen.has(page.nextCursor))return unverified;
      seen.add(page.nextCursor);cursor=page.nextCursor;
    }
    return unverified;
  }
  private projectDirectInput(principal:Principal,scope:Scope,raw:WorkspaceMessage,source:NativeInputSource|null,
    record:DirectInputRecord|undefined):WorkspaceMessage|null{
    if(!source||!record||!raw.turnId||!raw.nativeItemId||raw.clientId!==record.inputId||
      record.projectId!==scope.projectId||!isProjectMember(principal,scope.projectId)||
      !hasPermission(principal,scope.projectId,'session')||!mayAccessSession(principal,scope.projectId,scope.sessionId!)||
      record.sessionId!==scope.sessionId||record.actualTurnId!==raw.turnId||
      record.nativeItemId!==raw.nativeItemId||record.source.kind!==source.kind||
      record.source.id!==(source.kind==='run'?source.runId:source.messageId)||
      raw.inputReference)return null;
    const readable=record.actorId===principal.actorId||hasPermission(principal,scope.projectId,'session');
    const {inputReference:_,...publicInput}=raw;
    return {...publicInput,body:readable?bounded(record.content):'已接受的即时补充',sentAt:record.createdAt,
      author:{kind:'actor',id:record.actorId,label:record.actorId},origin:originOf(source),
      truncated:readable&&record.content.length>16000};
  }
  /** Where the service can only be read, nothing is sent again by itself. */
  private asItIs(m:SessionMessageRecord):SessionMessageRecord{
    return this.deps.readOnly?{...m,blockedReason:whileReadOnly(m.blockedReason,true),retryAt:null}:m;
  }
  private projectInput(raw:WorkspaceMessage,source:NativeInputSource|null,message:SessionMessageRecord|undefined,
    binding:InputBinding|undefined,context?:TurnContext):WorkspaceEntry{
    if(!source||!exactInput(raw,source)){
      const reason=inputNoticeReason(raw,source);
      // Without a saved business source the Turn has no message to point to, so the sender really is unverified:
      // keep the plain wording instead of implying a business message exists.
      if(!context?.compacted||!source||reason==='conflict')return nativeInputNotice(raw,reason);
      // Context compaction rewrites native input, so the operation marker may be gone. The Turn itself is still the one
      // the saved business record started: when it holds exactly one input and that input carries no other identity,
      // that input is the business input. Anything less certain says so instead of implying an unknown sender.
      const otherIdentity=raw.clientId!==null&&!clientIdMatches(raw,source,!!raw.inputReference&&raw.inputReference.source===source.kind&&
          raw.inputReference.operationId===source.operationId)||
        !!raw.inputReference&&(raw.inputReference.source!==source.kind||raw.inputReference.operationId!==source.operationId);
      if(context.inputs===1&&!otherIdentity){
        if(source.kind==='run')return runInput(raw,source);
        if(message&&message.id===source.messageId)
          return {...messageEntry(message,raw.turnId),nativeItemId:raw.nativeItemId,nativeKind:raw.nativeKind,
            occurredAt:raw.occurredAt??message.createdAt,observedAt:raw.observedAt,freshness:raw.freshness,
            ...(raw.order?{order:raw.order}:{})};
      }
      return nativeInputNotice(raw,'compacted');
    }
    // The marker and the saved record agree (exactInput held above); what is missing is the proof that this is the Turn's only such Item.
    // That is "not checked this time" (budget spent, Turn still running, history unreadable), not an unverified sender; only a second
    // Item claiming the same source is a duplicate. A missing or contradicting marker never gets here.
    if(binding?.ambiguous||binding?.itemId&&binding.itemId!==raw.nativeItemId)
      return nativeInputNotice(raw,'duplicate');
    const unchecked=!binding?.itemId;
    if(unchecked&&binding?.completedAt)return nativeInputNotice(raw,context?.compacted?'compacted':'unassociated');
    if(unchecked&&(source.kind!=='message'||!raw.nativeItemId||context?.inputs!==1||context.compacted))
      return nativeInputNotice(raw,context?.compacted?'compacted':'unchecked');
    if(source.kind==='run')return runInput(raw,source);
    if(!message||message.id!==source.messageId)
      throw new DomainError('INPUT_SOURCE_INVALID','Native message source does not match its saved message');
    return {...messageEntry(message,raw.turnId),nativeItemId:raw.nativeItemId,nativeKind:raw.nativeKind,
      occurredAt:raw.occurredAt??message.createdAt,observedAt:raw.observedAt,freshness:raw.freshness,
      ...(unchecked?{inputBinding:'unchecked' as const}:{}),
      ...(raw.order?{order:raw.order}:{})};
  }
  private async inputBindings(principal:Principal,scope:Scope,entries:WorkspaceEntry[],
    sources:ReadonlyMap<string,NativeInputSource>,read:InputRead,turns:readonly WorkspaceTurn[],
    batch:ReadonlyMap<string,InputBinding>=new Map()):Promise<Map<string,InputBinding>>{
    const bindings=new Map<string,InputBinding>();
    const byTurn=new Map(turns.map(turn=>[turn.id,turn]));
    const contexts=turnContexts(entries);
    const exactIds=new Map<string,Set<string>>();
    for(const entry of entries){
      const source=entry.turnId?sources.get(entry.turnId):undefined;
      if(!entry.turnId||!entry.nativeItemId||!source||!exactInput(entry,source))continue;
      const ids=exactIds.get(entry.turnId)??new Set<string>();
      ids.add(entry.nativeItemId);exactIds.set(entry.turnId,ids);
    }
    for(const raw of entries){
      const source=raw.turnId?sources.get(raw.turnId):undefined;
      if(raw.turnId&&raw.nativeItemId&&source&&exactInput(raw,source)&&!bindings.has(raw.turnId)){
        // A Turn the page itself holds completely is proven from the page already read; only the rest costs a read each.
        const ids=exactIds.get(raw.turnId);
        const known=batch.get(raw.turnId)??(ids&&ids.size>1?{itemId:null,ambiguous:true}:undefined);
        bindings.set(raw.turnId,await this.inputBinding(principal,scope,raw.turnId,source,read,
          {known,turn:byTurn.get(raw.turnId),exactIds:ids,compacted:contexts.get(raw.turnId)?.compacted}));
      }
    }
    return bindings;
  }
  /**
   * Proofs from the history page already read, so a page full of Turns does not cost one native read per Turn. The page is the thread's
   * Items in canonical order, one Turn's Items contiguous. A Turn is held completely when it is not at an edge the page continues past:
   * the oldest Turn continues when a next cursor exists, the newest when this page was reached by a cursor. Such a Turn that has ended
   * and whose Items were fully listed is proven exactly as a read of that Turn alone would prove it (one exact input, or several). Edge
   * Turns and anything unclear are left to the per-Turn proof (and its budget).
   */
  private batchBindings(native:NativeWorkspacePage|null,reachedByCursor:boolean,targeted:boolean,
    sources:ReadonlyMap<string,NativeInputSource>):Map<string,InputBinding>{
    const result=new Map<string,InputBinding>();
    if(!native||targeted||native.method!=='items'||native.historyMode!=='paginated'||native.limitations.length||
      native.unsupportedKinds.length||!native.entries.length)return result;
    // The last page must say its enumeration is complete, exactly as a read of one Turn must (explicitly incomplete, or partial without
    // evidence, proves nothing); a page that continues is judged by what it holds in full.
    if(!native.nextCursor&&!(native.itemEnumerationComplete??!native.partial))return result;
    const groups:Array<{turnId:string;entries:WorkspaceEntry[]}>=[];
    const seen=new Set<string>();
    for(const entry of native.entries){
      if(!entry.turnId)return result;
      const last=groups.at(-1);
      if(last&&last.turnId===entry.turnId){last.entries.push(entry);continue}
      if(seen.has(entry.turnId))return result;      // not contiguous: the order cannot be trusted for completeness
      seen.add(entry.turnId);groups.push({turnId:entry.turnId,entries:[entry]});
    }
    groups.forEach((group,index)=>{
      if(index===0&&native.nextCursor)return;                  // the oldest Turn may continue on the next page
      if(index===groups.length-1&&reachedByCursor)return;       // the newest Turn may have started on an earlier page
      const source=sources.get(group.turnId);
      const turns=native.turns.filter(turn=>turn.id===group.turnId),turn=turns[0];
      if(!source||turns.length!==1||!turn?.completedAt||!['completed','failed','interrupted'].includes(turn.state))return;
      const exact=group.entries.filter(entry=>exactInput(entry,source));
      if(!exact.length||exact.some(entry=>!entry.nativeItemId))return;
      const ids=new Set(exact.map(entry=>entry.nativeItemId));
      result.set(group.turnId,{itemId:ids.size>1?null:[...ids][0]!,ambiguous:ids.size>1,completedAt:turn.completedAt});
    });
    return result;
  }
  private async inputBinding(principal:Principal,scope:Scope,turnId:string,source:NativeInputSource,
    read:InputRead,observed?:{known:InputBinding|undefined;turn:WorkspaceTurn|undefined;exactIds:Set<string>|undefined;compacted:boolean|undefined}):Promise<InputBinding>{
    const key=JSON.stringify([scope.projectId,scope.sessionId,scope.threadId,scope.nativeSessionId,turnId,source]);
    const saved=this.settledInputBindings.get(key);
    const contradicts=saved&&((observed?.turn?.completedAt&&observed.turn.completedAt!==saved.completedAt)||
      observed?.compacted||saved.itemId!==null&&observed?.exactIds&&
      (observed.exactIds.size!==1||!observed.exactIds.has(saved.itemId)));
    const active=observed?.turn?.state==='running';
    if(contradicts||active){this.settledInputBindings.delete(key);read.proofs.delete(key)}
    const epoch=this.proofEpoch;
    const proof:InputBinding=observed?.known??(active?{itemId:null,ambiguous:false}:
      read.proofs.get(key)??(!contradicts?saved:undefined)??await this.proveInputBinding(principal,scope,turnId,source,read));
    read.proofs.set(key,proof);
    if(proof.completedAt&&!observed?.compacted&&epoch===this.proofEpoch){
      this.settledInputBindings.delete(key);
      this.settledInputBindings.set(key,proof);
      while(this.settledInputBindings.size>4096)this.settledInputBindings.delete(this.settledInputBindings.keys().next().value!);
    }
    if(proof.ambiguous||!proof.completedAt)read.limitations.add(proof.ambiguous?
      '同一原生 Turn 有多个精确匹配的输入 Item，无法核实唯一发送者绑定。':
      '本次读取没能确认部分输入的绑定（这一轮未结束、核对次数用尽或历史读取受限）；它们写作“未核对”，展开可单独核对，业务消息仍可独立读取。');
    return proof;
  }
  private async proveInputBinding(principal:Principal,scope:Scope,turnId:string,source:NativeInputSource,
    read:InputRead):Promise<InputBinding>{
    const unverified:InputBinding={itemId:null,ambiguous:false};
    if(!scope.sessionId||!this.deps.runner)return unverified;
    let cursor:string|undefined,itemId:string|null=null,completedAt:string|null=null;
    const seen=new Set<string>();
    while(read.remaining>0){
      read.remaining--;
      let page:NativeWorkspacePage;
      try{page=await this.deps.runner.workspaceHistory(principal,scope.projectId,scope.sessionId,
        {turnId,limit:50,...(cursor?{cursor}:{})})}
      catch(error){if(error instanceof DomainError&&error.code==='FORBIDDEN')throw error;return unverified}
      // Active or incomplete projections cannot prove a stable unique Item. No timestamp or page-order choice is made.
      const turns=page.turns.filter(turn=>turn.id===turnId),turn=turns[0];
      if(turns.length!==1||!turn?.completedAt||!['completed','failed','interrupted'].includes(turn.state)||
        completedAt!==null&&completedAt!==turn.completedAt||page.entries.length>50||
        page.entries.some(entry=>entry.turnId!==turnId)||page.limitations.length||page.unsupportedKinds.length)return unverified;
      completedAt=turn.completedAt;
      for(const entry of page.entries)if(exactInput(entry,source)){
        if(!entry.nativeItemId)return unverified;
        if(itemId&&itemId!==entry.nativeItemId)return {itemId:null,ambiguous:true,completedAt};
        itemId=entry.nativeItemId;
      }
      if(!page.nextCursor)return (page.itemEnumerationComplete??!page.partial)?{itemId,ambiguous:false,completedAt}:unverified;
      if(!page.entries.length||seen.has(page.nextCursor))return unverified;
      seen.add(page.nextCursor);cursor=page.nextCursor;
    }
    return unverified;
  }
}
