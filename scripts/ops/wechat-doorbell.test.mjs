import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireLock, configFrom, interfaces, poll, stableId, storage } from './wechat-doorbell.mjs';

const projectId = '00000000-0000-4000-8000-000000000001';
const sessionId = '00000000-0000-4000-8000-000000000002';
const groupId = '00000000-0000-4000-8000-000000000003';

function fixture(t, mode = 'live', binding, { at = 1000, ...config } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'doorbell-test-'));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const c = configFrom({ projectId, sessionId, cliPath: '/fake/cli', wechatPath: '/fake/wechat.py', owner: 'group-owner',
    conversationId: 'test-conversation', groupKey: 'jun', stateDir, mode, unansweredSeconds: 10, ...config });
  const f = { c, calls: [], wakes: [], decisions: [], reports: [], logs: [], events: [], time: at, control: 'active', binding,
    state: 'queued', rosterState: 'active', errors: [] };
  const conversation = { conversation_id: c.conversationId, talker: 'example-chat', name: 'Example group', kind: 'group' };
  const value = (args, key) => args[args.indexOf(key) + 1];
  const run = (file, args) => {
    f.calls.push([file, ...args]);
    if (file === 'python3') {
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
      return { conversation, after, events, next_cursor: next, has_more: next < f.events.length,
        latest_cursor: f.events.length, history_complete: false };
    }
    assert.equal(file, c.cliPath);
    if (args[0] === 'get') {
      assert.deepEqual(args, ['get', '/api/projects/' + projectId + '/message-groups']);
      if (f.rosterError) throw new Error('roster unavailable');
      return { items: [{ id: groupId, state: f.rosterState, sessionId, conversationId: c.conversationId, wake: 'doorbell', ...f.group }] };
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
      f.decisions.push(d);
      return { status: 'applied', entityId: d.requestId, version: d.expectedVersion ? d.expectedVersion + 1 : 1 };
    }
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
    return { inputId, via: 'message', outcome: 'queued', messageState: f.state };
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
  f.tick();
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

test('last incoming starts a local timer, then one retry, one unanswered record and one owner request until outgoing', t => {
  const f = fixture(t);
  f.add('incoming'); f.tick();
  f.time += 9000; f.add('incoming'); f.tick();
  f.time += 9999; f.tick();
  assert.equal(f.wakes.length, 1);
  f.time++; f.tick();
  assert.equal(f.wakes[1].id, stableId('doorbell-jun-2-retry'));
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
  assert.equal(f.wakes.length, 2);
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
  const c = { groupKey: 'jun', projectId, sessionId, mode: 'live', conversationId: 'fake', owner: 'owner',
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
