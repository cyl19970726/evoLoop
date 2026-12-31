import { requireAttentionRecipient, requireRequirementsAttentionRecipient, requirementsAttentionRecipient, standInAttentionRecipient } from "../session-attention/recipient.js";
import { postRoleNotices } from "../session-preparation/role-notices.js";
import { randomUUID } from "node:crypto";
import { getLeaderNotice, listLeaderNotices, recoverRejectedLeaderNotice } from "@evoloop/adapter-postgres/leader-result-notices";
import { pgLeaderResultStore } from "../leader-results/store.js";
import { listLeaderEventRecords } from "@evoloop/adapter-postgres/leader-event-records";
import { localDecisionPrincipal } from "../auth.js";
import { hasDecisionAuthority, hasPermission, mayAccessSession } from "@evoloop/contracts";
import { HandoverPump } from "../completion/handover-pump.js";
import { LiveUseReminder } from "../completion/live-use-reminder.js";
import { ImprovementPump } from "../improvement-tasks/pump.js";
import { CloseReadyPump } from "../completion/close-ready-pump.js";
import { closeReadyCandidates, onlyClosingLeft, recordCloseReady } from "@evoloop/adapter-postgres/close-ready";
import { loadIntegrations } from "../configuration.js";
import { DomainError } from "@evoloop/contracts/ports";
import { refuseSaidForHelpers } from "../own-sessions/helpers-done.js";
import { PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import { pgLeaderPacketPorts } from "../leader-results/packet-ports.js";
import { readDecisionRequest, readDecisionRequestsWaitingAt, readDecisionsForMe } from "@evoloop/adapter-postgres/decisions-for-me";
import { DecisionDeliveryPump } from "../decision-delivery/pump.js";
import { currentLeaderRecipientAlert, leaderReadyPeriods, hasAmbiguousLegacyNotice, syncLeaderRecipientAlert } from "@evoloop/adapter-postgres/ops-alerts";
import { notifyRequirementsOfAmbiguity } from "../ops-alerts/requirements.js";
import { type SessionAttentionDeps, SessionAttentionPump, pgSessionAttentionStore, listSessionAttention, openOwnerSessionAttention, postAttentionMessage } from "../session-attention/pump.js";
import { OpsAlertPump } from "../ops-alerts/pump.js";
import { WorkWatch } from "../work-health.js";
import { outsideRuns } from "@evoloop/adapter-postgres/outside-schedules";
import { besideConfiguration, OutsideSchedules } from "../outside-schedules/service.js";
import { OutsideWatch } from "../outside-schedules/watch.js";
import { readWorkingSessions } from "@evoloop/adapter-postgres/work-health";
import type { AlertOutletConfig } from "../ops-alerts/outlet.js";
import { explainSessionStall, refreshSessionStalls, sessionAttentionGiven, sessionIsShut } from "@evoloop/adapter-postgres/session-attention";
import { SupersededMessagesPump } from "../superseded-messages/pump.js";
import { LeaderResultNoticePump } from "../leader-results/pump.js";
import { TaskAttentionPump } from "../task-attention/pump.js";
import { managedSessionOf, remindDueRechecks } from "../task-attention/recheck.js";
import type { ServerOptions, Shared } from "./shared.js";

/**
 * The loops that tell somebody something: the Leader's notices, what is ready to be closed, what was handed over, 改进任务, a Role's changed description,
 * what is due again, and the alerts that leave the workbench. The last also hold whether the instance can work (`work`, said by /health),
 * and what runs on a timer outside the service (`outsideSchedules`, read by the page of the schedules; `outsideWatch`, by what waits for the person).
 */
export function noticePumps({
  pool,
  uow,
  lease,
  clock,
  service,
  messageService,
  runner,
  integrations,
  currentIdentity,
  currentProjectWriter,
  currentSessionExecutionAuthority,
  sessionCommunicationGrant,
  engineTroubles,
  scheduling,
  reconciliationLog,
  unreadableSettings,
}: Pick<Shared,
  | "pool"
  | "uow"
  | "lease"
  | "clock"
  | "service"
  | "messageService"
  | "runner"
  | "integrations"
  | "currentIdentity"
  | "currentProjectWriter"
  | "currentSessionExecutionAuthority"
  | "sessionCommunicationGrant"
  | "engineTroubles"
  | "scheduling"
  | "reconciliationLog"
  | "unreadableSettings"
>) {
  const leaderPacketPorts = pgLeaderPacketPorts(pool, uow);
  const leaderResultNoticePump = new LeaderResultNoticePump({
    packets: leaderPacketPorts,
    ambiguity: {
      current: async projectId => (await currentLeaderRecipientAlert(pool, projectId))?.alert ?? null,
      readyPeriods: (projectId, roleId, since) => leaderReadyPeriods(pool, projectId, roleId, since),
      legacyWaiting: (projectId, immediateOnly) => hasAmbiguousLegacyNotice(pool, projectId, immediateOnly),
      sync: (projectId, alert) => syncLeaderRecipientAlert(pool, projectId, alert),
    },
    store: pgLeaderResultStore(pool),
    workflow: service, messages: messageService,
    configuration: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices,
    principals: currentIdentity, canExecuteSession: currentSessionExecutionAuthority,
    hasMessageGrant: async ({projectId, session, senderActorId, receiverActorId}) =>
      !!await sessionCommunicationGrant(projectId, session, senderActorId, undefined, receiverActorId),
    readTaskFacts: (projectId, taskId) => uow.read(projectId, async reader => {
      const task=await reader.getTask(taskId);
      if(!task)return null;
      if(!reader.sessionAssignments)throw new DomainError("ASSIGNMENT_UNAVAILABLE","Task assignment facts are unavailable");
      const assignment=await reader.sessionAssignments.getTaskSessionAssignment(taskId);
      return {currentRevisionId:task.currentRevisionId,state:task.state,
        assigned:!!assignment&&assignment.state!=="released"&&assignment.taskRevisionId===task.currentRevisionId};
    }),
    canWrite: lease.canWrite, canStartNative: () => !!runner?.nativeStartsAvailable(),
    pollIntervalMs: integrations.leaderResultNotices?.pollIntervalMs??2000,
    onError: () => reconciliationLog("Leader result notice needs reconciliation; inspect its fixed notice and message operation."),
    onDiagnostic: (projectId, noticeId, reason) => console.error(`Leader result notice ${noticeId} in project ${projectId} waits: ${reason}`),
  });
  const closeReadyPump = new CloseReadyPump({
    projects: async () => { const notices = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices;
      return notices?.enabled ? notices.targets.map(target => target.projectId) : []; },
    candidates: (projectId, after, batch) => closeReadyCandidates(pool, projectId, 30, after, batch),
    onlyClosingLeft: (projectId, taskId) => onlyClosingLeft(pool, projectId, taskId), refusal: (projectId, taskId, deliveryId) => service.closeRefusal(projectId, taskId, deliveryId),
    record: (projectId, item) => recordCloseReady(pool, projectId, item),
    canWrite: lease.canWrite, pollIntervalMs: 60_000, onError: () => console.error("Close-ready evaluation needs source reconciliation.") });
  // The Session an actor identifier stands for, and a message to it from the notice sender: recheck and live-use reminders.
  const reminderSession = {pool,requirementsRecipient:(id: string,sessionId: string)=>uow.read(id,async reader=>requirementsAttentionRecipient(reader,
    await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE),await currentIdentity(),id,sessionId))};
  const postReminder = async (id: string,sessionId: string,content: string,messageId: string,operationId: string) => {
    const target=(await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t=>t.projectId===id);
    const sender=(await currentIdentity()).find(p=>p.actorId===target?.senderActorId&&mayAccessSession(p,id,sessionId));
    return postAttentionMessage(service,sender??null,id,sessionId,content,messageId,operationId);
  };
  /** The project's Leader notice Session, and whether it takes a message now. */
  const leaderNoticeSession = {
    target: async (projectId: string) => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId),
    ready: (projectId: string, sessionId: string) => PgGroupNotices.sessionReady(pool, projectId, sessionId),
  };
  const liveUseReminder = new LiveUseReminder({ waiting: (projectId, unread) => service.liveUseReminders(projectId, unread), log: line => console.error(line),
    session: (projectId, actorId) => managedSessionOf(reminderSession, projectId, actorId), post: postReminder });
  const handoverPump = new HandoverPump({
    projects: async () => (await pool.query<{ project_id: string }>("SELECT project_id FROM project ORDER BY project_id")).rows.map(row => row.project_id),
    record: (projectId, after) => service.recordHandovers(projectId, after),
    remind: projectId => liveUseReminder.remind(projectId),
    canWrite: lease.canWrite, pollIntervalMs: 30_000, onError: () => console.error("Handover check needs source reconciliation.") });
  /** The identity 改进任务 are written about in, as the identity file has it now. */
  const improvementSender = async (sender: string) => (await currentIdentity()).find(p => p.actorId === sender) ?? null;
  const reachableBy = async (projectId: string, sender: string, sessionId: string | null) => {
    const who = sessionId && await improvementSender(sender);
    return who && mayAccessSession(who, projectId, sessionId) ? sessionId : null; };
  const improvementPump = new ImprovementPump({ pool,
    projects: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).improvementTasks.filter(entry => entry.senderActorId).map(entry => entry.projectId),
    watch: projectId => service.improvementWatch(projectId),
    session: async (projectId, id, sender) => reachableBy(projectId, sender, await managedSessionOf(reminderSession, projectId, id)),
    leaderSession: async (projectId, sender) => { const target = await leaderNoticeSession.target(projectId);
      const id = target && await reachableBy(projectId, sender, target.sessionId);
      return id ? { id, ready: await leaderNoticeSession.ready(projectId, id) } : null; },
    post: async (projectId, sender, sessionId, content, messageId, operationId) =>
      postAttentionMessage(service, await improvementSender(sender), projectId, sessionId, content, messageId, operationId),
    ask: async (projectId, sender, command, operationId) => { const who = await improvementSender(sender);
      if (!who) throw new Error("improvementTasks names a senderActorId that is not in the identity file");
      return service.execute(localDecisionPrincipal(who), { ...command, projectId, operationId } as import("@evoloop/contracts").Command); },
    takeBack: async (projectId, raisedBy, command, operationId) => { const who = await improvementSender(raisedBy);
      return who && hasPermission(who, projectId, "task") ? service.execute(localDecisionPrincipal(who), { ...command, projectId, operationId } as import("@evoloop/contracts").Command) : null; },
    log: line => console.log(line),
    now: clock.now, canWrite: lease.canWrite, pollIntervalMs: 300_000,
    onError: error => console.error(`Improvement tasks round: ${error instanceof Error ? error.message : "unknown error"}`) });
  let postingRoleNotices = false;
  async function deliverRoleDescriptions() {
    if (postingRoleNotices || !lease.canWrite()) return;
    postingRoleNotices = true;
    try {
      const {leaderResultNotices, sessionMessages} = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      if (!leaderResultNotices?.enabled || !sessionMessages?.enabled) return;
      const principals = await currentIdentity();
      for (const {projectId, senderActorId} of leaderResultNotices.targets) {
        const sender = principals.find(p => p.actorId === senderActorId && hasPermission(p, projectId, "session"));
        if (sender) await postRoleNotices(pool, service, sender, projectId, sessionMessages, actor => currentProjectWriter(projectId, actor), lease.canWrite,
          async sessionId => {
            const session = await uow.read(projectId, reader => reader.getRuntimeSession(sessionId));
            return !!session && !!await sessionCommunicationGrant(projectId, session, sender.actorId);
          });
      }
    } catch { reconciliationLog("Role description notification needs reconciliation."); }
    finally { postingRoleNotices = false; }
  }
  const roleNoticeTimer = setInterval(() => void deliverRoleDescriptions(), integrations.leaderResultNotices?.pollIntervalMs ?? 2000);
  roleNoticeTimer.unref();
  const taskAttentionPump = new TaskAttentionPump({pool,canWrite:lease.canWrite,now:clock.now,
    projects:async()=> (await currentIdentity()).filter(p=>p.projectIds.some(projectId =>
      hasPermission(p, projectId, "management") && hasDecisionAuthority(p, projectId, "management"))).flatMap(p=>p.projectIds),
    remind:projectId=>remindDueRechecks({...reminderSession,canWrite:lease.canWrite,now:clock.now,
      leaderSession:async id=>(await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t=>t.projectId===id)?.sessionId??null,
      post:postReminder},projectId),
    pollIntervalMs:30000,onError:()=>console.error("Task attention evaluation needs source reconciliation.")});
  // Alerts that leave the workbench (Task 5da8b6d9). Read-only on the system it reports on; the outlet is private configuration.
  function attentionPostCheckedBy(checkRecipient: typeof requireAttentionRecipient): SessionAttentionDeps["post"] {
    return async (projectId, recipient, content, messageId, operationId) => {
      const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
      const sender = (await currentIdentity()).find(p => p.actorId === target?.senderActorId && mayAccessSession(p, projectId, recipient.sessionId));
      return postAttentionMessage(service, sender ?? null, projectId, recipient.sessionId, content, messageId, operationId, async reader => {
        const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
        await checkRecipient(reader, config, await currentIdentity(), projectId, recipient);
      });
    };
  }
  const requirementsMessagePorts: Pick<SessionAttentionDeps, "requirementsSessions" | "post"> = {
    requirementsSessions: async projectId => {
      const live = (await pool.query("SELECT session_id FROM runtime_session WHERE project_id=$1 AND state='ready'", [projectId])).rows as Array<{ session_id: string }>;
      return uow.read(projectId, async reader => {
        const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
        const identities = await currentIdentity();
        const recipients = [];
        for (const row of live) {
          const recipient = await requirementsAttentionRecipient(reader, config, identities, projectId, row.session_id);
          if (recipient) recipients.push(recipient);
        }
        return recipients;
      });
    },
    post: attentionPostCheckedBy(requireRequirementsAttentionRecipient),
  };
  const serviceStartedAt = new Date();
  const work = new WorkWatch({ read: (now, engineGoneSince) => readWorkingSessions(pool, { now, startedAt: serviceStartedAt, engineGoneSince, runsNotStarted: runner?.runsNotStarted() ?? [] }),
    able: () => !!runner && lease.canWrite(), engine: () => !!runner?.status().available, unreadable: unreadableSettings,
    onError: error => console.error(`Whether the instance can work could not be read (${(error as { code?: string }).code ?? "no code"}); /health says that it is not known.`) });
  const outsideSchedules = new OutsideSchedules({ file: besideConfiguration(process.env.EVOLOOP_INTEGRATIONS_FILE), runs: entries => outsideRuns(pool, entries), log: line => console.warn(line) });
  const outsideWatch = new OutsideWatch({ pool, schedules: outsideSchedules });
  const opsAlertPump = new OpsAlertPump({ pool, engineTroubles, work, outside: outsideWatch,
    notifyRequirements: projectId => notifyRequirementsOfAmbiguity(pool, projectId, { ...requirementsMessagePorts, canWrite: lease.canWrite }), canWrite: lease.canWrite, scheduling: { status: () => scheduling.status(), intervalMs: 30_000 },
    settings: async () => { const alerts = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).alerts; return alerts ? { enabled: alerts.enabled, pollIntervalMs: alerts.pollIntervalMs, stallMinutes: alerts.stallMinutes, schedulingStallMinutes: alerts.schedulingStallMinutes, outlet: alerts.outlet as AlertOutletConfig } : null; },
    projects: async () => (await currentIdentity()).filter(p => p.projectIds.some(projectId =>
      hasPermission(p, projectId, "management") && hasDecisionAuthority(p, projectId, "management"))).flatMap(p => p.projectIds),
    onError: () => console.error("Alert evaluation or delivery needs reconciliation; inspect ops_alert."), onGiveUp: line => console.error(line) });
  return {
    leaderResultNoticePump,
    closeReadyPump,
    postReminder,
    leaderNoticeSession,
    handoverPump,
    improvementPump,
    roleNoticeTimer,
    taskAttentionPump,
    attentionPostCheckedBy,
    requirementsMessagePorts,
    work,
    outsideSchedules,
    outsideWatch,
    opsAlertPump,
  };
}

/** What waits for somebody: a Session that does not start, an answered decision request, a message a stopped Run left behind. */
export function attentionPumps({ pool, uow, lease, service, integrations, currentIdentity, nativeObservation, attentionPostCheckedBy, requirementsMessagePorts }:
  Pick<Shared, "pool" | "uow" | "lease" | "service" | "integrations" | "currentIdentity" | "nativeObservation"> & Pick<ReturnType<typeof noticePumps>, "attentionPostCheckedBy" | "requirementsMessagePorts">) {
  // Repeated same-cause start failures or refusals (migration 111): the Leader gets the notice through the notice path; the requirements Sessions get a message here. A stalled Session without a managed requirements Session is told to the Leader here.
  // With an alert outlet the operations on-call gets a lost child first (ops-alerts/pump.ts, child_loss_block); the requirements Session or Leader
  // hears of it if the alert has not got through by then, or if it is not over half an hour after it did. Without an outlet nothing waits.
  const sessionAttentionPump = new SessionAttentionPump({ store: pgSessionAttentionStore(pool as never, { onCallFirstMs: async () => {
      const alerts = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE).catch(() => null))?.alerts;
      return alerts?.enabled ? Math.max(60_000, 2 * alerts.pollIntervalMs) : 0;
    } }), canWrite: lease.canWrite,
    refreshStalls: () => refreshSessionStalls(pool, integrations.sessionStallMinutes, nativeObservation.currentConnectionId(), new Date()),
    requirementsSessions: requirementsMessagePorts.requirementsSessions,
    standIn: async item => {
      const explained = await explainSessionStall(pool, item.projectId, item.attentionId, new Date(), integrations.sessionStallMinutes);
      const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), identities = await currentIdentity();
      return uow.read(item.projectId, reader => standInAttentionRecipient(reader, config, identities, item, explained, {
        shut: sessionId => sessionIsShut(pool, item.projectId, sessionId, nativeObservation.currentConnectionId() !== null),
        given: sessionId => sessionAttentionGiven(pool, item.projectId, item.attentionId, sessionId) }));
    },
    post: attentionPostCheckedBy(requireAttentionRecipient),
    onSkipped: (item, reason) => console.error(`Session attention ${item.attentionId} has nobody to tell: ${reason.slice(0, 80)}`),
    onError: () => console.error("Session attention delivery failed; the item stays and is tried again next round.") });
  // An answered or expired decision request tells the Session that raised it (a queued system message from the notice sender); see decision-delivery/pump.ts.
  const decisionDeliveryPump = new DecisionDeliveryPump({ pool: pool as never, canWrite: lease.canWrite,
    fallbackSession: async projectId => {
      const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
      if (!target) return null;
      const ready = await pool.query("SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2 AND state='ready'", [projectId, target.sessionId]);
      return ready.rows[0] ? target.sessionId : null;
    },
    post: async (projectId, sessionId, content, messageId, operationId) => {
      const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
      const sender = (await currentIdentity()).find(p => p.actorId === target?.senderActorId && mayAccessSession(p, projectId, sessionId));
      return postAttentionMessage(service, sender ?? null, projectId, sessionId, content, messageId, operationId);
    },
    onError: () => console.error("Decision delivery failed; the request stays and is tried again next round.") });
  // A queued message a Run stop superseded tells its sender to confirm or cancel it, and is closed as superseded when nobody does (see superseded-messages/pump.ts).
  const supersededMessagesPump = new SupersededMessagesPump({ pool: pool as never, canWrite: lease.canWrite,
    post: async (projectId, sessionId, content, messageId, operationId) => {
      const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
      const sender = (await currentIdentity()).find(p => p.actorId === target?.senderActorId && mayAccessSession(p, projectId, sessionId));
      return postAttentionMessage(service, sender ?? null, projectId, sessionId, content, messageId, operationId);
    },
    onError: () => console.error("Superseded message follow-up failed; it is tried again next round.") });
  return { sessionAttentionPump, decisionDeliveryPump, supersededMessagesPump };
}

/** What the web server is given of all this. */
export const noticeRoutes = ({ pool, uow, service }: Pick<Shared, "pool" | "uow" | "service">) => ({
    taskAttentionPool: pool,
    sessionAttention: (projectId, visibility) => listSessionAttention(pool, projectId, visibility),
    leaderRecipientAlert: async projectId => (await currentLeaderRecipientAlert(pool, projectId))?.alert ?? null,
    ownerSessionAttention: (projectId, sessionIds) => openOwnerSessionAttention(pool, projectId, sessionIds),
    isSessionAttentionOwner: async (projectId, actorId) => {
      const { projectOwners } = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId);
    },
    decisionsForMe: (projectId, principal, canDecide) => readDecisionsForMe(pool, projectId, principal, canDecide),
    decisionRequest: (projectId, principal, requestId) => readDecisionRequest(pool, projectId, principal, requestId),
    decisionRequestsWaitingAt: (projectId, principal, query) => readDecisionRequestsWaitingAt(pool, projectId, principal, query),
    leaderNotices: {
      packet: async (projectId, packetId) => {
        const result = await uow.read(projectId, async reader => {
          const store = reader.leaderNoticePackets;
          const packet = await store?.getLeaderNoticePacket(packetId) ?? null;
          return packet ? { packet, attempts: await store!.listLeaderNoticePacketAttempts(packetId), items: await store!.listLeaderNoticePacketItems(packetId) } : null;
        });
        if (!result) throw new DomainError("NOT_FOUND", "Leader notice packet was not found");
        return result;
      },
      recoverPacket: async (principal, projectId, packetId, reason) => {
        const result = await service.execute(principal, { type: "leader.noticePacket.recover", projectId, operationId: randomUUID(), packetId, reason } as never);
        if (result.status === "rejected") throw new DomainError(result.code, result.message);
        return { status: "recorded" as const, packetId, state: "recovered" as const };
      },
      list: (projectId, query) => listLeaderNotices(pool, projectId, query),
      records: (projectId, query) => listLeaderEventRecords(pool, projectId, query),
      get: (projectId, noticeId) => getLeaderNotice(pool, projectId, noticeId),
      recover: async (projectId, noticeId, input, actorId) => {
        refuseSaidForHelpers({ projectId, messageId: input.newMessageId, operationId: input.newOperationId });
        const recovered=await recoverRejectedLeaderNotice(pool, projectId, noticeId,
          input.expectedOperationId, input.newNoticeId, input.newMessageId, input.newOperationId,
          actorId, input.reason);
        return {status:"recorded" as const,originalNoticeId:noticeId,newNoticeId:recovered.id,
          newMessageId:recovered.messageId,newOperationId:recovered.operationId,recovery:recovered.recovery};
      },
    },
}) satisfies Partial<ServerOptions>;
