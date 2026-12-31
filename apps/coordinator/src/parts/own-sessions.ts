import { heldSeatProjects, teamMemberSession } from "@evoloop/adapter-postgres";
import { mayAccessSession, type Principal } from "@evoloop/contracts";
import { mirrorsOf } from "../completion/merge-facts.js";
import { MachineCredentialSource } from "../hub/credentials.js";
import { ConfigurationSectionClosed, orWithout } from "../configuration-sections.js";
import { drivenRuntimeProviders, loadIntegrations } from "../configuration.js";
import { DomainError } from "@evoloop/contracts/ports";
import { SeatDeliveryPump } from "../seats/pump.js";
import { SeatService } from "../seats/service.js";
import { leaderHas, onceToLeader } from "../leader-word.js";
import { ownerOf } from "@evoloop/contracts/runtime";
import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { OwnSessionService } from "../own-sessions/service.js";
import { OwnSessionNames } from "../own-sessions/naming.js";
import type { SessionMediaService } from "../chat-media/media.js";
import type { WaitingUploads } from "../chat-media/waiting.js";
import type { OwnSessionSnapshot } from "../own-sessions/snapshot.js";
import { acceptorRoute, acceptorUnreachable } from "../own-sessions/acceptor.js";
import { onlyMainAdded } from "../own-sessions/git.js";
import { mayTell } from "../own-sessions/pull-request-why.js";
import { PullRequestWork } from "../own-sessions/work.js";
import type { acceptanceCapabilityProblemsFor } from "../acceptance-relay/capability.js";
import { openQuestions } from "@evoloop/adapter-postgres/own-session-questions";
import { repeatSessionState } from "@evoloop/adapter-postgres/project-events";
import { OwnSessionQuestionService } from "../own-sessions/questions.js";
import { postAttentionMessage } from "../session-attention/pump.js";
import { fixedId } from "../task-attention/recheck.js";
import type { mergeAcceptanceRoutes } from "../acceptance-relay/flow-routes.js";
import type { FlowRecipient } from "@evoloop/adapter-postgres/acceptance-queue";
import { reviewsUnderWay } from "@evoloop/adapter-postgres/own-session-reviews";
import { fixesUnderWay } from "@evoloop/adapter-postgres/own-session-fixes";
import { OwnSessionReviewService } from "../own-sessions/reviews.js";
import { PullRequestFixes, type PullRequestFixesDeps } from "../own-sessions/pull-request-fixes.js";
import { reviewEngine } from "./review-engine.js";
import type { groupPumps } from "./groups.js";
import type { ServerOptions, Shared } from "./shared.js";
import type { ownerTerminals } from "./terminals.js";

/** Agent seats, what an own Session's pull request changes, and the own Sessions themselves: they call one another, so they are put together in one go. */
export function ownSessionParts({ pool, uow, lease, clock, ids, service, runner, integrations, databaseIsNewer, currentIdentity, sessionLineBusinessActor, leaderNoticeSession, communication, messagePump, directInput, engineTroubles, scene, postReminder,
  ownSessionSnapshot, mergedAcceptanceRoutes, acceptanceCapabilityProblems, harnessPrincipal, terminalManager, reviewRoot, uploads, uploadedBytes }:
  Pick<Shared, "pool" | "uow" | "lease" | "clock" | "ids" | "service" | "runner" | "integrations" | "databaseIsNewer" | "currentIdentity" | "sessionLineBusinessActor" | "leaderNoticeSession" | "communication" | "messagePump"
    | "directInput" | "engineTroubles" | "scene" | "postReminder"> &
  Pick<ReturnType<typeof groupPumps>, "harnessPrincipal"> & Pick<ReturnType<typeof ownerTerminals>, "terminalManager"> & {
    ownSessionSnapshot: OwnSessionSnapshot;
    /** Where the copies are that another AI looks at. */
    reviewRoot: string;
    /** What was uploaded for Sessions that are not there yet. */
    uploads: WaitingUploads;
    uploadedBytes: SessionMediaService["uploadedBytes"];
    mergedAcceptanceRoutes: (declared: FlowRecipient[]) => Promise<ReturnType<typeof mergeAcceptanceRoutes>>;
    acceptanceCapabilityProblems: ReturnType<typeof acceptanceCapabilityProblemsFor>;
  }) {
  // The web entry and seat delivery refuse a message with the same read-only check, before anything is journalled.
  const messageSendAuthority = async (principal: Principal, projectId: string, sessionId: string, taskId?: string, within?: Parameters<Parameters<typeof uow.read>[1]>[0]) => {
    if (!mayAccessSession(principal, projectId, sessionId))
      return {code:"MESSAGE_GRANT_MISSING", message:"This identity is not granted access to that Session"};
    try {
      // Read with the caller's transaction when it has one: a second one is not opened inside it.
      const look = async (reader: NonNullable<typeof within>) => {
        // Only the one who opened an own Session speaks in it, whatever else would let another identity through.
        const scope = (await reader.getRuntimeSession(sessionId))?.authorizationScope;
        const own = isOwnSessionScope(scope) ? await reader.ownSessions?.get(scope!.slice("own-session:".length)) ?? null : null;
        if (own && own.owner !== principal.actorId)
          return {code:"FORBIDDEN", message:"这是别人自己开的会话，只有开的人能在里面说话。"};
        await communication.check(reader, {projectId, sessionId, sender:principal.actorId,
          origin:principal.origin, action:"message", taskId});
        return null;
      };
      return await (within ? look(within) : uow.read(projectId, look));
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return {code:error.code, message:error.message};
    }
  };
  // Agent seats (DEC-072): the chat follows the agent. Grants are read on every use, with the applied team.yml composed in.
  const seatService = new SeatService({ uow, directInput, canWrite: lease.canWrite, readOnly: databaseIsNewer, now: () => clock.now(),
    // The words are their sender's own, but they were kept: handing them on releases nothing (`send` released when they were said).
    execute: (principal, command, claim) => service.execute(principal, command as Parameters<typeof service.execute>[1], [], undefined, claim, true, false),
    authority: messageSendAuthority,
    revision: async () => JSON.stringify([await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), await currentIdentity()]),
    identities: currentIdentity, posted: () => { void messagePump?.nudge(); }, signer: sessionLineBusinessActor,
    ...(runner ? { takesImages: session => runner.imageInputOf(session) } : {}), troubles: (projectId, sessionId) => engineTroubles.of(projectId, sessionId),
    grants: async projectId => {
      const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      // Read when it comes to them: a seat is shown, and keeps what is said to it, while one of the sections is wrong.
      return { get sessionMessages() { return current.sessionMessages; }, get directInputs() { return current.directInputs; }, get leaderResultNotices() { return current.leaderResultNotices; },
        fromTeam: current.teamGrants.has(projectId), ownSessionsMaxOpen: current.ownSessions?.projects.find(value => value.projectId === projectId)?.maxOpen ?? null, messagesEnabled: orWithout(() => !!current.sessionMessages?.enabled, false),
        hubGrant: (actorId, sessionId) => !!current.sessionMessages?.grants.some(grant => grant.enabled && grant.senderKind === "hub" &&
          grant.projectId === projectId && grant.sessionId === sessionId && grant.senderActorId === actorId) };
    } });
  const seatPump = new SeatDeliveryPump({ service: seatService, projects: () => heldSeatProjects(pool), canWrite: lease.canWrite });
  // As the automatic dispatch would make them with work for this identity waiting; it lists only those that have some.
  const tryingRoutes = async (projectId: string, actorId: string) => { const sessionId = await teamMemberSession(pool, projectId, actorId);
    const merged = await mergedAcceptanceRoutes(sessionId ? [{ projectId, recipient: actorId, sessionId }] : []);
    // Nobody is said to be out of reach while it is not known who asks them.
    if (merged.undecided.includes(projectId)) throw new ConfigurationSectionClosed("leaderResultNotices");
    return merged.routes; };
  const ownPullRequestWordId = (kind: string, ...parts: string[]) => fixedId(`own-pr-${kind}`, ...parts);
  // What an own Session's pull request changes is tried by somebody else, for a project that names who (own-sessions.md §7).
  const pullRequestWork = new PullRequestWork({ uow, now: () => clock.now(), onlyMainAdded, principal: harnessPrincipal,
    execute: (principal, command) => service.execute(principal, command as Parameters<typeof service.execute>[1]),
    leader: async projectId => (await leaderNoticeSession.target(projectId))?.receiverActorId ?? null,
    speaker: async projectId => (await leaderNoticeSession.target(projectId))?.senderActorId ?? null,
    owner: async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).projectOwners.find(value => value.projectId === projectId)?.actorId ?? null,
    mirrors: async (projectId, repository) => (await mirrorsOf((await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).repositories, projectId, repository)).length,
    unreachable: acceptorUnreachable({ problems: acceptanceCapabilityProblems,
      session: (projectId, sessionId) => uow.read(projectId, reader => reader.getRuntimeSession(sessionId)),
      routes: tryingRoutes }),
    asker: async (projectId, actorId) => (await acceptorRoute({ routes: tryingRoutes }, projectId, actorId))?.sender ?? null,
    askAcceptor: async (projectId, actorId, words, messageId, operationId) => {
      const route = await acceptorRoute({ routes: tryingRoutes }, projectId, actorId);
      const sender = route && (await currentIdentity()).find(p => p.actorId === route.sender && mayAccessSession(p, projectId, route.sessionId));
      return route ? postAttentionMessage(service, sender ?? null, projectId, route.sessionId, words, messageId, operationId) : { ok: false, reason: "NO_ROUTE" };
    },
    say: (projectId, sessionId, words, messageId, operationId) => postReminder(projectId, sessionId, words, messageId, operationId),
    tellLeader: onceToLeader({ ...leaderNoticeSession, post: (projectId, target, words, messageId, operationId) => postReminder(projectId, target.sessionId, words, messageId, operationId),
      id: ownPullRequestWordId, note: words => console.error(`Own session pull requests: ${words}`) }),
    leaderHas: leaderHas({ target: leaderNoticeSession.target, id: ownPullRequestWordId, message: (projectId, messageId) => uow.read(projectId, reader => reader.sessionMessages!.getSessionMessage(messageId)) }) });
  const names = runner && new OwnSessionNames({ uow, now: () => clock.now(),
    ask: async (record, instructions, prompt, signal) => {
      const result = await runner.trialTurnFor(record.runtime, { model: record.model, cwd: record.cwd, prompt, questionReply: null, skills: {}, plain: { instructions }, signal });
      return result?.outcome === "answered" ? result.text : null;
    },
    answer: async (record, nativeTurnId) => {
      const session = await uow.read(record.projectId, reader => reader.getRuntimeSession(record.sessionId));
      return session ? runner.lastSaidIn(session, nativeTurnId) : "";
    } });
  /** What the service says for the owner of an own Session who pressed a button for it. */
  const forOwner: Pick<PullRequestFixesDeps, "own" | "principal" | "asked" | "rests" | "say" | "canWrite" | "now" | "newId"> = {
    own: (principal, projectId, id) => ownSessions.own(principal, projectId, id), principal: record => ownSessions.principal(record), asked: (record, messageId) => ownSessions.asked(record, messageId), rests: record => ownSessions.rests(record),
    say: async (principal, record, messageId, content, along) => { await seatService.send(principal, record.projectId, record.seatId, { messageId, operationId: messageId, content, whenBusy: "queue" }, undefined, along); seatPump.nudge(); messagePump?.nudge(); }, canWrite: lease.canWrite, now: () => clock.now(), newId: () => ids.next() };
  const ownSessionReviews = runner && !databaseIsNewer ? new OwnSessionReviewService({ uow, ...reviewEngine(() => integrations.runtime, drivenRuntimeProviders), underWay: () => reviewsUnderWay(pool), root: reviewRoot,
    ...forOwner,
    project: async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).ownSessions?.projects.find(value => value.projectId === projectId) ?? null }) : null;
  const pullRequestFixes = databaseIsNewer ? null : new PullRequestFixes({ uow, ...forOwner, underWay: () => fixesUnderWay(pool),
    checks: record => ownSessions.checksOf(record), askChecks: record => ownSessions.askChecksOf(record), log: (record, url) => ownSessions.checkLogOf(record, url),
    goesInto: async record => ownSessions.goesInto(record) ?? await ownSessions.mainLine(record) ?? "main", tried: async projectId => !!await ownSessions.tried(projectId), again: async (records, record) => { await ownSessionReviews?.again(records, record); } });
  // The owner's own Sessions (docs/architecture/own-sessions.md). Without an ownSessions entry every request says so.
  const ownSessions: OwnSessionService = new OwnSessionService({ uow, work: pullRequestWork, answers: () => ownSessionQuestions.look(), ...(names ? { names } : {}), ...(ownSessionReviews ? { reviews: ownSessionReviews } : {}), ...(pullRequestFixes ? { fixes: pullRequestFixes } : {}), canWrite: lease.canWrite, uploads, uploadedBytes, now: () => clock.now(), newId: () => ids.next(),
    configuration: async () => {
      const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return { ownSessions: current.ownSessions, ownSessionsError: current.ownSessionsError, projectOwners: current.projectOwners,
        messages: orWithout(() => !!current.sessionMessages?.enabled, false), inputs: orWithout(() => !!current.directInputs?.enabled, false) };
    },
    identities: currentIdentity,
    execute: (principal, command, guard) => service.execute(principal, command as Parameters<typeof service.execute>[1], [], undefined, guard),
    say: (principal, projectId, seatId, request) => seatService.send(principal, projectId, seatId, request),
    troubles: (projectId, sessionId) => engineTroubles.of(projectId, sessionId),
    ...(runner ? { takesImages: provider => runner.imageInputFor({ owner: ownerOf(provider) }), notCreatedYet: (projectId, sessionId) => runner.notCreatedYet(projectId, sessionId), models: provider => runner.listModelsFor(provider),
      preflightModel: (principal, command) => runner.preflightExecutionProfileRevision(principal, command), answered: async (projectId, sessionId, nativeTurnId) => {
        const session = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId));
        return !!session && await runner.answeredIn(session, nativeTurnId);
      }, commands: async (projectId, sessionId, nativeTurnId) => {
        const session = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId));
        return session ? await runner.commandsIn(session, nativeTurnId, mayTell) : { commands: [], all: false };
      } } : {}),
    unsay: (principal, projectId, seatId, messageId, request) => seatService.cancel(principal, projectId, seatId, messageId, request),
    refresh: ownSessionSnapshot.refresh, records: async () => { await ownSessionSnapshot.refresh(); return [...ownSessionSnapshot.records()]; },
    providers: integrations.runtime?.enabled ? drivenRuntimeProviders(integrations.runtime) : [],
    roots: new MachineCredentialSource().current()?.allowedRoots ?? null,
    nudge: () => { void seatPump.nudge(); void messagePump?.nudge(); },
    hooks: { closeTerminals: (projectId, sessionId, why) => terminalManager.closeSession(projectId, sessionId, why),
      openTerminals: async (projectId, sessionId) => terminalManager.openTerminals(projectId, sessionId),
      latestCheck: (projectId, sessionId) => scene.latestCheck(projectId, sessionId), services: (projectId, sessionId) => scene.services(projectId, sessionId),
      ...(runner ? { stopHelpers: async (projectId: string, sessionId: string, besideTurn?: boolean) => { const session = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)); return !session || await runner.stopHelpers(session, besideTurn); },
        helpersAtWork: (sessionId: string) => runner.helpersAtWork(sessionId), helpers: (sessionId: string) => runner.helpers(sessionId) } : {}), announce: (projectId, sessionId) => repeatSessionState(pool, projectId, sessionId),
      leftRunning: (projectId, sessionId) => scene.leftRunning(projectId, sessionId), leftByHelpers: (projectId, sessionId, before) => scene.leftByHelpers(projectId, sessionId, before), commandsStopped: (projectId, sessionId) => scene.commandsStopped(projectId, sessionId),
      warm: worktree => scene.warm(worktree), forget: worktree => { void scene.forget(worktree); } } });
  if (runner) {
    scene.followHelpers(async (projectId, sessionId) => { const session = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)); return session ? runner.helperCommands(session) : []; }, (_projectId, sessionId) => runner.helpersAtWork(sessionId));
    // Of the team's Sessions nobody is told.
    runner.onHelpers(({ projectId, sessionId }) => { if (ownSessionSnapshot.openerOf(projectId, sessionId) === null) return; ownSessions.helpersChanged(projectId, sessionId); scene.helpersChanged(projectId, sessionId); });
  }
  // The one place where the next Turn waits for the commands of the one that was stopped, whatever begins it.
  scene.holdStarts({ mine: (projectId, sessionId) => ownSessionSnapshot.openerOf(projectId, sessionId) !== null, tree: (projectId, sessionId) => ownSessionSnapshot.hasTree(projectId, sessionId), held: (projectId, sessionId) => ownSessions.heldByCommands(projectId, sessionId),
    told: sessionId => ownSessions.toldOfStopped(sessionId) });
  const ownSessionQuestions = new OwnSessionQuestionService({ uow, seats: seatService, open: () => openQuestions(pool), canWrite: lease.canWrite,
    own: (principal, projectId, id) => ownSessions.own(principal, projectId, id), work: record => ownSessions.work(record), maxOpen: projectId => ownSessions.maxOpen(projectId),
    now: () => clock.now(), newId: () => ids.next(), nudge: () => { void seatPump.nudge(); void messagePump?.nudge(); } });
  return { seatPump, ownSessions, ownSessionRoutes: { seats: seatService, ownSessions, ownSessionQuestions, ...(ownSessionReviews ? { ownSessionReviews } : {}), ...(pullRequestFixes ? { pullRequestFixes } : {}), messageSendAuthority } satisfies Partial<ServerOptions> };
}
