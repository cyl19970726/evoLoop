import { createInterface } from 'node:readline';

const [scenario, threadId, sessionId, cwd, operationId, originalId, nextId] = process.argv.slice(2);
const startedAt = Date.parse('2026-12-13T03:52:02Z') / 1000;
let historyReads = 0;
let itemReads = 0;
let turnStarts = 0;
let threadStatus = 'idle';

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function notify(method, data) {
  send({ method, params: { threadId, ...data } });
}

function setStatus(type) {
  threadStatus = type;
  notify('thread/status/changed', { status: { type, activeFlags: [] } });
}

function start(id, at) {
  notify('turn/started', { turn: { id, status: 'inProgress', startedAt: at } });
}

function end(id, at) {
  notify('turn/completed', { turn: { id, status: 'completed', completedAt: at } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    reply({ userAgent: 'history-fixture', platformFamily: 'unix' });
  } else if (method === 'initialized') {
    continue;
  } else if (method === 'thread/read') {
    reply({ thread: { id: threadId, sessionId, cwd, status: { type: threadStatus } }, turnStarts });
  } else if (method === 'thread/turns/list') {
    historyReads++;
    const identified = scenario === 'identified active' || scenario === 'directory ended';
    if (historyReads === 1) {
      start(originalId, startedAt);
      if (!identified) end(originalId, startedAt);
      setStatus(identified ? 'active' : 'idle');
    }
    if (historyReads === 3) {
      if (identified) {
        end(originalId, scenario === 'identified active' ? startedAt + 660 : startedAt);
      } else {
        start(nextId, startedAt + 660);
        end(nextId, startedAt + 660);
      }
      setStatus('idle');
    }
    const original = scenario === 'identified active'
      ? (historyReads < 3 ? { id: originalId, status: 'inProgress' }
        : { id: originalId, status: 'completed', completedAt: startedAt + 660 })
      : { id: originalId, status: 'completed', completedAt: startedAt };
    const next = { id: nextId, status: 'completed', completedAt: startedAt + 660 };
    reply({ data: historyReads < 3 || identified ? [original] : [next, original], nextCursor: null });
  } else if (method === 'thread/items/list') {
    if (++itemReads === 1) setStatus('active');
    const turnId = params.turnId;
    const input = turnId === originalId || scenario === 'duplicate'
      ? `[evoloop-message-operation:${operationId}] synthetic input` : 'Unrelated input';
    const content = [
      { id: turnId + '-input', type: 'userMessage', text: input },
      { id: turnId + '-reply', type: 'agentMessage', phase: 'final_answer', text: 'Reply from ' + turnId },
    ];
    reply({ data: content.map(item => ({ turnId, item })), nextCursor: null });
  } else {
    if (method === 'turn/start') turnStarts++;
    send({ id, error: { code: -32601, message: 'unsupported history fixture method' } });
  }
}
