import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'); // RFC 9562 URL namespace
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const healthInterval = 5 * 60 * 1000;
export function stableId(name) {
  const bytes = createHash('sha1').update(namespace).update(name).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

class ContractError extends Error {}
class CommandError extends Error {}
function check(ok, message) {
  if (!ok) throw new ContractError(message);
}
const cursorOK = value => Number.isSafeInteger(value) && value >= 0;
export function configFrom(raw, dryRun) {
  const c = { pollSeconds: 30, mode: 'dry-run', unansweredDecisions: true, healthTimeZone: 'Asia/Shanghai', ...raw };
  for (const k of ['cliPath', 'wechatPath', 'stateDir']) check(typeof c[k] === 'string' && isAbsolute(c[k]), k + ' requires an absolute path');
  for (const k of ['projectId', 'sessionId']) check(uuid.test(c[k]), 'Invalid ' + k);
  for (const k of ['owner', 'conversationId']) check(typeof c[k] === 'string' && c[k].trim(), 'Missing ' + k);
  check(c.owner.toLowerCase().trim() !== 'leader', 'Set the group owner');
  check(typeof c.groupKey === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(c.groupKey), 'Invalid groupKey');
  for (const k of ['pollSeconds', 'unansweredSeconds']) check(Number.isSafeInteger(c[k]) && c[k] > 0, 'Set ' + k + ' in seconds');
  check(c.groupId === undefined || (typeof c.groupId === 'string' && uuid.test(c.groupId)), 'Invalid groupId');
  c.groupId = c.groupId?.toLowerCase();
  check(typeof c.unansweredDecisions === 'boolean', 'Invalid unansweredDecisions');
  check(typeof c.healthTimeZone === 'string' && c.healthTimeZone, 'Invalid healthTimeZone');
  try {
    const dates = new Intl.DateTimeFormat('sv-SE', { timeZone: c.healthTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    c.healthDay = at => dates.format(at);
  } catch { throw new ContractError('Invalid healthTimeZone'); }
  check(['dry-run', 'live'].includes(c.mode), 'Invalid mode');
  if (dryRun) c.mode = 'dry-run';
  return c;
}

// The kernel releases flock on process exit. Never unlink the lock inode. Python
// locks a duplicate of the parent's open file description and immediately exits.
export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fd = openSync(join(dir, 'doorbell.lock'), 'a', 0o600);
  const lock = spawnSync('python3', ['-c', 'import fcntl, sys\ntry: fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)\nexcept BlockingIOError: sys.exit(2)'],
    { stdio: ['ignore', 'ignore', 'ignore', fd] });
  if (lock.status === 0) return () => closeSync(fd);
  closeSync(fd);
  throw new Error(lock.status === 2 ? 'Doorbell already running' : 'Cannot acquire doorbell lock');
}

function command(file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  // Neither process output nor event content belongs in operator logs.
  const wxVerb = file === 'python3' ? args[1] : null;
  if (r.status !== 0) {
    const verb = wxVerb ?? args.slice(0, args[0] === 'session' ? 3 : 2).join(' ');
    const error = new CommandError(verb + ' failed (exit ' + (r.status ?? 'unavailable') + ')');
    error.exitCode = r.status;
    error.wxVerb = wxVerb;
    throw error;
  }
  try { return JSON.parse(r.stdout); }
  catch { throw Object.assign(new CommandError('Invalid command response'), { wxVerb }); }
}

export function interfaces(c, run = command) {
  const label = c.groupKey.toUpperCase();
  const wx = (verb, ...args) => run('python3', [c.wechatPath, verb, '--id', c.conversationId, ...args]);
  const cli = (...args) => run(c.cliPath, args);
  const uncertain = new Set();
  function mutate(args, operationId) {
    try {
      const result = run(c.cliPath, args);
      uncertain.delete(operationId);
      return result;
    } catch (error) {
      if (error.exitCode !== 3) throw error;
      if (!c.groupId && !uncertain.has(operationId)) {
        uncertain.add(operationId);
        throw error; // On the next poll send the same IDs, even after a restart.
      }
      // 18590227 keeps an unconfirmed local receipt. Reissuing command run
      // alone cannot dispatch it again. Retry only its immutable stored intent.
      const receipt = cli('receipts', 'retry', operationId); // CLI reconciles before replay.
      if (receipt.state !== 'confirmed' || receipt.operationId !== operationId) throw error;
      uncertain.delete(operationId);
      return receipt.result;
    }
  }
  // Both pinned CLI commands take real filenames. Keep generated metadata in
  // the private state directory and remove it as soon as the child exits.
  function withBody(text, send) {
    const path = join(c.stateDir, 'doorbell-command.tmp');
    writeFileSync(path, text, { mode: 0o600 });
    try { return send(path); } finally { unlinkSync(path); }
  }
  function inputState(id) {
    const r = cli('session', 'input', 'show', c.sessionId, id, '--project', c.projectId);
    check(r.inputId === id && r.via === 'message', 'Unexpected input readback');
    check(['queued', 'processing', 'unknown', 'manual_pending', 'replied', 'completed_without_reply', 'failed', 'cancelled'].includes(r.messageState), 'Unknown message state');
    return r.messageState;
  }
  return {
    status: () => wx('status'),
    read: after => wx('read', '--after', String(after), '--limit', '50'),
    roster() {
      const roster = cli('get', '/api/projects/' + c.projectId + '/message-groups');
      check(Array.isArray(roster?.items), 'Unexpected group roster');
      const group = roster.items.find(item => item?.id === c.groupId);
      check(group && ['trial', 'active', 'human', 'paused'].includes(group.state), 'Group missing or invalid on the roster');
      return group;
    },
    report(health) {
      const operationId = randomUUID();
      const body = { type: 'message.group.health.report', projectId: c.projectId, operationId, groupId: c.groupId, health };
      const result = withBody(JSON.stringify(body), path => mutate(['command', 'run', path], operationId));
      check(result?.status === 'applied' && result.entityId === c.groupId, 'Unexpected health receipt');
    },
    pending: id => ['queued', 'processing', 'unknown', 'manual_pending'].includes(inputState(id)),
    wake(cursor, retry) {
      const name = 'doorbell-' + c.groupKey + '-' + cursor + (retry ? '-retry' : '');
      const id = stableId(name), operationId = stableId(name + '-send');
      const args = ['session', 'input', 'send', c.sessionId, '--project', c.projectId, '--mode', 'queue', '--input', id, '--operation', operationId];
      const result = withBody(label + ' 有新消息，游标到 ' + cursor, path => mutate([...args, '--file', path], operationId));
      if (result.inputId !== id || result.via !== 'message') inputState(id);
      return id;
    },
    decision(cursor, version, owner) {
      const name = 'doorbell-' + c.groupKey + '-' + cursor + '-unanswered';
      const requestId = stableId(name);
      const operationId = stableId(name + (version ? '-withdraw' : '-create'));
      const body = version
        ? { type: 'decision.request.withdraw', expectedVersion: version, reason: '群内已有发出消息' }
        : { type: 'decision.request.create', requestedFrom: owner, subject: label + ' 群客户消息超时未回', question: '请核对群内处理情况，是否需要人工跟进？' };
      const result = withBody(JSON.stringify({ ...body, projectId: c.projectId, requestId, operationId }),
        path => mutate(['command', 'run', path], operationId));
      check(result.status === 'applied' && result.entityId === requestId && Number.isInteger(result.version), 'Unexpected decision receipt');
      return result.version;
    },
  };
}

function scopeOf(c) {
  return [c.groupKey, c.projectId, c.sessionId, c.conversationId, c.mode];
}
export function startState(c) {
  return { scope: scopeOf(c), seen: null, needsWake: null, sending: null, lastWake: null, unanswered: null, alerts: [] };
}

export function storage(c) {
  const path = join(c.stateDir, c.mode === 'dry-run' ? 'doorbell-dry.json' : 'doorbell.json');
  const state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : startState(c);
  check(JSON.stringify(state.scope) === JSON.stringify(scopeOf(c)), 'Checkpoint belongs to different configuration');
  check(state.seen === null || cursorOK(state.seen), 'Invalid saved cursor');
  return {
    state,
    save() {
      writeFileSync(path + '.tmp', JSON.stringify(state) + '\n', { mode: 0o600, flush: true });
      renameSync(path + '.tmp', path);
    },
    record(alert) {
      const file = join(c.stateDir, 'unanswered.jsonl');
      const row = { kind: '未回', cursor: alert.cursor, seenAt: alert.seenAt, at: alert.at };
      // Rare escalation. Atomic replacement also covers a crash between log and checkpoint.
      const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (old.split('\n').some(line => line && JSON.parse(line).cursor === alert.cursor)) return;
      writeFileSync(file + '.tmp', old + JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
      renameSync(file + '.tmp', file);
    },
  };
}

function readPage(io, after) {
  const page = io.read(after);
  check(Array.isArray(page.events) && typeof page.has_more === 'boolean' && cursorOK(page.next_cursor) &&
    page.next_cursor >= after && (!page.has_more || page.next_cursor > after), 'Unexpected read pagination');
  let last = after;
  return { more: page.has_more, next: page.next_cursor, events: page.events.map(({ cursor, direction, kind }) => {
    check(cursorOK(cursor) && cursor > last && cursor <= page.next_cursor && ['incoming', 'outgoing', 'unknown'].includes(direction), 'Unexpected event metadata');
    last = cursor;
    return { cursor, direction, kind: typeof kind === 'string' ? kind : undefined };
  }) };
}

function healthOn(c, state, at) {
  const day = c.healthDay(at);
  if (state.health?.groupId !== c.groupId) {
    state.health = { groupId: c.groupId, timeZone: c.healthTimeZone, day, customerMessages: 0, replied: 0,
      unanswered: 0, unansweredSince: null, slowestReplyMinutes: null, lastCustomerAt: null, lastReplyAt: null,
      reportedAt: null, reportedProblem: null };
  }
  const health = state.health;
  if (health.day !== day || health.timeZone !== c.healthTimeZone) {
    Object.assign(health, { day, timeZone: c.healthTimeZone, customerMessages: 0, replied: 0, slowestReplyMinutes: null, reportedAt: null });
  }
  return health;
}

function recordHealthEvent(c, state, direction, at) {
  const health = healthOn(c, state, at);
  const time = new Date(at).toISOString();
  if (direction === 'incoming') {
    health.customerMessages++;
    health.unanswered++;
    health.unansweredSince ??= time;
    health.lastCustomerAt = time;
  } else {
    if (health.unansweredSince !== null) {
      const minutes = Math.max(0, Math.floor((at - Date.parse(health.unansweredSince)) / 60_000));
      health.slowestReplyMinutes = Math.max(health.slowestReplyMinutes ?? 0, minutes);
    }
    health.replied = health.customerMessages;
    health.unanswered = 0;
    health.unansweredSince = null;
    health.lastReplyAt = time;
  }
}

function publishHealth(c, io, store, now, problem, force = false) {
  const at = now();
  const health = healthOn(c, store.state, at);
  if (!force && problem === health.reportedProblem && health.reportedAt !== null &&
      at >= health.reportedAt && at - health.reportedAt < healthInterval) return;
  const { day, customerMessages, replied, unanswered, unansweredSince, slowestReplyMinutes, lastCustomerAt, lastReplyAt } = health;
  const cap = value => value === null ? null : Math.min(1_000_000, value);
  io.report({ day, customerMessages: cap(customerMessages), replied: cap(replied), unanswered: cap(unanswered),
    unansweredSince, slowestReplyMinutes: cap(slowestReplyMinutes), lastCustomerAt, lastReplyAt, problem });
  health.reportedAt = at;
  health.reportedProblem = problem;
  store.save();
}

export function poll(c, io, store, now = Date.now, log = console.log) {
  if (c.mode === 'dry-run' || !c.groupId) return pollChannel(c, io, store, now, log);

  function reportProblem(problem, force) {
    log({ event: 'problem', problem, at: now() });
    try { publishHealth(c, io, store, now, problem, force); }
    catch { log({ event: 'health_report_failed', at: now() }); }
  }

  let group;
  try { group = io.roster(); }
  catch { reportProblem('无法读取本群名册状态。', false); return; }
  check(group.sessionId === c.sessionId && group.conversationId === c.conversationId && group.wake === 'doorbell',
    'Group roster does not match configured doorbell binding');

  // Keep reporting liveness while the roster holds the group, without consuming the checkpoint.
  const held = group.state === 'human' || group.state === 'paused';
  try {
    if (held) log({ event: group.state, at: now() });
    else pollChannel(c, io, store, now, log, () => {
      // A long paginated scan can outlast a polling interval. Report from the saved checkpoint.
      publishHealth(c, io, store, now, store.state.health?.reportedProblem ?? null);
    });
    publishHealth(c, io, store, now, null);
  } catch (error) {
    const wxProblems = { status: '无法读取微信状态。', read: '无法读取微信消息。' };
    const problem = (error instanceof CommandError && wxProblems[error.wxVerb]) ||
      (error instanceof ContractError ? '门铃数据格式核对失败。' : '门铃轮询或 CLI 命令失败。');
    reportProblem(problem, true);
    throw error;
  }
}

function pollChannel(c, io, store, now, log, heartbeat) {
  const s = store.state;
  const status = io.status();
  const binding = status?.binding;
  check(binding && typeof binding === 'object' && !Array.isArray(binding), 'Check status binding');
  // M1 omits control even for a valid binding.
  const control = Object.hasOwn(binding, 'control') ? binding.control : 'active';
  check(['active', 'taken_over'].includes(control) && cursorOK(status.latest_cursor), 'Check status binding.control and latest_cursor');
  if (control === 'taken_over') { log({ event: 'taken_over', at: now() }); return; }
  if (s.seen === null) { s.seen = status.latest_cursor; store.save(); log({ event: 'baseline', cursor: s.seen }); return; }
  check(status.latest_cursor >= s.seen, 'Channel cursor regressed');
  if (status.latest_cursor > s.seen) {
    let after = s.seen;
    const events = [];
    let more;
    for (let n = 0; n < 10; n++) {
      if (n > 0) heartbeat?.();
      const page = readPage(io, after);
      events.push(...page.events);
      after = page.next;
      more = page.more;
      if (!more) break;
    }
    check(more || after >= status.latest_cursor, 'Read ended before status cursor');
    for (const { cursor, direction, kind } of events) {
      const edited = kind === 'message_updated';
      if (direction === 'unknown') {
        log({ event: 'unknown', cursor, kind, at: now() });
        s.needsWake = cursor;
      } else if (direction === 'incoming') {
        const seenAt = now();
        log({ event: c.mode === 'dry-run' ? '会叫醒' : 'incoming', cursor, at: seenAt });
        s.needsWake = cursor;
        if (!edited) s.unanswered = { cursor, seenAt, retriedAt: null };
        if (!edited && heartbeat) recordHealthEvent(c, s, direction, seenAt);
      } else if (!edited) {
        s.unanswered = null;
        for (const alert of s.alerts) alert.answered = true;
        if (heartbeat) recordHealthEvent(c, s, direction, now());
      }
    }
    s.seen = after;
    store.save();
    if (more) return; // Continue from the saved page before deciding whether the customer is still waiting.
  }
  if (c.mode === 'dry-run') return;

  if (!s.sending && s.needsWake !== null) {
    if (!s.lastWake || !io.pending(s.lastWake.id)) s.sending = { cursor: s.needsWake, retry: false };
    s.needsWake = null;
    store.save();
  }
  const waiting = s.unanswered;
  const timeout = c.unansweredSeconds * 1000;
  if (!s.sending && waiting && waiting.retriedAt === null && now() - waiting.seenAt >= timeout) {
    s.sending = { cursor: waiting.cursor, retry: true };
    store.save();
  }
  if (s.sending) {
    const { cursor, retry } = s.sending;
    const id = io.wake(cursor, retry);
    s.lastWake = { cursor, id };
    if (retry && waiting?.cursor === cursor) waiting.retriedAt = now();
    s.sending = null;
    store.save();
  }
  if (c.unansweredDecisions === false) return;
  if (waiting?.retriedAt != null && now() - waiting.retriedAt >= timeout && !s.alerts.some(a => !a.answered)) {
    s.alerts.push({ cursor: waiting.cursor, seenAt: waiting.seenAt, at: now(), version: null, owner: c.owner, answered: false });
    store.save();
  }
  let deferredError;
  for (const alert of [...s.alerts]) {
    try {
      if (alert.version === null) {
        store.record(alert);
        alert.version = io.decision(alert.cursor, null, alert.owner);
        store.save();
      }
      if (alert.answered) {
        io.decision(alert.cursor, alert.version, alert.owner);
        s.alerts.splice(s.alerts.indexOf(alert), 1);
        store.save();
      }
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      // Keep the original receipt for the operator; one old decision must
      // not block unrelated new requests if its version has changed.
      deferredError = error;
    }
  }
  if (deferredError) throw deferredError;
}

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, 'dry-run': { type: 'boolean' }, once: { type: 'boolean' } } });
  check(values.config, 'Use --config FILE [--dry-run] [--once]');
  const c = configFrom(JSON.parse(readFileSync(values.config, 'utf8')), values['dry-run']);
  const release = acquireLock(c.stateDir);
  try {
    const io = interfaces(c), store = storage(c);
    do {
      try { poll(c, io, store, Date.now, event => console.log(JSON.stringify(event))); }
      catch (error) {
        if ((c.mode === 'live' && c.groupId) || !(error instanceof CommandError) || values.once) throw error;
        console.error(error.message);
      }
      if (!values.once) {
        const delay = c.pollSeconds * 1000;
        const at = Date.now();
        const nextHealth = (store.state.health?.reportedAt ?? at) + healthInterval - at;
        await sleep(c.mode === 'live' && c.groupId ? Math.min(delay, nextHealth > 0 ? nextHealth : healthInterval) : delay);
      }
    } while (!values.once);
  } finally { release(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
