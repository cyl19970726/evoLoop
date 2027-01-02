import { realpathSync } from 'node:fs';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import { COMMAND_TEXT } from '@evoloop/contracts/session-timeline';
import type { WorkspaceEntry, WorkspaceState, WorkspaceTurn, WorkspaceRuntimeUpdate, WorkspaceMessage, WorkspaceFileChange, WorkspaceFileChangeTotals,
  WorkspaceTool, WorkspaceWebSearch, WorkspaceTurnFailure } from '@evoloop/contracts/session-timeline';
import { turnFailure } from './turn-failure.js';
import { inner as writtenIn, withoutTexts } from './command-text.js';
import { patchesOf } from './command-patches.js';
import type { RuntimeBinding } from '@evoloop/contracts/runtime';

const obj=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const str=(v:unknown):string|null=>typeof v==='string'?v:null;
const safe=(v:unknown,max=160):string|null=>{const s=str(v);return s&&s.length<=max&&/^[\p{L}\p{N}][\p{L}\p{N}._:-]*$/u.test(s)?s:null;};
const state=(v:unknown):WorkspaceState=>({inProgress:'running',running:'running',completed:'completed',failed:'failed',interrupted:'interrupted',declined:'declined',pending:'pending'} as Record<string,WorkspaceState>)[str(v)??'']??'unknown';
const iso=(v:unknown,unit:1000|1):string|null=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v*unit<=8.64e15?new Date(v*unit).toISOString():null;
const clipped=(v:unknown,max:number):{value:string;truncated:boolean}=>{
  const bytes=Buffer.from(str(v)??'','utf8');
  const truncated=bytes.length>max;
  // Streaming decode holds an incomplete terminal code point instead of adding U+FFFD.
  return {value:new TextDecoder('utf-8').decode(bytes.subarray(0,max),{stream:truncated}),truncated};
};
const path=(v:unknown,cwd:string):string|null=>{
  const p=str(v);if(!p||p.includes('\0'))return null;
  const target=resolve(cwd,p);const rel=relative(cwd,target);
  if(!rel||rel.startsWith('..'+sep)||rel==='..'||isAbsolute(rel)||rel.length>200)return null;
  // Collapsed summaries use only unambiguous project paths; original paths stay in authorized detail.
  if(rel.split(sep).some(part=>/^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|.*(?:secret|token|credential|private.?key|auth.?key).*)$/i.test(part)))return null;
  return rel;
};
/** Another directory than this one, which may go by two names. */
const elsewhere=(dir:string,other:string):boolean=>{
  const real=(at:string):string=>{try{return realpathSync(at);}catch{return at;}};
  const at=resolve(dir,other);return at!==resolve(dir)&&real(at)!==real(dir);
};
const author=(kind:'native'|'session',binding:RuntimeBinding)=>({kind,id:kind==='session'?binding.sessionId:null,label:kind==='session'?'Agent':'Native input'} as const);
const marker=/^\[evoloop-(run|message)-operation:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\n/;
function inputReference(value:unknown):WorkspaceMessage['inputReference']|undefined{
  if(!Array.isArray(value))return undefined;
  const first=obj(value[0]);
  if(first?.type!=='text'||typeof first.text!=='string')return undefined;
  const match=marker.exec(first.text);
  return match?{kind:'operation-marker',source:match[1] as 'run'|'message',operationId:match[2]!}:undefined;
}
const itemKey=(threadId:string,turnId:string,itemId:string)=>`native:${threadId}:${turnId}:${itemId}`;
const boundaryKey=(threadId:string,turnId:string,phase:'start'|'complete')=>`boundary:${threadId}:${turnId}:${phase}`;
const base=(item:Record<string,unknown>,turnId:string,binding:RuntimeBinding,observedAt:string,occurredAt:string|null):Pick<WorkspaceEntry,'id'|'turnId'|'nativeItemId'|'nativeKind'|'author'|'origin'|'occurredAt'|'observedAt'|'freshness'|'truncated'|'order'>=>({
  id:itemKey(binding.nativeThreadId,turnId,item.id as string),turnId,nativeItemId:item.id as string,nativeKind:item.type as string,
  author:author(item.type==='userMessage'?'native':'session',binding),origin:null,occurredAt,observedAt,freshness:'persisted',truncated:false,
  order:{kind:'native-item',key:itemKey(binding.nativeThreadId,turnId,item.id as string),position:null,generation:null},
});
const detailText=(v:unknown):string|null=>{if(typeof v==='string')return v;const o=obj(v);if(!o)return null;if(Array.isArray(o.content))return o.content.map(x=>str(obj(x)?.text)).filter((x):x is string=>x!==null).join('\n');return null;};
const displayFileName=(value:unknown):string|null=>{
  const name=str(value)?.split(/[\\/]/).at(-1);
  return name&&name!=='.'&&name!=='..'&&!/[\p{Cc}\p{Cf}]/u.test(name)?name:null;
};
const oneLineOf=(text:string):string=>text.replace(/[\s\p{Cc}\p{Cf}]+/gu,' ').trim();
const previewText=(text:string):string=>{
  const oneLine=oneLineOf(text);
  const prefix=Array.from(oneLine.slice(0,224)).slice(0,110).join('');
  return prefix.length<oneLine.length?prefix+'…':prefix;
};
/** What a credential looks like; `gap`: what may stand between any two of its characters. */
const shapes=(gap:''|'\u200b'):Array<[RegExp,string]>=>{
  const g=gap&&`${gap}?`,word=(text:string)=>Array.from(text).join(g)+g,names=['TOKEN','SECRET','PASSWORD','API_KEY','SECRET_ACCESS_KEY'].map(word).join('|');
  return [
    [new RegExp(String.raw`\b(?:${word('sk-')}[A-Za-z0-9_${gap}-]{12,}|${word('Bearer')}[\s${gap}]+[^\s'"\x60]+)|(?:\b[\w${gap}-]{0,200})?(?:${names})=${g}(?:"[^"]*"|'[^']*'|[^\s;&|]+)`,'gi'),'[redacted]'],
    [new RegExp(String.raw`\b(?:${word('ghs_')}[\d${gap}]{1,20}_[\w${gap}-]{10,2000}\.[\w${gap}-]{10,4000}\.[\w${gap}-]{10,}|${word('gh')}[pousr]${g}_${g}(?:[A-Za-z0-9]${g}){20,}|${word('github_pat_')}[\w${gap}]{20,}|${word('A')}(?:${word('KIA')}|${word('SIA')})(?:[0-9A-Z]${g}){16}|${word('xox')}[abeoprs]${g}-[\w${gap}-]{10,}|${word('eyJ')}[\w${gap}-]{10,2000}\.[\w${gap}-]{10,4000}\.[\w${gap}-]{10,})`,'g'),'[redacted]'],
    [new RegExp(String.raw`(${word('://')}[^\s/:@"',]{0,200}:)[^\s/@"',]{1,500}@`,'g'),'$1[redacted]@'],
  ];
};
const PLAIN=shapes(''),LOOSE=shapes('\u200b');
const masked=(text:string,all:typeof PLAIN):string=>all.reduce((left,[shape,instead])=>left.replace(shape,instead),text);
/** What a terminal is told that is a text of its own, the title of a window or where a link goes. */
const TOLD=/(\x1b\])([^\x07\x1b\n]*)(\x07|\x1b\\)/g;
/** Everything nobody sees as one character: what a terminal is told, colors for one, control characters other than blanks. A letter that ends what a terminal is told does not where a credential begins with it.
 * After a letter that is not ASCII what joins or colors it stays, an emoji for one: no credential has such a letter. */
const marked=(text:string):string=>text.replace(TOLD,'\u200b')
  .replace(/(?:(?:\x1b\[|\x9b)[0-?]*[ -/]*|\x1b[ -/]?)(?=sk-|Bearer\s|gh[pousr]_|github_pat_|A[KS]IA|xox[abeoprs]-|eyJ|[\w-]{0,200}(?:TOKEN|SECRET|PASSWORD|API_KEY|SECRET_ACCESS_KEY)=)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b(?:[ -/][0-~]|[78=>McDEH])|[^\P{Cc}\n\r\t]/giu,'\u200b')
  .replace(/[\p{Cf}\p{DI}]+/gu,(run,at:number,whole:string)=>whole.charCodeAt(at-1)>0x7f&&/^[\u200c\u200d\ufe0f]+$/.test(run)?run:'\u200b');
const unhidden=(text:string):string=>marked(text).replaceAll('\u200b','');
/** Credentials that must not reach a page: provider keys, bearer tokens, NAME=value pairs for token/secret/password/API-key names, the tokens of GitHub, AWS and Slack by their shape, JWTs, and the password of an address.
 * What nobody sees may stand before one or in the middle of one; it goes only where one is found. */
export const redactSecrets=(text:string):string=>{
  if(!/[\p{Cf}\p{DI}]|[^\P{Cc}\n\r\t]/u.test(text))return masked(text,PLAIN);
  const told=text.replace(TOLD,(_,start:string,words:string,end:string)=>start+redactSecrets(words)+end),gaps=marked(told),left=masked(gaps,LOOSE);
  return left===gaps?masked(told,PLAIN):left.replaceAll('\u200b','');
};
/** Without the last word, which a cut may have gone through: half a credential has no shape. None is longer than this, or has a letter that is not ASCII. */
const wholeWords=(text:string):string=>{let end=text.length;while(end>0&&text.length-end<8_000&&/[\x21-\x7e\p{Cf}\p{DI}]/u.test(text[end-1]!))end-=1;return text.slice(0,end);};
const LOOKED=20_000;
/** What is shown of a text somebody else wrote: credentials go first, with what nobody sees, and only then it is cut. Lines and tabs stay. */
export const shownText=(text:string,most:number):string=>{
  const plain=unhidden(redactSecrets(text.slice(0,LOOKED))).replace(/\r(?=\n|$)/g,'').replace(/\r/g,' ');
  // No half of a character that takes two places: not every reader takes one.
  return (text.length>LOOKED?wholeWords(plain):plain).slice(0,most).replace(/[\ud800-\udbff]$/,'');
};
/** The lines of a command as they were written, as short as a preview. It always has a line break, so nobody takes it for a line to run. */
const startText=(text:string):string=>{
  const lines=text.split('\n').map(oneLineOf).filter(Boolean).join('\n');
  const prefix=Array.from(lines.slice(0,224)).slice(0,110).join('');
  return prefix.length<lines.length||!prefix.includes('\n')?prefix+'\n…':prefix;
};
/** Without the shell it was handed to, as it was written: a credential in quotes has another shape while those quotes are quoted themselves. */
const innerOf=(command:string):string=>{
  const read=writtenIn(command);
  return read!==command?read:/^(?:\/[\w./-]+\/)?(?:bash|zsh|sh|dash|ksh|fish)\s+-[a-z]*c[a-z]*\s+(['"])([\s\S]*)\1$/.exec(command)?.[2]?.replaceAll("'\\''","'")??command;
};
/** A command as it was written, without the shell the engine handed it to. Credentials and all. */
export const commandWritten=(command:string):string=>innerOf(command.trim());
/** What there is to read of a command, for a list that shows it whole: credentials go before it is cut. */
export function commandText(text:string):{text:string;cut:boolean}{
  const all=shownText(text,Infinity),shown=shownText(all,COMMAND_TEXT);
  return {text:shown,cut:shown.length<all.length||text.length>LOOKED};
}
function toRead(value:unknown):Pick<WorkspaceTool,'commandText'|'commandTextCut'>{
  const {text,cut}=commandText(innerOf(str(value)?.trim()??''));
  return text?{commandText:text,...(cut?{commandTextCut:true}:{})}:{};
}
/** `elsewhere`: it ran in another directory than the one a terminal opens in. A preview that is not the command to run again comes with how the command starts. */
export function commandPreview(value:unknown,elsewhere=false):{preview:string;commandStart?:string}{
  const command=str(value)?.trim()??'';
  const inner=innerOf(command);
  // Display only. No shell expansion or re-tokenization for execution.
  const clean=(text:string):string=>unhidden(redactSecrets(text))
    .replace(/(["'])((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/(?!\/))[^"'\r\n]+)\1/g,
      (_,quote:string,filename:string)=>quote+(displayFileName(filename)??'.')+quote)
    .replace(/(^|[\s"'\x60=(:,<>])((?:file:\/\/)?(?:[A-Za-z]:[\\/]|\/(?!\/))(?:\\ |[^\s"'\x60;&|()<>])+)/g,
      (_,boundary:string,filename:string)=>boundary+(displayFileName(filename)??'.'));
  const short=withoutTexts(command,displayFileName),preview=previewText(clean(short??inner));
  return !elsewhere&&preview===writtenIn(command)?{preview}:{preview,commandStart:startText(clean(inner))};
}
function fileChangePreview(changes:unknown,totals?:WorkspaceFileChangeTotals):string{
  if(!Array.isArray(changes)||!changes.length)return '';
  const names=changes.flatMap(change=>{const name=displayFileName(obj(change)?.path);return name?[name]:[]}).slice(0,2);
  const lines=totals&&(totals.added||totals.removed)?` · +${totals.added} −${totals.removed}`:'';
  return previewText(`${changes.length} 个文件${names.length?` · ${names.join('、')}`:''}${lines}`);
}
const FILE_LIST_LIMIT=200,FILE_DIFF_BYTES=20_000,TURN_DIFF_BYTES=200_000;
const lineCount=(text:string):number=>text===''?0:text.split('\n').length-(text.endsWith('\n')?1:0);
/** Added and removed lines of one file change: all lines for an added or deleted file; `+` and `-` lines of the hunks for an update. */
function diffCounts(kind:WorkspaceFileChange['kind'],diff:string):{added:number;removed:number}{
  if(kind==='add')return {added:lineCount(diff),removed:0};
  if(kind==='delete')return {added:0,removed:lineCount(diff)};
  const hasHunks=/^@@/m.test(diff);
  let inHunk=!hasHunks,added=0,removed=0,seen=0;
  for(const line of diff.split('\n')){
    seen+=1;
    if(line.startsWith('@@')){inHunk=true;continue}
    if(!inHunk)continue;
    // Without hunk headers the leading "---"/"+++" file lines are headers, not content.
    if(!hasHunks&&seen<=3&&(line.startsWith('--- ')||line.startsWith('+++ ')))continue;
    if(line.startsWith('+'))added+=1;else if(line.startsWith('-'))removed+=1;
  }
  return {added,removed};
}
/**
 * The files of a `fileChange` Item, or of the patches in a command (command-patches.ts), with their added and removed line counts. The list stops at 200 files and the diffs (only when `detail`) at 20 KB a file
 * and 200 KB in all; the totals always cover every file, so a cut list still draws a correct summary.
 */
export function mapFileChanges(changes:unknown,cwd:string,detail:boolean):{files:WorkspaceFileChange[];truncated:boolean;totals:WorkspaceFileChangeTotals}{
  const list=Array.isArray(changes)?changes:[];
  const files:WorkspaceFileChange[]=[];
  const totals:WorkspaceFileChangeTotals={files:0,added:0,removed:0};
  let truncated=false,budget=TURN_DIFF_BYTES;
  for(const raw of list){
    const change=obj(raw);if(!change)continue;
    const nativeKind=obj(change.kind),type=str(nativeKind?.type)??str(change.kind);
    const kind:WorkspaceFileChange['kind']=type==='add'||type==='delete'||type==='update'?type:'unknown';
    const diff=str(change.diff)??'';
    const counts=diffCounts(kind,diff);
    totals.files+=1;totals.added+=counts.added;totals.removed+=counts.removed;
    if(files.length>=FILE_LIST_LIMIT){truncated=true;continue}
    const file:WorkspaceFileChange={path:path(change.path,cwd),kind,added:counts.added,removed:counts.removed};
    const moved=str(nativeKind?.move_path);
    if(moved)file.movedTo=path(moved,cwd);
    if(detail&&diff){
      const cut=clipped(diff,Math.max(0,Math.min(FILE_DIFF_BYTES,budget)));
      file.diff=redactSecrets(cut.value);if(cut.truncated)file.diff=wholeWords(file.diff);file.diffTruncated=cut.truncated;
      budget-=Buffer.byteLength(cut.value,'utf8');
      if(cut.truncated)truncated=true;
    }
    files.push(file);
  }
  return {files,truncated,totals};
}
const cleanUrl=(value:unknown):string|null=>{
  const text=str(value);if(!text)return null;
  try{const url=new URL(text);return /^https?:$/.test(url.protocol)?clipped(`${url.origin}${url.pathname}`,300).value:null;}catch{return null;}
};
/** What a native `webSearch` Item searched or opened; the terms are kept (bounded, credentials removed), a URL loses its query string. */
export function mapWebSearch(item:Record<string,unknown>):WorkspaceWebSearch{
  const action=obj(item.action);const type=str(action?.type);
  const text=(value:unknown,max=300):string|null=>{const raw=shownText(str(value)??'',LOOKED).replace(/\s+/gu,' ').trim();return raw?clipped(raw,max).value:null;};
  if(type==='openPage')return {action:'open_page',query:text(item.query),url:cleanUrl(action?.url)};
  if(type==='findInPage')return {action:'find_in_page',query:text(item.query),url:cleanUrl(action?.url),pattern:text(action?.pattern,160)};
  const queries=Array.isArray(action?.queries)?action!.queries.flatMap(q=>{const t=text(q);return t?[t]:[]}).slice(0,5):[];
  const query=text(item.query)??text(action?.query)??queries[0]??null;
  return {action:type==='search'||!type&&query?'search':'other',query,...(queries.length>1?{queries}:{})};
}
function webSearchSummary(search:WorkspaceWebSearch):string{
  if(search.action==='open_page')return `Open page${search.url?` ${search.url}`:''}`;
  if(search.action==='find_in_page')return `Find${search.pattern?` “${search.pattern}”`:''} in ${search.url??'a page'}`;
  return search.query?`Web search: ${search.query}`:'Web search';
}
function positiveDuration(value:unknown):number|null{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;
}
function workspaceDuration(item:Record<string,unknown>,timings?:{startedAtMs?:unknown;completedAtMs?:unknown}):number|null{
  const started=positiveDuration(timings?.startedAtMs??item.startedAtMs);
  const completed=positiveDuration(timings?.completedAtMs??item.completedAtMs);
  return positiveDuration(item.durationMs)??(started!==null&&completed!==null?positiveDuration(completed-started):null);
}
/**
 * When it began: as told, beside the item or on it (what tells of its end often has only the end beside it), but no later than as long before its
 * end as it took: whoever shows it adds that time to this, and where the start was not seen the end is told for it too.
 */
function beganAt(item:Record<string,unknown>,at:unknown,timings?:{startedAtMs?:unknown;completedAtMs?:unknown}):string|null{
  const told=positiveDuration(timings?.startedAtMs)??positiveDuration(item.startedAtMs);
  const ended=positiveDuration(timings?.completedAtMs??item.completedAtMs),took=positiveDuration(item.durationMs);
  const latest=ended!==null&&took!==null&&took<ended?ended-took:null;
  return iso(told!==null&&latest!==null?Math.min(told,latest):told??latest,1)??iso(at,1)??iso(item.completedAtMs,1);
}
const toolDetail=(item:Record<string,unknown>):{input:string|null;output:string|null;error:string|null;resources:string[]}=>{
  switch(item.type){
    case 'commandExecution':return {input:str(item.command),output:str(item.aggregatedOutput),error:null,resources:[]};
    case 'mcpToolCall':return {input:item.arguments==null?null:JSON.stringify(item.arguments),output:item.result==null?null:JSON.stringify(item.result),error:item.error==null?null:str(item.error)??JSON.stringify(item.error),resources:[]};
    case 'dynamicToolCall':return {input:item.arguments==null?null:JSON.stringify(item.arguments),output:Array.isArray(item.contentItems)&&item.contentItems.length?JSON.stringify(item.contentItems):null,error:null,resources:[]};
    case 'fileChange':return {input:Array.isArray(item.changes)&&item.changes.length?JSON.stringify(item.changes):null,output:null,error:null,resources:[]};
    default:return {input:null,output:null,error:null,resources:[]};
  }
};
const texts=(v:unknown):string[]=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'&&x.trim().length>0):[];
/**
 * A Codex reasoning Item: its summary when the model returned one, else readable native reasoning text. Encrypted
 * reasoning has neither, so it stays unreadable with an empty body; nothing is derived from the answer.
 */
function mapReasoning(item:Record<string,unknown>,b:ReturnType<typeof base>,detail:boolean):WorkspaceEntry{
  const summary=texts(item.summary),raw=texts(item.content);
  const source=summary.length?'summary':raw.length?'raw':'none';
  const body=clipped((summary.length?summary:raw).join('\n\n'),detail?1_000_000:16000);
  return {...b,kind:'reasoning',source,readable:source!=='none',body:body.value,truncated:body.truncated,state:'completed',
    unavailableReason:source==='none'?'原生记录没有可读的推理内容（未返回摘要，原始推理已加密或未提供）。':null};
}
export function mapWorkspaceItem(value:unknown,turnId:string,binding:RuntimeBinding,observedAt:string,at?:unknown,detail=false,
  timings?:{startedAtMs?:unknown;completedAtMs?:unknown},commandTexts=false):WorkspaceEntry|null{
  const item=obj(value);if(!item||typeof item.id!=='string'||!item.id||typeof item.type!=='string'||!turnId)return null;
  const b=base(item,turnId,binding,observedAt,beganAt(item,at,timings));
  if(item.type==='hookPrompt')return null;
  if(item.type==='reasoning')return mapReasoning(item,b,detail);
  if(item.type==='userMessage'){
    const reference=inputReference(item.content);
    return {...b,kind:'message',role:'input',phase:'unknown',body:'',clientId:str(item.clientId),state:'completed',
      ...(reference?{inputReference:reference}:{})};
  }
  if(item.type==='agentMessage'){
    const body=clipped(item.text,detail?1_000_000:4096);
    const phase=item.phase==='commentary'||item.phase==='partial_answer'||item.phase==='final_answer'?item.phase:'unknown';
    return {...b,kind:'message',role:'assistant',phase,body:body.value,clientId:null,state:'completed',truncated:body.truncated};
  }
  if(item.type==='plan'){
    const body=clipped(item.text,4096);return {...b,kind:'plan',label:'Plan',body:body.value,state:'completed',truncated:body.truncated};
  }
  if(['commandExecution','mcpToolCall','dynamicToolCall','fileChange','webSearch','collabAgentToolCall','functionCallOutput'].includes(item.type)){
    let name='Tool',summary='Tool activity';let search:WorkspaceWebSearch|undefined;
    if(item.type==='commandExecution'){
      const actions=Array.isArray(item.commandActions)?item.commandActions:[];
      const mapped=actions.slice(0,5).map(a=>{const x=obj(a),target=path(x?.path,binding.cwd);
        if(x?.type==='read')return {name:'Read file',summary:`Read file${target?' '+target:''}`};
        if(x?.type==='listFiles')return {name:'List files',summary:`List files${target?' in '+target:''}`};
        if(x?.type==='search')return {name:'Search',summary:`Search${target?' in '+target:''}`};
        return {name:'Command',summary:'Command'};
      });
      const names=[...new Set(mapped.map(action=>action.name))];
      name=names.length===1?names[0]!:'Command';
      summary=mapped.length?mapped.map(action=>action.summary).join(', '):'Command';
    }else if(item.type==='mcpToolCall'||item.type==='dynamicToolCall'){
      const namespace=safe(item.type==='mcpToolCall'?item.server:item.namespace);const tool=safe(item.tool);
      name=[namespace,tool].filter(Boolean).join('/')||'Tool';summary=name;
    }else if(item.type==='fileChange'){
      name='File change';const paths=Array.isArray(item.changes)?item.changes.map(c=>path(obj(c)?.path,binding.cwd)).filter(Boolean).slice(0,3):[];
      summary=paths.length?`Changed ${paths.join(', ')}`:'File change';
    }else if(item.type==='webSearch'){name='Web search';search=mapWebSearch(item);summary=webSearchSummary(search);}
    else if(item.type==='collabAgentToolCall'){name='Agent collaboration';summary=safe(item.tool)??name;}
    else if(item.type==='functionCallOutput'){name='Tool result';summary=safe(item.name)??name;}
    // Over, whichever way: a command that failed may have patched files before it did.
    const patches=item.type==='commandExecution'&&['completed','failed'].includes(state(item.status))
      ?patchesOf(str(item.command)??'',str(item.aggregatedOutput),resolve(binding.cwd,str(item.cwd)??'')):null;
    const fileChanges=item.type==='fileChange'?mapFileChanges(item.changes,binding.cwd,detail):patches?.changes.length?mapFileChanges(patches.changes,binding.cwd,detail):null;
    const command=item.type==='commandExecution'?commandPreview(item.command,str(item.cwd)!==null&&elsewhere(binding.cwd,item.cwd as string)):null;
    const preview=command?command.preview:item.type==='fileChange'?fileChangePreview(item.changes,fileChanges?.totals):
      item.type==='webSearch'?previewText(search?.query??search?.url??''):
      item.type==='mcpToolCall'||item.type==='dynamicToolCall'||item.type==='collabAgentToolCall'||item.type==='functionCallOutput'
        ? previewText(summary==='Tool'? '':summary) : '';
    const duration=workspaceDuration(item,timings);
    const exit=typeof item.exitCode==='number'&&Number.isSafeInteger(item.exitCode)?item.exitCode:null;
    const outcome=item.type==='dynamicToolCall'&&item.success===false||item.type==='mcpToolCall'&&item.error!=null?'failed':state(item.status);
    const supportedDetail=['commandExecution','mcpToolCall','dynamicToolCall','fileChange'].includes(item.type);
    const original=supportedDetail?toolDetail(item):null;
    const detailAvailable=original!==null&&([original.input,original.output,original.error].some(value=>value!==null&&value.length>0)||original.resources.length>0);
    const detailReason=detailAvailable?null:supportedDetail?'Native source did not provide original tool evidence.':'Original detail is unsupported for this native tool kind.';
    return {...b,kind:'tool',name,summary,state:outcome,durationMs:duration,exitCode:exit,detailAvailable,detailReason,
      ...(preview?{preview}:{}),...(command?.commandStart?{commandStart:command.commandStart}:{}),...(command&&commandTexts?toRead(item.command):{}),...(detailAvailable&&detail?{detail:original!}:{}),
      ...(fileChanges?{files:fileChanges.files,filesTruncated:fileChanges.truncated,changeTotals:fileChanges.totals}:{}),
      ...(patches?.trouble?{patch:patches.trouble}:{}),...(search?{search}:{})};
  }
  if(item.type==='imageView'){
    const imageName=displayFileName(item.path);
    return {...b,kind:'notice',label:'Image',body:'',state:'unknown',...(imageName?{imageName:previewText(imageName)}:{})};
  }
  if(item.type==='imageGeneration'){
    // The words for it are the engine's own: it says `in_progress` here where every other Item says `inProgress`.
    // A picture that is there was drawn, whatever an old record was left saying.
    const kept=[item.savedPath,item.result].some(value=>typeof value==='string'&&value.length>0);
    const drawing=item.status!=='failed'&&kept?'completed':item.status==='in_progress'||item.status==='generating'?'running':state(item.status),failure=obj(item.failure);
    const limited=failure?.type==='usageLimitExceeded';
    return {...b,kind:'notice',label:'Image generation',body:'',state:drawing,
      ...(drawing==='failed'?{drawFailure:{reason:limited?'usage_limit' as const:'unreported' as const,resetsAt:limited?iso(failure.resetsAt,1000):null}}:{})};
  }
  const labels:Record<string,string>={subAgentActivity:'Subagent activity',sleep:'Wait',contextCompaction:'Context compacted',enteredReviewMode:'Review started',exitedReviewMode:'Review ended'};
  return {...b,kind:'notice',label:labels[item.type]??'Unsupported native item',body:'',state:'unknown'};
}
/** Why a Turn failed, from the native `error` of the Turn: classified (quota, authentication, rate limit, connection …), with the native message bounded and stripped of credentials. */
function turnFailureOf(t:Record<string,unknown>,turnState:WorkspaceState,completedAt:string|null):WorkspaceTurnFailure|undefined{
  const error=obj(t.error);
  if(error){
    const classified=turnFailure(error,completedAt?new Date(completedAt):null);
    const message=clipped(shownText(str(error.message)??'',LOOKED).replace(/\s+/gu,' ').trim(),600).value;
    return {category:classified?.category??'native_failure',summary:classified?.summary??'Native turn failed',message:message||null,
      httpStatus:classified?.httpStatus??null,providerCode:classified?.providerCode??null};
  }
  return turnState==='failed'?{category:'unreported',summary:'The native record gives no reason for this failure.',message:null,httpStatus:null,providerCode:null}:undefined;
}
export function mapWorkspaceTurn(value:unknown):WorkspaceTurn|null{
  const t=obj(value);if(typeof t?.id!=='string'||!t.id)return null;
  const turn:WorkspaceTurn={id:t.id,state:state(t.status),startedAt:iso(t.startedAt,1000),completedAt:iso(t.completedAt,1000),origin:null};
  const failure=turnFailureOf(t,turn.state,turn.completedAt);
  if(failure)turn.failure=failure;
  return turn;
}
export const LIVE_TAIL_BYTES=4000;
/** The last `LIVE_TAIL_BYTES` bytes of a command's output, credentials removed, cut at a character boundary. */
export function liveTail(text:string):{value:string;truncated:boolean}{
  const bytes=Buffer.from(redactSecrets(text),'utf8');
  if(bytes.length<=LIVE_TAIL_BYTES)return {value:bytes.toString('utf8'),truncated:false};
  let start=bytes.length-LIVE_TAIL_BYTES;
  while(start<bytes.length&&(bytes[start]!&0xc0)===0x80)start+=1;
  return {value:bytes.subarray(start).toString('utf8'),truncated:true};
}
/** How much of what a command wrote is kept to look for credentials in: more than is shown, or one that lost its beginning would be. */
const WRITTEN=16_000;
/** Where a text ends in what may become a credential: a quoted value that is still open, a word that begins as one does, the password of an address; a port is none. */
const OPEN=/(?:\b[\w\u200b-]{0,200})?(?:TOKEN|SECRET|PASSWORD|API_KEY|SECRET_ACCESS_KEY)=\u200b?(?:"[^"]{0,500}|'[^']{0,500})$/i;
const BEGUN=/(?<![a-z0-9_])(?:s\u200b?k\u200b?-|g\u200b?h\u200b?[pousr]\u200b?_|g\u200b?i\u200b?t\u200b?h\u200b?u\u200b?b\u200b?_\u200b?p\u200b?a\u200b?t\u200b?_|a\u200b?[ks]\u200b?i\u200b?a|x\u200b?o\u200b?x\u200b?[abeoprs]\u200b?-|e\u200b?y\u200b?j).*$|(?<=:\u200b?\/\u200b?\/[^\s/:@"',]{0,200}:)(?!\d{0,5}$)[^\s/@"',]{1,500}$/i;
/**
 * The end of what a command wrote that still runs, as it may be shown, without what a terminal is told. `written` goes with the next piece: that may go on with a credential this one ends in,
 * which is not shown until it is known for one or for none. `lost`: some of the piece did not come.
 */
export const runningTail=(before:string,piece:string,most:number,lost=false):{written:string;shown:string;cut:boolean}=>{
  let written=before+(lost?`${wholeWords(piece)}…`:piece);const over=written.length>WRITTEN;
  if(over){
    // It begins with a line, or with a word where that is too far: the rest of one that was cut would have no shape.
    written=written.slice(-WRITTEN);const line=written.indexOf('\n');
    written=line>=0&&line<8_000?written.slice(line+1):written.replace(/^[\x21-\x7e\p{Cf}\p{DI}]{1,8000}/u,'');
  }
  const seen=marked(written.replace(/(?:\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b\n]{0,500}\x1b?|[ -/])?|\x9b[0-?]*[ -/]*)$/,'')).replace(OPEN,'');
  let last=seen.length;while(last>0&&!/\s/.test(seen[last-1]!))last-=1;
  const plain=masked(seen.slice(0,last)+seen.slice(last).replace(BEGUN,''),LOOSE).replaceAll('\u200b','');
  // As strings of their own: a part of a longer one keeps all of that in memory.
  const own=(text:string):string=>Buffer.from(text,'utf16le').toString('utf16le');
  return {written:own(written),shown:own(plain.slice(-most)),cut:over||plain.length>most};
};
export function mapWorkspaceEvent(method:string,params:unknown,binding:RuntimeBinding,observedAt:string,generation:string|null=null):WorkspaceRuntimeUpdate|null{
  const p=obj(params);if(!p||p.threadId!==binding.nativeThreadId)return null;
  const t=obj(p.turn);const turnId=str(p.turnId)??str(t?.id);
  const envelope={projectId:binding.projectId,sessionId:binding.sessionId,threadId:binding.nativeThreadId,turnId,observedAt};
  if(method==='turn/started'||method==='turn/completed'){
    const turn=mapWorkspaceTurn(t);
    if(turn)turn.order={kind:'turn-boundary',key:boundaryKey(binding.nativeThreadId,turn.id,method==='turn/started'?'start':'complete'),position:null,generation};
    return turn?{...envelope,turnId:turn.id,kind:'turn',turn}:null;
  }
  if(method==='turn/plan/updated'&&turnId){
    const steps=Array.isArray(p.plan)?p.plan:[];
    const lines=steps.slice(0,100).map((value,index)=>{
      const step=obj(value);if(typeof step?.step!=='string')return null;
      const status=['pending','inProgress','completed'].includes(String(step.status))?step.status:'unknown';
      return `${index+1}. [${status}] ${step.step}`;
    }).filter((value):value is string=>value!==null);
    const explanation=typeof p.explanation==='string'?p.explanation:'';
    const body=clipped([explanation,...lines].filter(Boolean).join('\n'),4096);
    const id=`plan:${binding.nativeThreadId}:${turnId}`;
    const entry:WorkspaceEntry={id,turnId,nativeItemId:null,nativeKind:'turnPlanUpdated',author:author('session',binding),origin:null,
      occurredAt:null,observedAt,freshness:'live',truncated:body.truncated||steps.length>100,
      order:{kind:'live-item',key:id,position:null,generation},kind:'plan',label:'Plan',body:body.value,
      state:steps.length>0&&steps.every(value=>obj(value)?.status==='completed')?'completed':'running'};
    return {...envelope,kind:'entry',entry};
  }
  if(method==='item/agentMessage/delta'&&turnId&&typeof p.itemId==='string'&&typeof p.delta==='string'){
    const delta=clipped(p.delta,8192);
    return {...envelope,kind:'text-delta',itemId:p.itemId,delta:delta.value,truncated:delta.truncated};
  }
  if(method==='item/commandExecution/outputDelta'&&turnId&&typeof p.itemId==='string'&&typeof p.delta==='string'){
    const delta=clipped(p.delta,8192);
    return {...envelope,kind:'output-delta',itemId:p.itemId,delta:delta.value,truncated:delta.truncated};
  }
  // The next piece of a summary: what `mapReasoning` puts between two of them once it is over.
  if(method==='item/reasoning/summaryPartAdded'&&turnId&&typeof p.itemId==='string'&&typeof p.summaryIndex==='number'&&p.summaryIndex>0)
    return {...envelope,kind:'reasoning-delta',itemId:p.itemId,delta:'\n\n',source:'summary',truncated:false};
  if((method==='item/reasoning/summaryTextDelta'||method==='item/reasoning/textDelta')&&turnId&&typeof p.itemId==='string'&&typeof p.delta==='string'){
    const delta=clipped(p.delta,8192);
    return {...envelope,kind:'reasoning-delta',itemId:p.itemId,delta:delta.value,
      source:method==='item/reasoning/summaryTextDelta'?'summary':'raw',truncated:delta.truncated};
  }
  if((method==='item/started'||method==='item/completed')&&turnId){
    const entry=mapWorkspaceItem(p.item,turnId,binding,observedAt,p.startedAtMs??p.completedAtMs,false,p);
    if(entry){
      // A live command keeps the end of its output so far; history reads leave it to the original-detail read.
      const rawItem=obj(p.item);
      if(entry.kind==='tool'&&rawItem?.type==='commandExecution'&&typeof rawItem.aggregatedOutput==='string'&&rawItem.aggregatedOutput){
        const tail=liveTail(rawItem.aggregatedOutput);entry.outputTail=tail.value;entry.outputTruncated=tail.truncated;
      }
      entry.freshness='live';entry.order={kind:'live-item',key:entry.id,position:null,generation};
      if(method==='item/started'&&(entry.kind==='tool'||entry.kind==='plan'||entry.kind==='reasoning'||entry.kind==='message'&&entry.role==='assistant'))entry.state='running';
      // A started reasoning Item has no text yet; only its completion says whether anything is readable.
      if(method==='item/started'&&entry.kind==='reasoning'&&!entry.readable)entry.unavailableReason=null;
      return {...envelope,kind:'entry',entry};
    }
  }
  return null;
}
