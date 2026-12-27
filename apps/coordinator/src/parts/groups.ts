// The WeChat groups (微信群): their two loops, who signs for which group, and what the web server is given of them. main.ts says when each is put together, and
// starts and stops the loops. What a group assistant is told with each Turn is still in main.ts, with the message pump; adding a group is in group-add.ts.
import { recipientSubjects } from "@evoloop/core";
import { localDecisionPrincipal } from "../auth.js";
import { groupsSignedBy, GroupSigners, numbersAccess, ownPeople, whoStopped } from "../numbers/access.js";
import { PgNumbers } from "@evoloop/adapter-postgres/numbers";
import { loadIntegrations } from "../configuration.js";
import { DomainError } from "@evoloop/contracts/ports";
import type { Principal } from "@evoloop/contracts";
import { GroupHarnessPump } from "../group-harness/pump.js";
import { PgGroupHarness, PgGroupOrders, PgGroupOutbound, PgGroupTakeovers } from "@evoloop/adapter-postgres/group-harness";
import { PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import { principalOf } from "../identity-principal.js";
import { leaderWord } from "../leader-word.js";
import { GroupNoticePump } from "../group-notices/pump.js";
import { cancelAsAuthor, retryNoticeCopy } from "../group-notices/retry.js";
import { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";
import { harnessErrorReporter, harnessPollMs, harnessWiring } from "../group-harness/wiring.js";
import { groupSpeakersOf, settleGroupAnswers, type GroupAnswerDeps } from "../group-harness/decision-answers.js";
import { PgDecisionGroupAnswers } from "@evoloop/adapter-postgres/decision-group-answers";
import { postAttentionMessage } from "../session-attention/pump.js";
import { bindingOf } from "../runtime/runner.js";
import type { ServerOptions, Shared } from "./shared.js";

/** Of the projects whose people may look words up (按词找): which identity signs for which group. */
export function groupSearchSigners({ pool, sessionLineBusinessActor }: Pick<Shared, "pool" | "sessionLineBusinessActor">) {
  /** Of the projects where somebody is named for 按词找. */
  const groupSigners = new GroupSigners({ projects: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).groupHarness?.filter(entry => entry.enabled && entry.findReaderActorIds.length).map(entry => entry.projectId) ?? [],
    groupSessions: projectId => new PgNumbers(pool, projectId).groupSessions(), signer: (projectId, sessionId) => sessionLineBusinessActor(projectId, sessionId) });
  return groupSigners;
}

/** What the private `groupHarness` section says, read at each use. The message pump needs it before the pumps below exist. */
export function groupReading({ credentials, clock }: Pick<Shared, "credentials" | "clock">) {
  // The private groupHarness entries, read again at each use: with none, or only disabled ones, the harness changes no Turn and writes nothing.
  const groupHarnessWiring = harnessWiring(() => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE));
  // 群里作答: who in a group is which identity (the private groupHarness owners with an actorId) and what decision subjects that identity holds,
  // the same reading as decision.request.create's (decisionRequestRecipients).
  const decisionRecipientPrincipals = credentials.map(localDecisionPrincipal);
  const groupAnswerDeps: Omit<GroupAnswerDeps, "store"> = {
    speakers: async (projectId, groupId) => groupSpeakersOf(await groupHarnessWiring.entries(), projectId, groupId),
    // Local identities only: unlike decision.request.create, no Hub recipient proof is asked for, so a request addressed to a Hub account is
    // never settled by a group answer (stricter on purpose; the owner and the Leader are local identities).
    subjectsFor: (projectId, actorId) => recipientSubjects(projectId, actorId, decisionRecipientPrincipals),
    now: clock.now,
  };
  return { groupHarnessWiring, groupAnswerDeps };
}
type Reading = ReturnType<typeof groupReading>;

/** The two loops: what each group assistant did, and one notice to several groups. */
export function groupPumps({ pool, lease, runner, service, messageService, clock, currentIdentity, integrations, leaderNoticeSession, groupHarnessWiring, groupAnswerDeps }:
  Pick<Shared, "pool" | "lease" | "runner" | "service" | "messageService" | "clock" | "currentIdentity" | "integrations" | "leaderNoticeSession"> & Reading) {
  // 群助手 harness (docs/architecture/group-assistant-harness.md): observe each settled group assistant Turn once, count platform rejections on
  // problem cards, and turn the threshold occurrence into a defect Task for the on-duty seat. Off unless the private groupHarness entry is enabled.
  // Its Session list (sessionIds) included: an identity limited to some Sessions never reaches others through a loop acting as it.
  const harnessPrincipal = async (projectId: string, actorId: string): Promise<Principal | null> => principalOf(await currentIdentity(), projectId, actorId);
  const groupHarnessPump = runner ? new GroupHarnessPump({ canWrite: () => lease.canWrite() && runner.nativeAdapter().isReady(),
    entries: groupHarnessWiring.entries,
    store: projectId => new PgGroupHarness(pool, projectId),
    orders: projectId => new PgGroupOrders(pool, projectId),
    incoming: projectId => new PgGroupOutbound(pool, projectId),
    origins: projectId => new PgTaskOrigins(pool, projectId),
    clearActingExcept: keep => PgTaskOrigins.clearActingExcept(pool, keep),
    pruneLeftoverIncoming: (before, keep) => PgGroupOutbound.pruneLeftoverIncoming(pool, before, keep),
    takeovers: projectId => new PgGroupTakeovers(pool, projectId),
    groupAnswers: async (entry, groupId) => { await settleGroupAnswers({ ...groupAnswerDeps, store: projectId => new PgDecisionGroupAnswers(pool, projectId),
      session: async (projectId, id) => (await new PgGroupTakeovers(pool, projectId).groupSession(id))?.sessionId ?? null,
      post: async (sessionId, content, messageId, operationId) =>
        postAttentionMessage(service, await harnessPrincipal(entry.projectId, entry.actorId), entry.projectId, sessionId, content, messageId, operationId),
      onError: harnessErrorReporter(line => console.error(line)) }, entry.projectId, groupId); },
    post: async (entry, sessionId, content, messageId, operationId) =>
      postAttentionMessage(service, await harnessPrincipal(entry.projectId, entry.actorId), entry.projectId, sessionId, content, messageId, operationId),
    items: async (projectId, sessionId, turnId) => {
      const native = runner.nativeAdapter();
      const binding = bindingOf(await messageService.session(projectId, sessionId));
      await native.registerBinding(binding);
      const items: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const read = await native.listItems(binding, turnId, cursor, { commandTimes: true });
        items.push(...read.data);
        if (!read.nextCursor) break;
        cursor = read.nextCursor;
      }
      return items;
    },
    principal: harnessPrincipal,
    taskVersion: async (principal, projectId, taskId) => {
      try { return (await service.getTask(principal, projectId, taskId)).task.version; }
      catch (error) { if (error instanceof DomainError && error.code === "NOT_FOUND") return null; throw error; }
    },
    teamVersion: async (principal, projectId) => (await service.getTeam(principal, projectId))?.version ?? null,
    execute: (principal, command) => service.execute(principal, command as never),
    now: clock.now,
    onError: harnessErrorReporter(line => console.error(line)) },
    harnessPollMs(integrations.groupHarness)) : null;
  // One notice to several groups (§5.8 of the harness design): each group's copy is posted to its assistant as the notice's author, whether or not
  // the group harness is configured.
  const groupNoticePump = new GroupNoticePump({ canWrite: () => lease.canWrite(), projects: () => PgGroupNotices.projectsWaiting(pool),
    store: projectId => new PgGroupNotices(pool, projectId), principal: harnessPrincipal, now: clock.now,
    post: (sender, projectId, sessionId, content, messageId, operationId) => postAttentionMessage(service, sender, projectId, sessionId, content, messageId, operationId),
    // A copy that will not arrive is told to the Leader's notice Session (leaderResultNotices), as its configured sender.
    tellLeader: leaderWord({ ...leaderNoticeSession, post: async (projectId, target, content, messageId, operationId) =>
      postAttentionMessage(service, target.senderActorId ? await harnessPrincipal(projectId, target.senderActorId) : null, projectId, target.sessionId, content, messageId, operationId) }),
    onError: (error, context) => console.error(`Group notices ${context} failed (${error instanceof Error ? (error as { code?: string }).code ?? error.name : typeof error}); it is tried again next round.`) });
  return { harnessPrincipal, groupHarnessPump, groupNoticePump };
}

/** What the web server is given of the groups. */
export function groupRoutes({ pool, service, clock, currentIdentity, sessionLineBusinessActor, groupHarnessWiring, groupAnswerDeps, harnessPrincipal }:
  Pick<Shared, "pool" | "service" | "clock" | "currentIdentity" | "sessionLineBusinessActor"> & Reading & Pick<ReturnType<typeof groupPumps>, "harnessPrincipal">) {
  const groupsServedBy = async (projectId: string, actorId: string) => groupsSignedBy(await new PgNumbers(pool, projectId).groupSessions(), sessionId => sessionLineBusinessActor(projectId, sessionId), actorId);
  const numbersReads = { configuration: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), identities: currentIdentity };
  return {
    groupHarnessPool: pool,
    numbers: { store: projectId => new PgNumbers(pool, projectId), now: clock.now, whoStopped: whoStopped(numbersReads), ownPeople: ownPeople(numbersReads.configuration),
      mayAsk: numbersAccess({ ...numbersReads, groupsServedBy }) },
    groupAnswers: groupAnswerDeps,
    groupNotices: { store: projectId => new PgGroupNotices(pool, projectId),
      retry: (projectId, noticeId, groupId, again) => retryNoticeCopy({ store: new PgGroupNotices(pool, projectId), now: clock.now, author: harnessPrincipal,
        cancel: cancelAsAuthor(service, harnessPrincipal) }, projectId, noticeId, groupId, again) },
    groupHarnessSendGate: groupHarnessWiring.sendGate,
    groupHarnessGateSettings: groupHarnessWiring.gateSettings, groupHarnessFind: { settings: groupHarnessWiring.find, groupsServedBy },
  } satisfies Partial<ServerOptions>;
}
