import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireLock, addressedTo, configFrom, interfaces, poll, stableId, storage } from './wechat-doorbell.mjs';

const projectId = '00000000-0000-4000-8000-000000000001';
const sessionId = '00000000-0000-4000-8000-000000000002';
const groupId = '00000000-0000-4000-8000-000000000003';
const legacySeenAt = Date.parse('2026-12-13T06:00:01Z');

// Produced by the #702 script with one observed incoming message and a confirmed
// wake. No health fields or older unread-message counts exist in this format.
const legacyCheckpoint = {
  scope: ['jun', projectId, sessionId, 'test-conversation', 'live'],
  seen: 1, needsWake: null, sending: null, lastWake: { cursor: 1, id: 'fbc507f5-1e60-5680-8961-2b576268dc94' },
  unanswered: { cursor: 1, seenAt: legacySeenAt, retriedAt: null }, alerts: [],
};

function writeCheckpoint(f, checkpoint) {
  writeFileSync(join(f.c.stateDir, 'doorbell.json'), JSON.stringify(checkpoint) + '\n');
  f.restart();
}

function fixture(t, mode = 'live', binding, { at = 1000, autoTick = true, ...config } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'doorbell-test-'));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const c = configFrom({ projectId, sessionId, cliPath: '/fake/cli', wechatPath: '/fake/wechat.py', owner: 'group-owner',
    conversationId: 'test-conversation', groupKey: 'jun', groupId, stateDir, mode, unansweredSeconds: 10, ...config });
  const f = { c, calls: [], wakes: [], decisions: [], reports: [], logs: [], events: [], time: at, control: 'active', binding,
    state: 'queued', inputStates: new Map(), inputCreatedAt: new Map(), rosterState: 'active', rosterReads: [], errors: [] };
  const conversation = { conversation_id: c.conversationId, talker: 'example-chat', name: 'Example group', kind: 'group' };
  const value = (args, key) => args[args.indexOf(key) + 1];
  const run = (file, args) => {
    if (file === 'python3') {
      f.calls.push([file, ...args]);
      const [, verb] = args;
      assert.equal(args[0], c.wechatPath);
      assert.equal(value(args, '--id'), c.conversationId);
      if (verb === 'status') return {
        conversation,
        binding: f.binding === undefined ? { control: f.control } : f.binding,
        latest_cursor: f.events.length,
        history_complete: false,
        imported_controller: null,
      };
      assert.equal(verb, 'read');
      assert.equal(value(args, '--limit'), '50');
      const after = Number(value(args, '--after'));
      if (f.readFailure === after) throw new Error('wx unavailable');
      const events = f.events.slice(after, after + 50);
      const next = after + events.length;
      f.afterPage?.(after);
      return { conversation, after, events, next_cursor: next, has_more: next < f.events.length,
        latest_cursor: f.events.length, history_complete: false };
    }
    assert.equal(file, c.cliPath);
    if (args[0] === 'get') {
      assert.deepEqual(args, ['get', '/api/projects/' + projectId + '/message-groups']);
      f.rosterReads.push(args[1]);
      if (f.rosterError) throw new Error('roster unavailable');
      const row = { id: groupId, state: f.rosterState, sessionId, conversationId: c.conversationId, wake: 'doorbell', ...f.group };
      return { items: f.rosterDuplicates ? [row, row] : [row] };
    }
    if (args[0] === 'command') {
      assert.equal(args[1], 'run');
      const d = JSON.parse(readFileSync(args[2], 'utf8'));
      if (d.type === 'message.group.health.report') {
        assert.deepEqual(Object.keys(d).sort(), ['groupId', 'health', 'operationId', 'projectId', 'type']);
        assert.equal(d.groupId, groupId);
        assert.equal(d.projectId, projectId);
        f.reports.push(d);
        return { status: 'applied', entityId: groupId, version: 1 };
      }
      f.calls.push([file, ...args]);
      f.decisions.push(d);
      return { status: 'applied', entityId: d.requestId, version: d.expectedVersion ? d.expectedVersion + 1 : 1 };
    }
    f.calls.push([file, ...args]);
    if (args[0] === 'receipts') {
      const operationId = args[2];
      return { operationId, state: args[1] === 'retry' ? 'confirmed' : 'pending', result: { status: 'applied' } };
    }
    assert.deepEqual(args.slice(0, 2), ['session', 'input']);
    assert.equal(args[3], c.sessionId);
    assert.equal(value(args, '--project'), c.projectId);
    let inputId;
    if (args[2] === 'send') {
      assert.equal(value(args, '--mode'), 'queue');
      inputId = value(args, '--input');
      f.wakes.push({ id: inputId, operation: value(args, '--operation'), body: readFileSync(value(args, '--file'), 'utf8') });
      if (f.errors.length) throw Object.assign(new Error('RESULT_UNCONFIRMED'), { exitCode: f.errors.shift() });
    } else {
      assert.equal(args[2], 'show');
      inputId = args[4];
    }
    const createdAt = f.inputCreatedAt.get(inputId);
    return { inputId, via: 'message', outcome: 'queued', messageState: f.inputStates.get(inputId) ?? f.state,
      ...(createdAt ? { detail: { message: { id: inputId, createdAt } } } : {}) };
  };
  let io = interfaces(c, run);
  let disk = storage(c);
  f.restart = () => { disk = storage(c); io = interfaces(c, run); };
  f.tick = () => poll(c, io, disk, () => f.time, row => f.logs.push(row));
  f.add = (...events) => {
    for (const event of events) {
      const metadata = typeof event === 'string' ? { direction: event } : event;
      const cursor = f.events.length + 1;
      const sender = { incoming: 'PRIVATE-SENDER', outgoing: 'example-self', unknown: '' }[metadata.direction];
      f.events.push({
        cursor, channel_id: 'example-channel', session_id: 'example-session', account: 'example-account',
        talker: conversation.talker, server_id: cursor, coverage: 'bounded_local_database',
        history_complete: false, message: { sender, content: { Text: 'PRIVATE-BODY' } }, ...metadata,
      });
    }
  };
  if (autoTick) f.tick();
  return f;
}

test('UUIDv5 matches independent URL namespace vector and separates the three intents', () => {
  assert.equal(stableId('doorbell-jun-42'), 'faa73cd0-c901-5089-a6f7-b2278f520d53');
  assert.equal(new Set(['', '-retry', '-unanswered'].map(s => stableId('doorbell-jun-42' + s))).size, 3);
});

test('no change uses only status; outgoing alone advances the persisted cursor without a wake', t => {
  const f = fixture(t);
  f.tick();
  assert.deepEqual(f.calls.map(a => a[2]), ['status', 'status']);
  f.add('outgoing');
  f.tick();
  f.restart();
  f.tick();
  assert.equal(storage(f.c).state.seen, 1);
  assert.equal(f.calls.filter(a => a[2] === 'read').length, 1);
  assert.equal(f.wakes.length, 0);
});

test('bursts coalesce, queued/processing/unknown stay pending, completed messages permit another wake', t => {
  const f = fixture(t);
  f.add('incoming', 'incoming');
  f.tick();
  assert.deepEqual(f.wakes.map(w => [w.id, w.body]), [[stableId('doorbell-jun-2'), 'JUN 有新消息，游标到 2']]);
  for (const state of ['queued', 'processing', 'unknown', 'manual_pending']) {
    f.state = state;
    f.add('incoming');
    f.tick();
    assert.equal(f.wakes.length, 1);
  }
  f.state = 'completed_without_reply';
  f.add('incoming');
  f.tick();
  assert.equal(f.wakes[1].id, stableId('doorbell-jun-7'));
  assert.deepEqual(f.logs.filter(a => a.event === 'incoming').map(a => a.cursor), [1, 2, 3, 4, 5, 6, 7]);
  assert.doesNotMatch(JSON.stringify([f.logs, f.wakes, storage(f.c).state]), /PRIVATE-BODY/);
});

test('unconfirmed send survives restart and a newer incoming with the same original input and operation', t => {
  const f = fixture(t);
  f.errors.push(3);
  f.add('incoming');
  assert.throws(f.tick, /UNCONFIRMED/);
  f.restart();
  f.add('incoming');
  f.tick();
  f.tick();
  assert.equal(f.wakes.length, 2);
  assert.deepEqual(f.wakes[0], f.wakes[1]);
  assert.equal(f.wakes[0].id, stableId('doorbell-jun-1'));
});

test('a still-pending CLI receipt is reconciled and replayed by the original operation only', t => {
  const f = fixture(t);
  f.errors.push(3, 3);
  f.add('incoming');
  assert.throws(f.tick, /UNCONFIRMED/);
  f.tick();
  assert.deepEqual(f.calls.filter(a => a[1] === 'receipts').map(a => a.slice(2)), [
    ['retry', f.wakes[0].operation],
  ]);
  assert.equal(storage(f.c).state.lastWake.id, f.wakes[0].id);
});

test('taken over does not read or wake, including at a retry deadline; unsupported control fails closed', t => {
  const f = fixture(t);
  f.add('incoming'); f.tick();
  f.control = 'taken_over'; f.time += 20000; f.add('incoming');
  const count = f.calls.length;
  f.tick();
  assert.equal(f.calls.length, count + 1);
  assert.equal(f.logs.at(-1).event, 'taken_over');
  for (const invalid of [null, 'unexpected']) {
    f.control = invalid;
    assert.throws(f.tick, /binding.control/);
  }
  assert.equal(f.wakes.length, 1);
});

test('M1 status without control establishes a baseline and wakes on a later incoming event', t => {
  const f = fixture(t, 'live', {
    account: 'example-account', channel_id: 'example-channel', encrypted_snapshot: true,
    self_wxid: 'example-user', session_id: 'example-session', source: 'example', talker: 'example-chat',
  });
  assert.equal(storage(f.c).state.seen, 0);
  f.add('incoming');
  f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-1')]);
  for (const invalid of [null, 'active', []]) {
    f.binding = invalid;
    assert.throws(f.tick, /status binding/);
  }
});

test('mixed read pages log all wake-worthy events and coalesce live wakes until the last wake completes', t => {
  const f = fixture(t);
  f.add({ direction: 'incoming', kind: 'message_observed' },
    ...Array(48).fill({ direction: 'outgoing', kind: 'message_observed' }),
    { direction: 'unknown', kind: 'message_updated' },
    { direction: 'outgoing', kind: 'message_observed' }, { direction: 'incoming', kind: 'message_observed' });
  f.tick();
  const readCursors = () => f.calls.filter(a => a[2] === 'read').map(a => a[a.indexOf('--after') + 1]);
  assert.deepEqual(readCursors(), ['0', '50']);
  assert.deepEqual(f.logs.filter(row => row.event === 'incoming').map(row => row.cursor), [1, 52]);
  assert.deepEqual(f.logs.filter(row => row.event === 'unknown').map(({ cursor, kind }) => ({ cursor, kind })),
    [{ cursor: 50, kind: 'message_updated' }]);
  assert.equal(storage(f.c).state.seen, 52);
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-52')]);

  f.add('incoming');
  f.tick();
  assert.equal(f.wakes.length, 1);
  f.state = 'completed_without_reply';
  for (const cursor of [54, 55]) {
    f.add('incoming');
    f.tick();
    assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-' + cursor));
  }
  f.restart();
  f.tick();
  assert.deepEqual(readCursors(), ['0', '50', '52', '53', '54']);
  assert.deepEqual(f.wakes.map(w => w.id), [52, 54, 55].map(cursor => stableId('doorbell-jun-' + cursor)));
  assert.doesNotMatch(JSON.stringify([f.logs, f.wakes]), /PRIVATE-BODY|PRIVATE-SENDER|sender/);
});

test('unknown and edited events preserve unanswered state and a regular outgoing reply clears it', t => {
  const f = fixture(t);
  f.state = 'completed_without_reply';
  f.add('unknown');
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-1'));

  f.add('incoming');
  f.tick();
  const first = storage(f.c).state.unanswered;
  assert.deepEqual(first, { cursor: 2, seenAt: 1000, retriedAt: null });

  f.time += 4000;
  f.add({ direction: 'unknown', kind: 'message_updated' });
  f.tick();
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-3'));
  assert.deepEqual(storage(f.c).state.unanswered, first);

  f.add({ direction: 'incoming', kind: 'message_updated' });
  f.tick();
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-4'));
  assert.deepEqual(storage(f.c).state.unanswered, first);

  f.add({ direction: 'outgoing', kind: 'message_updated' });
  f.tick();
  assert.equal(f.wakes.length, 4);
  assert.deepEqual(storage(f.c).state.unanswered, first);

  f.time = 11000;
  f.tick();
  f.time = 21000;
  f.tick();
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-2-retry'));
  assert.equal(f.decisions.length, 1);
  const unanswered = storage(f.c).state;
  f.add({ direction: 'outgoing', kind: 'message_updated' }, 'unknown');
  f.tick();
  assert.deepEqual(storage(f.c).state.unanswered, unanswered.unanswered);
  assert.deepEqual(storage(f.c).state.alerts, unanswered.alerts);
  assert.equal(f.decisions.length, 1);

  f.add('outgoing');
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(f.decisions.at(-1).type, 'decision.request.withdraw');
});

test('behind a queued wake the last incoming gets no duplicate retry, one unanswered record and one owner request until outgoing', t => {
  const f = fixture(t);
  f.add('incoming'); f.tick();
  f.time += 9000; f.add('incoming'); f.tick();
  f.time += 9999; f.tick();
  assert.equal(f.wakes.length, 1);
  f.time++; f.tick();
  assert.equal(f.wakes.length, 1, 'the first wake is still queued, so a retry would only queue behind it');
  f.restart(); f.time += 9999; f.tick();
  assert.equal(f.decisions.length, 0);
  f.time++; f.tick(); f.restart(); f.tick();
  const [create] = f.decisions;
  assert.equal(create.type, 'decision.request.create');
  assert.equal(create.requestedFrom, 'group-owner');
  assert.equal(create.subject, 'JUN 群客户消息超时未回');
  assert.equal(create.requestId, stableId('doorbell-jun-2-unanswered'));
  assert.deepEqual(JSON.parse(readFileSync(join(f.c.stateDir, 'unanswered.jsonl'), 'utf8')), {
    kind: '未回', cursor: 2, seenAt: 10000, at: 30000,
  });
  f.add('outgoing'); f.tick(); f.tick();
  assert.equal(f.decisions.length, 2);
  const withdraw = f.decisions[1];
  assert.deepEqual([withdraw.type, withdraw.requestId, withdraw.expectedVersion], ['decision.request.withdraw', create.requestId, 1]);
  assert.equal(withdraw.reason, '群内已有发出消息');
  assert.equal(f.wakes.length, 1);
});

test('a retry waits for the busy wake to end, then goes out at once; the alert still comes two limits after the message', t => {
  const f = fixture(t);
  const wake = stableId('doorbell-jun-1'), retry = stableId('doorbell-jun-1-retry');
  f.add('incoming'); f.tick(); // seen at 1000
  f.inputStates.set(wake, 'processing');
  f.time += 15_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake]);
  f.inputStates.set(wake, 'replied');
  f.time += 1000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake, retry]);
  f.time = 20_999; f.tick();
  assert.equal(f.decisions.length, 0);
  f.time = 21_000; f.tick();
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-1-unanswered')]);
});

test('dry-run prints each incoming with local time and never calls evoLoop, even across deadlines', t => {
  const f = fixture(t, 'dry-run');
  f.add('incoming', 'outgoing', 'incoming', { direction: 'unknown', kind: 'message_updated' });
  f.tick(); f.time += 90000; f.tick(); f.restart(); f.tick();
  assert.deepEqual(f.logs.filter(a => a.event === '会叫醒'), [1, 3].map(cursor => ({ event: '会叫醒', cursor, at: 1000 })));
  assert.deepEqual(f.logs.filter(a => a.event === 'unknown'), [{ event: 'unknown', cursor: 4, kind: 'message_updated', at: 1000 }]);
  assert.ok(f.calls.every(a => a[0] === 'python3' && ['status', 'read'].includes(a[2])));
  assert.ok(!existsSync(join(f.c.stateDir, 'doorbell.json')));
  assert.ok(!existsSync(join(f.c.stateDir, 'unanswered.jsonl')));
});

test('read failure on a later page cannot dispatch, checkpoint or skip events; work per poll is bounded', t => {
  const f = fixture(t);
  f.add('incoming', ...Array(500).fill('outgoing'), 'incoming');
  f.readFailure = 50;
  assert.throws(f.tick, /wx unavailable/);
  assert.equal(storage(f.c).state.seen, 0);
  f.readFailure = null;
  f.tick();
  assert.equal(storage(f.c).state.seen, 500);
  assert.equal(f.wakes.length, 0);
  f.restart(); f.tick();
  assert.equal(f.wakes.length, 1);
  assert.equal(f.wakes[0].body, 'JUN 有新消息，游标到 502');
});

test('reports health at five minutes, with only new incoming and outgoing messages in the counts', t => {
  const start = Date.parse('2026-12-13T10:00:00Z');
  const f = fixture(t, 'live', undefined, { groupId, at: start });
  const clock = seconds => new Date(start + seconds * 1000).toISOString();
  const tick = seconds => { f.time = start + seconds * 1000; f.tick(); };
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].health.customerMessages, 0);
  f.add('incoming', 'unknown'); tick(5);
  f.add({ direction: 'incoming', kind: 'message_updated' }, 'incoming'); tick(60);
  f.add({ direction: 'outgoing', kind: 'message_updated' }); tick(125);
  f.add('outgoing'); tick(130);
  f.add('incoming', { direction: 'unknown', kind: 'message_updated' }); tick(150);
  f.restart();
  tick(299); assert.equal(f.reports.length, 1);
  tick(300);
  assert.deepEqual(f.reports[1].health, {
    day: '2026-12-13', customerMessages: 3, replied: 2, unanswered: 1, unansweredSince: clock(150),
    slowestReplyMinutes: 2, lastCustomerAt: clock(150), lastReplyAt: clock(130), problem: null,
  });
  tick(600);
  assert.deepEqual(f.reports[2].health, f.reports[1].health);
  assert.equal(new Set(f.reports.map(report => report.operationId)).size, 3);
  assert.doesNotMatch(JSON.stringify([f.reports, storage(f.c).state]), /PRIVATE-BODY|PRIVATE-SENDER/);
});

test('local midnight resets daily counts while an unanswered customer stays visible', t => {
  const start = Date.parse('2026-12-13T15:59:00Z');
  const f = fixture(t, 'live', undefined, { groupId, at: start, unansweredSeconds: 3600 });
  f.add('incoming'); f.tick();
  f.time += 30_000; f.add('outgoing', 'incoming'); f.tick();
  f.time += 30_000; f.tick();
  assert.deepEqual(f.reports.at(-1).health, {
    day: '2026-12-14', customerMessages: 0, replied: 0, unanswered: 1, unansweredSince: '2026-12-13T15:59:30.000Z',
    slowestReplyMinutes: null, lastCustomerAt: '2026-12-13T15:59:30.000Z', lastReplyAt: '2026-12-13T15:59:30.000Z', problem: null,
  });
  f.add('incoming', 'outgoing'); f.tick();
  f.time += 300_000; f.tick();
  const { day, customerMessages, replied, unanswered } = f.reports.at(-1).health;
  assert.deepEqual({ day, customerMessages, replied, unanswered }, { day: '2026-12-14', customerMessages: 1, replied: 1, unanswered: 0 });
  const utc = fixture(t, 'live', undefined, { groupId, at: start + 60_000, healthTimeZone: 'UTC' });
  assert.equal(utc.reports[0].health.day, '2026-12-13');
});

test('human, paused and failed roster reads hold wakes and keep the saved cursor until handback', t => {
  const f = fixture(t, 'live', undefined, { groupId });
  f.add('incoming');
  f.rosterState = 'human'; f.time += 300_000; f.tick();
  assert.equal(f.reports.length, 2);
  assert.equal(f.reports[1].health.problem, null);
  f.rosterState = 'paused'; f.tick();
  f.rosterState = 'active'; f.rosterError = true; f.tick();
  assert.equal(f.wakes.length, 0);
  assert.equal(storage(f.c).state.seen, 0);
  assert.equal(f.calls.filter(call => call[0] === 'python3').length, 1);
  assert.match(f.reports.at(-1).health.problem, /名册/);
  f.rosterError = false; f.restart(); f.tick();
  assert.equal(storage(f.c).state.seen, 1);
  assert.equal(f.wakes[0].id, stableId('doorbell-jun-1'));
  assert.equal(f.reports.at(-1).health.problem, null);
  assert.deepEqual(f.logs.filter(row => ['human', 'paused'].includes(row.event)).map(row => row.event), ['human', 'paused']);
});

test('an upgraded live doorbell needs a unique roster row before sending or advancing any saved intent', t => {
  const f = fixture(t, 'live', undefined, { groupId: undefined, at: legacySeenAt, autoTick: false });
  f.add('incoming', 'incoming');
  f.rosterState = 'paused';
  writeCheckpoint(f, { ...legacyCheckpoint, lastWake: null, sending: { cursor: 1, retry: false } });
  const checkpoint = join(f.c.stateDir, 'doorbell.json');
  const before = readFileSync(checkpoint, 'utf8');
  f.tick();
  assert.match(f.logs.at(-1).problem, /groupId/);
  assert.equal(readFileSync(checkpoint, 'utf8'), before);
  assert.equal(f.wakes.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.rosterReads.length, 0);
  assert.equal(f.reports.length, 0);

  f.c.groupId = groupId;
  f.restart();
  f.tick();
  assert.equal(storage(f.c).state.seen, 1);
  assert.equal(storage(f.c).state.sending.cursor, 1);
  assert.equal(f.wakes.length, 0);
  f.rosterState = 'active';
  f.rosterDuplicates = true;
  f.tick();
  assert.equal(storage(f.c).state.seen, 1);
  assert.equal(storage(f.c).state.sending.cursor, 1);
  assert.equal(f.wakes.length, 0);
  assert.match(f.reports.at(-1).health.problem, /名册/);

  f.rosterDuplicates = false;
  f.tick(); f.tick();
  assert.equal(storage(f.c).state.seen, 2);
  assert.equal(storage(f.c).state.sending, null);
  assert.deepEqual(f.wakes.map(wake => wake.id), [legacyCheckpoint.lastWake.id]);
});

test('a #702 checkpoint reports the one known wait after upgrade and restart until a reply is seen', t => {
  const f = fixture(t, 'live', undefined, {
    at: legacySeenAt + 12 * 60_000, autoTick: false, unansweredDecisions: false,
  });
  f.add('incoming');
  writeCheckpoint(f, legacyCheckpoint);
  f.inputStates.set(legacyCheckpoint.lastWake.id, 'replied');
  const observedWait = () => {
    const { unanswered, unansweredSince, customerMessages, replied, lastCustomerAt, problem } = f.reports.at(-1).health;
    return { unanswered, unansweredSince, customerMessages, replied, lastCustomerAt, problem };
  };
  const knownWait = { unanswered: 1, unansweredSince: new Date(legacySeenAt).toISOString(), customerMessages: 0, replied: 0,
    lastCustomerAt: new Date(legacySeenAt).toISOString(), problem: null };
  f.tick();
  assert.deepEqual(observedWait(), knownWait);
  assert.equal(storage(f.c).state.seen, 1);
  f.restart(); f.time += 300_000; f.tick();
  assert.deepEqual(observedWait(), knownWait);
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-1-retry')]);
  f.time += 300_000; f.add('outgoing'); f.tick();
  f.restart(); f.time += 300_000; f.tick();
  assert.deepEqual(observedWait(), { ...knownWait, unanswered: 0, unansweredSince: null });
  assert.equal(f.decisions.length, 0);
});

test('health uses each successful page observation when a scan spans Beijing midnight', t => {
  const begin = Date.parse('2026-12-13T15:59:50Z');
  const f = fixture(t, 'live', undefined, { at: begin });
  f.add('incoming', ...Array(49).fill('unknown'), 'outgoing');
  f.afterPage = after => { f.time = begin + (after === 0 ? 5000 : 15_000); };
  f.tick();
  const read = f.reports.at(-1).health;
  assert.equal(read.day, '2026-12-14');
  assert.equal(read.customerMessages, 0);
  assert.equal(read.replied, 0);
  assert.equal(read.unanswered, 0);
  assert.equal(read.lastCustomerAt, '2026-12-13T15:59:55.000Z');
  assert.equal(read.lastReplyAt, '2026-12-13T16:00:05.000Z');
  assert.equal(storage(f.c).state.seen, 51);
});

test('a midnight heartbeat during a scan reports the checkpoint, then publishes the completed scan', t => {
  const begin = Date.parse('2026-12-13T15:59:50Z');
  const f = fixture(t, 'live', undefined, { at: begin });
  f.add('incoming', ...Array(49).fill('unknown'), 'outgoing', ...Array(49).fill('unknown'), 'incoming');
  f.afterPage = after => { f.time = begin + (after === 0 ? 5000 : after === 50 ? 15_000 : 25_000); };
  f.tick();
  assert.deepEqual(f.reports.map(({ health }) => [health.day, health.customerMessages, health.unanswered]), [
    ['2026-12-13', 0, 0],
    ['2026-12-14', 0, 0],
    ['2026-12-14', 1, 1],
  ]);
  assert.equal(f.reports.at(-1).health.lastCustomerAt, '2026-12-13T16:00:15.000Z');
  assert.equal(f.reports.at(-1).health.lastReplyAt, '2026-12-13T16:00:05.000Z');
  assert.equal(storage(f.c).state.seen, 101);
});

test('a page failure cannot commit observed events and a fresh scan counts them exactly once', t => {
  const begin = Date.parse('2026-12-13T15:59:50Z');
  const f = fixture(t, 'live', undefined, { at: begin });
  f.add('incoming', ...Array(49).fill('unknown'), 'outgoing');
  f.afterPage = () => { f.time = begin + 5000; };
  f.readFailure = 50;
  assert.throws(f.tick, /wx unavailable/);
  assert.equal(storage(f.c).state.seen, 0);
  assert.equal(f.reports.at(-1).health.customerMessages, 0);
  assert.equal(f.wakes.length, 0);

  f.readFailure = null;
  f.afterPage = after => { f.time = begin + (after === 0 ? 30_000 : 35_000); };
  f.restart(); f.tick();
  f.time += 300_000;
  f.restart(); f.tick();
  const { day, customerMessages, replied, unanswered, lastCustomerAt, problem } = f.reports.at(-1).health;
  assert.deepEqual({ day, customerMessages, replied, unanswered, lastCustomerAt, problem },
    { day: '2026-12-14', customerMessages: 1, replied: 1, unanswered: 0, lastCustomerAt: '2026-12-13T16:00:20.000Z', problem: null });
  assert.equal(storage(f.c).state.seen, 51);
  assert.equal(f.wakes.length, 1);
});

test('unansweredDecisions=false skips both creating and withdrawing requests while reporting waits', t => {
  const f = fixture(t, 'live', undefined, { groupId });
  f.add('incoming'); f.tick();
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.equal(f.decisions[0].type, 'decision.request.create');
  f.c.unansweredDecisions = false;
  f.add('outgoing', 'incoming'); f.tick();
  const waitingSince = new Date(f.time).toISOString();
  f.time += 10_000; f.tick();
  f.time += 300_000; f.tick();
  assert.equal(f.decisions.length, 1);
  assert.equal(f.reports.at(-1).health.unanswered, 1);
  assert.equal(f.reports.at(-1).health.unansweredSince, waitingSince);
  assert.equal(storage(f.c).state.alerts.length, 1);
});

test('roster configuration leaves the dry-run read-only', t => {
  const f = fixture(t, 'dry-run', undefined, { groupId });
  f.add('incoming'); f.tick(); f.time += 300_000; f.tick();
  assert.ok(f.calls.every(call => call[0] === 'python3'));
  assert.equal(f.rosterReads.length, 0);
  assert.equal(f.reports.length, 0);
  assert.equal(f.logs.filter(row => row.event === '会叫醒').length, 1);
});

test('a configured CLI failure reports a problem, preserving the exact pending wake for restart', t => {
  const f = fixture(t, 'live', undefined, { groupId });
  f.add('incoming');
  f.errors = [1];
  assert.throws(f.tick, /RESULT_UNCONFIRMED/);
  assert.match(f.reports.at(-1).health.problem, /CLI/);
  assert.equal(storage(f.c).state.sending.cursor, 1);
  f.restart();
  f.errors = [3];
  f.tick();
  assert.deepEqual(f.wakes[1], f.wakes[0]);
  assert.ok(f.calls.some(call => call[1] === 'receipts' && call[2] === 'retry' && call[3] === f.wakes[0].operation));
  assert.equal(storage(f.c).state.lastWake.id, f.wakes[0].id);
  assert.equal(storage(f.c).state.sending, null);
  assert.equal(f.reports.at(-1).health.problem, null);
});

test('a roster row for another binding cannot wake or receive these health counts', t => {
  const f = fixture(t, 'live', undefined, { groupId });
  f.group = { conversationId: 'other-conversation' };
  f.add('incoming');
  assert.throws(f.tick, /does not match/);
  assert.equal(f.wakes.length, 0);
  assert.equal(f.reports.length, 1);
  assert.equal(storage(f.c).state.seen, 0);
});

test('configured doorbell reports a Python failure or malformed status before the live process exits', async t => {
  for (const scenario of ['status failure', 'read failure', 'bad status']) {
    await t.test(scenario, t => {
      const dir = mkdtempSync(join(tmpdir(), 'doorbell-error-test-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const path = name => join(dir, name);
      const c = { groupKey: 'jun', groupId, projectId, sessionId, mode: 'live', conversationId: 'fake', owner: 'owner',
        stateDir: path('state'), unansweredSeconds: 60, cliPath: path('cli'), wechatPath: path('wechat.py') };
      writeFileSync(path('config.json'), JSON.stringify(c));
      writeFileSync(c.wechatPath, [
        'import json, pathlib, sys',
        'failed = pathlib.Path(__file__).with_name("fail").exists()',
        'scenario = ' + JSON.stringify(scenario),
        'if failed and (scenario == sys.argv[1] + " failure"):',
        '    print("PRIVATE-OUTPUT", file=sys.stderr)',
        '    sys.exit(1)',
        'if failed and scenario == "bad status":',
        '    print(json.dumps({"binding": {"control": "INVALID"}, "latest_cursor": 0}))',
        'else:',
        '    print(json.dumps({"binding": {}, "latest_cursor": int(failed)}))',
      ].join('\n'));
      const roster = { items: [{ id: groupId, state: 'active', sessionId, conversationId: c.conversationId, wake: 'doorbell' }] };
      writeFileSync(c.cliPath, [
        '#!/usr/bin/env python3',
        'import json, pathlib, sys',
        'if sys.argv[1] == "get":',
        '    print(' + JSON.stringify(JSON.stringify(roster)) + ')',
        'else:',
        '    assert sys.argv[1:3] == ["command", "run"]',
        '    body = json.loads(pathlib.Path(sys.argv[3]).read_text())',
        '    assert body["type"] == "message.group.health.report"',
        '    with pathlib.Path(__file__).with_name("health").open("a") as out:',
        '        out.write(json.dumps(body["health"]) + "\\n")',
        '    print(json.dumps({"status": "applied", "entityId": body["groupId"]}))',
      ].join('\n'), { mode: 0o700 });
      const run = (...flags) => spawnSync(process.execPath, [new URL('./wechat-doorbell.mjs', import.meta.url).pathname,
        '--config', path('config.json'), ...flags], { encoding: 'utf8', timeout: 5000 });
      assert.equal(run('--once').status, 0);
      writeFileSync(path('fail'), '');
      const failed = run();
      assert.equal(failed.status, 1, failed.stderr);
      const reports = readFileSync(path('health'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(reports.length, 2);
      assert.equal(reports[0].problem, null);
      assert.match(reports[1].problem, /微信|格式/);
      assert.equal(storage(c).state.seen, 0);
      assert.doesNotMatch(failed.stdout + failed.stderr + JSON.stringify(reports), /PRIVATE-OUTPUT/);
    });
  }
});

test('another process cannot take the same state lock until release', t => {
  const f = fixture(t);
  const dir = f.c.stateDir;
  const code = "import {acquireLock} from " + JSON.stringify(new URL('./wechat-doorbell.mjs', import.meta.url).href) + "; acquireLock(process.argv[1])()";
  const attempt = () => spawnSync(process.execPath, ['--input-type=module', '-e', code, dir], { encoding: 'utf8' });
  const release = acquireLock(dir);
  try {
    const r = attempt();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /already running/);
  } finally { release(); }
  assert.equal(attempt().status, 0);
});

test('entry point reads a configured Python tool and queues only the generated file through the configured executable', t => {
  const dir = mkdtempSync(join(tmpdir(), 'doorbell-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = name => join(dir, name);
  const c = { groupKey: 'jun', groupId, projectId, sessionId, mode: 'live', conversationId: 'fake', owner: 'owner',
    stateDir: path('state'), unansweredSeconds: 60, cliPath: path('cli'), wechatPath: path('wechat.py') };
  writeFileSync(path('config.json'), JSON.stringify(c));
  writeFileSync(c.wechatPath, [
    'import json, pathlib, sys',
    'cursor = int(pathlib.Path(__file__).with_name("cursor").read_text())',
    'if sys.argv[1:] == ["status", "--id", "fake"]:',
    '    print(json.dumps({"binding":{"control":"active"}, "latest_cursor":cursor}))',
    'elif sys.argv[1:] == ["read", "--id", "fake", "--after","41","--limit","50"]:',
    '    print(json.dumps({"next_cursor":42,"latest_cursor":42,"has_more":False,"events":[{"cursor":42,"direction":"incoming","text":"do not forward"}]}))',
    'else: sys.exit(1)',
  ].join('\n'));
  writeFileSync(c.cliPath, [
    '#!/usr/bin/env python3',
    'import json, pathlib, sys',
    'a = sys.argv[1:]',
    'if a[0] == "get":',
    '    print(json.dumps({"items":[{"id":"' + groupId + '","state":"active","sessionId":"' + sessionId + '","conversationId":"fake","wake":"doorbell"}]}))',
    '    sys.exit(0)',
    'if a[:2] == ["command","run"]:',
    '    x = json.loads(pathlib.Path(a[2]).read_text())',
    '    assert x["type"] == "message.group.health.report"',
    '    print(json.dumps({"status":"applied","entityId":x["groupId"]}))',
    '    sys.exit(0)',
    'assert a[:3] == ["session","input","send"] and a[a.index("--mode")+1] == "queue"',
    'pathlib.Path(__file__).with_name("sent").write_text(pathlib.Path(a[a.index("--file")+1]).read_text())',
    'print(json.dumps({"inputId":a[a.index("--input")+1],"via":"message","messageState":"queued"}))',
  ].join('\n'), { mode: 0o700 });
  const once = (...flags) => {
    const result = spawnSync(process.execPath, [new URL('./wechat-doorbell.mjs', import.meta.url).pathname,
      '--config', path('config.json'), '--once', ...flags], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  writeFileSync(path('cursor'), '41');
  once('--dry-run');
  once();
  writeFileSync(path('cursor'), '42');
  assert.match(once('--dry-run'), /会叫醒/);
  assert.ok(!existsSync(path('sent')));
  once();
  assert.equal(readFileSync(path('sent'), 'utf8'), 'JUN 有新消息，游标到 42');
  assert.equal(storage(c).state.lastWake.id, stableId('doorbell-jun-42'));
});

function coverageFixture(t, { outgoing = true, late = false, sameScan = false, pendingInternal = false } = {}) {
  const at = time => Date.parse('2026-12-14T' + time + 'Z');
  const f = fixture(t, 'live', undefined, { at: at('08:07:44'), unansweredSeconds: 600, autoTick: false,
    internalSenderIds: pendingInternal ? [ownerSender] : undefined });
  const state = () => storage(f.c).state;
  const original = stableId('doorbell-jun-337');
  const followUp = stableId('doorbell-jun-348');
  const retry = stableId('doorbell-jun-348-retry');
  const tick = time => { f.time = at(time); f.tick(); };
  f.events.length = 336;
  f.tick();
  f.add('incoming');
  tick('08:07:45');
  f.inputStates.set(original, 'processing');
  f.add(...Array(11).fill('incoming'));
  if (pendingInternal) f.add(incomingFrom(ownerSender));
  if (sameScan) f.add('outgoing');
  tick('08:29:49');
  f.restart(); // The older input was still processing when the channel recovered.
  tick('08:33:00');
  if (outgoing && !late && !sameScan) f.add({ direction: 'outgoing', kind: 'message_observed' });
  tick('08:37:00');
  f.inputStates.set(original, 'replied');
  return { f, at, tick, state, followUp, retry };
}

test('08:39:48 confirmed follow-up is not retried on the 08:40:21 poll after restart', t => {
  const { f, at, tick, state, followUp } = coverageFixture(t);
  tick('08:39:48');
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-337'), followUp]);
  f.restart();
  tick('08:40:21');
  assert.equal(f.wakes.length, 2, 'the follow-up was delivered only 33 seconds ago');
  assert.equal(state().lastWake.id, followUp);
  assert.equal(state().unanswered.retryFrom, at('08:39:48'));
});

for (const outcome of ['replied', 'completed_without_reply']) {
  test('observed outgoing 349 and the exact follow-up ending ' + outcome + ' settle 348', t => {
    const { f, tick, state, followUp, retry } = coverageFixture(t);
    tick('08:39:48');
    f.restart();
    tick('08:40:21');
    f.inputStates.set(followUp, outcome);
    f.inputStates.set(retry, outcome);
    tick('08:41:00');
    tick('08:50:21');
    tick('09:01:00');
    assert.equal(f.decisions.length, 0, 'no false unanswered decision');
    assert.equal(state().unanswered, null);
    const { unanswered, replied, lastReplyAt } = f.reports.at(-1).health;
    assert.deepEqual({ unanswered, replied, lastReplyAt }, { unanswered: 0, replied: 12, lastReplyAt: '2026-12-14T08:37:00.000Z' });
  });
}

for (const { late, outgoing, sameScan, outcome } of [
  { outgoing: false, outcome: 'replied' },
  { outgoing: false, outcome: 'completed_without_reply' },
  { outgoing: true, late: true, outcome: 'completed_without_reply' },
  { outgoing: true, sameScan: true, outcome: 'completed_without_reply' },
  { outgoing: true, outcome: 'failed' },
]) {
  const label = !outgoing ? 'no outgoing' : late ? 'previous reply seen after the follow-up' :
    sameScan ? 'incoming and outgoing first seen together' : 'earlier outgoing';
  test(label + ' with ' + outcome + ' still needs a retry and one decision', t => {
    const { f, tick, state, followUp, retry } = coverageFixture(t, { outgoing, late, sameScan });
    tick('08:39:48');
    if (late) f.add('outgoing');
    tick('08:40:21'); // The follow-up remains queued.
    f.inputStates.set(followUp, outcome);
    tick('08:41:00');
    assert.equal(state().unanswered.cursor, 348);
    tick('08:49:47');
    assert.equal(f.wakes.length, 2);
    tick('08:49:48');
    assert.equal(f.wakes.at(-1).id, retry);
    tick('08:59:47');
    assert.equal(f.decisions.length, 0);
    tick('08:59:48');
    f.restart();
    tick('09:10:00');
    assert.equal(f.decisions.length, 1);
    assert.equal(f.decisions[0].requestId, stableId('doorbell-jun-348-unanswered'));
  });
}

test('a new incoming after 349 is not covered by the terminal follow-up for 348', t => {
  const { f, tick, state, followUp } = coverageFixture(t);
  tick('08:39:48');
  f.add('incoming');
  tick('08:40:21');
  f.inputStates.set(followUp, 'completed_without_reply');
  tick('08:41:00');
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-350'));
  assert.equal(state().unanswered.cursor, 350);
  f.inputStates.set(stableId('doorbell-jun-350'), 'replied');
  tick('08:51:00');
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-350-retry'));
  tick('09:01:00');
  assert.deepEqual(f.decisions.map(decision => decision.requestId), [stableId('doorbell-jun-350-unanswered')]);
});

test('an unresolved follow-up neither confirms coverage nor permits a duplicate wake', t => {
  const { f, tick, state, followUp } = coverageFixture(t);
  tick('08:39:48');
  f.inputStates.set(followUp, 'unknown');
  f.restart();
  tick('08:50:00');
  assert.equal(state().unanswered.cursor, 348);
  assert.equal(f.wakes.length, 2);
  assert.equal(f.decisions.length, 0);
  f.inputStates.set(followUp, 'manual_pending');
  tick('09:00:00');
  assert.equal(state().unanswered.cursor, 348);
  assert.equal(f.wakes.length, 2);
});

test('unconfirmed follow-up reuses the input and operation and keeps the recorded send time', t => {
  const { f, at, tick, state, followUp, retry } = coverageFixture(t, { outgoing: false });
  f.inputCreatedAt.set(followUp, '2026-12-14T08:39:48.000Z');
  f.errors.push(3);
  assert.throws(() => tick('08:39:48'), /UNCONFIRMED/);
  f.restart();
  tick('08:40:21');
  assert.deepEqual(f.wakes[1], f.wakes[2]);
  assert.equal(state().unanswered.retryFrom, at('08:39:48'));
  f.restart();
  f.inputStates.set(followUp, 'replied');
  tick('08:49:47');
  assert.equal(f.wakes.length, 3);
  tick('08:49:48');
  assert.equal(f.wakes.at(-1).id, retry);
});

test('a reply from the follow-up covers it, with no retry queued behind the follow-up', t => {
  const { f, tick, state, followUp } = coverageFixture(t, { late: true });
  tick('08:39:48');
  f.add('outgoing');
  tick('08:40:21');
  assert.equal(state().unanswered.cursor, 348); // The late reply only settles 337.
  tick('08:49:48');
  assert.equal(f.wakes.at(-1).id, followUp, 'the follow-up is still queued');
  f.inputStates.set(followUp, 'processing');
  f.restart();
  f.add('outgoing');
  tick('08:50:00');
  assert.equal(state().unanswered, null);
  tick('08:59:48');
  assert.equal(f.decisions.length, 0);
});

const ownerSender = 'wxid_fixture_owner';
const customerSender = 'wxid_fixture_customer';
const incomingFrom = sender => ({ direction: 'incoming', kind: 'message_observed',
  message: { sender, sender_name: 'Example member', content: { Text: 'PRIVATE-BODY' } } });

test('an omitted sender list keeps the old read contract and an empty list still requires sender evidence', t => {
  const legacy = fixture(t);
  const classified = fixture(t, 'live', undefined, { internalSenderIds: [] });
  for (const f of [legacy, classified]) {
    f.add(incomingFrom(undefined));
    f.tick();
    assert.ok(f.wakes.length === 1);
  }
  assert.equal(storage(legacy.c).state.unanswered.cursor, 1);
  assert.equal(storage(classified.c).state.unanswered, null);
  for (const invalid of [null, ownerSender, [''], [' user'], [42]]) {
    assert.throws(() => configFrom({ ...legacy.c, internalSenderIds: invalid }), /internalSenderIds/);
  }
});

test('Chell incident: 352–353 wake once and never enter unanswered health, retry or decision', t => {
  const at = time => Date.parse('2026-12-14T' + time + 'Z');
  const f = fixture(t, 'live', undefined, {
    at: at('09:01:39'), autoTick: false, unansweredSeconds: 600, internalSenderIds: [ownerSender],
  });
  f.events.length = 349;
  f.tick();
  // Only 352 and 353 have a fixed sender in the incident account.
  f.add('unknown', 'unknown', incomingFrom(ownerSender), incomingFrom(ownerSender));
  f.time = at('09:01:40');
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  f.state = 'completed_without_reply';
  f.time = at('09:12:04');
  f.restart();
  f.tick();
  f.time = at('09:22:04');
  f.tick();
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-353')]);
  assert.deepEqual(f.decisions, []);
  const { customerMessages, unanswered, unansweredSince } = f.reports.at(-1).health;
  assert.deepEqual({ customerMessages, unanswered, unansweredSince }, { customerMessages: 0, unanswered: 0, unansweredSince: null });
  assert.doesNotMatch(JSON.stringify([f.logs, f.wakes, f.reports, storage(f.c).state]), /PRIVATE-BODY|wxid_fixture_owner/);
});

test('external wait in a mixed batch keeps its cursor and deadline across an internal-only wake and restart', t => {
  const at = time => Date.parse('2026-12-14T' + time + 'Z');
  const f = fixture(t, 'live', undefined, {
    at: at('09:01:39'), autoTick: false, unansweredSeconds: 600, internalSenderIds: [ownerSender],
  });
  const tick = time => { f.time = at(time); f.tick(); };
  const state = () => storage(f.c).state;
  f.events.length = 349;
  f.tick();
  f.add(incomingFrom(customerSender), incomingFrom(customerSender), incomingFrom(ownerSender), incomingFrom(ownerSender));
  tick('09:01:40');
  const wait = { cursor: 351, seenAt: at('09:01:40'), retriedAt: null };
  assert.deepEqual(state().unanswered, wait);
  f.state = 'completed_without_reply';
  f.add(incomingFrom(ownerSender));
  tick('09:08:14');
  f.restart();
  assert.deepEqual(state().unanswered, wait);
  tick('09:11:39');
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-353'), stableId('doorbell-jun-354')]);
  tick('09:12:04');
  tick('09:22:03');
  assert.equal(f.decisions.length, 0);
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-353'), stableId('doorbell-jun-354'), stableId('doorbell-jun-351-retry')]);
  tick('09:22:04');
  f.restart();
  tick('09:32:04');
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-351-unanswered')]);
  assert.equal(f.reports.at(-1).health.customerMessages, 2);
  assert.equal(f.reports.at(-1).health.unanswered, 2);
});

test('the group list uses exact sender IDs and an unidentified incoming cannot advance a customer wait', t => {
  const local = fixture(t, 'live', undefined, { internalSenderIds: [ownerSender] });
  const other = fixture(t, 'live', undefined, { internalSenderIds: ['wxid_fixture_other'], groupKey: 'other', conversationId: 'other-conversation' });
  local.add(incomingFrom(ownerSender));
  other.add(incomingFrom(ownerSender));
  local.tick();
  other.tick();
  assert.deepEqual([local.wakes.length, other.wakes.length], [1, 1]);
  assert.equal(storage(local.c).state.unanswered, null);
  assert.equal(storage(other.c).state.unanswered.cursor, 1);

  local.state = 'completed_without_reply';
  local.add(incomingFrom(customerSender)); // Same display name, different sender.
  local.tick();
  const wait = storage(local.c).state.unanswered;
  assert.equal(wait.cursor, 2);
  local.time += 500;
  local.add(incomingFrom(undefined), incomingFrom(''), incomingFrom({ id: ownerSender }),
    { ...incomingFrom(undefined), sender: ownerSender, senderId: ownerSender });
  local.tick();
  assert.equal(storage(local.c).state.lastWake.cursor, 6);
  assert.deepEqual(storage(local.c).state.unanswered, wait);
  assert.equal(local.logs.filter(row => row.senderClass === 'unknown').length, 4);
  assert.doesNotMatch(JSON.stringify([local.logs, other.logs, storage(local.c).state]), /PRIVATE-BODY|wxid_fixture_/);
});

test('one internal instruction with no prior wait never starts a retry cycle', t => {
  const f = fixture(t, 'live', undefined, { internalSenderIds: [ownerSender] });
  f.add(incomingFrom(ownerSender));
  f.tick();
  f.state = 'completed_without_reply';
  f.time += 10_000;
  f.tick();
  f.time += 10_000;
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(f.wakes.length, 1);
  assert.deepEqual(f.decisions, []);
});

test('covered external wait resolves when the matching follow-up also includes an internal instruction', t => {
  const { f, tick, state } = coverageFixture(t, { pendingInternal: true });
  tick('08:39:48');
  assert.equal(state().unanswered.cursor, 348);
  assert.equal(state().unanswered.replyEvidence.followUpId, stableId('doorbell-jun-349'));
  f.restart();
  f.inputStates.set(stableId('doorbell-jun-349'), 'completed_without_reply');
  tick('08:41:00');
  tick('09:01:00');
  assert.equal(state().unanswered, null);
  assert.deepEqual(f.wakes.map(wake => wake.id), [stableId('doorbell-jun-337'), stableId('doorbell-jun-349')]);
  assert.equal(f.decisions.length, 0);
});

function lateReplyFixture(t) {
  const f = fixture(t);
  const wake = cursor => stableId('doorbell-jun-' + cursor);
  f.add('incoming'); f.tick();                   // 1
  f.inputStates.set(wake(1), 'replied');
  f.add('outgoing'); f.tick();                   // 2 answers 1
  f.add('incoming'); f.time += 1000; f.tick();   // 3 queues a wake behind the earlier turn
  assert.deepEqual(f.wakes.map(w => w.id), [wake(1), wake(3)]);
  f.add('outgoing'); f.time += 1000; f.tick();   // 4 is that earlier turn answering 3, seen while wake 3 is queued
  assert.equal(storage(f.c).state.unanswered.cursor, 3);
  return { f, wake };
}

test('a reply sent by the earlier turn settles the wait once the queued wake finishes, without retry or decision', t => {
  const { f, wake } = lateReplyFixture(t);
  assert.equal(storage(f.c).state.health.unanswered, 1);
  f.inputStates.set(wake(3), 'completed_without_reply');
  f.time += 1000; f.tick();
  const state = storage(f.c).state;
  assert.equal(state.unanswered, null);
  assert.equal(state.health.unanswered, 0);
  assert.equal(state.health.unansweredSince, null);
  assert.deepEqual(f.logs.filter(a => a.event === 'settled').map(a => [a.cursor, a.reply]), [[3, 4]]);
  for (let n = 0; n < 3; n++) { f.time += 20_000; f.tick(); }
  assert.deepEqual(f.wakes.map(w => w.id), [wake(1), wake(3)]);
  assert.deepEqual(f.decisions, []);
});

test('the queued wake still pending keeps the wait, and an open owner request is withdrawn when it settles', t => {
  const { f, wake } = lateReplyFixture(t);
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake(1), wake(3)]);
  assert.equal(f.decisions.length, 1);
  assert.equal(storage(f.c).state.unanswered.cursor, 3);
  f.inputStates.set(wake(3), 'replied');
  f.time += 1000; f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.deepEqual([f.decisions[1].type, f.decisions[1].requestId], ['decision.request.withdraw', stableId('doorbell-jun-3-unanswered')]);
  assert.deepEqual(storage(f.c).state.alerts, []);
});

test('a wake that finished with no reply after the waiting message still retries and alerts', t => {
  const f = fixture(t);
  const id = stableId('doorbell-jun-1');
  f.add('incoming'); f.tick();
  f.inputStates.set(id, 'replied');
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [id, stableId('doorbell-jun-1-retry')]);
  f.inputStates.set(stableId('doorbell-jun-1-retry'), 'replied');
  f.time += 10_000; f.tick();
  assert.equal(f.decisions.length, 1);
  assert.equal(storage(f.c).state.unanswered.cursor, 1);
  assert.equal(f.logs.filter(a => a.event === 'settled').length, 0);
});

const quoteXml = quoted => '<msg><appmsg><type>57</type><refermsg><type>3</type><chatusr>' + quoted + '</chatusr><displayname>Shown name</displayname></refermsg></appmsg></msg>';
const quoteFrom = (sender, referSender, replyText, quoted = sender) => ({ direction: 'incoming', kind: 'message_observed',
  message: { sender, msg_type: 49, sub_type: 57,
    content: { Quote: { refer_sender: referSender, refer_type: 3, reply_text: replyText, ...(quoted ? { raw_xml: quoteXml(quoted) } : {}) } } } });
const textFrom = (sender, text) => ({ direction: 'incoming', kind: 'message_observed', message: { sender, content: { Text: text } } });
const selfNames = ['helper'];
const staffNames = ['Member-S'];

test('addressing follows WeChat quotes and @-list mentions only, and anyone of ours keeps the message timed', () => {
  const to = (content, sender = customerSender) => addressedTo({ sender, content }, { selfNames, staffNames });
  assert.equal(to({ Text: 'done yesterday @Member X\u2005' }), 'other');
  assert.equal(to({ Text: '@Member-X\u2005@Member-Y\u2005 see above' }), 'other');
  assert.equal(to({ Text: '谢谢@张三\u2005' }), 'other');
  assert.equal(to({ Text: 'checked, thanks @Member-X' }), 'other');
  // Ours: the assistant, our staff or everyone, also right after a Han character.
  assert.equal(to({ Text: '@张三\u2005你好，价格多少？麻烦@helper\u2005看下' }), 'self');
  assert.equal(to({ Text: '麻烦@helper看下' }), 'self');
  assert.equal(to({ Text: '@helper\u2005 can you check order 12?' }), 'self');
  assert.equal(to({ Text: '@Member-X\u2005 @HELPER, please check' }), 'self');
  assert.equal(to({ Text: 'verified it yesterday @Member-S\u2005' }), 'self');
  assert.equal(to({ Text: '@Member-X\u2005@Member-S\u2005 is it ok?' }), 'self');
  assert.equal(to({ Text: '@所有人\u2005 new accounts are ready' }), 'self');
  // No @-list mark: a question with no addressee, or an e-mail address, stays timed.
  assert.equal(to({ Text: 'can you check order 12?' }), undefined);
  assert.equal(to({ Text: 'please use member@example.com' }), undefined);
  assert.equal(to({ Text: '发到 abc @qq.com' }), undefined);
  assert.equal(to({ Text: '@helpers hi' }), undefined);
  // Quotes: ours asks us; the sender's own adds nobody; anyone else, or an unknown one, stays timed.
  assert.equal(to({ Quote: { refer_sender: 'helper', reply_text: 'is this the right link? @Member-X\u2005' } }), 'self');
  assert.equal(to({ Quote: { refer_sender: 'Supplier One', raw_xml: quoteXml(customerSender), reply_text: 'verified @Member-X\u2005' } }), 'other');
  assert.equal(to({ Quote: { refer_sender: 'Supplier One', sourceReference: { sender: customerSender }, reply_text: 'ok @Member-X\u2005' } }), 'other');
  assert.equal(to({ Quote: { refer_sender: 'Renamed assistant', raw_xml: quoteXml('wxid_fixture_assistant'), reply_text: 'ok @Member-X\u2005' } }), undefined);
  assert.equal(to({ Quote: { refer_sender: 'Somebody', reply_text: 'what about this one? @Member-X\u2005' } }), undefined);
  assert.equal(to({ Quote: { refer_sender: 'Member-X', raw_xml: quoteXml('wxid_fixture_other'), reply_text: 'what about this one?' } }), undefined);
  assert.equal(to({ Image: {} }), undefined);
  assert.equal(addressedTo(null, { selfNames }), undefined);
});

function markedFixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'doorbell-marks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const noReplyLog = join(dir, 'no-reply.jsonl');
  const f = fixture(t, 'live', undefined, { noReplyLog, ...options });
  f.mark = (...rows) => writeFileSync(noReplyLog, rows.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'a' });
  return f;
}

test('a supplier telling our colleague it is done stays timed until the assistant marks it as needing no reply', t => {
  const f = markedFixture(t, { internalSenderIds: [ownerSender], selfNames, staffNames });
  const wake = stableId('doorbell-jun-1');
  // The supplier quotes its own earlier image and @-mentions a member of our staff.
  f.add(quoteFrom(customerSender, 'Supplier One', 'good morning, we verified it yesterday @Member-S\u2005'));
  f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake]);
  assert.equal(storage(f.c).state.unanswered.cursor, 1, 'a message to our staff is a message to us');
  assert.deepEqual(f.logs.filter(row => row.event === 'incoming').map(row => row.addressed), ['self']);
  f.inputStates.set(wake, 'replied'); // The assistant read it, judged no reply was needed and sent nothing.
  f.time += 5000;
  f.mark({ through: 1, at: '2026-01-01T00:00:00Z' });
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.deepEqual(f.logs.filter(row => row.event === 'no_reply').map(row => [row.cursor, row.through]), [[1, 1]]);
  for (let n = 0; n < 4; n++) { f.time += 10_000; f.tick(); }
  assert.deepEqual(f.wakes.map(w => w.id), [wake], 'no retry');
  assert.deepEqual(f.decisions, []);
  const { customerMessages, replied, unanswered } = storage(f.c).state.health;
  assert.deepEqual({ customerMessages, replied, unanswered }, { customerMessages: 0, replied: 0, unanswered: 0 });
  assert.doesNotMatch(JSON.stringify([f.logs, storage(f.c).state]), /verified|Member-S|Supplier/);
});

test('counter-example: a question to our staff is not silenced; with no mark it is retried and reported', t => {
  const f = markedFixture(t, { selfNames, staffNames });
  f.state = 'replied';
  f.add(quoteFrom(customerSender, 'Supplier One', 'is this one still 10 per account? @Member-S\u2005'));
  f.tick();
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-1'), stableId('doorbell-jun-1-retry')]);
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-1-unanswered')]);
});

test('a supplier talking only to a third party starts no wait, retry or decision', t => {
  const f = fixture(t, 'live', undefined, { internalSenderIds: [ownerSender], selfNames, staffNames });
  const wake = stableId('doorbell-jun-1');
  f.add(textFrom(customerSender, 'ok, sent it to you @Member-X\u2005'));
  f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake], 'the assistant is still woken to read it');
  assert.equal(storage(f.c).state.unanswered, null);
  assert.deepEqual(f.logs.filter(row => row.event === 'incoming').map(row => row.addressed), ['other']);
  f.inputStates.set(wake, 'replied');
  for (let n = 0; n < 4; n++) { f.time += 10_000; f.tick(); }
  assert.deepEqual(f.wakes.map(w => w.id), [wake]);
  assert.deepEqual(f.decisions, []);
  const { customerMessages, unanswered } = storage(f.c).state.health;
  assert.deepEqual({ customerMessages, unanswered }, { customerMessages: 0, unanswered: 0 });
});

test('counter-example: a question to the assistant with its @ right after Chinese text is retried and reported', t => {
  const f = fixture(t, 'live', undefined, { internalSenderIds: [ownerSender], selfNames, staffNames });
  const wake = stableId('doorbell-jun-2');
  f.add(textFrom(customerSender, 'thanks @Member-X\u2005'), textFrom(customerSender, '@张三\u2005你好，价格多少？麻烦@helper\u2005看下'));
  f.tick();
  assert.equal(storage(f.c).state.unanswered.cursor, 2);
  f.inputStates.set(wake, 'replied');
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [wake, stableId('doorbell-jun-2-retry')]);
  f.inputStates.set(stableId('doorbell-jun-2-retry'), 'replied');
  f.time += 10_000; f.tick();
  assert.deepEqual(f.decisions.map(d => [d.type, d.requestId]), [['decision.request.create', stableId('doorbell-jun-2-unanswered')]]);
});

test('counter-example: a question quoting the assistant under a name not in selfNames is retried and reported', t => {
  const f = fixture(t, 'live', undefined, { selfNames, staffNames });
  f.state = 'replied';
  f.add(quoteFrom(customerSender, 'Renamed assistant', 'is this link right? @Member-X\u2005', 'wxid_fixture_assistant'));
  f.tick();
  assert.equal(storage(f.c).state.unanswered.cursor, 1);
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-1'), stableId('doorbell-jun-1-retry')]);
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-1-unanswered')]);
});

test('a later message to a third party keeps the earlier customer wait and its deadline', t => {
  const f = fixture(t, 'live', undefined, { selfNames });
  f.state = 'replied';
  f.add(textFrom(customerSender, 'can you check order 12?'));
  f.tick();
  f.time += 5000;
  f.add(textFrom(customerSender, 'thanks @Member-X\u2005'));
  f.tick();
  assert.deepEqual(storage(f.c).state.unanswered, { cursor: 1, seenAt: 1000, retriedAt: null });
  f.time = 11_000; f.tick();
  assert.equal(f.wakes.at(-1).id, stableId('doorbell-jun-1-retry'));
});

test('the assistant\'s no-reply mark settles a read acknowledgement without retry or decision', t => {
  const f = markedFixture(t);
  const wake = stableId('doorbell-jun-1');
  f.add(textFrom(customerSender, 'ok noted'));
  f.tick();
  assert.equal(storage(f.c).state.unanswered.cursor, 1);
  f.inputStates.set(wake, 'replied');
  f.mark({ through: 1 });
  f.time += 1000; f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  for (let n = 0; n < 3; n++) { f.time += 10_000; f.tick(); }
  assert.deepEqual(f.wakes.map(w => w.id), [wake]);
  assert.deepEqual(f.decisions, []);
});

test('a mark through an earlier cursor leaves a later question waiting', t => {
  const f = markedFixture(t);
  f.state = 'replied';
  f.add(textFrom(customerSender, 'ok noted'));
  f.tick();
  f.mark({ through: 1 });
  f.time += 1000; f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  f.add(textFrom(customerSender, 'can you check order 12?'));
  f.tick();
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-1'), stableId('doorbell-jun-2'), stableId('doorbell-jun-2-retry')]);
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-2-unanswered')]);
});

test('counter-example: a mark past the channel cursor is never cut down, so the real question is still reported', t => {
  const f = markedFixture(t);
  f.state = 'replied';
  f.add(textFrom(customerSender, 'can you check order 12?'));
  f.tick();
  f.mark({ through: 999 }, { through: 1 });
  for (let n = 0; n < 3; n++) { f.time += 10_000; f.tick(); }
  assert.equal(storage(f.c).state.unanswered.cursor, 1);
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-1'), stableId('doorbell-jun-1-retry')]);
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-1-unanswered')]);
  const { noReply } = storage(f.c).state;
  assert.deepEqual({ ...noReply, inode: undefined }, { offset: 0, inode: undefined, through: null, aheadAt: 0 });
  assert.deepEqual(f.logs.filter(row => row.event === 'no_reply_ahead').map(row => [row.through, row.cursor]), [[999, 1]], 'logged once');
});

test('a late no-reply mark withdraws the open request with its own reason; bad and unfinished lines are handled', t => {
  const f = markedFixture(t);
  f.state = 'replied';
  f.add(textFrom(customerSender, 'ok noted'));
  f.tick();
  f.time += 10_000; f.tick();
  f.time += 10_000; f.tick();
  assert.equal(f.decisions.length, 1);
  f.mark({ through: 'one' });
  writeFileSync(f.c.noReplyLog, '{"through": 1', { flag: 'a' }); // A line still being written is read next time.
  f.time += 1000; f.tick();
  assert.equal(f.decisions.length, 1);
  assert.deepEqual(f.logs.filter(row => row.event === 'no_reply_invalid').map(row => row.lines), [1]);
  writeFileSync(f.c.noReplyLog, '}\n', { flag: 'a' });
  f.time += 1000; f.tick();
  assert.deepEqual([f.decisions[1].type, f.decisions[1].reason], ['decision.request.withdraw', '群助手已读，判断无需回复']);
  assert.deepEqual(storage(f.c).state.alerts, []);
  assert.equal(storage(f.c).state.unanswered, null);
});

test('a replaced mark file is read from its start even when it is not shorter', t => {
  const f = markedFixture(t);
  f.state = 'replied';
  f.add(textFrom(customerSender, 'ok noted'));
  f.tick();
  const first = JSON.stringify({ through: 1 });
  f.mark({ through: 1 });
  f.time += 1000; f.tick();
  f.add(textFrom(customerSender, 'thanks'));
  f.tick();
  assert.equal(storage(f.c).state.unanswered.cursor, 2);
  // The new file has a new inode; its one line is as long as the old file.
  const next = JSON.stringify({ through: 2 }).padEnd(first.length + 1) + '\n';
  writeFileSync(f.c.noReplyLog + '.new', next);
  renameSync(f.c.noReplyLog + '.new', f.c.noReplyLog);
  f.time += 1000; f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(storage(f.c).state.noReply.through, 2);
});

test('an older checkpoint with a retry queued behind its original wake still settles by the original turn', t => {
  const f = fixture(t, 'live', undefined, { autoTick: false });
  f.add('incoming', 'outgoing', 'incoming');
  const original = stableId('doorbell-jun-3'), retry = stableId('doorbell-jun-3-retry');
  writeCheckpoint(f, {
    scope: ['jun', projectId, sessionId, 'test-conversation', 'live'], seen: 3, needsWake: null, sending: null,
    lastWake: { cursor: 3, id: retry, previousReplyCursor: 1, originalWake: { id: original, cursor: 3 } },
    unanswered: { cursor: 3, seenAt: 1000, retriedAt: 11_000, repliedBefore: 2 }, alerts: [], lastOutgoing: 2,
  });
  f.inputStates.set(retry, 'queued');
  f.inputStates.set(original, 'processing');
  f.time = 12_000;
  f.add('outgoing'); // The original turn's reply, seen while the old-style retry is queued.
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  f.time = 40_000; f.tick();
  assert.deepEqual(f.decisions, []);
  assert.deepEqual(f.wakes, []);
});

test('selfNames, staffNames and noReplyLog are validated', t => {
  const f = fixture(t, 'live', undefined, { autoTick: false });
  for (const invalid of [[], 'helper', [''], ['@helper'], [' helper'], [42]]) {
    assert.throws(() => configFrom({ ...f.c, selfNames: invalid }), /selfNames/);
    assert.throws(() => configFrom({ ...f.c, selfNames, staffNames: invalid }), /staffNames/);
  }
  assert.throws(() => configFrom({ ...f.c, staffNames }), /selfNames before staffNames/);
  assert.throws(() => configFrom({ ...f.c, noReplyLog: 'relative/no-reply.jsonl' }), /noReplyLog/);
  assert.deepEqual(configFrom({ ...f.c, selfNames: ['Helper 1'] }).selfNames, ['Helper 1']);
});

// The copy deployed before this change polls without a group roster, so its
// checkpoint has no health, no repliedBefore, no lastOutgoingAt and no noReply.
function deployedCheckpoint(unanswered) {
  return {
    scope: ['jun', projectId, sessionId, 'test-conversation', 'live'], seen: 5, needsWake: null, sending: null,
    lastWake: { cursor: 5, id: stableId('doorbell-jun-5'), previousReplyCursor: 3 }, unanswered, alerts: [], lastOutgoing: 4,
  };
}

test('a checkpoint from the deployed copy keeps its pending wait, then retries and reports it', t => {
  const f = fixture(t, 'live', undefined, { autoTick: false, at: 2000 });
  f.add('incoming', 'outgoing', 'incoming', 'outgoing', 'incoming');
  writeCheckpoint(f, deployedCheckpoint({ cursor: 5, seenAt: 1000, retriedAt: null }));
  f.inputStates.set(stableId('doorbell-jun-5'), 'replied');
  f.tick();
  assert.deepEqual(storage(f.c).state.unanswered, { cursor: 5, seenAt: 1000, retriedAt: null });
  const { unanswered, unansweredSince } = storage(f.c).state.health;
  assert.deepEqual({ unanswered, unansweredSince }, { unanswered: 1, unansweredSince: new Date(1000).toISOString() });
  f.time = 11_000; f.tick();
  assert.deepEqual(f.wakes.map(w => w.id), [stableId('doorbell-jun-5-retry')]);
  f.time = 21_000; f.tick();
  assert.deepEqual(f.decisions.map(d => d.requestId), [stableId('doorbell-jun-5-unanswered')]);
});

test('a checkpoint from the deployed copy that already retried reports without another retry, and a later mark withdraws it', t => {
  const dir = mkdtempSync(join(tmpdir(), 'doorbell-marks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const noReplyLog = join(dir, 'no-reply.jsonl');
  const f = fixture(t, 'live', undefined, { autoTick: false, at: 12_000, noReplyLog });
  f.add('incoming', 'outgoing', 'incoming', 'outgoing', 'incoming');
  writeCheckpoint(f, deployedCheckpoint({ cursor: 5, seenAt: 1000, retriedAt: 11_000 }));
  f.state = 'replied';
  f.tick();
  assert.equal(storage(f.c).state.unanswered.cursor, 5);
  f.time = 21_000; f.tick();
  assert.deepEqual(f.wakes, []);
  assert.deepEqual(f.decisions.map(d => d.type), ['decision.request.create']);
  writeFileSync(noReplyLog, JSON.stringify({ through: 5 }) + '\n');
  f.time = 22_000; f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(storage(f.c).state.health.unanswered, 0);
  assert.deepEqual(f.decisions.map(d => [d.type, d.reason]).at(-1), ['decision.request.withdraw', '群助手已读，判断无需回复']);
});

test('a checkpoint from the deployed copy is settled by a later outgoing reply', t => {
  const f = fixture(t, 'live', undefined, { autoTick: false, at: 2000 });
  f.add('incoming', 'outgoing', 'incoming', 'outgoing', 'incoming');
  writeCheckpoint(f, deployedCheckpoint({ cursor: 5, seenAt: 1000, retriedAt: null }));
  f.inputStates.set(stableId('doorbell-jun-5'), 'replied');
  f.add('outgoing');
  f.tick();
  assert.equal(storage(f.c).state.unanswered, null);
  assert.equal(storage(f.c).state.health.unanswered, 0);
});
