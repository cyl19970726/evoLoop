import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'); // RFC 9562 URL namespace
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const healthInterval = 5 * 60 * 1000;
const unresolvedWake = ['unknown', 'manual_pending'];
const busyWake = ['queued', 'processing'];
const pendingWake = [...busyWake, ...unresolvedWake];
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
const senderIdOK = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]+$/.test(value);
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
  check(c.internalSenderIds === undefined || (Array.isArray(c.internalSenderIds) && c.internalSenderIds.every(senderIdOK)),
    'Set internalSenderIds to an array of exact WeChat sender IDs');
  const namesOK = names => Array.isArray(names) && names.length > 0 &&
    names.every(name => typeof name === 'string' && /^[^@\s\u2005][^@\u2005\n]{0,39}$/.test(name) && name.trim() === name);
  check(c.selfNames === undefined || namesOK(c.selfNames), 'Set selfNames to the names this group uses to @-mention its assistant');
  check(c.staffNames === undefined || namesOK(c.staffNames), 'Set staffNames to the group names of our own staff');
  check(c.staffNames === undefined || c.selfNames !== undefined, 'Set selfNames before staffNames');
  check(c.noReplyLog === undefined || (typeof c.noReplyLog === 'string' && isAbsolute(c.noReplyLog)), 'noReplyLog requires an absolute path');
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
  function mutate(args, operationId, recover = true) {
    try {
      return run(c.cliPath, args);
    } catch (error) {
      if (error.exitCode !== 3 || !recover) throw error;
      // 18590227 keeps an unconfirmed local receipt. Reissuing command run
      // alone cannot dispatch it again. Retry only its immutable stored intent.
      const receipt = cli('receipts', 'retry', operationId); // CLI reconciles before replay.
      if (receipt.state !== 'confirmed' || receipt.operationId !== operationId) throw error;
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
  function inputRecord(id) {
    const r = cli('session', 'input', 'show', c.sessionId, id, '--project', c.projectId);
    check(r.inputId === id && r.via === 'message', 'Unexpected input readback');
    check(['queued', 'processing', 'unknown', 'manual_pending', 'replied', 'completed_without_reply', 'failed', 'cancelled'].includes(r.messageState), 'Unknown message state');
    return r;
  }
  return {
    status: () => wx('status'),
    read: after => wx('read', '--after', String(after), '--limit', '50'),
    roster() {
      const roster = cli('get', '/api/projects/' + c.projectId + '/message-groups');
      check(Array.isArray(roster?.items), '群名册返回格式无法核对。');
      const groups = roster.items.filter(item => item?.id === c.groupId);
      check(groups.length === 1, '群名册中没有与 groupId 唯一匹配的登记项。');
      const [group] = groups;
      check(['trial', 'active', 'human', 'paused'].includes(group.state), '群名册中的本群状态无法确认。');
      return group;
    },
    report(health) {
      const operationId = randomUUID();
      const body = { type: 'message.group.health.report', projectId: c.projectId, operationId, groupId: c.groupId, health };
      const result = withBody(JSON.stringify(body), path => mutate(['command', 'run', path], operationId));
      check(result?.status === 'applied' && result.entityId === c.groupId, 'Unexpected health receipt');
    },
    wakeState: id => inputRecord(id).messageState,
    wake(cursor, retry, recovering, fromCursor) {
      const name = 'doorbell-' + c.groupKey + '-' + cursor + (retry ? '-retry' : '');
      const id = stableId(name), operationId = stableId(name + '-send');
      const args = ['session', 'input', 'send', c.sessionId, '--project', c.projectId, '--mode', 'queue', '--input', id, '--operation', operationId];
      const start = fromCursor === undefined ? '' : '从游标 ' + fromCursor + ' 起，';
      let result = withBody(label + ' 有新消息，' + start + '游标到 ' + cursor,
        path => mutate([...args, '--file', path], operationId, recovering));
      if (result.inputId !== id || result.via !== 'message') result = inputRecord(id);
      const message = result.detail?.message;
      const sentAt = message?.id === id ? Date.parse(message.createdAt) : NaN;
      return { id, sentAt: Number.isFinite(sentAt) ? sentAt : null };
    },
    decision(cursor, version, owner, reason = '群内已有发出消息') {
      const name = 'doorbell-' + c.groupKey + '-' + cursor + '-unanswered';
      const requestId = stableId(name);
      const operationId = stableId(name + (version ? '-withdraw' : '-create'));
      const body = version
        ? { type: 'decision.request.withdraw', expectedVersion: version, reason }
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

// Only WeChat's own addressing counts, never what the words mean. A message
// is "other" only when it @-mentions members and every one of them is outside
// the assistant, our staff and everyone. WeChat ends a name picked from the @
// list with U+2005; the last one can lose it when the text is trimmed. In
// Chinese the @ often follows a character or punctuation, so only a letter,
// digit, "_" or "." before it (an e-mail address) rules it out.
// A quote of the assistant or our staff asks us. A quote of the sender's own
// message adds nobody. A quote of anyone else, or of a sender that cannot be
// told, keeps the message timed whatever it mentions.
const everyone = ['所有人', 'all', 'everyone'];
const mention = /(?<![\w.])@([^@\s\u2005][^@\u2005\n]{0,39})\u2005|(?<![\w.])@([^@\s\u2005]{1,40})$/gu;
const domain = /^[\w-]+(?:\.[\w-]+)+$/;
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const quotedUser = xml => typeof xml === 'string' ? /<refermsg>[\s\S]*?<chatusr>([^<]+)<\/chatusr>/.exec(xml)?.[1] : undefined;
export function addressedTo(message, { selfNames, staffNames = [] }) {
  const content = message?.content;
  if (!content || typeof content !== 'object') return undefined;
  const quote = content.Quote && typeof content.Quote === 'object' ? content.Quote : null;
  const text = typeof content.Text === 'string' ? content.Text : typeof quote?.reply_text === 'string' ? quote.reply_text : '';
  const ours = [...selfNames, ...staffNames, ...everyone];
  const isOurs = name => ours.some(own => own.toLowerCase() === name.trim().toLowerCase());
  if (typeof quote?.refer_sender === 'string' && isOurs(quote.refer_sender)) return 'self';
  // Generous for us: "@helper," or "麻烦@helper看下" still asks us; "@helpers" does not.
  const toUs = new RegExp('(?<![\\w.])@(?:' + ours.map(escaped).join('|') + ')(?![A-Za-z0-9_])', 'iu');
  if (toUs.test(text)) return 'self';
  if (quote) {
    const quoted = quotedUser(quote.raw_xml) ?? quote.sourceReference?.sender;
    if (typeof quoted !== 'string' || quoted !== message.sender) return undefined;
  }
  const others = [...text.matchAll(mention)].map(m => m[1] ?? m[2]).filter(name => !domain.test(name.trim()));
  if (others.some(isOurs)) return 'self';
  return others.length ? 'other' : undefined;
}
function readPage(io, after, now, internalSenderIds, names) {
  const page = io.read(after);
  const observedAt = now();
  check(Array.isArray(page.events) && typeof page.has_more === 'boolean' && cursorOK(page.next_cursor) &&
    page.next_cursor >= after && (!page.has_more || page.next_cursor > after), 'Unexpected read pagination');
  let last = after;
  return { more: page.has_more, next: page.next_cursor, events: page.events.map(({ cursor, direction, kind, message }) => {
    check(cursorOK(cursor) && cursor > last && cursor <= page.next_cursor && ['incoming', 'outgoing', 'unknown'].includes(direction), 'Unexpected event metadata');
    last = cursor;
    let senderClass;
    if (direction === 'incoming' && internalSenderIds !== undefined) {
      const id = message?.sender;
      senderClass = !senderIdOK(id) ? 'unknown' : internalSenderIds.includes(id) ? 'internal' : 'external';
    }
    const addressed = direction === 'incoming' && names.selfNames !== undefined ? addressedTo(message, names) : undefined;
    // Keep only the classification past the read boundary.
    return { cursor, direction, kind: typeof kind === 'string' ? kind : undefined, observedAt, senderClass, addressed };
  }) };
}

function healthFor(c, state, day) {
  if (state.health?.groupId !== c.groupId) {
    const waiting = state.unanswered;
    // #702 kept the latest unanswered message, so only that wait can be recovered.
    const knownWait = waiting && cursorOK(waiting.cursor) && state.seen !== null && waiting.cursor <= state.seen &&
      cursorOK(waiting.seenAt) && Number.isFinite(new Date(waiting.seenAt).valueOf());
    const since = knownWait ? new Date(waiting.seenAt).toISOString() : null;
    state.health = { groupId: c.groupId, timeZone: c.healthTimeZone, day, customerMessages: 0, replied: 0,
      unanswered: knownWait ? 1 : 0, unansweredSince: since, slowestReplyMinutes: null, lastCustomerAt: since,
      lastReplyAt: null, reportedAt: null, reportedDay: null, reportedProblem: null };
  }
  const health = state.health;
  if (!health.waits) {
    // Old checkpoints have only a count and the latest known cursor. Keep
    // that count together until an outgoing event can cover the whole range.
    health.waits = health.unanswered ? [{
      cursor: state.unanswered?.cursor ?? state.seen, time: health.unansweredSince, count: health.unanswered,
      day: health.day, dailyCount: health.customerMessages - health.replied,
    }] : [];
  }
  if (health.timeZone !== c.healthTimeZone) {
    Object.assign(health, { day, timeZone: c.healthTimeZone, customerMessages: 0, replied: 0, slowestReplyMinutes: null, reportedAt: null });
    for (const wait of health.waits) wait.dailyCount = 0;
  }
  return health;
}

function recordHealthEvent(c, state, direction, at, cursor) {
  const day = c.healthDay(at);
  const health = healthFor(c, state, day);
  if (health.day !== day) Object.assign(health, { day, customerMessages: 0, replied: 0, slowestReplyMinutes: null });
  const time = new Date(at).toISOString();
  if (direction === 'incoming') {
    health.waits.push({ cursor, time, count: 1, day, dailyCount: 1 });
    health.customerMessages++;
    health.unanswered++;
    health.unansweredSince ??= time;
    health.lastCustomerAt = time;
    return;
  }
  health.lastReplyAt = time;
  coverHealthWaits(health, cursor, at, day);
}

// A wait the assistant read and marked as needing no reply leaves the counts
// as if that message had not been a customer request; it is not a reply.
function coverHealthWaits(health, cursor, at, day, noReply = false) {
  const first = health.waits[0];
  if (!first || first.cursor > cursor) return;
  if (health.day === day && !noReply) {
    const minutes = Math.max(0, Math.floor((at - Date.parse(first.time)) / 60_000));
    health.slowestReplyMinutes = Math.max(health.slowestReplyMinutes ?? 0, minutes);
  }
  let covered = 0;
  for (const wait of health.waits) {
    if (wait.cursor > cursor) break;
    health.unanswered -= wait.count;
    if (wait.day === day && health.day === day) {
      if (noReply) health.customerMessages -= wait.dailyCount;
      else health.replied += wait.dailyCount;
    }
    covered++;
  }
  health.waits.splice(0, covered);
  health.unansweredSince = health.waits[0]?.time ?? null;
}

function publishHealth(c, io, store, now, problem, force = false) {
  const at = now();
  const day = c.healthDay(at);
  const health = healthFor(c, store.state, day);
  if (!force && day === health.reportedDay && problem === health.reportedProblem && health.reportedAt !== null &&
      at >= health.reportedAt && at - health.reportedAt < healthInterval) return false;
  const { customerMessages, replied, unanswered, unansweredSince, slowestReplyMinutes, lastCustomerAt, lastReplyAt } = health;
  // A heartbeat can run while a scan is staging pages. Project today's snapshot
  // without rolling the stored counters ahead of those pages.
  const today = health.day === day;
  const cap = value => value === null ? null : Math.min(1_000_000, value);
  io.report({ day, customerMessages: today ? cap(customerMessages) : 0, replied: today ? cap(replied) : 0,
    unanswered: cap(unanswered), unansweredSince, slowestReplyMinutes: today ? cap(slowestReplyMinutes) : null,
    lastCustomerAt, lastReplyAt, problem });
  health.reportedAt = at;
  health.reportedDay = day;
  health.reportedProblem = problem;
  store.save();
  return true;
}

export function poll(c, io, store, now = Date.now, log = console.log) {
  if (c.mode === 'dry-run') return pollChannel(c, io, store, now, log);
  if (!c.groupId) {
    log({ event: 'problem', problem: '正式轮询缺少 groupId。请填写群名册登记项的 ID，再重启门铃。', at: now() });
    return;
  }

  function reportProblem(problem, force) {
    log({ event: 'problem', groupId: c.groupId, problem, at: now() });
    try { publishHealth(c, io, store, now, problem, force); }
    catch { log({ event: 'health_report_failed', at: now() }); }
  }

  let group;
  try { group = io.roster(); }
  catch (error) { reportProblem(error instanceof ContractError ? error.message : '无法读取本群名册状态。', false); return; }
  check(group.sessionId === c.sessionId && group.conversationId === c.conversationId && group.wake === 'doorbell',
    'Group roster does not match configured doorbell binding');

  // Keep reporting liveness while the roster holds the group, without consuming the checkpoint.
  const held = group.state === 'human' || group.state === 'paused';
  try {
    healthFor(c, store.state, c.healthDay(now()));
    let reportedBeforeCommit = false;
    if (held) log({ event: group.state, at: now() });
    else pollChannel(c, io, store, now, log, () => {
      // A long paginated scan can outlast a polling interval. Report from the saved checkpoint.
      if (publishHealth(c, io, store, now, store.state.health?.reportedProblem ?? null)) reportedBeforeCommit = true;
    });
    publishHealth(c, io, store, now, null, reportedBeforeCommit);
  } catch (error) {
    const wxProblems = { status: '无法读取微信状态。', read: '无法读取微信消息。' };
    const problem = (error instanceof CommandError && wxProblems[error.wxVerb]) ||
      (error instanceof ContractError ? '门铃数据格式核对失败。' : '门铃轮询或 CLI 命令失败。');
    reportProblem(problem, true);
    throw error;
  }
}

// The group assistant appends {"through": N} after reading the group through
// cursor N when nothing up to N still needs a message from it. Read only the
// complete lines added since the last poll. Another inode or a shorter file
// was replaced, so read it again. A line that cannot be a mark is skipped. A
// mark past the channel's cursor is never applied or cut down: reading stops
// before it and tries again once the channel has caught up.
function readNoReplyMarks(c, s, latest, log, at) {
  if (!c.noReplyLog || !existsSync(c.noReplyLog)) return s.noReply?.through ?? null;
  const fd = openSync(c.noReplyLog, 'r');
  try {
    const { size, ino } = fstatSync(fd);
    const saved = s.noReply ?? {};
    let from = saved.offset ?? 0;
    if (size < from || (saved.inode !== undefined && saved.inode !== ino)) from = 0;
    const bytes = Buffer.alloc(size - from);
    const length = readSync(fd, bytes, 0, bytes.length, from);
    let through = saved.through ?? null, read = 0, invalid = 0, ahead = null;
    for (let stop; (stop = bytes.indexOf(0x0a, read)) !== -1 && stop < length;) {
      const line = bytes.subarray(read, stop).toString('utf8');
      let row;
      try { row = line.trim() ? JSON.parse(line) : null; } catch { row = undefined; }
      if (row !== null && !cursorOK(row?.through)) invalid++;
      else if (row !== null && row.through > latest) { ahead = row.through; break; }
      else if (row !== null) through = Math.max(through ?? 0, row.through);
      read = stop + 1;
    }
    if (invalid) log({ event: 'no_reply_invalid', lines: invalid, at });
    const offset = from + read;
    if (ahead !== null && saved.aheadAt !== offset) log({ event: 'no_reply_ahead', through: ahead, cursor: latest, at });
    s.noReply = { offset, inode: ino, through, ...(ahead !== null ? { aheadAt: offset } : {}) };
    return through;
  } finally { closeSync(fd); }
}

function pollChannel(c, io, store, now, log, heartbeat) {
  const s = store.state;
  const retryingSavedWake = s.sending !== null;
  const wakeStates = new Map();
  function wakeState(wake) {
    if (!wake) return null;
    if (!wakeStates.has(wake.id)) wakeStates.set(wake.id, io.wakeState(wake.id));
    return wakeStates.get(wake.id);
  }
  function clearCoveredWait(cursor, noReply = false) {
    if (s.unanswered?.cursor <= cursor) s.unanswered = null;
    for (const alert of s.alerts) {
      if (alert.cursor <= cursor && !alert.answered) {
        alert.answered = true;
        if (noReply) alert.noReply = true;
      }
    }
  }
  function rememberWake(cursor) {
    s.needsWakeFrom ??= s.needsWake ?? cursor;
    s.needsWake = cursor;
  }
  function stageWake(cursor, retry) {
    s.sending = { cursor, retry };
    // A retry is sent only after the earlier wake has ended, so it never
    // queues behind it. A checkpoint from an older version can still carry
    // originalWake for a retry queued that way; the reply check reads it.
    if (!retry && s.lastWake?.cursor < cursor) {
      s.sending.previousReplyCursor = s.lastWake.cursor;
    }
    if (s.needsWake !== null && cursor >= s.needsWake) {
      if (s.lastWake) s.sending.fromCursor = s.needsWakeFrom ?? s.needsWake;
      s.needsWake = null;
      delete s.needsWakeFrom;
    }
    store.save();
  }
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
      const page = readPage(io, after, now, c.internalSenderIds, { selfNames: c.selfNames, staffNames: c.staffNames });
      events.push(...page.events);
      after = page.next;
      more = page.more;
      if (!more) break;
    }
    check(more || after >= status.latest_cursor, 'Read ended before status cursor');
    // Read wake status before applying events. A CLI error can publish a
    // health report, which must still use the previous complete checkpoint.
    const wake = s.sending ?? s.lastWake;
    const hasOutgoing = c.mode === 'live' && events.some(e => e.direction === 'outgoing' && e.kind !== 'message_updated');
    // While the latest wake has no confirmed execution, an outgoing event
    // can be the preceding wake's reply arriving late.
    let previousReplyCursor;
    if (hasOutgoing && wake?.previousReplyCursor !== undefined &&
        (s.sending || ['queued', ...unresolvedWake].includes(wakeState(s.lastWake)))) {
      const originalState = wakeState(wake.originalWake);
      previousReplyCursor = wake.previousReplyCursor;
      if (['processing', 'replied', 'completed_without_reply'].includes(originalState)) {
        previousReplyCursor = Math.max(previousReplyCursor, wake.originalWake.cursor);
      }
    }
    const mayAnswerEarlierWake = hasOutgoing && wake &&
      (s.needsWake > wake.cursor || events.some(e => e.cursor > wake.cursor && e.direction !== 'outgoing')) &&
      (s.sending || wakeState(s.lastWake) !== 'queued');
    const previousWait = s.unanswered;
    for (const { cursor, direction, kind, observedAt, senderClass, addressed } of events) {
      const edited = kind === 'message_updated';
      if (direction === 'unknown') {
        log({ event: 'unknown', cursor, kind, at: observedAt });
        rememberWake(cursor);
      } else if (direction === 'incoming') {
        const seenAt = observedAt;
        log({ event: c.mode === 'dry-run' ? '会叫醒' : 'incoming', cursor, at: seenAt, ...(senderClass ? { senderClass } : {}),
          ...(addressed ? { addressed } : {}) });
        rememberWake(cursor);
        // A customer talking to another member still wakes the assistant, but
        // is not waiting on it. Any earlier wait keeps its own timer.
        if (!edited && (senderClass === undefined || senderClass === 'external') && addressed !== 'other') {
          // The newest reply seen before this message: a later reply may only settle it if
          // the earlier wake's own reply was already accounted for by then.
          s.unanswered = { cursor, seenAt, retriedAt: null, ...(s.lastOutgoing ? { repliedBefore: s.lastOutgoing } : {}) };
          if (heartbeat) recordHealthEvent(c, s, direction, seenAt, cursor);
        }
      } else if (!edited) {
        // WeChat gives the outgoing event's position, not which customer it
        // answers. Limit the preceding wake to the cursor it carried.
        let covered = Math.min(cursor - 1, previousReplyCursor ?? Infinity);
        if (mayAnswerEarlierWake && s.needsWake > wake.cursor) covered = Math.min(covered, wake.cursor);
        const waiting = s.unanswered;
        // A normal outgoing may cover the pending customer range if it was
        // observed during the earlier input, before the follow-up was queued.
        // Retain the fact until the exact follow-up finishes. A late outgoing
        // seen after dispatch cannot confirm that follow-up's older wait.
        const pendingFrom = s.needsWakeFrom ?? s.needsWake;
        if (waiting && waiting === previousWait && s.needsWake !== null &&
            waiting.cursor >= pendingFrom && waiting.cursor <= s.needsWake &&
            covered < waiting.cursor && waiting.cursor < cursor &&
            !s.sending && wakeState(wake) === 'processing') {
          waiting.replyEvidence ??= { outgoingCursor: cursor, observedAt };
        }
        clearCoveredWait(covered);
        if (heartbeat) recordHealthEvent(c, s, direction, observedAt, covered);
        // Remember the newest reply even when it was limited above: it can
        // still settle a wait once the wake that carried that wait finishes.
        if (cursor > (s.lastOutgoing ?? 0)) { s.lastOutgoing = cursor; s.lastOutgoingAt = observedAt; }
      }
    }
    s.seen = after;
    store.save();
    if (more) return; // Continue from the saved page before deciding whether the customer is still waiting.
  }
  if (c.mode === 'dry-run') return;

  const marksBefore = JSON.stringify(s.noReply ?? null);
  const noReplyThrough = readNoReplyMarks(c, s, status.latest_cursor, log, now());
  if (JSON.stringify(s.noReply ?? null) !== marksBefore) store.save();
  if (noReplyThrough !== null) {
    const waited = s.unanswered;
    const open = s.alerts.some(alert => !alert.answered && alert.cursor <= noReplyThrough);
    const counted = Boolean(heartbeat) && s.health?.waits?.[0]?.cursor <= noReplyThrough;
    if (waited?.cursor <= noReplyThrough || open || counted) {
      clearCoveredWait(noReplyThrough, true);
      if (counted) coverHealthWaits(s.health, noReplyThrough, now(), c.healthDay(now()), true);
      if (waited?.cursor <= noReplyThrough) log({ event: 'no_reply', cursor: waited.cursor, through: noReplyThrough, at: now() });
      store.save();
    }
  }

  const evidence = s.unanswered?.replyEvidence;
  if (evidence?.followUpId && s.needsWake === null) {
    const outcome = wakeState({ id: evidence.followUpId });
    if (outcome === 'replied' || outcome === 'completed_without_reply') {
      const cursor = s.unanswered.cursor;
      clearCoveredWait(cursor);
      if (heartbeat) coverHealthWaits(s.health, cursor, evidence.observedAt, c.healthDay(evidence.observedAt));
      store.save();
    }
  }
  // A wake queued behind an earlier turn can be answered by that turn. The
  // reply was limited to the earlier boundary while this wake was queued, so
  // once the wake carrying the waiting message has finished and a reply follows
  // that message, the message is answered and must not be retried or escalated.
  // If the earlier wake's own reply was never seen before the message arrived,
  // a later reply may still be that late reply, so the wait stays.
  const answeredBy = s.unanswered;
  if (answeredBy && s.lastWake?.cursor >= answeredBy.cursor && s.lastOutgoing > answeredBy.cursor &&
      answeredBy.repliedBefore > (s.lastWake.previousReplyCursor ?? -1) &&
      ['replied', 'completed_without_reply'].includes(wakeState(s.lastWake))) {
    clearCoveredWait(answeredBy.cursor);
    if (heartbeat) coverHealthWaits(s.health, answeredBy.cursor, s.lastOutgoingAt, c.healthDay(s.lastOutgoingAt));
    store.save();
    log({ event: 'settled', cursor: answeredBy.cursor, reply: s.lastOutgoing, at: now() });
  }
  if (!s.sending && s.needsWake !== null && !pendingWake.includes(wakeState(s.lastWake))) {
    stageWake(s.needsWake, false);
  }
  const waiting = s.unanswered;
  const timeout = c.unansweredSeconds * 1000;
  const waitFrom = waiting && (waiting.retryFrom ?? waiting.seenAt);
  // A retry only helps once the assistant's turn is over. While the last wake
  // is still queued or processing, another wake would just queue behind it and
  // be read as a duplicate. The turn may still answer; if it ends without one,
  // the retry goes out at once.
  if (!s.sending && waiting && waiting.retriedAt === null && now() - waitFrom >= timeout) {
    const state = wakeState(s.lastWake);
    if (!pendingWake.includes(state)) stageWake(waiting.cursor, true);
    else if (busyWake.includes(state) && !waiting.heldBack) { waiting.heldBack = true; store.save(); }
  }
  if (s.sending) {
    const { cursor, retry, fromCursor, previousReplyCursor, originalWake } = s.sending;
    const { id, sentAt } = io.wake(cursor, retry, retryingSavedWake, fromCursor);
    s.lastWake = { cursor, id, previousReplyCursor, originalWake };
    const confirmedAt = sentAt ?? now();
    if (retry && waiting?.cursor === cursor) waiting.retriedAt = confirmedAt;
    // A follow-up gets a full wait before retry, even when queued just
    // before the original deadline. A recovered receipt keeps its send time.
    if (!retry && waiting?.retriedAt === null && waiting.cursor >= fromCursor && waiting.cursor <= cursor) {
      if (confirmedAt > (waiting.retryFrom ?? waiting.seenAt)) waiting.retryFrom = confirmedAt;
      if (waiting.replyEvidence) waiting.replyEvidence.followUpId = id;
    }
    s.sending = null;
    store.save();
  }
  if (c.unansweredDecisions === false) return;
  // A customer kept waiting behind a busy assistant is still unanswered. A
  // retry held back while it was busy does not delay the alert: it still comes
  // two limits after the wait started, as when that retry went out on time.
  const retriedFrom = waiting?.heldBack ? Math.min(waiting.retriedAt, waitFrom + timeout) : waiting?.retriedAt;
  const alertDue = waiting?.retriedAt != null ? now() - retriedFrom >= timeout
    : waiting && now() - waitFrom >= 2 * timeout && busyWake.includes(wakeState(s.lastWake));
  if (alertDue && !s.alerts.some(a => !a.answered)) {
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
        io.decision(alert.cursor, alert.version, alert.owner, alert.noReply ? '群助手已读，判断无需回复' : undefined);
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
