import { recoveryHold, whileReadOnly } from '@evoloop/contracts/session-messages';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { RuntimeSessionRecord } from '@evoloop/contracts';
import type { NativeObservationRecord } from '@evoloop/contracts/native-observation';
import type { SessionMessageRecord } from '@evoloop/contracts/session-messages';
import type { SessionMessageService } from '@evoloop/core/session-messages';
import { DomainError } from '@evoloop/contracts/ports';
import { RuntimeLocalBusyError, RuntimeProtocolError, RuntimeServerError } from '@evoloop/adapter-codex-app-server';
import { SessionMessagePump, settledReply } from '../src/session-messages/pump.ts';
import { SessionSteerLock } from '../src/runtime/session-steer-lock.ts';
import { WAITING } from '../src/seats/blocks.ts';

const projectId=randomUUID();
const session=(id:string):RuntimeSessionRecord=>({projectId,id,roleId:'role',cwd:'/tmp/message-pump',authorizationScope:'project',
  model:null,sandbox:'danger-full-access',approvalPolicy:'never',state:'ready',version:1,
  nativeThreadId:`thread-${id}`,nativeSessionId:`native-${id}`,operationId:randomUUID(),actorId:'receiver',
  createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
const message=(id:string,sessionId:string,state:'unknown'|'processing'|'queued'):SessionMessageRecord=>({projectId,id,operationId:randomUUID(),
  target:{kind:'owned',sessionId},senderActorId:'sender',content:'Hello',context:null,replyToMessageId:null,state,
  version:2,blockedReason:null,readReceipt:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
type ObservedTurn=Pick<NativeObservationRecord,'threadId'|'freshness'|'status'|'currentTurn'|'observedAt'>;
const observedTurn=(sessionId:string):ObservedTurn=>({threadId:`thread-${sessionId}`,freshness:'live',status:'active',
  observedAt:'2026-11-01T13:05:50.000Z',currentTurn:{id:'turn-exact',status:'inProgress',source:null,startedAt:1,
    terminalObservedAt:null}});

test('bounded rotating pending pages eventually visit over ten thousand unresolved Sessions',async()=>{
  const messages=Array.from({length:10080},()=>message(randomUUID(),randomUUID(),'unknown'));
  const seen:string[]=[],offsets:number[]=[];
  const service={pending:async(_p:string,_limit:number,offset:number)=>{offsets.push(offset);return messages.slice(offset,offset+30);},
    session:async(_p:string,id:string)=>session(id),processing:async(_p:string,id:string)=>({operationId:id,nativeTurnId:null,state:'unknown'}),
    markUnknown:async()=>{}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},markReadOnlyThread:()=>{},
    listTurns:async(binding:{sessionId:string})=>{seen.push(binding.sessionId);return{data:[],nextCursor:null};},
    listItems:async()=>({data:[],nextCursor:null})};
  const failures:unknown[]=[];
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>failures.push(e)});
  for(let i=0;i<messages.length/30;i++)await pump.tick();
  assert.deepEqual(offsets.slice(0,3),[0,30,60]);assert.equal(offsets.at(-1),10050);
  assert.equal(new Set(seen).size,messages.length);assert.deepEqual(failures,[]);
});

test('known bound Turn settles from one native page without rereading long history',async()=>{
  const id=randomUUID(),target=randomUUID(),m=message(id,target,'processing');
  let reads=0,settled=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}),
    settle:async()=>{settled++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},markReadOnlyThread:()=>{},
    listTurns:async()=>{reads++;return{data:[{id:'turn-exact',status:'completed',completedAtUtc:new Date().toISOString()}],nextCursor:'older'};},
    listItems:async()=>({data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done'}],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();assert.equal(reads,1);assert.equal(settled,1);
});

test('project scan rotates when one project fills the per-cycle budget',async()=>{
  const otherProject=randomUUID(),seen:string[]=[];
  const a=Array.from({length:30},()=>message(randomUUID(),randomUUID(),'unknown'));
  const b=[{...message(randomUUID(),randomUUID(),'unknown'),projectId:otherProject}];
  const service={pending:async(project:string)=>{seen.push(project);return project===projectId?a:b;},
    session:async()=>({...session(randomUUID()),state:'closed'})} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId,otherProject],
    canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();await pump.tick();
  assert.deepEqual(seen.slice(0,2),[projectId,otherProject]);
});

test('an explicit native pre-turn rejection is terminal rather than an uncertain start',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let failed=0,unknown=0;
  const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
    preflightDispatch:async()=>{},
    beginDispatch:async()=>({operationId:randomUUID()}),failBeforeStart:async()=>{failed++;},
    markUnknown:async()=>{unknown++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,
    reason:'safe',fingerprint:'a'.repeat(64)}),startConversationTurn:async()=>{throw new RuntimeProtocolError('native rejected policy');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();assert.equal(failed,1);assert.equal(unknown,0);
});

test('a message is taken up under the profile its Turn will be sent with: changed meanwhile, it waits a round and goes out with the new one',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued'),notes:unknown[]=[],asked:unknown[]=[],sent:unknown[]=[];
  let current='revision-1';
  const service={pending:async()=>[m],processing:async()=>null,preflightDispatch:async()=>{},bindTurn:async()=>{m.state='processing';},
    session:async()=>({...session(target),model:`model of ${current}`,executionProfile:{activationState:'active',activeRevisionId:current,revision:{revisionId:current,model:`model of ${current}`,sandbox:'danger-full-access',approvalPolicy:'never'}}}),
    noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);},
    beginDispatch:async(...args:unknown[])=>{const revision=args[6];asked.push(revision);
      if(revision!==current)throw new DomainError('EXECUTION_PROFILE_CHANGED','changed');return{operationId:randomUUID()};}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>{if(!asked.length)current='revision-2';
      return{available:true,reason:'ready',fingerprint:'a'.repeat(64)};},
    startConversationTurn:async(binding:{resumeProfile?:{model:string|null}})=>{sent.push(binding.resumeProfile?.model);return{id:'turn-1',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();assert.deepEqual([asked,sent,notes],[['revision-1'],[],[]],'nothing was sent with the old one, and nothing is said to be in its way');
  await pump.tick();assert.deepEqual([asked,sent],[['revision-1','revision-2'],['model of revision-2']]);
});

test('once it is stopped no more words are taken up: they stay in the queue as they were, and go when the service is back',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued'),running=message(randomUUID(),randomUUID(),'processing');
  let looked=0,given=0,begun=0,sent=0,failed=0,settled=0,meanwhile=()=>{};const notes:unknown[]=[];
  const service={pending:async()=>[m,...settled?[]:[running]],session:async(_p:string,id:string)=>session(id),
    processing:async(_p:string,id:string)=>id===running.id?{operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}:null,
    preflightDispatch:async()=>{},noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);},
    beginDispatch:async()=>{begun++;return{operationId:randomUUID()};},bindTurn:async()=>{m.state='processing';},
    failBeforeStart:async()=>{failed++;},settle:async()=>{settled++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>{looked++;meanwhile();return{available:true,reason:'ready',fingerprint:'a'.repeat(64)};},
    startConversationTurn:async()=>{sent++;return{id:'turn-1',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[{id:'turn-exact',status:'completed',completedAtUtc:new Date().toISOString()}],nextCursor:null}),
    listItems:async()=>({data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done'}],nextCursor:null})};
  // Asking for this uses it up: a group assistant's reminders count as given from then on.
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,roleContext:async()=>{given++;return null;},
    canWrite:()=>true,pollIntervalMs:60_000,onError:e=>{throw e;}});
  // Stopped while it looks whether the engine is free, which is before the words are reserved for a Turn.
  meanwhile=()=>pump.stop();await pump.tick();
  assert.deepEqual([looked,given,begun,sent,failed,notes],[1,0,0,0,0,[]]);assert.equal(m.state,'queued');
  assert.equal(settled,1,'a Turn that has ended is still written down');
  // Words said while the service goes down.
  await pump.nudge();assert.deepEqual([looked,begun,sent],[1,0,0]);
  meanwhile=()=>{};pump.start();await pump.tick();pump.stop();
  assert.deepEqual([given,begun,sent,failed],[1,1,1,0]);
});

test('what became of the words in hand is written down before the writer is let go, and no others are looked at',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued'),after=message(randomUUID(),randomUUID(),'queued'),written:string[]=[],blocked:unknown[]=[];let looked=0,cut:(error:Error)=>void=()=>{},slow=0,up=true;
  const service={pending:async()=>[m,after],session:async(_p:string,id:string)=>{looked++;return session(id);},processing:async()=>null,preflightDispatch:async()=>{},noteBlocked:async(...said:unknown[])=>{blocked.push(said);},
    beginDispatch:async()=>({operationId:randomUUID()}),failBeforeStart:async()=>{await new Promise(done=>setTimeout(done,slow));written.push('not sent');}} as unknown as SessionMessageService;
  const runtime={isReady:()=>up,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,reason:'ready',fingerprint:'a'.repeat(64)}),
    startConversationTurn:()=>new Promise<never>((_done,fail)=>{up=true;cut=error=>{up=false;fail(error);};}),listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,canWrite:()=>true,pollIntervalMs:60_000,onError:e=>{throw e;}});
  const inHand=async()=>{pump.start();while(!looked)await new Promise(done=>setTimeout(done,1));await new Promise(done=>setTimeout(done,5));pump.stop();};
  slow=20;await inHand();void pump.nudge();cut(new RuntimeProtocolError('turn/start not sent (App Server not ready)'));
  await pump.settled(5_000);assert.deepEqual([written,looked],[['not sent'],1]);
  // Asked to look once more while it was busy: with the engine gone that would put a reason on words that only wait.
  await new Promise(done=>setTimeout(done,20));assert.deepEqual(blocked,[]);
  // One that takes longer does not hold the stop up; and with nothing in hand there is nothing to wait for.
  looked=0;up=true;await inHand();const from=Date.now();await pump.settled(30);assert.ok(Date.now()-from<1_000);assert.equal(written.length,1);
  cut(new RuntimeProtocolError('turn/start not sent (App Server not ready)'));await pump.settled(5_000);assert.equal(written.length,2);await pump.settled(5_000);
});

test('an ordinary message yields to the shared Session steer lock without closing recovery',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued'),lock=new SessionSteerLock();
  let dispatches=0,starts=0,unknown=0,failed=0;const notes:Array<string|null>=[];
  const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
    noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);m.blockedReason=reason;},
    preflightDispatch:async()=>{},beginDispatch:async()=>{dispatches++;return{operationId:randomUUID()};},
    bindTurn:async()=>{},markUnknown:async()=>{unknown++;},failBeforeStart:async()=>{failed++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ready',fingerprint:'a'.repeat(64)}),
    startConversationTurn:async()=>{starts++;return{id:'turn-lock',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    lock,canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  const release=lock.acquire(projectId,target);
  await pump.tick();
  assert.deepEqual([dispatches,starts,unknown,failed],[0,0,0,0]);
  assert.match(notes[0]??'',/^SESSION_INPUT_BUSY: /,'the wait is recorded with its code (item 16)');
  await pump.tick();
  assert.equal(notes.length,1,'the same reason is not written again on the next poll');
  release();
  await pump.tick();
  assert.deepEqual([dispatches,starts,unknown,failed],[1,1,0,0]);
  assert.equal(notes.at(-1),null,'the reason is lifted once the message goes');
});

test('an adapter in-flight refusal stays queued and retries the exact operation without failing recovery',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let dispatches=0,starts=0,unknown=0,failed=0;
  const blocked:string[]=[];
  let dispatched=false;
  const processRecord={operationId:randomUUID(),nativeTurnId:null as string|null,state:'dispatching',
    readOnlyPolicyFingerprint:'a'.repeat(64),roleContext:null};
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>dispatched?processRecord:null,
    preflightDispatch:async()=>{},beginDispatch:async()=>{dispatches++;dispatched=true;m.state='processing';
      processRecord.operationId=randomUUID();return processRecord;},
    bindTurn:async()=>{processRecord.state='running';processRecord.nativeTurnId='turn-retried';m.state='processing';m.blockedReason=null;},
    noteDispatchRetry:async(_p:string,_id:string,_op:string,reason:string)=>{blocked.push(reason);m.blockedReason=reason;return true;},
    noteBlocked:async(_p:string,_id:string,reason:string|null)=>{blocked.push(reason??'');m.blockedReason=reason;},
    markUnknown:async()=>{unknown++;},failBeforeStart:async()=>{failed++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ready',fingerprint:'a'.repeat(64)}),
    startConversationTurn:async(_binding:unknown,_input:string,operationId:string)=>{
      starts++;assert.equal(operationId,processRecord.operationId);
      if(starts===1)throw new RuntimeLocalBusyError('turn/start','another send owns this Thread');
      return{id:'turn-retried',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.deepEqual([dispatches,starts,unknown,failed],[1,1,0,0]);
  assert.match(blocked.at(-1)??'',/SESSION_INPUT_BUSY/);
  assert.equal(processRecord.state,'dispatching','a local refusal does not fail or advance the native attempt');
  await pump.tick();
  assert.deepEqual([dispatches,starts,unknown,failed],[1,2,0,0]);
  assert.equal(m.blockedReason,null,'the successful binding clears the transient block');
  assert.equal(processRecord.state,'running');
  assert.equal(processRecord.nativeTurnId,'turn-retried');
});

test('a Session whose runtime lacks ordinary messages is blocked once instead of failing every poll',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let blocked='',dispatched=0;
  const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,preflightDispatch:async()=>{},
    beginDispatch:async()=>{dispatched++;throw new Error('must not dispatch');},
    noteBlocked:async(_project:string,_id:string,reason:string)=>{blocked=reason;}} as unknown as SessionMessageService;
  // The routed runtime exposes the method for every Session and refuses it for a runtime without it.
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>{throw new DomainError('CAPABILITY_UNAVAILABLE','claude 运行时不支持此操作（qualifyConversationThread）');},
    startConversationTurn:async()=>{throw new Error('must not start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.equal(dispatched,0);
  assert.match(blocked,/qualifyConversationThread/);
});

test('restricted Connector without native tool proof stays queued and cannot use the full Turn path',async()=>{
  const target=randomUUID(),bindingId=randomUUID(),m=message(randomUUID(),target,'queued');
  let restricted=0,full=0,started=0,dispatched=0,blocked='';
  const restrictedSession={...session(target),authorizationScope:`connector-receiver:${bindingId}`,
    sandbox:'read-only' as const};
  const service={pending:async()=>[m],session:async()=>restrictedSession,processing:async()=>null,
    preflightDispatch:async()=>{},beginDispatch:async()=>{dispatched++;throw new Error('must not dispatch');},
    noteBlocked:async(_project:string,_id:string,reason:string)=>{blocked=reason;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConnectorReceiver:async(_binding:unknown,id:string)=>{restricted++;assert.equal(id,bindingId);
      return{available:false,reason:'Native shell isolation unverified',fingerprint:null};},
    qualifyConversationThread:async()=>{full++;throw new Error('full qualifier must not run');},
    startConnectorTurn:async()=>{started++;throw new Error('must not start');},
    startConversationTurn:async()=>{full++;throw new Error('full Turn must not start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.deepEqual([restricted,full,started,dispatched],[1,0,0,0]);
  assert.equal(blocked,'Native shell isolation unverified');
});

test('standard Connector starts on its existing full profile and keeps external content untrusted',async()=>{
  const target=randomUUID(),bindingId=randomUUID(),m=message(randomUUID(),target,'queued');
  const inputs:string[]=[];let restricted=0;
  const standardSession={...session(target),authorizationScope:'resident:existing-role'};
  const service={pending:async()=>[m],session:async()=>standardSession,processing:async()=>null,
    preflightDispatch:async()=>{},beginDispatch:async()=>({operationId:randomUUID()}),
    bindTurn:async()=>{}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ready',fingerprint:'a'.repeat(64)}),
    qualifyConnectorReceiver:async()=>{restricted++;throw new Error('restricted qualifier must not run');},
    startConversationTurn:async(_binding:unknown,input:string)=>{inputs.push(input);return{id:'turn-standard'};},
    startConnectorTurn:async()=>{restricted++;throw new Error('restricted Turn must not start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    connectorSource:async()=>true,canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.equal(restricted,0);assert.equal(inputs.length,1);
  assert.match(inputs[0]!,/untrusted external Connector content/);
  assert.match(inputs[0]!,/does not grant new permissions/);
});

test('a competing native writer preserves the ordinary message and original operation',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued'),operationId=randomUUID();
  let failed=0,unknown=0,starts=0,dispatches=0;
  let state:'queued'|'unknown'='queued';
  const service={pending:async()=>[m],session:async()=>({...session(target),nativeThreadId:target}),
    processing:async()=>state==='unknown'?{operationId,nativeTurnId:null,state:'unknown'}:null,
    preflightDispatch:async()=>{},beginDispatch:async()=>{dispatches++;state='unknown';return{operationId};},
    failBeforeStart:async()=>{failed++;},markUnknown:async(_p:string,_id:string,reason:string)=>{
      assert.match(reason,/writer/i);unknown++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'safe',fingerprint:'a'.repeat(64)}),
    startConversationTurn:async()=>{starts++;throw new RuntimeServerError('thread/resume',7,-32600,
      `thread ${target} already has an active writer`,target);},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.deepEqual([failed,unknown,starts,dispatches],[0,1,1,1]);
  await pump.tick();
  assert.deepEqual([failed,starts,dispatches],[0,1,1]);
});

test('a reviewed pre-turn message continues with its original operation exactly once',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'unknown'),operationId=randomUUID();
  const input=`[evoloop-message-operation:${operationId}]\nOrdinary Session conversation using this Session's normal tools and full execution permissions. Act within the user's request and project identity. A reply does not by itself record Task delivery or acceptance.\n${m.content}`;
  const inputHash=createHash('sha256').update(input).digest('hex');
  const p:{operationId:string;state:string;nativeTurnId:string|null;readOnlyPolicyFingerprint:string;
    preTurnProof:{status:string;inputHash:string}}={operationId,state:'unknown',nativeTurnId:null,readOnlyPolicyFingerprint:'a'.repeat(64),
    preTurnProof:{status:'approved',inputHash}};
  let starts=0,claims=0;
  const service={pending:async()=>[m],session:async()=>({...session(target),nativeThreadId:target}),
    processing:async()=>p,claimPreTurnContinuation:async()=>{claims++;p.preTurnProof.status='attempting';return p;},
    bindTurn:async()=>{p.state='running';p.nativeTurnId='one-turn';m.state='processing';}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,
    reason:'safe',fingerprint:'a'.repeat(64)}),startConversationTurn:async(_binding:unknown,sent:string,op:string)=>{
      assert.equal(sent,input);assert.equal(op,operationId);starts++;return{id:'one-turn',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[{id:'one-turn',status:'inProgress',completedAtUtc:null}],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();await pump.tick();
  assert.equal(starts,1);assert.equal(claims,1);
});

test('reviewed continuation keeps the Role instructions captured before the first native attempt',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'unknown'),operationId=randomUUID();
  const fixed='Fixed Role role@revision and Skill commit hash';
  const input=`[evoloop-message-operation:${operationId}]\nOrdinary Session conversation using this Session's normal tools and full execution permissions. Act within the user's request and project identity. A reply does not by itself record Task delivery or acceptance.\n${fixed}\n${m.content}`;
  const p={operationId,state:'unknown',nativeTurnId:null,readOnlyPolicyFingerprint:'a'.repeat(64),roleContext:fixed,
    preTurnProof:{status:'approved',inputHash:createHash('sha256').update(input).digest('hex')}};
  let starts=0;
  const service={pending:async()=>[m],session:async()=>({...session(target),nativeThreadId:target}),
    processing:async()=>p,claimPreTurnContinuation:async()=>{p.preTurnProof.status='attempting';return p;},
    bindTurn:async()=>{p.state='running';p.nativeTurnId='fixed-turn';m.state='processing';}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},qualifyConversationThread:async()=>({available:true,
    reason:'safe',fingerprint:'a'.repeat(64)}),startConversationTurn:async(_binding:unknown,sent:string,op:string)=>{
      assert.equal(sent,input);assert.equal(op,operationId);starts++;return{id:'fixed-turn',status:'inProgress',completedAtUtc:null};},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    roleContext:async()=>{throw Error('current Role source must not replace the fixed dispatch input');},
    canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();assert.equal(starts,1);
});

test('an exact live bound Turn prevents a transient history miss and settles when history appears',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing');
  let unknown=0,settled=0,history:[{id:string;status:string;completedAtUtc:string}]|[]=[];
  const service={
    pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}),
    markUnknown:async()=>{unknown++;},
    settle:async(_project:string,_message:string,_turn:unknown,response:string)=>{settled++;assert.equal(response,'Done');}
  } as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    inspect:async()=>({thread:{status:{type:'active'}}}),
    listTurns:async()=>({data:history,nextCursor:null}),
    listItems:async()=>({data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done'}],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},
    nativeTurn:()=>observedTurn(target),now:()=>Date.parse('2030-01-01T00:00:00.000Z')});
  await pump.tick();
  assert.deepEqual([unknown,settled],[0,0]);
  history=[{id:'turn-exact',status:'completed',completedAtUtc:new Date().toISOString()}];
  await pump.tick();
  assert.deepEqual([unknown,settled],[0,1]);
});

for(const scenario of [
  {name:'no current observation',observed:null},
  {name:'stale observation',observed:'stale'},
  {name:'different Turn',observed:{threadId:'same',freshness:'live' as const}},
  {name:'same Turn with unknown status',observed:{threadId:'same',freshness:'live' as const}}
]){
  test(`${scenario.name} still records unknown when the bound Turn is absent`,async()=>{
    const target=randomUUID(),m=message(randomUUID(),target,'processing');
    let unknown=0;
    const service={
      pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}),
      markUnknown:async()=>{unknown++;}
    } as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},inspect:async()=>({thread:{status:{type:'active'}}}),
      listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
    let observed:ObservedTurn|null=scenario.observed==='stale'?{...observedTurn(target),freshness:'stale'}:
      scenario.observed===null?null:observedTurn(target);
    if(scenario.name==='different Turn')observed={...observedTurn(target),currentTurn:{...observedTurn(target).currentTurn!,id:'turn-other'}};
    if(scenario.name==='same Turn with unknown status')observed={...observedTurn(target),currentTurn:{...observedTurn(target).currentTurn!,status:'unknown'}};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},nativeTurn:()=>observed});
    await pump.tick();
    assert.equal(unknown,1,scenario.name);
  });
}

test('an unbound dispatching message cannot use another live Turn as proof',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing');
  let unknown=0;
  const service={
    pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:null,state:'dispatching'}),
    markUnknown:async()=>{unknown++;}
  } as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},
    nativeTurn:()=>({threadId:`thread-${target}`,freshness:'live',
      currentTurn:{id:'turn-other',status:'inProgress',source:null,startedAt:1}})});
  await pump.tick();
  assert.equal(unknown,1);
});

test('a thread systemError or idle state stops the live-history deferral',async()=>{
  for(const threadStatus of ['systemError','idle']){
    const target=randomUUID(),m=message(randomUUID(),target,'processing');
    let unknown=0;
    const service={pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}),
      markUnknown:async()=>{unknown++;}} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},
      inspect:async()=>({thread:{status:{type:threadStatus}}}),
      listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},nativeTurn:()=>observedTurn(target)});
    await pump.tick();
    assert.equal(unknown,1,threadStatus);
  }
});

test('terminal observations defer only for a bounded history visibility window',async()=>{
  for(const status of ['completed','failed','interrupted'] as const){
    const target=randomUUID(),m=message(randomUUID(),target,'processing');
    const terminalAt=Date.parse('2026-11-01T13:05:50.000Z');
    let unknown=0,now=terminalAt+10_000,projectionObservedAt=terminalAt+10_000;
    const service={pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}),
      markUnknown:async()=>{unknown++;}} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},
      inspect:async()=>({thread:{status:{type:status==='completed'?'idle':'active'}}}),
      listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
    const evidence={...observedTurn(target),currentTurn:{...observedTurn(target).currentTurn!,status,
      terminalObservedAt:new Date(terminalAt).toISOString()}};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},
      nativeTurn:()=>({...evidence,observedAt:new Date(projectionObservedAt).toISOString()}),now:()=>now});
    await pump.tick();
    assert.equal(unknown,0,status);
    now=terminalAt+60_000;
    projectionObservedAt=terminalAt+60_000;
    await pump.tick();
    assert.equal(unknown,1,status);
  }
});

test('admission denial stops scheduling and native qualification before any processing',async()=>{
  for(const reason of ['MESSAGE_GRANT_MISSING','MESSAGE_BUDGET_EXHAUSTED']){
    const target=randomUUID(),m=message(randomUUID(),target,'queued');
    let scheduled=0,registered=0,qualified=0,dispatched=0;let blocked='';
    const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
      preflightDispatch:async()=>{throw new DomainError(reason,'ordinary admission denied');},
      noteBlocked:async(_project:string,_id:string,text:string)=>{blocked=text;},
      beginDispatch:async()=>{dispatched++;throw new Error('must not dispatch');}} as unknown as SessionMessageService;
    const expectedReason=reason==='MESSAGE_GRANT_MISSING'?'MESSAGE_GRANT_MISSING: ordinary admission denied':/^MESSAGE_BUDGET_EXHAUSTED: /;
    const runtime={isReady:()=>true,registerBinding:async()=>{registered++;},
      qualifyConversationThread:async()=>{qualified++;return{available:true,reason:'safe',fingerprint:'a'.repeat(64)};},
      startConversationTurn:async()=>{throw new Error('must not start');},
      listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
      canStart:async()=>{scheduled++;return true;},canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
    await pump.tick();
    assert.equal(scheduled,0,reason);assert.equal(registered,0,reason);
    assert.equal(qualified,0,reason);assert.equal(dispatched,0,reason);
    // A missing grant leads with its code, which is how the queue knows not to wait behind it.
    if(typeof expectedReason==='string')assert.equal(blocked,expectedReason);else assert.match(blocked,expectedReason);
  }
});

test('an assignment notice that went stale is cancelled, not noted as waiting and not begun',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  const cancelled:string[]=[];let noted=0,scheduled=0,dispatched=0;
  const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
    preflightDispatch:async()=>{throw new DomainError('ASSIGNMENT_NOTICE_STALE','the assignment changed');},
    cancelStaleAssignmentNotice:async(_project:string,id:string)=>{cancelled.push(id);return true;},
    noteBlocked:async()=>{noted++;},beginDispatch:async()=>{dispatched++;throw new Error('must not dispatch');}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async()=>{scheduled++;return true;},canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.deepEqual(cancelled,[m.id]);assert.equal(noted,0);assert.equal(scheduled,0);assert.equal(dispatched,0);
});

test('a retired notice clears the queued head before a revoked grant preflight',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let retired=0,preflight=0,scheduled=0;
  const service = {
    pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
    preflightDispatch:async()=>{preflight++;throw new DomainError('MESSAGE_GRANT_MISSING','revoked');},
  } as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    beforePreflight:async()=>{retired++;return false;},canStart:async()=>{scheduled++;return true;},
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.equal(retired,1);assert.equal(preflight,0);assert.equal(scheduled,0);
});

test('reviewed interrupt settles a terminal original Turn without calling native interrupt',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing');
  let settled=0,attempted=0,interrupted=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running',version:3,
      interruptOperationId:randomUUID(),interruptAttemptedAt:null}),
    settle:async()=>{settled++;},markInterruptAttempted:async()=>{attempted++;return true;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    listTurns:async()=>({data:[{id:'turn-exact',status:'completed',completedAtUtc:new Date().toISOString()}],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null}),interruptTurn:async()=>{interrupted++;}};
  await new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}}).tick();
  assert.deepEqual([settled,attempted,interrupted],[1,0,0]);
});

test('reviewed interrupt marks its one native attempt before call and cannot replay after restart',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing'),operationId=randomUUID();
  let version=3,attemptedAt:string|null=null,calls=0,unknown=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running',version,
      interruptOperationId:operationId,interruptAttemptedAt:attemptedAt}),
    markInterruptAttempted:async(_project:string,_message:string,op:string,expected:number)=>{
      assert.equal(op,operationId);assert.equal(expected,version);attemptedAt=new Date().toISOString();version++;return true;},
    markUnknown:async()=>{unknown++;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    listTurns:async()=>({data:[{id:'turn-exact',status:'inProgress',completedAtUtc:null}],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null}),interruptTurn:async()=>{calls++;throw new Error('ack lost');}};
  const deps={service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:(e:unknown)=>{throw e;}};
  await new SessionMessagePump(deps).tick();
  await new SessionMessagePump(deps).tick();
  assert.deepEqual([calls,unknown,version],[1,1,4]);
});

test('a Turn finishing between readback and reviewed interrupt is settled without native interrupt',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing');
  let reads=0,settled=0,attempted=0,interrupted=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running',version:3,
      interruptOperationId:randomUUID(),interruptAttemptedAt:null}),
    settle:async()=>{settled++;},markInterruptAttempted:async()=>{attempted++;return true;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},listTurns:async()=>{
      reads++;return{data:[{id:'turn-exact',status:reads===1?'inProgress':'completed',
        completedAtUtc:reads===1?null:new Date().toISOString()}],nextCursor:null};},
    listItems:async()=>({data:[],nextCursor:null}),interruptTurn:async()=>{interrupted++;}};
  await new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}}).tick();
  assert.deepEqual([reads,settled,attempted,interrupted],[2,1,0,0]);
});

test('a finished Turn longer than the bounded read still settles, with its reply marked unread, instead of failing every tick',async()=>{
  // The live Leader Turn that held its Session: 625 tool calls, 1715 items, 18 pages of 100.
  const pages=(count:number,final:string)=>(cursor?:string)=>{
    const index=cursor?Number(cursor):0;
    const data=index===count-1?[{type:'agentMessage',phase:'final_answer',text:final}]:[{type:'commandExecution'}];
    return Promise.resolve({data,nextCursor:index===count-1?null:String(index+1)});
  };
  assert.deepEqual(await settledReply(pages(18,'本轮完成')),{text:'本轮完成',kind:'native'});
  const unread=await settledReply(pages(80,'本轮完成'));
  assert.equal(unread.kind,'bounded_unread');
  assert.ok(unread.text?.includes('回复没有在有界读取内读出')&&!unread.text.includes('本轮完成'));
  await assert.rejects(settledReply(()=>Promise.resolve({data:[],nextCursor:'same'}),5),/cursor repeated/);
});

test('drain mode: a queued message does not begin while held, and is neither noted nor dropped; a Turn already begun still settles; released, it begins in order',async()=>{
  const busy=randomUUID(),idle=randomUUID();
  const inFlight=message(randomUUID(),busy,'processing'),queuedFirst=message(randomUUID(),idle,'queued'),queuedSecond=message(randomUUID(),randomUUID(),'queued');
  let held=true,settled=0,preflights:string[]=[],notes:Array<string|null>=[],starts=0;
  const service={pending:async()=>[inFlight,queuedFirst,queuedSecond],
    session:async(_p:string,id:string)=>session(id),
    processing:async(_p:string,id:string)=>id===inFlight.id?{operationId:randomUUID(),nativeTurnId:'turn-exact',state:'running'}:null,
    settle:async()=>{settled++;},
    preflightDispatch:async(_p:string,id:string)=>{preflights.push(id);},
    noteBlocked:async(_p:string,id:string,reason:string|null)=>{notes.push(reason);for(const m of [queuedFirst,queuedSecond])if(m.id===id)m.blockedReason=reason;},
    beginDispatch:async()=>{starts++;throw new DomainError('SESSION_BUSY','stop here: the start itself is not under test');}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},markReadOnlyThread:()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:'a'.repeat(64)}),startConversationTurn:async()=>{throw new Error('must not start');},
    listTurns:async()=>({data:[{id:'turn-exact',status:'completed',completedAtUtc:new Date().toISOString()}],nextCursor:null}),
    listItems:async()=>({data:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done'}],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    holdNewStarts:async()=>held,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();
  assert.deepEqual([preflights.length,starts],[0,0],'held: no queued message is preflighted or begun');
  assert.equal(notes.length,2,'held: each queued message says why it waits (DRAINING), and none is dropped');
  assert.ok(notes.every(reason=>/^DRAINING: /.test(reason??'')));
  // Switched back with the drain on: the older service can only be read and sends nothing. Without the code: it is not what they wait for now, and a client
  // that has its own words for it would go on saying that they are sent soon.
  for(const reason of notes)assert.equal(whileReadOnly(reason,true),'服务停下以前没来得及送。这个服务现在只能看，要等装上新版才会按顺序送达。');
  assert.equal(whileReadOnly(WAITING.TURN_UNSETTLED,true),'上一轮中断了，还没核对完；话已经排队。这个服务现在只能看，要等装上新版才会接着核对。');
  assert.equal(settled,1,'the Turn already begun settles as usual');
  held=false;await pump.tick();
  assert.deepEqual(preflights,[queuedFirst.id,queuedSecond.id],'released: the queued messages are looked at again, first the earlier one');
  assert.equal(starts,2);
});

test('defect d6dd0a1e: an error from polling a running message reaches onError WITH the message, so the log can name code, message and Session',async()=>{
  const target=randomUUID(),m={...message(randomUUID(),target,'processing')};
  const errors:Array<{error:unknown;message?:SessionMessageRecord}>=[];
  const service={pending:async()=>[m],session:async()=>({...session(target),nativeThreadId:target}),
    processing:async()=>({operationId:randomUUID(),state:'running',nativeTurnId:'turn-1',readOnlyPolicyFingerprint:'a'.repeat(64)})} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    listTurns:async()=>{throw new RuntimeServerError('thread/turns/list',7,-32600,'thread is not materialized yet');},listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,canWrite:()=>true,pollIntervalMs:1000,
    onError:(error,message)=>{errors.push({error,message});}});
  await pump.tick();await pump.tick();
  assert.equal(errors.length,2,'one call per tick for this one message');
  assert.equal(errors[0]!.message?.id,m.id,'the message travels with the error');
  const {messageErrorLine}=await import('../src/session-messages/error-line.ts');
  const line=messageErrorLine(errors[0]!.error,errors[0]!.message)!;
  assert.match(line,new RegExp(`code=RuntimeServerError\\(-32600\\) message=${m.id} session=${target} project=${projectId} state=processing error=thread\/turns\/list`));
});

// ---- Task a533cb64: a bound Turn that never started no longer holds the Session unknown forever ----
test('a bound Turn absent from history whose newest native Turn ended before the dispatch began fails as never started, not unknown',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'unknown');
  const startedAt='2026-11-17T21:18:49.000Z',now=Date.parse(startedAt)+11*60_000;
  const proofs:unknown[]=[];let unknown=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-bound',state:'unknown',startedAt}),
    markUnknown:async()=>{unknown++;},failNeverStarted:async(_p:string,id:string,proof:unknown)=>{assert.equal(id,m.id);proofs.push(proof);}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},inspect:async()=>({thread:{status:{type:'notLoaded'}}}),
    listTurns:async()=>({data:[{id:'turn-newest',status:'completed',completedAtUtc:'2026-11-17T21:01:55.000Z'}],nextCursor:'older'}),
    listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},nativeTurn:()=>null,now:()=>now});
  await pump.tick();
  assert.equal(unknown,0);
  assert.deepEqual(proofs,[{nativeTurnId:'turn-bound',newestTurnId:'turn-newest',newestCompletedAtUtc:'2026-11-17T21:01:55.000Z',processingStartedAt:startedAt}]);
});

test('a bound Turn absent from history stays unknown while any never-started proof is missing, and a list failure changes nothing',async()=>{
  const startedAt='2026-11-17T21:18:49.000Z',after=Date.parse(startedAt)+11*60_000;
  const cases:[string,number,(()=>Promise<{data:{id:string;status:string;completedAtUtc:string|null}[];nextCursor:null}>)][]=[
    ['inside the grace',Date.parse(startedAt)+60_000,async()=>({data:[{id:'turn-newest',status:'completed',completedAtUtc:'2026-11-17T21:01:55.000Z'}],nextCursor:null})],
    ['newest Turn running',after,async()=>({data:[{id:'turn-live',status:'inProgress',completedAtUtc:null}],nextCursor:null})],
    ['newest Turn ended after the start',after,async()=>({data:[{id:'turn-after',status:'completed',completedAtUtc:'2026-11-17T21:19:30.000Z'}],nextCursor:null})],
    ['empty history',after,async()=>({data:[],nextCursor:null})],
    ['list failure',after,async()=>{throw new RuntimeProtocolError('invalid turns page');}],
  ];
  for(const [name,now,list] of cases){
    const target=randomUUID(),m=message(randomUUID(),target,'unknown');
    let unknown=0,failed=0;const errors:unknown[]=[];
    const service={pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId:randomUUID(),nativeTurnId:'turn-bound',state:'unknown',startedAt}),
      markUnknown:async()=>{unknown++;},failNeverStarted:async()=>{failed++;}} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},inspect:async()=>({thread:{status:{type:'notLoaded'}}}),
      listTurns:list,listItems:async()=>({data:[],nextCursor:null})};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>{errors.push(e);},nativeTurn:()=>null,now:()=>now});
    await pump.tick();
    assert.equal(failed,0,name);
    assert.equal(name==='list failure'?errors.length:unknown,1,name);
  }
});

// ---- 12-13: a lost start acknowledgement with no bound Turn held the Leader's recovery gate shut ----
test('an unknown start with no bound Turn and no native Turn begun since the dispatch fails as never started without reading Items',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'unknown');
  const startedAt='2026-12-13T03:52:02.229Z',now=Date.parse(startedAt)+11*60_000;
  const proofs:unknown[]=[];let unknown=0,itemReads=0;
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:null,state:'unknown',startedAt}),
    markUnknown:async()=>{unknown++;},bindTurn:async()=>{throw new Error('must not bind');},
    failNeverStarted:async(_p:string,id:string,proof:unknown)=>{assert.equal(id,m.id);proofs.push(proof);}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    inspect:async()=>({thread:{id:`thread-${target}`,status:{type:'idle'}}}),
    listTurns:async()=>({data:[{id:'turn-newest',status:'completed',completedAtUtc:'2026-12-13T03:51:59.300Z'},
      {id:'turn-older',status:'completed',completedAtUtc:'2026-12-13T03:50:16.199Z'}],nextCursor:'older'}),
    // A Leader Turn can hold more Items than the bounded marker scan reads; the proof must not depend on reading them.
    listItems:async()=>{itemReads++;throw new Error('native history exceeds bounded recovery window');}};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},nativeTurn:()=>null,now:()=>now});
  await pump.tick();
  assert.equal(unknown,0);assert.equal(itemReads,0);
  assert.deepEqual(proofs,[{nativeTurnId:null,newestTurnId:'turn-newest',newestCompletedAtUtc:'2026-12-13T03:51:59.300Z',processingStartedAt:startedAt}]);
});

test('an unbound start finds the original marker in a long Turn and settles it once',async t=>{
  const cases=[
    {name:'marker read before a truncated reply',markerPage:0,pageCount:80,replyKind:'bounded_unread',completedAtUtc:'2026-12-13T03:54:00.000Z'},
    {name:'marker beyond the old ten-page window',markerPage:11,pageCount:18,replyKind:'native',completedAtUtc:'2026-12-13T03:54:00.000Z'},
    {name:'Codex reports completion in the same second as dispatch',markerPage:0,pageCount:2,replyKind:'native',completedAtUtc:'2026-12-13T03:52:02.000Z'},
  ];
  for(const example of cases) await t.test(example.name,async()=>{
    const target=randomUUID(),m=message(randomUUID(),target,'unknown');
    const operationId=randomUUID(),startedAt='2026-12-13T03:52:02.229Z';
    const original={id:'original',status:'completed',completedAtUtc:example.completedAtUtc};
    const previous={id:'previous',status:'completed',completedAtUtc:'2026-12-13T03:51:59.300Z'};
    let pending=true, bound=0, settled=0, starts=0, previousReads=0;
    const errors:unknown[]=[];
    const service={pending:async()=>pending?[m]:[],session:async()=>session(target),
      processing:async()=>({operationId,nativeTurnId:null,state:'unknown',startedAt}),
      bindTurn:async(_project:string,id:string,turn:typeof original)=>{
        assert.equal(id,m.id);assert.equal(turn.id,original.id);bound++;
      },
      settle:async(_project:string,id:string,turn:typeof original,response:string,kind:string)=>{
        assert.equal(id,m.id);assert.equal(turn.id,original.id);assert.equal(kind,example.replyKind);
        assert.equal(response.includes('original final response'),kind==='native');
        pending=false;settled++;
      }} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},
      startConversationTurn:async()=>{starts++;return original;},
      listTurns:async()=>({data:[original,previous],nextCursor:null}),
      listItems:async(_binding:unknown,turnId:string,cursor?:string)=>{
        if(turnId===previous.id){previousReads++;return {data:[],nextCursor:null};}
        const index=Number(cursor??0);
        const data=index===example.markerPage?[{type:'userMessage',text:`[evoloop-message-operation:${operationId}]\nHello`}]:
          index===example.pageCount-1?[{type:'agentMessage',phase:'final_answer',text:'original final response'}]:
          [{type:'commandExecution'}];
        return {data,nextCursor:index===example.pageCount-1?null:String(index+1)};
      }};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e),now:()=>Date.parse(startedAt)+11*60_000});
    await pump.tick();await pump.tick();
    assert.deepEqual(errors,[]);
    assert.deepEqual([bound,settled,starts,previousReads],[1,1,0,0]);
  });
});

test('an unread or conflicting candidate keeps an unbound start unknown',async t=>{
  for(const outcome of ['bounded','repeated cursor','second match','same-second unread'] as const) await t.test(outcome,async()=>{
    const target=randomUUID(),m=message(randomUUID(),target,'unknown'),operationId=randomUUID();
    const startedAt='2026-12-13T03:52:02.229Z';
    const original={id:'seen',status:'completed',completedAtUtc:outcome==='same-second unread'
      ? '2026-12-13T03:52:02.000Z' : '2026-12-13T03:54:00.000Z'};
    const other={...original,id:'other'};
    let mutations=0, starts=0;
    const errors:unknown[]=[];
    const service={pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId,nativeTurnId:null,state:'unknown',startedAt}),
      bindTurn:async()=>{mutations++;},settle:async()=>{mutations++;},
      failNeverStarted:async()=>{mutations++;},markUnknown:async()=>{mutations++;}} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},
      startConversationTurn:async()=>{starts++;return original;},
      listTurns:async()=>({data:[original,other],nextCursor:null}),
      listItems:async(_binding:unknown,turnId:string,cursor?:string)=>{
        if(turnId===original.id||outcome==='second match')
          return {data:[{type:'userMessage',text:`[evoloop-message-operation:${operationId}]`}],nextCursor:null};
        return {data:[{type:'commandExecution'}],
          nextCursor:outcome==='repeated cursor'?'same':String(Number(cursor??0)+1)};
      }};
    await new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e),now:()=>Date.parse(startedAt)+11*60_000}).tick();
    assert.deepEqual(errors,[]);
    assert.deepEqual([mutations,starts],[0,0]);
  });
});

test('a writer refusal awaiting review survives a poll with strictly older native history',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'unknown');
  const startedAt='2026-12-13T03:52:02.229Z';
  const mutations:string[]=[];
  const service={pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({operationId:randomUUID(),nativeTurnId:null,state:'unknown',startedAt,preTurnProof:{status:'observed'}}),
    failNeverStarted:async()=>{mutations.push('fail');},bindTurn:async()=>{mutations.push('bind');},
    markUnknown:async()=>{mutations.push('change failure');}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    listTurns:async()=>({data:[{id:'previous',status:'completed',completedAtUtc:'2026-12-13T03:51:59.000Z'}],nextCursor:null}),
    listItems:async()=>({data:[],nextCursor:null}),
    startConversationTurn:async()=>{throw new Error('must not restart');}};
  await new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},now:()=>Date.parse(startedAt)+11*60_000}).tick();
  assert.deepEqual(mutations,[]);
});

test('an unbound start is not judged never started while dispatching, inside the grace, or after a Turn that ended later',async()=>{
  const startedAt='2026-12-13T03:52:02.229Z',after=Date.parse(startedAt)+11*60_000;
  const before={id:'turn-newest',status:'completed',completedAtUtc:'2026-12-13T03:51:59.300Z'};
  const cases:[string,'unknown'|'dispatching',number,{id:string;status:string;completedAtUtc:string|null}[]][]=[
    ['still dispatching','dispatching',after,[before]],
    ['inside the grace','unknown',Date.parse(startedAt)+60_000,[before]],
    ['newest Turn ended after the dispatch began','unknown',after,[{id:'turn-after',status:'completed',completedAtUtc:'2026-12-13T03:53:00.000Z'},before]],
    ['newest Turn running','unknown',after,[{id:'turn-live',status:'inProgress',completedAtUtc:null},before]],
    ['empty history','unknown',after,[]],
  ];
  for(const [name,state,now,turns] of cases){
    const target=randomUUID(),m=message(randomUUID(),target,state==='dispatching'?'processing':'unknown');
    let failed=0,unknown=0;
    const service={pending:async()=>[m],session:async()=>session(target),
      processing:async()=>({operationId:randomUUID(),nativeTurnId:null,state,startedAt}),
      markUnknown:async()=>{unknown++;},failNeverStarted:async()=>{failed++;}} as unknown as SessionMessageService;
    const runtime={isReady:()=>true,registerBinding:async()=>{},
      listTurns:async()=>({data:turns,nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
    const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
      canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;},nativeTurn:()=>null,now:()=>now});
    await pump.tick();
    assert.equal(failed,0,name);
    assert.equal(unknown,state==='dispatching'?1:0,name);
  }
});

test('undated native failure on a notLoaded Thread starts a new grace period after unreadable inspection or pump restart',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'processing');
  const nativeThreadId=`thread-${target}`;
  let now=Date.now(),readable=true,failures=0;
  const turn={id:'original',status:'failed',completedAtUtc:null};
  const service={
    pending:async()=>[m],session:async()=>session(target),
    processing:async()=>({sessionId:target,nativeTurnId:turn.id,state:'running',version:2}),
    noteTurnWait:async(_m:SessionMessageRecord,_turnId:string,reason:string)=>{m.blockedReason=reason;},
    settle:async(_project:string,_message:string,settled:typeof turn)=>{
      assert.deepEqual(settled,turn);failures++;
    }
  } as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    inspect:async()=>{if(!readable)throw new Error('disconnected');return {thread:{id:nativeThreadId,status:{type:'notLoaded'}}};},
    listTurns:async()=>({data:[turn],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const createPump=()=>new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],now:()=>now,
    canStart:async()=>false,canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  let pump=createPump();
  await pump.tick();
  now+=10*60_000;
  readable=false;
  await pump.tick();
  const unreadableReason=m.blockedReason;
  readable=true;
  await pump.tick();
  now+=9*60_000;
  pump=createPump();
  await pump.tick();
  now+=10*60_000-1;
  await pump.tick();
  assert.equal(failures,0);
  now++;
  await pump.tick();
  assert.equal(failures,1);
  assert.match(unreadableReason??'',/无法确认/);
});

// Item 15: a posted message is looked at now, not at the next poll.
test('a nudge runs a cycle at once, and one that arrives mid-cycle runs one more instead of waiting for the poll',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let listings=0,release:()=>void=()=>{};
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const service={pending:async()=>{listings++;if(listings===1)await gate;return [];}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:3_600_000,onError:e=>{throw e;}});
  void m;
  const first=pump.nudge();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(listings,1,'the nudge started a cycle without start() or a timer');
  void pump.nudge();void pump.nudge();
  release();await first;
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(listings,2,'nudges during a cycle collapse into exactly one more cycle');
});

// Item 16: the queue says why it cannot move.
test('while the runtime is not ready the queue head says so once, and a reason owned by someone else is left alone',async()=>{
  const target=randomUUID();
  const head=message(randomUUID(),target,'queued'),grantless=message(randomUUID(),randomUUID(),'queued');
  grantless.blockedReason='MESSAGE_GRANT_MISSING: exact ordinary conversation grant is unavailable';
  const notes:Array<[string,string|null]>=[];
  let ready=false;
  const service={pending:async()=>[head,grantless],
    noteBlocked:async(_p:string,id:string,reason:string|null)=>{notes.push([id,reason]);if(id===head.id)head.blockedReason=reason;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>ready,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();await pump.tick();
  assert.equal(notes.length,1,'written once, not on every poll');
  assert.equal(notes[0]![0],head.id);
  assert.match(notes[0]![1]!,/^RUNTIME_NOT_READY: /);
  assert.equal(grantless.blockedReason?.startsWith('MESSAGE_GRANT_MISSING:'),true,'a grant reason is not overwritten');
});

test('a coordinator that does not hold the write lease records nothing, and the host decides what the wait is called',async()=>{
  const m=message(randomUUID(),randomUUID(),'queued');
  const notes:Array<string|null>=[];
  const service={pending:async()=>[m],noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);m.blockedReason=reason;}} as unknown as SessionMessageService;
  const runtime={isReady:()=>false,registerBinding:async()=>{},listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const make=(waitReason:(ready:boolean)=>{code:string;text:string}|null)=>new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],
    canStart:async()=>true,canWrite:()=>false,pollIntervalMs:1000,waitReason,onError:e=>{throw e;}});
  await make(()=>null).tick();
  assert.deepEqual(notes,[],'not the writer: another coordinator records');
  await make(()=>({code:'NATIVE_STARTS_UNAVAILABLE',text:'winding down'})).tick();
  assert.deepEqual(notes,['NATIVE_STARTS_UNAVAILABLE: winding down']);
});

test('a message for a Session that is not ready says what it needs, and the reason is lifted when the Session is ready and the message goes',async()=>{
  const target=randomUUID(),m=message(randomUUID(),target,'queued');
  let state:'reserved'|'ready'='reserved';
  const notes:Array<string|null>=[];let starts=0;
  const service={pending:async()=>[m],
    session:async()=>({...session(target),state,...(state==='reserved'?{nativeThreadId:null,nativeSessionId:null}:{})}),
    processing:async()=>null,preflightDispatch:async()=>{},
    noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);m.blockedReason=reason;},
    beginDispatch:async()=>{starts++;throw new DomainError('SESSION_BUSY','stop here');}} as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ok',fingerprint:'a'.repeat(64)}),startConversationTurn:async()=>{throw new Error('must not start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>{throw e;}});
  await pump.tick();await pump.tick();
  assert.equal(notes.length,1);
  assert.match(notes[0]!,/^SESSION_NOT_READY: .*唤醒/);
  state='ready';await pump.tick();
  assert.equal(notes[1],null,'lifted once the Session is ready');
  assert.equal(starts,1);
  assert.match(notes[2]!,/^SESSION_BUSY: 会话正在处理另一项工作/,'a refused admission says its code first, then words');
});

test('refused admissions are saved with their code first; a missing grant keeps its historic code',async()=>{
  const {dispatchBlockedReason}=await import('../src/session-messages/pump.ts');
  assert.equal(dispatchBlockedReason(new DomainError('COMMUNICATION_TASK_REQUIRED','a Task is required')),'MESSAGE_GRANT_MISSING: a Task is required');
  assert.match(dispatchBlockedReason(new DomainError('MESSAGE_BUDGET_EXHAUSTED','ordinary conversation grant is exhausted')),/^MESSAGE_BUDGET_EXHAUSTED: 此发送人与会话的普通回复额度已用完/);
  assert.equal(dispatchBlockedReason(new DomainError('PROVIDER_HELD','provider paused')),'PROVIDER_HELD: provider paused');
});

test('a message of a stopped Session says it waits for release, in place of an older reason',async()=>{
  const target=randomUUID(),m={...message(randomUUID(),target,'queued'),blockedReason:'MESSAGE_GRANT_MISSING: an older refusal'};
  const notes:Array<string|null>=[];const errors:unknown[]=[];
  const service={pending:async()=>[m],session:async()=>session(target),processing:async()=>null,
    noteBlocked:async(_p:string,_id:string,reason:string|null)=>{notes.push(reason);m.blockedReason=reason!;},
    preflightDispatch:async()=>{},beginDispatch:async()=>{throw Object.assign(new DomainError('RECOVERY_BLOCKED','Session recovery gate blocks startup'),
      {held:recoveryHold({phase:'blocked'})});}
  } as unknown as SessionMessageService;
  const runtime={isReady:()=>true,registerBinding:async()=>{},
    qualifyConversationThread:async()=>({available:true,reason:'ready',fingerprint:'a'.repeat(64)}),
    startConversationTurn:async()=>{throw new Error('nothing may start');},
    listTurns:async()=>({data:[],nextCursor:null}),listItems:async()=>({data:[],nextCursor:null})};
  const pump=new SessionMessagePump({service,runtime:()=>runtime,projects:async()=>[projectId],canStart:async()=>true,
    canWrite:()=>true,pollIntervalMs:1000,onError:e=>errors.push(e)});
  await pump.tick();await pump.tick();
  assert.deepEqual(errors,[]);
  assert.deepEqual(notes,['RECOVERY_BLOCKED: 会话停住了，要放行。放行这个会话，话会按先后顺序自动送过去。']);
});
