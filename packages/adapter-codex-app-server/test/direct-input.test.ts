import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import test from 'node:test';
import type {RuntimeBinding,RuntimeSessionSpec} from '@evoloop/contracts/runtime';
import {CodexAppServerAdapter,RuntimeLocalBusyError,RuntimeNotSentError,RuntimeProtocolError,RuntimeServerError,RuntimeUnknownError} from '../src/index.js';

const fixture=resolve(import.meta.dirname,'direct-input-fixture.mjs');
const spec:RuntimeSessionSpec={actorId:'actor',sessionId:'session-1',roleId:'role-1',projectId:'project-1',
  cwd:'/tmp/evoloop-fixture',authorizationScope:'task:109',model:'gpt-6-sol',
  sandbox:'danger-full-access',approvalPolicy:'never'};
async function open(mode:string,timeout=250,expectedVersion='codex-cli 0.166.0-alpha.6',beforeTurn?:ConstructorParameters<typeof CodexAppServerAdapter>[0]['beforeTurn']){
  const adapter=new CodexAppServerAdapter({executable:process.execPath,spawnArgs:[fixture,mode],
    expectedVersion,requestTimeoutMs:timeout,initializationTimeoutMs:5000,...(beforeTurn?{beforeTurn}:{})});
  await adapter.open();
  const binding=await adapter.create(spec);
  return {adapter,binding};
}

test('idle direct input starts once on the owned full-profile Thread and maps native events',async t=>{
  const {adapter,binding}=await open('start');t.after(()=>adapter.close());
  const events:Array<{method:string;sessionId:string;turnId?:string}>=[];
  const delivered=new Promise<void>(resolveEvent=>adapter.onEvent(event=>{
    events.push({method:event.method,sessionId:event.sessionId,turnId:event.turnId});resolveEvent();
  }));
  const turn=await adapter.startOwnedIdleTurn(binding,'new input','start-id');
  await delivered;
  assert.deepEqual({id:turn.id,status:turn.status},{id:'turn-1',status:'inProgress'});
  await assert.rejects(()=>adapter.startOwnedIdleTurn(binding,'new input','start-id'),RuntimeProtocolError);
  assert.deepEqual(events,[{method:'turn/started',sessionId:'session-1',turnId:'turn-1'}]);
});

test('what the model has to know ahead of a Turn goes into the Thread before it, as nobody\'s words; the Turn starts also when it cannot be put there',async t=>{
  const text='你之前开的命令已经停了。',status=async(adapter:CodexAppServerAdapter)=>(await (adapter as unknown as {request(method:string,params:object):Promise<{startCount:number;told:unknown[]}>}).request('fixture/status',{}));
  const asked:string[]=[];
  const {adapter,binding}=await open('start',500,'codex-cli 0.166.0-alpha.6',of=>{asked.push(of.sessionId);return text;});t.after(()=>adapter.close());
  assert.equal((await adapter.startOwnedIdleTurn(binding,'new input','start-id')).id,'turn-1');
  const seen=await status(adapter);assert.deepEqual(asked,['session-1']);assert.equal(seen.startCount,1);
  assert.deepEqual(seen.told,[{threadId:binding.nativeThreadId,starts:0,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]}]);
  for(const [mode,say] of [['start-untold',()=>text],['start-slow-to-tell',()=>text],['start',()=>null],['start',()=>{throw new Error('unreadable');}]] as const){
    const one=await open(mode,250,'codex-cli 0.166.0-alpha.6',say);t.after(()=>one.adapter.close());
    assert.equal((await one.adapter.startOwnedIdleTurn(one.binding,'new input','start-id')).id,'turn-1',mode);
    assert.equal((await status(one.adapter)).startCount,1);
  }
});

test('business Turns can tell the model the project date before sending the original input',async t=>{
  const text='Project date: 2026-12-31';
  const {adapter,binding}=await open('start',500,'codex-cli 0.166.0-alpha.6',async(of,kind)=>{
    assert.equal(of.projectId,spec.projectId);
    assert.equal(kind,'run');
    return text;
  });
  t.after(()=>adapter.close());
  assert.equal((await adapter.startTurn(binding,'new input','start-id')).id,'turn-1');
  const seen=await (adapter as unknown as {request(method:string,params:object):Promise<{told:unknown[]}>}).request('fixture/status',{});
  assert.deepEqual(seen.told,[{threadId:binding.nativeThreadId,starts:0,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]}]);
});

test('steer sends the exact alpha.6 shape and accepts only the expected Turn acknowledgement',async t=>{
  const {adapter,binding}=await open('normal');t.after(()=>adapter.close());
  const events:Array<{method:string;projectId:string;sessionId:string;turnId?:string}>=[];
  const delivered=new Promise<void>(resolveEvent=>adapter.onEvent(event=>{
    events.push({method:event.method,projectId:event.projectId,
      sessionId:event.sessionId,turnId:event.turnId});resolveEvent();
  }));
  assert.deepEqual(await adapter.steerTurn(binding,'turn-1','follow up','steer-id'),{turnId:'turn-1',itemId:null});
  await delivered;
  await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-id'),RuntimeProtocolError);
  assert.deepEqual(events,[{method:'item/started',projectId:'project-1',sessionId:'session-1',turnId:'turn-1'}]);
});

for(const expectedVersion of ['codex-cli 0.166.0-alpha.6','codex-cli 0.167.0-alpha.3.2'] as const)
  test(`steer and clientId readback work on ${expectedVersion}`,async t=>{
    const {adapter,binding}=await open('normal',250,expectedVersion);t.after(()=>adapter.close());
    assert.equal(adapter.capabilities().delivery.midTurnInput,true);
    assert.equal(adapter.capabilities().delivery.idleTurnStart,true);
    assert.deepEqual(await adapter.steerTurn(binding,'turn-1','follow up','steer-id'),
      {turnId:'turn-1',itemId:null});
    const items=(await adapter.listItems(binding,'turn-1')).data as Array<Record<string,unknown>>;
    assert.equal(items.some(item=>item.type==='userMessage'&&item.clientId==='steer-id'),true);
  });

test('steer immediately before a materializing final answer still targets the active Turn',async t=>{
  const {adapter,binding}=await open('before-final');t.after(()=>adapter.close());
  assert.deepEqual(await adapter.steerTurn(binding,'turn-1','follow up','steer-id'),
    {turnId:'turn-1',itemId:null});
  const items=(await adapter.listItems(binding,'turn-1')).data as Array<Record<string,unknown>>;
  assert.equal(items.some(item=>item.type==='agentMessage'&&item.phase==='final_answer'),true);
  assert.equal(items.some(item=>item.type==='userMessage'&&item.clientId==='steer-id'),true);
});

for(const mode of ['idle','wrong-model','foreign-read'] as const)
  test(`steer rejects ${mode} before any native write`,async t=>{
    const {adapter,binding}=await open(mode);t.after(()=>adapter.close());
    await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-id'),error=>
      error instanceof RuntimeProtocolError&&!(error instanceof RuntimeServerError));
  });

for(const mode of ['wrong-turn','settled'] as const)
  test(`steer lets the native runtime reject ${mode}`,async t=>{
    const {adapter,binding}=await open(mode);t.after(()=>adapter.close());
    await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-id'),error=>
      error instanceof RuntimeServerError&&error.code===-32600&&error.steerRejection===null);
  });

test('steer refuses a binding the adapter does not own before any native write',async t=>{
  const {adapter,binding}=await open('normal');t.after(()=>adapter.close());
  await assert.rejects(()=>adapter.steerTurn({...binding,nativeThreadId:'foreign'},'turn-1','follow up','steer-id'),
    error=>error instanceof RuntimeProtocolError&&!(error instanceof RuntimeServerError));
});

for(const [mode,method,invoke] of [
  ['steer-lost','turn/steer',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.steerTurn(b,'turn-1','follow up','steer-id')],
  ['steer-bad-ack','turn/steer',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.steerTurn(b,'turn-1','follow up','steer-id')],
  ['steer-missing-result','turn/steer',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.steerTurn(b,'turn-1','follow up','steer-id')],
  ['start-lost','turn/start',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.startOwnedIdleTurn(b,'new input','start-id')],
  ['start-bad-ack','turn/start',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.startOwnedIdleTurn(b,'new input','start-id')],
  ['start-missing-result','turn/start',(a:CodexAppServerAdapter,b:RuntimeBinding)=>a.startOwnedIdleTurn(b,'new input','start-id')],
] as const)test(`${mode} is unknown and its client ID cannot be replayed`,async t=>{
  const {adapter,binding}=await open(mode,80);t.after(()=>adapter.close());
  await assert.rejects(()=>invoke(adapter,binding),error=>error instanceof RuntimeUnknownError&&error.method===method);
  await assert.rejects(()=>invoke(adapter,binding),RuntimeProtocolError);
});

test('explicit native steer rejection retains category and hides private text',async t=>{
  const {adapter,binding}=await open('steer-reject');t.after(()=>adapter.close());
  await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-id'),error=>
    error instanceof RuntimeServerError&&error.category==='invalid_params'&&!error.message.includes('private'));
});

test('only structured activeTurnNotSteerable is a steer refusal; MisalignmentSteer is not',async t=>{
  for(const [mode,rejection] of [['non-steerable','non_steerable_turn'],['misalignment',null]] as const){
    const {adapter,binding}=await open(mode);
    try{
      await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-id'),error=>
        error instanceof RuntimeServerError&&error.steerRejection===rejection);
    }finally{await adapter.close();}
  }
});

test('a second direct send while one is in flight is a retryable local busy, not a native rejection',async t=>{
  const {adapter,binding}=await open('slow-steer',2000);t.after(()=>adapter.close());
  const first=adapter.steerTurn(binding,'turn-1','follow up','steer-id');
  await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','follow up','steer-2'),error=>
    error instanceof RuntimeLocalBusyError&&error.method==='turn/steer'&&error.notSent===true);
  assert.deepEqual(await first,{turnId:'turn-1',itemId:null});
});

test('capabilitiesFor refuses a binding owned by another runtime',async t=>{
  const {adapter,binding}=await open('normal');t.after(()=>adapter.close());
  assert.throws(()=>adapter.capabilitiesFor({...binding,owner:'evoloop-claude-agent-sdk'} as typeof binding),
    RuntimeProtocolError);
  assert.equal(adapter.capabilitiesFor(binding).delivery.midTurnInput,true);
});

test('a steer accepted before its Turn fails stays a delivery fact, and the failed Turn is not a steer refusal',async t=>{
  const {adapter,binding}=await open('failed-after-steer');t.after(()=>adapter.close());
  assert.deepEqual(await adapter.steerTurn(binding,'turn-1','follow up','steer-id'),
    {turnId:'turn-1',itemId:null},'an acknowledgement without a materialized Item is still accepted');
  const turn=(await adapter.listTurns(binding)).data.find(value=>value.id==='turn-1');
  assert.equal(turn?.status,'failed');
  assert.equal(turn?.error?.category,'native_failure','MisalignmentSteer belongs to the failed Turn, not to the steer request');
});

test('a review ancestor Turn is sent to the native check and classified as non-steerable',async t=>{
  const {adapter,binding}=await open('review-ancestor');t.after(()=>adapter.close());
  await assert.rejects(()=>adapter.steerTurn(binding,'review-turn','follow up','steer-id'),error=>
    error instanceof RuntimeServerError&&error.steerRejection==='non_steerable_turn'&&error.code===-32600);
});

test('images go to the native Turn as localImage items after the text, only where the protocol is reviewed for them',async t=>{
  const {adapter,binding}=await open('image',500,'codex-cli 0.170.0');t.after(()=>adapter.close());
  assert.equal(adapter.capabilities().delivery.imageInput,true);
  await adapter.steerTurn(binding,'turn-1','look','steer-id',{images:['/data/media/shot.png']});
  const status=async()=>(await (adapter as unknown as {request(method:string,params:object):Promise<Record<string,unknown>>}).request('fixture/status',{})).lastInput;
  assert.deepEqual(await status(),[{type:'text',text:'look'},{type:'localImage',path:'/data/media/shot.png'}]);
  await adapter.steerTurn(binding,'turn-1','plain','steer-2');
  assert.deepEqual(await status(),[{type:'text',text:'plain'}]);
});

test('a protocol version that was not reviewed for image input refuses images instead of dropping them',async t=>{
  const {adapter,binding}=await open('image',500,'codex-cli 0.166.0-alpha.6');t.after(()=>adapter.close());
  assert.equal(adapter.capabilities().delivery.imageInput,false);
  await assert.rejects(()=>adapter.steerTurn(binding,'turn-1','look','steer-id',{images:['/data/media/shot.png']}),RuntimeProtocolError);
});

test('a Task Turn carries its pictures as localImage items after the text, and refuses them where image input is not reviewed',async t=>{
  const {adapter,binding}=await open('image',500,'codex-cli 0.170.0');t.after(()=>adapter.close());
  const full={...binding,resumeProfile:{actorId:'actor',model:'gpt-6-sol',sandbox:'danger-full-access' as const,approvalPolicy:'never' as const}};
  (adapter as unknown as {bindings:Map<string,RuntimeBinding>}).bindings.set(full.nativeThreadId,full);
  await adapter.startTurn(full,'task text','task-op',null,{images:['/data/task-images/1-current-home.png']});
  const status=async()=>(await (adapter as unknown as {request(method:string,params:object):Promise<Record<string,unknown>>}).request('fixture/status',{})).lastInput;
  assert.deepEqual(await status(),[{type:'text',text:'task text'},{type:'localImage',path:'/data/task-images/1-current-home.png'}]);
  const old=await open('image',500,'codex-cli 0.166.0-alpha.6');t.after(()=>old.adapter.close());
  const oldFull={...old.binding,resumeProfile:full.resumeProfile};
  (old.adapter as unknown as {bindings:Map<string,RuntimeBinding>}).bindings.set(oldFull.nativeThreadId,oldFull);
  await assert.rejects(()=>old.adapter.startTurn(oldFull,'task text','task-op-2',null,{images:['/x.png']}),RuntimeNotSentError);
});
