import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeBinding } from '@evoloop/contracts/runtime';
import { mapWorkspaceEvent, mapWorkspaceItem } from '../src/workspace-map.js';

const binding={nativeThreadId:'thread',cwd:'/work'} as unknown as RuntimeBinding;
/** An item as the engine writes it; the picture itself and its path never leave the service this way. */
const item=(over:Record<string,unknown>)=>({type:'imageGeneration',id:'drawn',status:'completed',revisedPrompt:'a private prompt',result:'aGVsbG8=',failure:null,
  savedPath:'/work/secret/drawn.png',...over});
const drawn=(over:Record<string,unknown>)=>{
  const entry=mapWorkspaceItem(item(over),'turn',binding,'now');
  if(entry?.kind!=='notice')assert.fail('expected a record');
  return entry;
};

test('a picture the agent drew says whether it came off',()=>{
  const nothing={savedPath:undefined,result:''};
  const states=(['in_progress','generating','completed','failed','something new'] as const).map(status=>drawn({status,...nothing}).state);
  assert.deepEqual(states,['running','running','completed','failed','unknown']);
  // An old record may have stopped at `generating` with the picture in it: what is there was drawn.
  for(const kept of [{savedPath:'/work/secret/drawn.png',result:''},{savedPath:undefined,result:'aGVsbG8='}])
    assert.deepEqual((['generating','something new','failed'] as const).map(status=>drawn({status,...kept}).state),['completed','completed','failed']);
  assert.equal(drawn({}).label,'Image generation');
  assert.equal('drawFailure' in drawn({}),false);
});

test('a picture that did not come off says why, as far as the engine says it',()=>{
  const failed={status:'failed',savedPath:undefined,result:''};
  assert.deepEqual(drawn({...failed,failure:{type:'usageLimitExceeded',limitId:'image_gen',resetsAt:1_800_000_000}}).drawFailure,
    {reason:'usage_limit',resetsAt:'2027-01-15T08:00:00.000Z'});
  assert.deepEqual(drawn({...failed,failure:{type:'usageLimitExceeded',limitId:'image_gen',resetsAt:null}}).drawFailure,{reason:'usage_limit',resetsAt:null});
  assert.deepEqual(drawn(failed).drawFailure,{reason:'unreported',resetsAt:null});
  assert.deepEqual(drawn({...failed,failure:{type:'aLaterKind',resetsAt:1_800_000_000}}).drawFailure,{reason:'unreported',resetsAt:null});
});

test('neither the prompt, the picture nor where it was saved goes with the record, live or read later',()=>{
  const live=mapWorkspaceEvent('item/completed',{threadId:'thread',turnId:'turn',item:item({}),completedAtMs:1000},binding,'2026-01-01T00:00:00.000Z');
  assert.equal(live?.kind,'entry');
  for(const one of [live,drawn({})])assert.doesNotMatch(JSON.stringify(one),/private|secret|aGVsbG8|\/work/);
});
