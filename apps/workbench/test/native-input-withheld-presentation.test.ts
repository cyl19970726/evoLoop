// A reader who is not a person gets a seat's question without what it asks: the page still reads it, and shows the fixed sentence.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeInputPresentation } from '../src/features/sessions/nativeInputPresentation';

test('a withheld question is read without an error and shows only the fixed sentence, with no way to answer', () => {
  const sessionId = 'session-1';
  const withheld = { id: 'input-1', sessionId, version: 2, turnId: 'turn-1', itemId: 'item-1', isBlocking: true, state: 'pending',
    questions: [{ id: 'q1', header: '等使用者回答', question: '有一个等使用者回答的问题', isOther: false, options: null }],
    source: { kind: 'message', messageId: 'message-1' }, canReply: false, reason: '席位的提问只能由使用者本人回答，智能体身份不能代答。',
    response: null, createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z', withheld: '有一个等使用者回答的问题' };
  const answered = { ...withheld, id: 'input-2', state: 'resolved',
    response: { operationId: 'op', actorId: 'owner', answers: {}, savedAt: '2026-12-22T00:01:00.000Z', attemptedAt: null, submittedAt: null, outcome: 'submitted' } };
  const view = nativeInputPresentation([withheld, answered], sessionId);
  assert.equal(view.error, null);
  assert.deepEqual(view.questions.map(q => [q.id, q.canReply, q.questions.map(item => [item.header, item.prompt, item.options.length])]),
    [['input-1', false, [['等使用者回答', '有一个等使用者回答的问题', 0]]], ['input-2', false, [['等使用者回答', '有一个等使用者回答的问题', 0]]]]);
});
