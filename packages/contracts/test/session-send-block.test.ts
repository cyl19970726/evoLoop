import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionSendBlock, waitCodeOf } from '../src/session-messages.ts';

// Items 16/17: a Session that cannot take a message says which of a few things is the matter, with one code the page can branch on.
test('each runtime state that cannot take a message has its own code and words; a ready Session with a thread has none', () => {
  assert.equal(sessionSendBlock('ready'), null);
  assert.equal(sessionSendBlock('reserved')?.code, 'SESSION_NEEDS_WAKE');
  assert.equal(sessionSendBlock('creating')?.code, 'SESSION_STARTING');
  assert.equal(sessionSendBlock('closing')?.code, 'SESSION_CLOSING');
  assert.equal(sessionSendBlock('closed')?.code, 'SESSION_CLOSED');
  assert.equal(sessionSendBlock('unknown')?.code, 'SESSION_STATE_UNKNOWN');
  assert.equal(sessionSendBlock('ready', false)?.code, 'SESSION_NO_THREAD', 'ready without a native thread cannot receive');
  assert.equal(sessionSendBlock(undefined)?.code, 'SESSION_NEEDS_WAKE', 'no runtime record at all needs waking first');
  assert.match(sessionSendBlock('reserved')!.reason, /唤醒/);
  assert.equal(new Set(['reserved', 'creating', 'closing', 'closed', 'unknown'].map(state => sessionSendBlock(state)!.reason)).size, 5, 'five states, five different texts');
});

test('a waiting reason leads with its code, in either colon; text without one has no code', () => {
  assert.equal(waitCodeOf('RUNTIME_NOT_READY: 会话运行器尚未就绪'), 'RUNTIME_NOT_READY');
  assert.equal(waitCodeOf('DAILY_BUDGET_EXHAUSTED：今日已暂停'), 'DAILY_BUDGET_EXHAUSTED');
  assert.equal(waitCodeOf('plain words: with a colon'), null);
  assert.equal(waitCodeOf('AB: too short a code'), null);
  assert.equal(waitCodeOf(null), null);
});
