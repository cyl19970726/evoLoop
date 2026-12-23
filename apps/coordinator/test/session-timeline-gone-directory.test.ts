import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Principal, RuntimeSessionRecord } from '@evoloop/contracts';
import type { SessionMessageProcessing, SessionMessageRecord } from '@evoloop/contracts/session-messages';
import { DomainError, type UnitOfWork } from '@evoloop/contracts/ports';
import type { SessionObservationService } from '@evoloop/core/session-observation';
import { SessionTimelineService, type WorkspaceHistoryOwner } from '../src/session-timeline/index.js';

// A closed Session's worktree is usually removed. Its native record cannot be opened any more, but the messages and replies
// evoLoop saved are still the chat's history.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const project = id(1), sessionId = id(2), key = `owned:${sessionId}`, now = '2026-12-23T00:00:00.000Z';
const reader: Principal = { actorId: 'reader', projectIds: [project], permissions: ['session'] };

function harness(cwd: string, readable = false) {
  const session = { projectId: project, id: sessionId, roleId: 'role', cwd, authorizationScope: 'project', model: null,
    sandbox: 'danger-full-access', approvalPolicy: 'never', state: 'closed', version: 1, nativeThreadId: 'thread',
    nativeSessionId: 'native', operationId: id(3), actorId: 'agent', createdAt: now, updatedAt: now } as RuntimeSessionRecord;
  const message: SessionMessageRecord = { projectId: project, id: id(10), operationId: id(11), target: { kind: 'owned', sessionId },
    senderActorId: 'human', content: 'Where did we leave off?', context: null, replyToMessageId: null, state: 'replied', version: 1,
    blockedReason: null, readReceipt: null, createdAt: now, updatedAt: now };
  const processing: SessionMessageProcessing = { projectId: project, id: id(12), messageId: message.id, sessionId, operationId: id(13),
    state: 'completed', nativeTurnId: 'turn', response: 'At the second step.', failure: null, version: 1, startedAt: now, updatedAt: now };
  const uow = { read: async (_p: string, fn: (r: unknown) => Promise<unknown>) => fn({
    getRuntimeSession: async () => session,
    nativeInputs: { findSources: async () => new Map() },
    sessionMessages: { listSessionMessages: async () => ({ items: [message], nextCursor: null }),
      listSessionMessageProcessing: async () => [processing], getSessionMessages: async () => [] },
  }) } as unknown as UnitOfWork;
  const observation = { snapshot: async (p: Principal) => {
    if (!p.projectIds.includes(project)) throw new DomainError('FORBIDDEN', 'not a project member');
    return { session: { key, target: { kind: 'owned', sessionId }, title: 'Closed Session' } };
  } } as unknown as SessionObservationService;
  // Like the runner: no current authorized binding, so it refuses whether the directory is gone or only unauthorized.
  const refuse = async () => { throw new DomainError('FORBIDDEN', '此会话没有当前可读的原生绑定。'); };
  // Like the runner for a closed Session whose directory is still authorized: the binding answers, the native read does not.
  const binding = async () => ({ nativeThreadId: 'thread', nativeSessionId: 'native' }) as never;
  const unread = async () => { throw new DomainError('RUNTIME_READ_UNAVAILABLE', 'check the connection'); };
  const runner: WorkspaceHistoryOwner = { workspaceBinding: readable ? binding : refuse, workspaceHistory: readable ? unread : refuse, onWorkspaceUpdate: () => () => {},
    onWorkspaceDisconnect: () => () => {}, nativeAdapter: () => ({}), status: () => ({ available: true }) };
  return new SessionTimelineService({ uow, observation, runner });
}

async function withDirectory(run: (cwd: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'evoloop-gone-directory-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test('a Session whose work directory was removed still shows its saved messages and replies', () => withDirectory(async root => {
  const service = harness(join(root, 'removed'));
  try {
    for (const source of ['both', 'messages'] as const) {
      const page = await service.page(reader, project, key, { limit: 20, source });
      assert.deepEqual(page.entries.map(entry => entry.kind === 'message' && [entry.role, entry.body]), [['assistant', 'At the second step.']]);
      assert.deepEqual(page.pending.map(message => message.body), ['Where did we leave off?']);
      assert.equal(page.capabilities.history, false);
      // Said as a field, whatever the source: a client does not have to recognise the sentence.
      assert.equal(page.recordGone, true);
    }
    const page = await service.page(reader, project, key, { limit: 20 });
    assert.ok(page.limitations.some(text => text.includes('工作目录已经不在')));
    await assert.rejects(service.item(reader, project, key, 'turn', 'item'), { code: 'RUNTIME_READ_UNAVAILABLE' });
    await assert.rejects(service.changes(reader, project, key, 'turn'), { code: 'RUNTIME_READ_UNAVAILABLE' });
  } finally { service.close(); }
}));

test('a removed directory does not let a reader past their own permission', () => withDirectory(async root => {
  const service = harness(join(root, 'removed'));
  try {
    await assert.rejects(service.page({ actorId: 'outsider', projectIds: [], permissions: ['session'] }, project, key, { limit: 20 }),
      { code: 'FORBIDDEN' });
    await assert.rejects(service.page({ actorId: 'member', projectIds: [project], permissions: [] }, project, key, { limit: 20, source: 'native' }),
      { code: 'FORBIDDEN' });
  } finally { service.close(); }
}));

test('a directory that is still there but no longer authorized stays refused', () => withDirectory(async root => {
  const service = harness(root);
  try {
    for (const source of ['both', 'messages'] as const)
      await assert.rejects(service.page(reader, project, key, { limit: 20, source }), { code: 'FORBIDDEN' });
  } finally { service.close(); }
}));

test('a closed Session says it is closed instead of asking to check the connection', () => withDirectory(async root => {
  const service = harness(root, true);
  try {
    const page = await service.page(reader, project, key, { limit: 20 });
    assert.deepEqual(page.pending.map(message => message.body), ['Where did we leave off?']);
    assert.ok(page.limitations.some(text => text.includes('会话已经关闭')));
    assert.equal(page.limitations.some(text => text.includes('check the connection')), false);
    // Only the runtime refused; the record itself may well be there.
    assert.equal('recordGone' in page, false);
  } finally { service.close(); }
}));
