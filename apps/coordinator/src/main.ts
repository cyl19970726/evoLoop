import { leaderAttentionRecipient, requireAttentionRecipient, requireRequirementsAttentionRecipient, requirementsAttentionRecipient, standInAttentionRecipient } from "./session-attention/recipient.js";
import { observedPolicy } from "./message-connectors/observed-config.js";
import { withObservedSources } from "./knowledge/observed-repository.js";
import { readExternalMaterials } from "./references/materials.js";
import { createReferenceDependencies } from "./references/routes.js";
import { GitDocumentSource, repositoryRegistrationProblem } from "@evoloop/adapter-git-documents";
import { mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, resolve, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readFixedSkill, readRoleSkillSource, roleSkillReferences, roleSkillSourceReferences } from "./session-preparation/skills.js";
import { taskMethodSource } from "./task-methods/index.js";
import { businessSkillDirs, claudePlanContent, codexSkillConfig, discoverSkills, materializeSkillPlan } from "./session-preparation/role-skills.js";
import { mergeReviewFacts } from "./merge-review.js";
import { effectiveRoleRevisionId, postRoleNotices, roleDescriptionDeliveries } from "./session-preparation/role-notices.js";
import { roleRuntimeView } from "./session-preparation/role-runtime-view.js";
import { teamSkills } from "./session-preparation/team-skills.js";
import { roleStanding } from "./session-preparation/role-standing.js";
import { defaultRoleSkillSelection, type RoleSkillSelection } from "@evoloop/contracts/role-skills";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { recipientSubjects, WorkflowService } from "@evoloop/core";
import { canonicalTaskInputJson, taskInputSignature } from "@evoloop/core/task-input";
import { PostgresUnitOfWork, PgConnectorRoutes, PgConnectorMessageLinks, PgConnectorDeliveryDecisions, heldSeatProjects, teamMemberSession, unknownMigrations } from "@evoloop/adapter-postgres";
import { getLeaderNotice, listLeaderNotices, recoverRejectedLeaderNotice } from "@evoloop/adapter-postgres/leader-result-notices";
import { pgLeaderResultStore } from "./leader-results/store.js";
import { ScheduleDirectDispatcher } from "./scheduling/direct-dispatch.js";
import { sessionDenial } from "./scheduling/direct-authorization.js";
import { listLeaderEventRecords } from "@evoloop/adapter-postgres/leader-event-records";
import { authConfigSchema, localDecisionPrincipal, hasCurrentStudyReviewer, isProjectPerson, isProjectWriter, personsWhereReadable, readIdentities } from "./auth.js";
import { idSchema, hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession } from "@evoloop/contracts";
import { buildServer } from "./server.js";
import { groupsSignedBy, GroupSigners, numbersAccess, ownPeople, whoStopped } from "./numbers/access.js";
import { PgNumbers } from "@evoloop/adapter-postgres/numbers";
import { codexWorkInFlight } from "./runtime/codex-work.js";
import { createChildDetailSink, createRefusalSink } from "./runtime/child-detail-log.js";
import { HubConnector } from "./hub/connector.js";
import { gitMergeFacts, mirrorsOf } from "./completion/merge-facts.js";
import { HandoverPump } from "./completion/handover-pump.js";
import { LiveUseReminder } from "./completion/live-use-reminder.js";
import { ImprovementPump } from "./improvement-tasks/pump.js";
import { CloseReadyPump } from "./completion/close-ready-pump.js";
import { closeReadyCandidates, onlyClosingLeft, recordCloseReady } from "@evoloop/adapter-postgres/close-ready";
import { MachineCredentialSource, unusedDefaultCredentials } from "./hub/credentials.js";
import { HubIdentityVerifier } from "./hub/identity.js";
import { logHubIdentityRejected } from "./hub/log.js";
import { acquireCoordinatorLease, leaseFencedUnitOfWork, neverTheWriter, readOnlyUrl } from "./lease.js";
import { RuntimeWorkflowService } from "@evoloop/core/runtime";
import { CodexAppServerAdapter, redactSecrets } from "@evoloop/adapter-codex-app-server";
import { createScene, followRuntimes, seatSessionIn } from "./scene/compose.js";
import { withTurnCopies } from "./scene/runtime.js";
import { ClaudeAgentSdkAdapter } from "@evoloop/adapter-claude-agent-sdk";
import { FeishuBitableConnector } from "@evoloop/connector-feishu";
import { WechatGatewayClient } from "@evoloop/connector-wechat";
import type { VersionedConnectorRoute } from "@evoloop/contracts/message-connectors";
import { PgOutboxDeliveryStore } from "@evoloop/adapter-postgres/delivery";
import { CollaborationRunner } from "./collaboration/runner.js";
import { PgSchedulingStore } from "@evoloop/adapter-postgres/scheduling";
import { PgTaskTimingStore } from "@evoloop/adapter-postgres/task-timing";
import { dispatchDueDailyTasks } from "./scheduling/daily-tasks.js";
import { SchedulingPump } from "./scheduling/pump.js";
import { readDocumentOriginal } from "./documents/read-original.js";
import { RuntimeRunner, type ManagedRuntime } from "./runtime/runner.js";
import { ProviderRoutedRuntime } from "./runtime/routed.js";
import { sessionProvider, type RuntimeProvider } from "@evoloop/contracts/runtime";
import { CompactionMaintenance } from "./runtime/compaction.js";
import { supportsFixedHandoff, supportsMaterialCli } from "./runtime/material-cli-capability.js";
import { PreflightError } from "./runtime/preflight-report.js";
import { parseQueueHandoff } from "@evoloop/contracts/runtime-handoff";
import { NativeInputBridge } from "./runtime/native-input.js";
import { NativeInputService } from "@evoloop/core/native-input";
import { NativeObservationService } from "@evoloop/core/native-observation";
import { UsageService, usageDay } from "@evoloop/core/usage";
import { contextPressure } from "@evoloop/core/context-budget";
import { EngineTroubles } from "./runtime/engine-troubles.js";
import { Loops, moreHealth, watchGateway } from "./health.js";
import { NativeObservationBridge } from "./runtime/native-observation.js";
import { brokeredCliForRun } from "./runtime/brokered-cli.js";
import { staticRecoveryAuthority } from "./runtime/recovery-authority.js";
import { readEvaluationMaterial } from "./runtime/evaluation-sources.js";
import { evaluationPacketMediaType } from "./runtime/evaluation-materials.js";
import { configurationReport, ConfigurationSectionClosed, orWithout, whatStands } from "./configuration-sections.js";
import { activeTaskTimingGrants, currentThreadConfig, drivenRuntimeProviders, findReaderProblems, hasExactEngineeringActionGrant, hasFeishuActorGrant, hasTaskTimingGrant, improvementSenderProblems, improvementSettings, knowledgeServesProject, loadIntegrations, prepareMaterialCli, schedulingGrantsFor, selectMaterialCli, templatesAtStart, useOwnSessions, useRoleCompositions, useTeamCompositions } from "./configuration.js";
import { readRoleCompositions, roleSourceLines, type RoleComposition, type UnreadableRole } from "./role-composition.js";
import { compositionReport, readTeamCompositions, type TeamComposition, type UnreadableTeam } from "./team-composition.js";
import { OpenVikingKnowledgeRepository } from "@evoloop/adapter-wiki-openviking";
import { DomainError } from "@evoloop/contracts/ports";
import { DrainControl, isInstanceMaintainer } from "./drain/service.js";
import { createCommunicationAuthority } from "./session-messages/communication.js";
import { SeatDeliveryPump } from "./seats/pump.js";
import { SeatService } from "./seats/service.js";
import { createSenderWriter } from "./session-messages/sender-writer.js";
import { principalFromAuthEntry, type Principal } from "@evoloop/contracts";
import type { DocumentSource } from "@evoloop/contracts/sources";
import { LocalBlobStore } from "@evoloop/adapter-local-blobs";
import { PgPublishedPages, PgPullRequests, PgSessionMedia, PgTurnDiffs } from "@evoloop/adapter-postgres/chat-media";
import { MediaFiles } from "./chat-media/files.js";
import { sipsThumbnailer } from "./chat-media/images.js";
import { SessionMediaService } from "./chat-media/media.js";
import { TurnDiffService } from "./chat-media/diffs.js";
import { GhPullRequestSource, PullRequestService } from "./chat-media/pull-requests.js";
import { PublishedPagesService, buildPagesServer } from "./chat-media/pages.js";
import { TimelineEnricher } from "./chat-media/enrich.js";
import { setupManagedLoops } from "./orchestration/setup.js";
import type { WorkerCredentialBroker } from "./workers/credentials.js";
import { readWorkStatuses } from "./orchestration/work-status.js";
import { headSeq, purgeSchedEvents, readSchedEvents, readWorkBoard, readWorkBoardFirstProcessedMessages, readWorkBoardRecovery, readWorkBoardRecoveryDecision, readWorkBoardWaitingMessages } from "@evoloop/adapter-postgres/work-board";
import { schedEventRetentionDays } from "@evoloop/contracts/work-board";
import { SchedEventHub } from "./work-board/hub.js";
import { projectEventHead, purgeProjectEvents, readProjectEvents, repeatSessionState, seatSessions } from "@evoloop/adapter-postgres/project-events";
import { projectEventRetentionDays } from "@evoloop/contracts/project-events";
import { ProjectEventHub } from "./project-events/hub.js";
import { LiveChatFeed } from "./project-events/live.js";
import { createLeaderWorkIndexReader } from "./work-management/work-index.js";
import { readPlanningSources } from "./orchestration/planning-sources.js";
import { managedRuntimeAdmission } from "./orchestration/admission.js";
import { workerGuardFacts } from "./workers/facts.js";
import { boundDynamicSessionIds, currentSessionGrant, dynamicRuntimeAdmission, isBoundDynamicSession } from "./orchestration/dynamic-admission.js";
import { assertStaffingAllows, staffingReadOptions, type StaffingGateDeps } from "./staffing/gate.js";
import { reviewGrants, reviewTaskExists, TrialReviewPump } from "./staffing/review-pump.js";
import { GroupHarnessPump } from "./group-harness/pump.js";
import { PgGroupHarness, PgGroupLedger, PgGroupOrders, PgGroupOutbound, PgGroupTakeovers } from "@evoloop/adapter-postgres/group-harness";
import { PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import { principalOf } from "./identity-principal.js";
import { leaderHas, leaderWord, onceToLeader } from "./leader-word.js";
import { GroupNoticePump } from "./group-notices/pump.js";
import { cancelAsAuthor, retryNoticeCopy } from "./group-notices/retry.js";
import { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";
import { recordCommandOrigin } from "./group-harness/origin-routes.js";
import { bypassLines } from "./group-harness/ledger.js";
import { reminderLines } from "./group-harness/orders.js";
import { harnessErrorReporter, harnessPollMs, harnessWiring } from "./group-harness/wiring.js";
import { groupSpeakersOf, settleGroupAnswers, type GroupAnswerDeps } from "./group-harness/decision-answers.js";
import { PgDecisionGroupAnswers } from "@evoloop/adapter-postgres/decision-group-answers";
import type { SessionMessageRecord } from "@evoloop/contracts/session-messages";
import { staticRunSessionAvailable } from "./references/source-run.js";
import { BrowserReadBridge, createPlaywrightBrowserBackend, matchesBrowserRun, readerTokenForScope } from "./runtime/browser-read.js";
import type { BrowserReadScope } from "./runtime/browser-read.js";
import type { DynamicToolCall } from "@evoloop/adapter-codex-app-server";
import { RuntimeNotSentError, type RuntimeBinding, type RuntimeSessionRecord, type RuntimeSessionSpec } from "@evoloop/contracts/runtime";
import { loopIntentId } from "./orchestration/runner.js";
import { pgLeaderPacketPorts } from "./leader-results/packet-ports.js";
import { readDecisionRequest, readDecisionRequestsWaitingAt, readDecisionsForMe } from "@evoloop/adapter-postgres/decisions-for-me";
import { DecisionDeliveryPump } from "./decision-delivery/pump.js";
import { ProviderRecoveryPump } from "./provider-recovery/pump.js";
import { readBuildInfo } from "./milestones/index.js";
import { CapabilityTrialService } from "./capability-trial/service.js";
import { capabilitySetup, prepareTrialPlace } from "./capability-trial/place.js";
import { readMessageGroupRoster } from "@evoloop/adapter-postgres/message-groups";
import { PgGroupAddPlans } from "@evoloop/adapter-postgres/group-add";
import { PgTerminals } from "@evoloop/adapter-postgres/terminal";
import { checkAccess, type GateDeps, type OwnSessionFacts } from "./terminal/gate.js";
import { TerminalManager } from "./terminal/manager.js";
import { loadPty } from "./terminal/pty.js";
import { endProcesses, listProcesses } from "./terminal/processes.js";
import { realPortDeps } from "./terminal/tunnel.js";
import type { TerminalRouteDeps } from "./terminal/routes.js";
import { ResidentQueuePump } from "./resident-queue/pump.js";
import { boundReadySession, roleActorCheck, roleMayRun } from "./resident-queue/role-actor.js";
import { SessionLinePump } from "./session-line/pump.js";
import { createClientErrorStore } from "./client-errors/index.js";
import { currentLeaderRecipientAlert, leaderReadyPeriods, hasAmbiguousLegacyNotice, syncLeaderRecipientAlert } from "@evoloop/adapter-postgres/ops-alerts";
import { notifyRequirementsOfAmbiguity } from "./ops-alerts/requirements.js";
import type { SessionAttentionDeps } from "./session-attention/pump.js";
import { OpsAlertPump } from "./ops-alerts/pump.js";
import { WorkWatch } from "./work-health.js";
import { readWorkingSessions } from "@evoloop/adapter-postgres/work-health";
import type { AlertOutletConfig } from "./ops-alerts/outlet.js";
import { SessionObservationService } from "@evoloop/core/session-observation";
import { AllocationRelationsService } from "@evoloop/core/allocation-relations";
import { SessionMessageService } from "@evoloop/core/session-messages";
import type { SessionMessageManualStopPreflight } from "@evoloop/contracts/session-messages";
import { SessionMessagePump, defaultResumeRefusalPolicy } from "./session-messages/pump.js";
import { ordinaryTurnAdmission } from "./session-messages/ordinary-turn-admission.js";
import { PgDirectInputs } from "@evoloop/adapter-postgres/direct-input";
import { createDirectInputService } from "./direct-input/integration.js";
import { requireDirectInputRuntime } from "./direct-input/service.js";
import { previewManualStop, verifyManualStop } from "./session-messages/manual-stop.js";
import { SessionTimelineService } from "./session-timeline/index.js";
import { OrdinaryRunSubmissionService, leaseCheckedUnitOfWork } from "./ordinary-run-submission/service.js";
import { createOrdinaryRunSealer } from "./ordinary-run-submission/seal.js";
import { OrdinaryRunSealPump } from "./ordinary-run-submission/pump.js";
import { nominatorClass, senderClassesFrom, senderFromMessage, type SenderClass, type SenderFrom } from "./session-messages/sender.js";
import { lineRecipientBinding, lineRecipientConfig, resolveLineRecipient } from "./session-line/recipient.js";
import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { OwnSessionService } from "./own-sessions/service.js";
import { projectTimeZoneReader } from "./project-time-zone.js";
import { ownSessionOwner, ownerFault } from "./own-sessions/owner.js";
import { OwnSessionSnapshot } from "./own-sessions/snapshot.js";
import { acceptorRoute, acceptorUnreachable } from "./own-sessions/acceptor.js";
import { onlyMainAdded } from "./own-sessions/git.js";
import { PullRequestWork } from "./own-sessions/work.js";
import { createSessionUsability } from "./runtime/session-usability.js";
import { AcceptanceIdentityProbe } from "./acceptance-relay/identity-probe.js";
import { acceptanceCapabilityProblemsFor } from "./acceptance-relay/capability.js";
import { explainSessionStall, refreshSessionStalls } from "@evoloop/adapter-postgres/session-attention";
import { answersWith, openQuestions, questionAsks } from "@evoloop/adapter-postgres/own-session-questions";
import { answersText, OwnSessionQuestionService } from "./own-sessions/questions.js";
import { SupersededMessagesPump } from "./superseded-messages/pump.js";
import { SessionAttentionPump, pgSessionAttentionStore, listSessionAttention, openOwnerSessionAttention, postAttentionMessage } from "./session-attention/pump.js";
import { keyedThrottledLog, messageErrorEntry } from "./session-messages/error-line.js";
import { throttledLog } from "./log-throttle.js";
import { projectFaultLog } from "./fault-log.js";
import { materialCliRecipientMatches, createReserveRecipientCheck, requireOrdinaryRecipient } from "./runtime/recipient-preflight.js";
import { createMessageExecutionReader } from "./session-messages/execution-capability.js";
import { sessionMessageCanStart } from "./session-messages/scheduling.js";
import { LeaderResultNoticePump } from "./leader-results/pump.js";
import { TaskAttentionPump } from "./task-attention/pump.js";
import { fixedId, managedSessionOf, remindDueRechecks } from "./task-attention/recheck.js";
import { admitAutomaticAcceptance, tickAcceptanceQueue } from "./acceptance-relay/automatic.js";
import { mergeAcceptanceRoutes } from "./acceptance-relay/flow-routes.js";
import { escalateFlowChecks, listDeclaredRecipients, listFlowRecipients, settleUnroutedAcceptance } from "@evoloop/adapter-postgres/acceptance-queue";
import { AcceptanceRelayService } from "./acceptance-relay/service.js";
import { ordinaryRoleContext } from "./session-messages/role-context.js";
import { ConnectorIngressPump } from "./message-connectors/pump.js";
import { ConnectorIngressError } from "./message-connectors/blockage.js";
import { currentConnectorBusinessActor } from "./message-connectors/business-actor.js";
import { qualifyStandardConnectorRoute } from "./message-connectors/qualification.js";
import { bindingOf } from "./runtime/runner.js";
import { SessionSteerLock } from "./runtime/session-steer-lock.js";
import { localProjectConfiguration } from "./project-configuration/local.js";

const reconciliationLog = throttledLog(line => console.error(line));
/** The message pump's errors: one line per message and error code a minute, whatever the error text says. */
const messageErrorLog = keyedThrottledLog(line => console.error(line));
const profileActivationLog = keyedThrottledLog(line => console.error(line), 600_000);
const databaseUrl = process.env.EVOLOOP_DATABASE_URL;
const authFile = process.env.EVOLOOP_AUTH_FILE;
if (!databaseUrl || !authFile) throw new Error("Set EVOLOOP_DATABASE_URL and EVOLOOP_AUTH_FILE. Run migrations separately before starting.");
let credentials: ReturnType<typeof authConfigSchema.parse>;
try { credentials = readIdentities(await readFile(authFile, "utf8")); }
catch (error) { throw new Error(`Invalid identity file: ${error instanceof Error ? error.message : "check its JSON and credential schema"}; values are not logged.`); }
const currentStudyReviewer = async (projectId: string, actorId: string) =>
  hasCurrentStudyReviewer(credentials,projectId,actorId);
const port = Number(process.env.EVOLOOP_PORT ?? "4318");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid EVOLOOP_PORT.");
// A database that a newer version has changed is only read: what this code would write may no longer be right there (docs/architecture/deployment.md §2).
const newerMigrations = await unknownMigrations(databaseUrl);
const databaseIsNewer = newerMigrations.length > 0;
if (databaseIsNewer) console.error(`数据库比这个服务新，这个服务不认识这几个迁移：${newerMigrations.join("、")}。只能看，不能写，也不开引擎。装上认识它们的那一版，或者恢复升级以前的备份。`);
const pool = new pg.Pool({ connectionString: databaseIsNewer ? readOnlyUrl(databaseUrl) : databaseUrl, max: 8, connectionTimeoutMillis: 5000, query_timeout: 15000 });
const skillSourceRoot = fileURLToPath(new URL("../../../", import.meta.url));
/** Method skills (the per-Task "how this kind of work is done and accepted") are read from the same source checkout as Role skills. */
const methodSource = taskMethodSource(skillSourceRoot);
pool.on("error", () => { /* Requests receive explicit unavailable responses; credentials are never logged. */ });
// The pool stops listening to a connection it has lent out. The database going away in the middle of a transaction must fail that transaction, not end the process.
pool.on("connect", client => { client.on("error", () => { /* Whoever has it gets the error from the query. */ }); });
/** Another service became the writer while this one could not write. Until there is something to put in order (see `shutdown`), ending is all there is to do. */
let endTaken = (): void => { process.exit(1); };
const lease = databaseIsNewer ? neverTheWriter() : await acquireCoordinatorLease(pool, { log: line => console.error(line), taken: () => endTaken() });
// Drain mode: while held, no new Run or message Turn begins (docs/architecture/deployment.md §2).
const drain = new DrainControl(pool);
// Applied team.yml files that carry channels or notices replace those projects' grants, notice target and Role actors
// from the private file (./team-composition.ts). The snapshot refreshes every 5 seconds; each change of source is logged.
let teamSnapshot: TeamComposition[] = [];
let unreadableTeams: UnreadableTeam[] = [];
let roleSnapshot: RoleComposition[] = [];
let teamSourcesLogged = "";
const refreshTeams = async () => {
  const unreadable: UnreadableTeam[] = [], unreadableRoles: UnreadableRole[] = [];
  try { [teamSnapshot, roleSnapshot] = await Promise.all([readTeamCompositions(pool, unreadable), readRoleCompositions(pool, unreadableRoles)]); } catch { return; }
  unreadableTeams = unreadable;
  const report = compositionReport(teamSnapshot);
  const roleSources = roleSourceLines(roleSnapshot, unreadableRoles);
  const line = JSON.stringify([report, roleSources, unreadable]);
  if (line === teamSourcesLogged) return;
  teamSourcesLogged = line;
  for (const u of unreadable) console.warn(`Team composition for project ${u.projectId}: revision ${u.version} has a part this version cannot read (${u.part}); ` +
    "its messages, notices and Role actors come from the private file until a revision it can read is applied. Until then members do not message each other " +
    "inside a shared Task (a checker and the author it checks still do; a Leader named in team.yml only counts as a member), and where a Role declares `can`, " +
    "whoever has no Role in the private file has no action grants.");
  if (!report.length) console.info("Team composition: every project uses the private integrations file for grants, notices and Role actors.");
  for (const r of report) console.info(`Team composition for project ${r.projectId}: messages and steering from ${r.messages === "team" ? "team.yml channels" : "the private file"}, ` +
    `result notices from ${r.notices === "team" ? "team.yml notices" : "the private file"}, Role actors ` +
    Object.entries(r.roleActors).map(([roleId, source]) => `${roleId}: ${source === "team" ? "team.yml" : "private"}`).join(", ") + ".");
  for (const warning of roleSources.warnings) console.warn(warning);
  console.info(roleSources.summary);
};
await refreshTeams();
useTeamCompositions(() => teamSnapshot, () => unreadableTeams);
useRoleCompositions(() => roleSnapshot);
const ownSessionSnapshot = new OwnSessionSnapshot(pool, async () => ((await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).ownSessions?.projects ?? [])
  .filter(value => value.acceptorActorId).map(value => value.projectId));
await ownSessionSnapshot.refresh();
useOwnSessions(ownSessionSnapshot.records);
setInterval(() => { void refreshTeams(); }, 5000).unref();
const loadedAtStart = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
/** What is set up once, here, goes without the sections that are wrong now: corrected, they are there after a restart. */
const integrations = whatStands(loadedAtStart);
const closedAtStart = (section: string) => loadedAtStart.problems.some(problem => problem.section === section && problem.state === "closed");
/** What the rounds of the 改进任务 found, once they go. */
let improvementProblems: () => import("./configuration-sections.js").SectionProblem[] = () => [];
/** Of the projects where somebody is named for 按词找. */
const groupSigners = new GroupSigners({ projects: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).groupHarness?.filter(entry => entry.enabled && entry.findReaderActorIds.length).map(entry => entry.projectId) ?? [],
  groupSessions: projectId => new PgNumbers(pool, projectId).groupSessions(), signer: (projectId, sessionId) => sessionLineBusinessActor(projectId, sessionId) });
const configurationState = configurationReport(loadedAtStart.problems, async () => {
  const loaded = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  // Without the identity file nobody gets in at all: that is not said of this configuration.
  const people = await readFile(authFile, "utf8").then(readIdentities).catch(() => null);
  return { problems: [...loaded.problems, ...people ? [...improvementSenderProblems(loaded, people), ...findReaderProblems(loaded, people, groupSigners.of)] : [], ...improvementProblems()] };
}, line => console.warn(line));
await configurationState();
setInterval(() => { void configurationState(); }, 30_000).unref();
// A mistake in the ownSessions section turns that feature off only; say once what to correct.
if (integrations.ownSessionsError) console.warn(integrations.ownSessionsError);
const projectTimeZone = projectTimeZoneReader(loadedAtStart, () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), line => console.warn(line));
/** As the file allows, and the worktrees of the owner's own Sessions, which come and go while the service runs. */
const sessionCwdAllowed = async (projectId: string, cwd: string): Promise<boolean> => {
  const own = ownSessionSnapshot.hasDirectory(projectId, cwd);
  // An own Session's directory does not hang on the project's grants, whose section may be wrong.
  const atStart = await integrations.allowedRuntimeCwd(projectId, cwd).catch(error => { if (own && error instanceof ConfigurationSectionClosed) return false; throw error; });
  return atStart || own && await (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).allowedRuntimeCwd(projectId, cwd);
};
const configuredUsageTimeZone = integrations.runtime?.dailyBudget?.timeZone ?? "UTC";
const currentIdentity = async () => readIdentities(await readFile(authFile,"utf8"));
const personsOf = personsWhereReadable(currentIdentity, error => console.warn(`identity file not read, no member is known for a person until it is: ${error instanceof Error ? error.name : "unknown error"}`));
const currentProjectWriter = async (projectId:string,actorId:string) =>
  isProjectWriter(await currentIdentity(),projectId,actorId);
/**
 * A Hub account has no entry in this machine's token file, so the "current writer" test cannot find it there. It sends only on an explicit grant: an enabled
 * `sessionMessages.grants` entry for this project and sender marked `"senderKind":"hub"`. The request itself still arrived with a signed identity holding the
 * Session permission. Used for the sender alone; receivers and every other writer test are unchanged (Task 9ea06625). Which way in applies is decided by where the principal came
 * from (`Principal.origin`), see session-messages/sender-writer.ts (Task e1f2b996).
 */
const currentSenderWriter = createSenderWriter({ isProjectWriter: currentProjectWriter,
  loadSessionMessages: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).sessionMessages });
const resolveSessionLineRecipient=async(projectId:string,sessionId:string)=>{
    // The Session's own signing identity, never its creator or a guess from the Role.
    const row=(await pool.query(`SELECT s.role_id,s.actor_id,(SELECT count(*)::int FROM runtime_session o WHERE o.project_id=s.project_id
      AND o.role_id=s.role_id AND o.state<>'closed') AS live FROM runtime_session s WHERE s.project_id=$1 AND s.session_id=$2`,[projectId,sessionId])).rows[0];
    if(!row)return null;
    const configured=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return resolveLineRecipient({projectId,id:sessionId,roleId:row.role_id,actorId:row.actor_id},
      lineRecipientConfig(configured),row.live,currentProjectWriter);
  };
const sessionLineBusinessActor=async(projectId:string,sessionId:string)=>{
  const found=await resolveSessionLineRecipient(projectId,sessionId);
  return found && "actorId" in found ? found.actorId : null;
};
const currentQueueConfiguration = async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).residentQueue;
const uow = new PostgresUnitOfWork(pool, {
  input: async (reader,taskId) => {
    const task=await reader.getTask(taskId);
    if(!task)throw new DomainError("TASK_UNAVAILABLE","queue Task is missing");
    return canonicalTaskInputJson(await taskInputSignature(reader,task));
  },
  lead: async (_client,projectId,actorId) => !!(await currentQueueConfiguration())?.enabled &&
    hasCurrentStudyReviewer(await currentIdentity(),projectId,actorId),
  binding: async (client,projectId,roleId,sessionId) => {
    const queue=await currentQueueConfiguration();
    const business=queue?.enabled && queue.roleActors.find(x=>x.projectId===projectId&&x.roleId===roleId);
    if(!business || !await currentProjectWriter(projectId,business.actorId))return false;
    return boundReadySession(client,projectId,roleId,sessionId);
  },
  grant: async (client,projectId,roleId,sessionId,taskId) => {
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    if(!current.residentQueue?.enabled||!current.runtime?.enabled)return false;
    const r=await client.query(`SELECT s.actor_id,s.authorization_scope,s.cwd,s.sandbox,s.model,s.approval_policy,t.owner
      FROM runtime_session s JOIN task t ON t.project_id=s.project_id AND t.task_id=$4
      WHERE s.project_id=$1 AND s.session_id=$2 AND s.role_id=$3 AND s.state='ready'`,
      [projectId,sessionId,roleId,taskId]);
    const s=r.rows[0];
    return !!s&&s.owner===roleId&&hasCurrentStudyReviewer(await currentIdentity(),projectId,s.actor_id)&&
      current.hasRuntimeGrant({projectId,actorId:s.actor_id,roleId,authorizationScope:s.authorization_scope,
        cwd:s.cwd,sandbox:s.sandbox,model:s.model,approvalPolicy:s.approval_policy})&&
      await current.allowedRuntimeCwd(projectId,s.cwd);
  },
});
const clock = { now: () => new Date().toISOString() };
const ids = { next: randomUUID };
const hasher = { hash: (value: string) => createHash("sha256").update(value, "utf8").digest("hex") };
const usage = new UsageService({ uow, clock });
// The runner is built after the service; the recovery authority asks it, once it exists, how effort reaches the runtime.
const lateRunner: { current: { effortAppliesNextTurn(session: RuntimeSessionRecord): boolean; allowedReasoningEfforts(session: RuntimeSessionRecord): readonly string[] | null } | null } = { current: null };
const communication = createCommunicationAuthority(() => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), currentIdentity);
const service = new WorkflowService({
  communicationCheck: communication.check,
  capabilityGate: async (projectId, what, actorId) => await capabilityTrials?.verdict(projectId, what, actorId) ?? null,
  reviewNominatorClass: async (projectId, actorId) => nominatorClass(await currentIdentity(), await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), projectId, actorId),
  decisionRequestRecipients: credentials.map(localDecisionPrincipal),
  projectOwner: async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).projectOwners.find(owner => owner.projectId === projectId)?.actorId ?? null,
  improvementTasks: async projectId => { const loaded = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return improvementSettings(loaded, projectId, loaded.improvementTasks.length ? await currentIdentity() : []); },
  hubDecisionRecipient: (projectId, actorId) => hubConnector.decisionRecipientProof(projectId, actorId),
  canReceiveHandoff: async (projectId, actorId) => (await currentIdentity()).some(entry =>
    entry.actorId === actorId && hasPermission(entry, projectId, "task")),
  memberRegistered: async (projectId, actorId) => (await currentIdentity()).some(entry =>
    entry.actorId === actorId && entry.projectIds.includes(projectId)),
  uow, clock, ids,
  hasher,
  // A Role's first Session binds it to the default runtime; bound Roles keep theirs.
  ...(integrations.runtime?.enabled ? { runtimeProvider: integrations.runtime.provider,
    runtimeProviders: drivenRuntimeProviders(integrations.runtime) } : {}),
  // Task b5993311: a Task that declares the `merged` boundary closes only on the repository's own merge fact, and a new delivery Task must declare a boundary.
  taskMethods: { describe: name => methodSource.describe(name),
    // With the section wrong it is not known who looks: the Task stays open, and does not close as if nobody did.
    resultReviewer: projectId => loadedAtStart.methodResultReviewers.find(value => value.projectId === projectId)?.actorId ?? null },
  mergeFacts: gitMergeFacts(() => loadedAtStart.repositories), requireInterfaceDeclaration: true, requireInterfaceMethod: true, requireCompletionBoundary: true, requireTaskStage: true,
  isHumanActor: async (projectId, actorId) => isProjectPerson(await currentIdentity(), projectId, actorId),
  taskTimingAuthority: async (projectId, actorId, roleId, scopeId) => {
    const current = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).scheduling;
    return hasTaskTimingGrant(current, projectId, actorId, roleId, scopeId) &&
      await currentProjectWriter(projectId, actorId);
  },
  recoveryAuthority: { ...staticRecoveryAuthority(
    () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), currentIdentity),
    effortAppliesNextTurn: (session: RuntimeSessionRecord) => lateRunner.current?.effortAppliesNextTurn(session) === true,
    allowedEfforts: (session: RuntimeSessionRecord) => lateRunner.current?.allowedReasoningEfforts(session) ?? null },
  // The notice packet's own steps (build, sent, observe) belong to the configured notice sender, not to the Leader or any reviewer.
  leaderNoticeServiceActor: async projectId => {
    const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(value => value.projectId === projectId);
    return target && await currentProjectWriter(projectId, target.senderActorId) ? target.senderActorId : null;
  },
  sessionLineBusinessActor,
  collaborationAuthority: {
    actorForRole: async (projectId,roleId) => {
      const config=await currentQueueConfiguration();
      const binding=config?.enabled&&config.roleActors.find(x=>x.projectId===projectId&&x.roleId===roleId);
      return binding&&await currentProjectWriter(projectId,binding.actorId)?binding.actorId:null;
    },
    isAuthorizedRoleActor: roleActorCheck({configuration:currentQueueConfiguration,projectWriter:currentProjectWriter,role:(projectId,read)=>uow.read(projectId,read)}),
    isProjectActor: currentProjectWriter,
    hasEngineeringActionGrant: async (principal,action,actualProjectId) => {
      const config=await currentQueueConfiguration();
      return !!config?.enabled&&hasExactEngineeringActionGrant(config.actionGrants,principal,action,actualProjectId);
    },
  },
});
const ordinarySubmissions = new OrdinaryRunSubmissionService(pool, uow, lease.canWrite);
const ordinarySealWorkflow = new WorkflowService({communicationCheck:communication.check,uow:leaseCheckedUnitOfWork(uow, lease.canWrite),clock,ids,hasher});
const manualStopWorkflow = new WorkflowService({communicationCheck:communication.check,uow:leaseFencedUnitOfWork(uow,lease),clock,ids,hasher});
const trustedRuntime = new RuntimeWorkflowService({ uow, clock, ids,
  usageDay: at => usageDay(at, configuredUsageTimeZone) });
const configuredBlobRoot = process.env.EVOLOOP_BLOB_ROOT;
if (configuredBlobRoot && !isAbsolute(configuredBlobRoot)) throw new Error("EVOLOOP_BLOB_ROOT must be an absolute external data directory.");
const blobRoot = resolve(configuredBlobRoot ?? `${homedir()}/.local/share/evoloop-pilot/blobs`);
if (blobRoot === process.cwd() || blobRoot.startsWith(process.cwd() + sep)) throw new Error("Document originals must stay outside the development checkout.");
const blobsForPrincipal = (principal: Principal) => new LocalBlobStore(blobRoot,
  async payload => isProjectMember(principal, payload.projectId),
  async payload => {
    try {
      const record = await service.getRegisteredBlob(principal, payload.projectId, payload.id);
      if (record.projectId === payload.projectId && record.contentHash === payload.contentHash &&
          record.size === payload.size && record.mediaType === payload.mediaType) return true;
    } catch { /* Evaluation packets are registered on their immutable Run binding. */ }
    if (payload.mediaType !== evaluationPacketMediaType) return false;
    const runs = await service.listRuntimeRuns(principal, payload.projectId);
    return runs.some(run => run.projectId === payload.projectId && run.evaluationPacket?.payloadRef === payload.id &&
      run.evaluationPacket.contentHash === payload.contentHash);
  });
/** With `repositories` wrong at the start nobody can say what is in them; that is not "not there", which some readers write down or refuse a Run for. */
const gitForPrincipal = (principal:Principal): DocumentSource => closedAtStart("repositories") ? { read: async () => { throw new ConfigurationSectionClosed("repositories"); } }
  : new GitDocumentSource(integrations.repositories, async ref => isProjectMember(principal, ref.projectId));
const knowledge = integrations.knowledge;
const repositoryForPrincipal = (principal: Principal, projectId: string) => {
  if (closedAtStart("knowledge")) throw new ConfigurationSectionClosed("knowledge");
  if (!knowledge || !knowledgeServesProject(knowledge, projectId)) throw new DomainError("KNOWLEDGE_NOT_CONFIGURED", "当前项目尚未配置外置知识后端。");
  const raw = new OpenVikingKnowledgeRepository({ baseUrl: knowledge.baseUrl, manifestRoot: knowledge.manifestRoot,
    maintainerId: knowledge.maintainerId,
    mayRead: async p => p === projectId && isProjectMember(principal, projectId),
    mayPropose: async candidate => candidate.projectId === projectId && candidate.actorId === principal.actorId &&
      hasPermission(principal, projectId, "document"),
    mayReview: async (p, actor) => p === projectId && actor === principal.actorId &&
      hasDecisionAuthority(principal, projectId, "document"),
    mayPublish: async (p, actor) => lease.canWrite() && p === projectId && actor === principal.actorId &&
      hasDecisionAuthority(principal, projectId, "document"),
    mayReconcile: async (p, actor) => lease.canWrite() && p === projectId && actor === principal.actorId &&
      hasDecisionAuthority(principal, projectId, "document"),
  });
  return withObservedSources(raw, async (p, source) => {
    if (p !== projectId || !source.sourceKey.startsWith("document:") || source.state !== "reachable") return false;
    try {
      const documentId = source.sourceKey.slice(9);
      const detail = await service.getDocument(principal, projectId, documentId);
      if (detail.document.adoptedRevisionId !== source.originRevision) return false;
      const fixed = await service.getDocumentPayloadRevision(principal, projectId, documentId, source.originRevision);
      if (fixed.contentHash !== source.contentHash) return false;
      return (await readDocumentOriginal({uow,blobsForPrincipal},principal,fixed)).status === "available";
    } catch { return false; }
  });
};
const runtimeConfig = integrations.runtime;
const runSessionAvailable = async (projectId: string, run: import("@evoloop/contracts").RuntimeRunRecord,
  session: import("@evoloop/contracts").RuntimeSessionRecord) => staticRunSessionAvailable(projectId,run,session,{
    runtimeEnabled:!!runtimeConfig?.enabled,
    isBoundDynamicSession:(projectId,sessionId)=>isBoundDynamicSession(pool,projectId,sessionId),
    hasRuntimeGrant:integrations.hasRuntimeGrant,allowedRuntimeCwd:integrations.allowedRuntimeCwd,
  });
/** A loop's workers start and are kept under these two: with one of them wrong at the start no loop runs, and none is judged to have lost its grant. */
const managedSections = ["runtime.grants", "runtime.delegationTemplates"].filter(closedAtStart);
const mayStartManaged = integrations.orchestration?.enabled ? managedRuntimeAdmission(pool, managedSections[0]) : async () => true;
const dynamicAdmission = integrations.orchestration?.enabled && runtimeConfig?.enabled
  ? dynamicRuntimeAdmission(pool, templatesAtStart(integrations, () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)), clock.now) : null;
const sessionOrigin = {
  isDynamicSession:(projectId:string,sessionId:string)=>isBoundDynamicSession(pool,projectId,sessionId),
  networkAccessForSession:(spec:Parameters<NonNullable<typeof dynamicAdmission>["networkAccessForSession"]>[0]) =>
    dynamicAdmission?.networkAccessForSession(spec) ?? Promise.resolve(null),
};
const browserRead = runtimeConfig?.enabled && runtimeConfig.browserRead ? new BrowserReadBridge({
  scopePath:runtimeConfig.browserRead.scopePath,
  backend:()=>createPlaywrightBrowserBackend(runtimeConfig.browserRead!.playwrightModulePath,runtimeConfig.browserRead!.scopePath),
  authorize:async (scope:BrowserReadScope,binding:RuntimeBinding,call:DynamicToolCall) => {
    try {
      const currentIntegrations=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      if (!currentIntegrations.runtime?.enabled ||
        currentIntegrations.runtime.browserRead?.scopePath!==runtimeConfig.browserRead?.scopePath ||
        currentIntegrations.runtime.browserRead?.playwrightModulePath!==runtimeConfig.browserRead?.playwrightModulePath) return null;
      const currentAuth=await currentIdentity();
      const readerToken=readerTokenForScope(scope,currentAuth);
      if (!readerToken) return null;
      const reader={actorId:scope.readerActorId,projectIds:[scope.projectId],permissions:[]};
      const session=await service.getRuntimeSession(reader,scope.projectId,scope.sessionId);
      const run=await service.getRuntimeRun(reader,scope.projectId,scope.runId);
      const currentTask=await service.getTask(reader,scope.projectId,scope.taskId);
      if (!matchesBrowserRun(scope,binding,call,session,run,currentTask.task,currentTask.revision)) return null;
      if (!await roleMayRun(pool,scope.projectId,scope.roleId)) return null;
      const isDynamic=await isBoundDynamicSession(pool,scope.projectId,scope.sessionId);
      if (scope.authorizationKind==="dynamic") {
        if (!isDynamic) return null;
        const rows=await pool.query(`SELECT d.dispatch_id,d.data AS dispatch,l.data AS loop,p.data AS policy,b.data AS binding,
          EXISTS(SELECT 1 FROM role_definition role JOIN role_decision decision ON
            decision.project_id=role.project_id AND decision.role_id=role.role_id AND decision.decision='accept-trial'
            WHERE role.project_id=d.project_id AND role.role_id=b.role_id AND role.state IN ('trial','active')) AS role_accepted
          FROM orchestration_dispatch d JOIN orchestration_loop l ON l.project_id=d.project_id AND l.loop_id=d.loop_id
          JOIN runtime_role_binding b ON b.project_id=d.project_id AND b.binding_id=d.binding_id
          LEFT JOIN loop_policy_revision p ON p.project_id=l.project_id AND p.policy_id=l.current_policy_revision_id
          WHERE d.project_id=$1 AND d.task_id=$2 AND EXISTS (
            SELECT 1 FROM orchestration_event e JOIN orchestration_operation o
              ON o.project_id=e.project_id AND o.operation_id=e.operation_id AND o.actor_id=e.actor_id
            WHERE e.project_id=d.project_id AND e.kind='division.consumed' AND e.entity_type='dispatch'
              AND e.entity_id=d.dispatch_id AND o.result->>'entityType'='dispatch'
              AND o.result->>'entityId'=d.dispatch_id::text)
            AND EXISTS (SELECT 1 FROM orchestration_event e WHERE e.project_id=d.project_id
              AND e.kind='division.transferConfirmed' AND e.entity_type='dispatch' AND e.entity_id=d.dispatch_id)`,
          [scope.projectId,scope.taskId]);
        const row=rows.rows.find(value=>loopIntentId(value.dispatch_id as string,"session")===scope.sessionId &&
          loopIntentId(value.dispatch_id as string,"run")===scope.runId &&
          loopIntentId(value.dispatch_id as string,"run.reserve")===scope.runOperationId);
        if (!row || !row.role_accepted) return null;
        const dispatch=row.dispatch as {state:string;id:string;projectId:string;loopId:string;taskId:string;
          parentDispatchId:string|null;bindingId:string;recipientRoleId:string;authorizationScopeId:string;runtimeRunId:string|null};
        const loop=row.loop as {state:string};
        const policy=row.policy as {bindingByRole:Record<string,string>}|null;
        const grant=row.binding as {id:string;projectId:string;loopId:string;firstTaskId:string;
          parentDispatchId:string;roleId:string;actorId:string;authorizationScopeId:string;
          template:{id:string;revision:number;hash:string};runtime:{cwd:string;model:string;sandbox:string;networkAccess:boolean;approvalPolicy:string;expiresAtUtc:string}};
        const template=await currentIntegrations.getDelegationTemplate(scope.projectId,grant.template.id);
        if (dispatch.state!=="accepted" || loop.state!=="active" ||
          dispatch.projectId!==scope.projectId || dispatch.taskId!==scope.taskId ||
          dispatch.runtimeRunId!==scope.runId || dispatch.loopId!==grant.loopId ||
          dispatch.taskId!==grant.firstTaskId || dispatch.parentDispatchId!==grant.parentDispatchId ||
          grant.projectId!==scope.projectId || dispatch.bindingId!==grant.id || dispatch.recipientRoleId!==scope.roleId ||
          dispatch.authorizationScopeId!==scope.authorizationScope || policy?.bindingByRole[scope.roleId]!==grant.id ||
          grant.roleId!==scope.roleId || grant.actorId!==session.actorId || grant.authorizationScopeId!==scope.authorizationScope ||
          grant.runtime.cwd!==scope.cwd || grant.runtime.sandbox!==scope.sandbox ||
          grant.runtime.model!==session.model || grant.runtime.approvalPolicy!==session.approvalPolicy ||
          Date.parse(grant.runtime.expiresAtUtc)<=Date.now() || !template ||
          template.hash!==grant.template.hash || template.template.revision!==grant.template.revision ||
          template.template.actorId!==session.actorId || template.template.authorizationScopeId!==scope.authorizationScope ||
          template.template.cwd!==scope.cwd || template.template.sandbox!==scope.sandbox ||
          template.template.model!==session.model || template.template.approvalPolicy!==session.approvalPolicy ||
          template.template.networkAccess!==grant.runtime.networkAccess ||
          Date.parse(template.template.expiresAtUtc)<=Date.now()) return null;
      } else if (isDynamic || !currentIntegrations.hasRuntimeGrant({projectId:scope.projectId,actorId:session.actorId,
        roleId:scope.roleId,authorizationScope:scope.authorizationScope,cwd:scope.cwd,sandbox:scope.sandbox}) ||
        !await currentIntegrations.allowedRuntimeCwd(scope.projectId,scope.cwd)) return null;
      return readerToken;
    } catch { return null; }
  },
}) : null;
const currentSessionExecutionAuthority = async (session:RuntimeSessionRecord) => {
  const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  if(!current.runtime?.enabled||session.sandbox!=="danger-full-access"||session.approvalPolicy!=="never"||
    !hasCurrentStudyReviewer(await currentIdentity(),session.projectId,session.actorId)||
    !await current.allowedRuntimeCwd(session.projectId,session.cwd))return false;
  return currentSessionGrant(pool,session,()=>current.hasRuntimeGrant({projectId:session.projectId,
    actorId:session.actorId,roleId:session.roleId,authorizationScope:session.authorizationScope,
    cwd:session.cwd,sandbox:session.sandbox,model:session.model,approvalPolicy:session.approvalPolicy}),
    dynamicAdmission?()=>dynamicAdmission.canStartConversation(session):undefined);
};
const nativeInputService = new NativeInputService({ uow, clock, ids });
const nativeObservation = new NativeObservationBridge({ service: new NativeObservationService({ uow, clock,
  usageDay: at => usageDay(at, configuredUsageTimeZone) }),
  canWrite: lease.canWrite, whenWritable: lease.whenWritable, now: clock.now,
  session: (projectId, sessionId) => uow.read(projectId, reader => reader.getRuntimeSession(sessionId)),
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
});
const engineTroubles = new EngineTroubles({ canWrite: lease.canWrite, now: clock.now, log: throttledLog(line => console.warn(line), 600_000),
  announce: (projectId, sessionId) => repeatSessionState(pool, projectId, sessionId) });
const nativeInputs = new NativeInputBridge({ service: nativeInputService, canWrite: lease.canWrite, whenWritable: lease.whenWritable,
  now: clock.now,
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
  principal: async (projectId, actorId) => (await currentIdentity()).find(p => p.actorId === actorId && p.projectIds.includes(projectId)) ?? null,
  session: (projectId, sessionId) => uow.read(projectId, reader => reader.getRuntimeSession(sessionId)),
  executionAuthorized: async (session, actorId) => await currentProjectWriter(session.projectId, actorId) &&
    await currentSessionExecutionAuthority(session),
  mayAsk: session => (runtimeConfig?.nativeUserInputRoles ?? []).some(item => item.projectId === session.projectId && item.roleId === session.roleId) ||
    ownSessionSnapshot.hasRole(session.projectId, session.roleId),
  answerWithinMs: (runtimeConfig?.nativeUserInputAnswerHours ?? 6) * 3600_000,
});
const verifyRuntimeBinding = async (binding: RuntimeBinding) => {
  try { await trustedRuntime.verifyBinding(binding.projectId, binding); return true; } catch { return false; }
};
const roleIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The Role's latest skill selection; a Role without a runtime binding (or a non-Role id) uses the default. */
const roleSkillSelection = async (projectId: string, roleId: string): Promise<RoleSkillSelection> =>
  roleIdPattern.test(roleId) ? (await uow.read(projectId, reader => reader.getRoleRuntime(roleId.toLowerCase())))?.skills ?? defaultRoleSkillSelection()
    : defaultRoleSkillSelection();
/** Business SKILL.md paths the Role always carries: its configured ones, else the evoLoop workflow skill. */
const roleBusinessSkillPaths = async (projectId: string, roleId: string): Promise<string[]> => {
  // The owner's own Sessions are not doing evoLoop work.
  if (ownSessionSnapshot.hasRole(projectId, roleId)) return [];
  const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  return current.runtime?.roleSkills.find(value => value.projectId === projectId && value.roleId === roleId)?.paths ??
    [".agents/skills/evoloop-workflow/SKILL.md"];
};
const capabilityRoots = async (projectId: string, roleId: string, cwd: string | null) =>
  ({ businessRoot: skillSourceRoot, businessPaths: await roleBusinessSkillPaths(projectId, roleId), cwd, home: homedir() });
/** Claude: the Role's selected skills as local plugins under `pluginRoot`, recomputed from disk before every Turn. */
const roleSkillPlan = async (binding: RuntimeBinding, pluginRoot: string, contextMode: "project" | "explicit") => {
  const [selection, businessPaths] = await Promise.all([roleSkillSelection(binding.projectId, binding.roleId),
    roleBusinessSkillPaths(binding.projectId, binding.roleId)]);
  const { skills } = await discoverSkills({ businessRoot: skillSourceRoot, businessPaths, cwd: binding.cwd, home: homedir() });
  return materializeSkillPlan(pluginRoot, claudePlanContent(skills, selection, contextMode));
};
/** Codex: Thread config that turns off the skills Codex lists for the cwd that the Role does not use. */
const roleCodexSkillConfig = async (spec: RuntimeSessionSpec,
  list: (cwd: string) => Promise<import("@evoloop/contracts/runtime").RuntimeCapabilityListing>) => {
  let selection: RoleSkillSelection, businessPaths: string[];
  try { [selection, businessPaths] = await Promise.all([roleSkillSelection(spec.projectId, spec.roleId), roleBusinessSkillPaths(spec.projectId, spec.roleId)]); }
  catch { throw new RuntimeNotSentError("thread/start", "Role skills could not be read"); }
  const listed = await list(spec.cwd).then(value => value.skills, () => null);
  const discovered = listed ? [] : (await discoverSkills({ businessRoot: skillSourceRoot, businessPaths, cwd: spec.cwd, home: homedir() })).skills;
  return codexSkillConfig({ selection, listed, discovered, businessDirs: await businessSkillDirs(skillSourceRoot, businessPaths) });
};
const createClaudeRuntime = (runtimeConfig: NonNullable<typeof integrations.runtime>) => {
    // The configuration schema requires runtime.claude when claude is driven; no credential is read from it.
    const claude = runtimeConfig.claude!;
    const pluginRoot = join(claude.configRoot, "evoloop-skill-plugins");
    return new ClaudeAgentSdkAdapter({
      configDir: claude.configRoot,
      ...(claude.executable ? { executable: claude.executable } : {}),
      ...(claude.maxTurns ? { maxTurns: claude.maxTurns } : {}),
      ...(claude.maxBudgetUsd ? { maxBudgetUsd: claude.maxBudgetUsd } : {}),
      ...(claude.maxConcurrentTurns ? { maxConcurrentTurns: claude.maxConcurrentTurns } : {}),
      contextMode: claude.contextMode,
      ...(claude.skillBundle ? { skillPlan: (binding: RuntimeBinding) => roleSkillPlan(binding, pluginRoot, claude.contextMode) } : {}),
      // An own Session's rule (look only) goes with every Turn's request as system prompt, never into what the owner said.
      sessionInstructions: (binding: RuntimeBinding) => ownSessionSnapshot.instructionsOf(binding.projectId, binding.sessionId),
      verifyBinding: verifyRuntimeBinding,
    });
};
const createCodexRuntime = (runtimeConfig: NonNullable<typeof integrations.runtime>) => {
  const adapter = new CodexAppServerAdapter({
  ...(runtimeConfig.executable ? { executable: runtimeConfig.executable } : {}),
  expectedVersion: `codex-cli ${runtimeConfig.protocolVersion}`,
  protocolCheck: runtimeConfig.protocolCheck,
  ...(runtimeConfig.minimumVersion ? { minimumVersion: `codex-cli ${runtimeConfig.minimumVersion}` } : {}),
  blockedVersions: runtimeConfig.blockedVersions.map(version => `codex-cli ${version}`),
  ...(runtimeConfig.codexHome ? { codexHome: runtimeConfig.codexHome } : {}),
  nativeUserInput: runtimeConfig.nativeUserInput,
  reasoningSummary: runtimeConfig.reasoningSummary,
  onChildDetail: createChildDetailSink(),
  workspaceExperimental: runtimeConfig.protocolVersion === "0.166.0-alpha.6",
  verifyBinding: verifyRuntimeBinding,
  authorizeExecutionProfileActivation: async (current,target,revisionId,operationId) => {
    const configured=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return !!configured.runtime?.enabled&&!await isBoundDynamicSession(pool,current.projectId,current.sessionId)&&
      !!target.actorId&&configured.hasRuntimeGrant({projectId:current.projectId,actorId:target.actorId,
        roleId:current.roleId,authorizationScope:current.authorizationScope,cwd:current.cwd,
        sandbox:target.sandbox,model:target.model??null,approvalPolicy:target.approvalPolicy})&&
      await configured.allowedRuntimeCwd(current.projectId,current.cwd)&&
      await trustedRuntime.verifyExecutionProfileActivation(current.projectId,current,target,revisionId,operationId);
  },
  threadConfig: async spec => {
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    if(!current.runtime?.enabled)return undefined;
    const grant=await currentThreadConfig({runtime:current.runtime,ownRuntimeGrants:current.ownRuntimeGrants},spec,sessionOrigin);
    const skills=await roleCodexSkillConfig(spec,cwd=>adapter.listCapabilities(cwd,{skillsOnly:true}));
    // An own Session's rule (look only) is the Thread's developer instructions, given on every thread/start and thread/resume, so
    // every Turn of the Thread runs under it; it is never put into what the owner said.
    const own=ownSessionSnapshot.instructionsOf(spec.projectId,spec.sessionId);
    const told=own?{developer_instructions:own}:undefined;
    return grant||skills||told?{...grant,...skills,...told}:undefined;
  },
  ...(browserRead ? {dynamicTools:(spec:import("@evoloop/contracts/runtime").RuntimeSessionSpec)=>
    spec.authorizationScope.startsWith("connector-receiver:") ? Promise.resolve(undefined) : browserRead.tools(spec),
    callDynamicTool:(call:DynamicToolCall,binding:RuntimeBinding)=>browserRead.call(call,binding),
    cancelDynamicTool:()=>browserRead.close()} : {}),
  });
  if (browserRead) adapter.onDisconnect(() => { void browserRead.close(); });
  return adapter;
};
const sceneRoot = process.env.EVOLOOP_SCENE_ROOT ?? join(dirname(blobRoot), "scene");
if (!isAbsolute(sceneRoot) || sceneRoot === process.cwd() || sceneRoot.startsWith(process.cwd() + sep)) throw new Error("EVOLOOP_SCENE_ROOT must be an absolute data directory outside the development checkout.");
/** The project owner for own Sessions, their terminals, previews and undo; null when the settings name none that can be. */
async function configuredOwner(projectId: string): Promise<string | null> {
  const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  const project = current.ownSessions?.projects.find(value => value.projectId === projectId);
  return ownerFault(projectId, project, await currentIdentity()) ? null : ownSessionOwner(projectId, project, current.projectOwners);
}
/**
 * What a Session changes, holds and runs (docs/architecture/session-scene.md). Copies of the working tree, and with them undo, are made only for
 * the owner's own Sessions; every other Session's Turns start exactly as before.
 */
const scene = createScene(pool, () => sessionTimeline, () => turnDiffs, { root: sceneRoot, canWrite: lease.canWrite,
  own: (projectId, sessionId) => ownSessionSnapshot.sceneOf(projectId, sessionId), ownDirectories: () => ownSessionSnapshot.directories(),
  isOwner: async (projectId, actorId) => await configuredOwner(projectId) === actorId,
  terminalPids: sessionId => terminalManager.terminalPids(sessionId),
  lock: (projectId, sessionId) => sessionSteerLock.tryAcquire(projectId, sessionId), redact: redactSecrets, now: () => clock.now(), note: message => console.warn(message) });
/** One runtime, or one per driven provider behind a router; each Session goes to the runtime it was reserved for. */
const runtimeFactory = runtimeConfig?.enabled ? (): ManagedRuntime => {
  const build = (provider: RuntimeProvider): ManagedRuntime =>
    withTurnCopies(provider === "claude" ? createClaudeRuntime(runtimeConfig) : createCodexRuntime(runtimeConfig), scene);
  const children = new Map<RuntimeProvider, ManagedRuntime>(drivenRuntimeProviders(runtimeConfig).map(provider => [provider, build(provider)]));
  // Recovery replaces only the runtime that lost its connection; the other keeps its running Turns.
  return children.size === 1 ? [...children.values()][0]! : new ProviderRoutedRuntime(children, runtimeConfig.provider, build);
} : null;
let managedCliBroker: WorkerCredentialBroker | null = null;
const sessionSteerLock = new SessionSteerLock();
const runner = runtimeFactory ? new RuntimeRunner({ runtimeFactory, autoRecover: { enabled: process.env.EVOLOOP_RUNTIME_AUTO_RECOVER !== "off" }, workflow: service, trusted: trustedRuntime, whenWritable: lease.whenWritable, nativeInputs, nativeObservation, engineTroubles, logProfileActivation: profileActivationLog,
  steerLock: sessionSteerLock,
  profileForSession: (_principal, session) => uow.read(session.projectId, async reader => {
    if (!reader.sessionAssignments) throw new Error("Session profile storage unavailable");
    return reader.sessionAssignments.getSessionProfile({ kind: "owned", sessionId: session.id });
  }),
  cliEntryForRun: async (session, run) => {
    if (!session || session.id !== run.sessionId || session.projectId !== run.projectId || session.state !== "ready") return null;
    const brokered = await brokeredCliForRun(managedCliBroker, session, run);
    if (brokered) return brokered;
    const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const entry = current.runtime?.enabled ? selectMaterialCli(current.runtime.materialCli,
      run.projectId, session.id, session.actorId, run.taskId, session.roleId) : null;
    const proposal = await uow.read(run.projectId, reader => reader.getTaskProposal(run.taskId, run.taskRevisionId));
    const fixedRecipient = proposal?.acceptanceMode
      ? await ordinarySubmissions.getFixedRecipient(run.projectId, run.id) : null;
    requireOrdinaryRecipient(proposal?.acceptanceMode, fixedRecipient, entry?.cliActorId ?? null,
      run.taskId, run.taskRevisionId);
    if (!entry) return null;
    const channels = await pool.query(`SELECT collaboration_recipient_actor_id AS recipient FROM discussion
      WHERE project_id=$1 AND kind='task_collaboration' AND task_id=$2
        AND collaboration_run_id=$3 AND collaboration_session_id=$4`,
      [run.projectId, run.taskId, run.id, run.sessionId]);
    if (!materialCliRecipientMatches(channels.rows.map(row => row.recipient), entry.cliActorId,
      session.actorId, fixedRecipient) ||
        !await currentProjectWriter(run.projectId, entry.cliActorId)) return null;
    const paths = entry.command.split(" ");
    try {
      const executable = await stat(paths[0]!);
      if (!executable.isFile() || !(executable.mode & 0o111)) return null;
      if (paths[1] && !(await stat(paths[1])).isFile()) return null;
    }
    catch { return null; }
    const queueHandoff = !!parseQueueHandoff(run.input);
    if ((queueHandoff || !!proposal?.acceptanceMode) &&
      !await supportsMaterialCli(entry.command, entry.cliActorId, run.projectId,
        { fixedHandoff: queueHandoff, ordinarySubmit: !!proposal?.acceptanceMode }))
      throw new PreflightError(proposal?.acceptanceMode ? "CLI_SUBMISSION_UNAVAILABLE" : "CLI_HANDOFF_UNAVAILABLE",
        {kind:"task",id:run.taskId,revisionId:run.taskRevisionId});
    return {command: entry.command, actorId: entry.cliActorId};
  },
  taskMethodForHandoff: name => methodSource.forHandoff(name),
  roleContextForRun: async (session,run) => {
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session.roleId))return null;
    const principal=(await currentIdentity()).find(value=>isProjectMember(value,run.projectId));
    if(!principal)throw new Error("Role source authority is unavailable");
    const role=await service.getRole(principal,run.projectId,session.roleId);
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const configured=current.runtime?.roleSkills.find(value=>value.projectId===run.projectId&&value.roleId===session.roleId);
    const paths=configured?.paths??[".agents/skills/evoloop-workflow/SKILL.md"];
    const skills=await roleSkillReferences(skillSourceRoot,paths);
    // The accepted revision this Session works by; a pending candidate is not in force yet, so none is null, not the candidate.
    return {roleId:role.id,revisionId:await effectiveRoleRevisionId(pool,run.projectId,role.id,session.id),skills};
  },
  workerTraceAuthority: (identity, targetRunId) =>
    workerGuardFacts(pool, identity,currentStudyReviewer).fixedRunTrace!(targetRunId),
  readExternalMaterials: (principal, projectId, taskId, revisionId) => readExternalMaterials(principal, projectId, taskId, revisionId, {uow,gitForPrincipal,knowledgeForPrincipal: repositoryForPrincipal,runSessionAvailable}),
  readDocumentOriginal: (principal, revision) => readDocumentOriginal({ uow, blobsForPrincipal }, principal, revision),
  readEvaluationMaterial: (principal, projectId, source) => readEvaluationMaterial(principal, projectId, source, {
    workflow: service, gitForPrincipal, knowledgeForPrincipal: repositoryForPrincipal,
    readDocumentOriginal: (reader, revision) => readDocumentOriginal({ uow, blobsForPrincipal }, reader, revision),
  }),
  blobsForPrincipal,
  // Beside the Blob root (outside the checkout): the pictures a Task Run's first message carries, one folder per Run.
  taskImageRoot: join(dirname(blobRoot), "task-images"),
  principals: credentials, canWrite: lease.canWrite, allowedCwd: sessionCwdAllowed,
  mayCreateSession: async session => {
    if(!await mayStartManaged(session.projectId,"session",session.id))return false;
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return currentSessionGrant(pool,session,
      () => current.hasRuntimeGrant({projectId:session.projectId,actorId:session.actorId,roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,model:session.model,
        approvalPolicy:session.approvalPolicy}),
      dynamicAdmission ? () => dynamicAdmission.canCreateSession(session) : undefined);
  },
  mayDispatchRun: async run => {
    if (await drain.holdNewStarts()) return false;
    if (!await mayStartManaged(run.projectId, "run", run.id)) return false;
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    if(!hasCurrentStudyReviewer(await currentIdentity(),run.projectId,run.actorId))return false;
    const queueInstalled=(await pool.query("SELECT to_regclass('resident_queue_attempt') IS NOT NULL AS installed")).rows[0]?.installed;
    const queueAttempt=queueInstalled?await pool.query(`SELECT c.claim_id,c.released_at,e.role_id,e.session_id FROM resident_queue_attempt a
      JOIN resident_queue_claim c ON c.project_id=a.project_id AND c.claim_id=a.claim_id
      JOIN resident_queue_entry e ON e.project_id=c.project_id AND e.queue_id=c.queue_id AND e.entry_id=c.entry_id
      WHERE a.project_id=$1 AND a.run_id=$2 AND a.operation_id=$3`,[run.projectId,run.id,run.operationId]):{rows:[]};
    if(queueAttempt.rows[0]){
      const attempt=queueAttempt.rows[0];
      if(attempt.released_at||attempt.session_id!==run.sessionId||!current.residentQueue?.enabled)return false;
      const business=current.residentQueue.roleActors.find(x=>x.projectId===run.projectId&&x.roleId===attempt.role_id);
      if(!business||!await currentProjectWriter(run.projectId,business.actorId))return false;
      if(!await uow.read(run.projectId,reader=>reader.queue?.queueBindingCurrent(attempt.role_id,run.sessionId)??Promise.resolve(false)))return false;
    }
    const reader = credentials.find(p => isProjectMember(p, run.projectId));
    if (!reader) return false;
    const session = await service.getRuntimeSession(reader, run.projectId, run.sessionId);
    return currentSessionGrant(pool,session,
      () => current.hasRuntimeGrant({projectId:session.projectId,actorId:run.actorId,roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,model:session.model,
        approvalPolicy:session.approvalPolicy}),
      dynamicAdmission ? () => dynamicAdmission.canStartRun(run,session) : undefined);
  },
  requesterAuthorityMissing: async (run, session) => {
    const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return !!current.runtime?.enabled &&
      !await isBoundDynamicSession(pool, run.projectId, run.sessionId) &&
      !current.hasRuntimeGrant({projectId:session.projectId,actorId:run.actorId,roleId:session.roleId,
        authorizationScope:session.authorizationScope,cwd:session.cwd,sandbox:session.sandbox,model:session.model,
        approvalPolicy:session.approvalPolicy});
  },
  hasGrant: async (scope,session) => {
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return session
      ? currentSessionGrant(pool,session,() => current.hasRuntimeGrant(scope),
        dynamicAdmission ? () => dynamicAdmission.canCreateSession(session) : undefined)
      : current.hasRuntimeGrant(scope);
  },
  canSettleOwned: (session,run) => dynamicAdmission?.canSettleOwned(session,run) ?? Promise.resolve(false),
  ownedCwd: async (_projectId,cwd) => { try { return await realpath(cwd) === cwd; } catch { return false; } },
  }) : null;
lateRunner.current = runner;
const taskTiming = new PgTaskTimingStore(pool, { lateStartRuleFor: projectId => integrations.scheduling?.lateStartRuleProjects?.includes(projectId) ?? false });
const scheduling = new SchedulingPump({ store: new PgSchedulingStore(pool), taskTiming, canWrite: lease.canWrite,
  dispatchDailyTasks: (projectId, principal, roleId, scopeId, now) =>
    dispatchDueDailyTasks(taskTiming, service, projectId, principal, roleId, scopeId, now, async (project, content, key) => {
      // Too many stale copies to close on our own: tell the Leader's Session (one fixed message per scope and day).
      const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === project);
      if (!target) return;
      const sender = (await currentIdentity()).find(p => p.actorId === target.senderActorId && mayAccessSession(p, project, target.sessionId));
      const id = (purpose: string) => { const h = createHash("sha256").update(`daily-merge-notice:${purpose}:${project}:${key}`).digest("hex");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
      await postAttentionMessage(service, sender ?? null, project, target.sessionId, content, id("message"), id("operation"));
    }),
  directDispatch: new ScheduleDirectDispatcher({ pool, workflow: { execute: (principal, command) => service.execute(principal, command as never) as never }, sessionDenial: sessionDenial(pool, () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE) as never),
    sessionLineBusinessActor,
    onError: (() => { const log = throttledLog(line => console.error(line), 600_000); return (error: Error) => log(error.message); })(), // One that waits says so every round.
    recipientDenial: async (projectId, sessionId) => { const found = await lineRecipient(projectId, sessionId); return found === null ? "SESSION_NOT_FOUND" : typeof found === "string" ? null : found.unresolved; }, newId: randomUUID }),
  credentials: () => credentials, grants: () => integrations.scheduling?.grants ?? [],
  taskTimingGrants: async () => {
    const current = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).scheduling;
    if (!current?.enabled) return [];
    return activeTaskTimingGrants(current, await currentIdentity());
  },
  enabled: () => integrations.scheduling?.enabled ?? false,
  // Ticks every 30 s; a lasting failure is written once per ten minutes, with its reason, instead of one bare line per tick.
  onError: (() => { const log = throttledLog(line => console.error(line), 600_000);
    return (error: unknown) => log(`Scheduling tick failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}; inspect the saved schedule status before retrying.`); })(),
});
const connectorLinks = new PgConnectorMessageLinks(pool);
const connectorRoutes = new PgConnectorRoutes(pool);
const connectorDecisions = new PgConnectorDeliveryDecisions(pool);
const messageService = new SessionMessageService({ uow, clock, ids,
  principalOf: async (projectId, actorId) => (await currentIdentity()).filter(entry => entry.actorId === actorId && entry.projectIds.includes(projectId))
    .map(principalFromAuthEntry)[0] ?? null,
  usageDay: at => usageDay(at, configuredUsageTimeZone), grantFor: async (message, session, reader) => {
  const configured=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  const current = configured.sessionMessages;
  // The sender is judged the way it was at posting: by the origin stored with the message (a Hub-signed sender only through an explicit `senderKind:"hub"` grant, a
  // local identity only through the identity file), the same test the send check and the work snapshot use (Task db48f6cd). Nothing is inferred from the actor ID.
  if (!current?.enabled || !await currentSenderWriter(message.projectId, message.senderActorId, message.senderOrigin ?? undefined)) return null;
  const link=await connectorLinks.getByMessageId(message.projectId,message.id);
  if (link) {
    const route=await connectorRoutes.get(message.projectId,link.bindingId);
    const grant=current.connectorReceivers.find(g=>g.enabled&&g.projectId===message.projectId&&
      g.bindingId===link.bindingId&&g.sessionId===session.id&&g.senderActorId===message.senderActorId&&
      g.receiverActorId===route?.targetActorId&&g.receiverRoleId===session.roleId&&g.cwd===session.cwd&&
      g.policyHash===link.routePolicyHash&&g.mode===route?.mode&&route.targetSessionId===session.id);
    const profile=route?.mode==='standard'
      ? session.sandbox==='danger-full-access'&&session.approvalPolicy==='never'&&
        session.authorizationScope.length>0&&!session.authorizationScope.startsWith('connector-receiver:')
      : route?.mode==='restricted'&&session.sandbox==='read-only'&&session.approvalPolicy==='never'&&
        session.authorizationScope===`connector-receiver:${link.bindingId}`;
    if(!grant||!profile||
      !await currentConnectorBusinessActor(session,grant.receiverActorId,configured,pool,currentProjectWriter)||
      !await currentSessionExecutionAuthority(session)) return null;
    try { if(await realpath(session.cwd)!==session.cwd) return null; } catch { return null; }
    return {...grant,connector:{mode:grant.mode,bindingId:link.bindingId,routeVersion:link.routeVersion,
      epoch:link.routeEpoch,policyHash:link.routePolicyHash}};
  }
  if (!await currentSessionExecutionAuthority(session)) return null;
  const grant = await communication.ordinaryGrant(reader, {projectId:message.projectId, sender:message.senderActorId,
    origin:message.senderOrigin, action:"message", ...message.context}, session);
  if (!grant || !await currentProjectWriter(message.projectId, grant.receiverActorId)) return null;
  try { return await realpath(session.cwd) === session.cwd ? grant : null; } catch { return null; }
} });
// Whether a Session can start work now, judged from the same facts as the Session line's recipient (private configuration + project writers).
const sessionUsability = createSessionUsability({ query: (sql, params) => pool.query(sql, params as never[]) as never,
  config: async () => lineRecipientConfig(await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)),
  projectWriter: (projectId, actorId) => currentProjectWriter(projectId, actorId) });
const acceptanceIdentity = new AcceptanceIdentityProbe();
const sessionCommunicationGrant = async (projectId: string, session: RuntimeSessionRecord, sender: string,
  origin?: "hub", receiver?: string, taskId?: string, taskRevisionId?: string) => {
  try {
    return await uow.read(projectId, reader => communication.ordinaryGrant(reader,
      { projectId, sender, origin, receiver, taskId, taskRevisionId, action: "message" }, session));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return null;
  }
};
const acceptanceCapabilityProblems = acceptanceCapabilityProblemsFor({
  config: async () => {
    const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return {
      boundRecipient: async (projectId, session) => {
        const cli = current.runtime?.enabled && selectMaterialCli(current.runtime.materialCli, projectId, session.id, session.actorId, undefined, session.roleId);
        if (!cli || !await acceptanceIdentity.verify(cli.command,projectId,cli.cliActorId)) return null;
        return cli.cliActorId;
      },
      messageGrant: async (projectId, session, sender, receiver, context) =>
        !!await sessionCommunicationGrant(projectId, session, sender, undefined, receiver, context?.taskId, context?.taskRevisionId),
    };
  },
  executionAuthority: currentSessionExecutionAuthority,
  senderAuthorized: async (projectId, actorId, sessionId) => (await currentIdentity()).some(p =>
    p.actorId===actorId && mayAccessSession(p,projectId,sessionId)),
  usability: sessionUsability });
// Routes from team members' Sessions (a Flow's check items, and the items that name the member as declared consumer) plus the old private automaticAcceptance
// routes (beside a team route of the same recipient or Session they send only declared-consumer items; the very same route
// sends both). Both existing in a project is logged once per change.
let flowRouteLog = "";
const mergedAcceptanceRoutes = async (declared: Awaited<ReturnType<typeof listDeclaredRecipients>>) => {
  const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
  return mergeAcceptanceRoutes({ flow: await listFlowRecipients(pool), declared, legacy: current.automaticAcceptance, senders: current.flowCheckSenders,
    // The last to be asked: while it is wrong a project that names no other sender sends nothing, and nobody writes down that there is none.
    leaderSenders: orWithout(() => (current.leaderResultNotices?.targets ?? []).map(t => ({ projectId: t.projectId, sender: t.senderActorId })), null) });
};
const declaredAcceptanceRoutes = async () => {
  const merged = await mergedAcceptanceRoutes(await listDeclaredRecipients(pool));
  const log = JSON.stringify([merged.overridden, merged.unsent, merged.undecided]);
  if (log !== flowRouteLog) {
    flowRouteLog = log;
    for (const projectId of merged.overridden) console.log(`Flow routes send check items and automaticAcceptance routes declared-consumer items for project ${projectId}, where both name a recipient or Session.`);
    for (const projectId of merged.unsent) console.error(merged.undecided.includes(projectId) ? `Acceptance routes for project ${projectId} wait for their sender: the section leaderResultNotices is wrong.`
      : `Acceptance routes for project ${projectId} have no sender: set flowCheckSenders, automaticAcceptance or leaderResultNotices.`);
  }
  return merged;
};
const acceptanceRoutes = async () => (await declaredAcceptanceRoutes()).routes;
const acceptanceRelay = new AcceptanceRelayService({pool,workflow:service,messages:messageService,
  principals:currentIdentity,canWrite:lease.canWrite,
  leaderSession:async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets
    .find(x=>x.projectId===projectId)?.sessionId??null,
  qualify:async input => (await acceptanceCapabilityProblems(input))[0]??null,
  capabilities:acceptanceCapabilityProblems,
  taskMethodForHandoff:name=>methodSource.forHandoff(name),
  boundRecipient:async (projectId,session)=>{
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return (current.runtime?.enabled ? selectMaterialCli(current.runtime.materialCli,projectId,session.id,session.actorId,
      undefined,session.roleId) : null)?.cliActorId??null;
  }});
const automaticAcceptance = { pool, workflow: service, relay: acceptanceRelay, routes: acceptanceRoutes,
  principals: currentIdentity, canWrite: lease.canWrite,
  qualify: async (input: Parameters<typeof acceptanceCapabilityProblems>[0]) => (await acceptanceCapabilityProblems(input))[0] ?? null };
async function acceptanceMessageAdmission(projectId: string, messageId: string) {
  if (!await acceptanceRelay.messageAdmission(projectId,messageId)) return false;
  return admitAutomaticAcceptance(automaticAcceptance, projectId, messageId,
    reason => messageService.noteBlocked(projectId,messageId,reason));
}
let flowEscalatedAt=0; // Once a minute: Flow check items not started in time become Leader notices; items no route looks at are settled or say why they wait.
const acceptanceLoop={busy:null as Promise<void>|null,tick():Promise<void>{
  if(this.busy)return this.busy;
  if(!lease.canWrite())return Promise.resolve();
  const escalate = Date.now() - flowEscalatedAt >= 60_000;
  if (escalate) flowEscalatedAt = Date.now();
  this.busy=Promise.allSettled([acceptanceRelay.tick([...new Set(credentials.flatMap(p=>p.projectIds))]), tickAcceptanceQueue(automaticAcceptance),
    ...(escalate ? [escalateFlowChecks(pool), declaredAcceptanceRoutes().then(merged => settleUnroutedAcceptance(pool, merged.routes, merged.undecided))] : [])])
    .then(results => { for (const result of results) if (result.status === "rejected") console.error("Acceptance dispatch failed", result.reason?.code ?? "UNAVAILABLE"); })
    .catch(()=>console.error("Acceptance relay needs original-operation reconciliation."))
    .finally(()=>{this.busy=null;});
  return this.busy;
}};
const acceptanceTimer=setInterval(()=>{void acceptanceLoop.tick();},2000);
acceptanceTimer.unref();
// The work board (DEC-045 Q2): reads over the event table the database triggers fill, one shared hub for every stream subscriber, and the
// 30-day retention. Retention runs on the writer only and once a day at most; nothing here reads while nobody is subscribed.
const workBoardReads = {
  board: (projectId: string) => readWorkBoard(pool, projectId),
  events: (projectId: string, query: Parameters<typeof readSchedEvents>[2]) => readSchedEvents(pool, projectId, query),
  waitingMessages: (projectId: string, cutoffAt: string) => readWorkBoardWaitingMessages(pool, projectId, cutoffAt),
  firstProcessedMessages: (projectId: string, from: string, through: string) => readWorkBoardFirstProcessedMessages(pool, projectId, from, through),
  recovery: (projectId: string, from: string, through: string) => readWorkBoardRecovery(pool, projectId, from, through),
  recoveryDecision: (projectId: string, id: string) => readWorkBoardRecoveryDecision(pool, projectId, id),
};
const schedEventHub = new SchedEventHub({ head: projectId => headSeq(pool, projectId), read: (projectId, after, limit) => readSchedEvents(pool, projectId, { after, limit }) },
  1000, () => reconciliationLog("Work board event stream needs a re-read."));
const projectEventReads = { head: (projectId: string) => projectEventHead(pool, projectId), read: (projectId: string, after: number, limit: number) => readProjectEvents(pool, projectId, after, limit), seats: (projectId: string) => seatSessions(pool, projectId) };
const projectEventHub = new ProjectEventHub(projectEventReads, 1000, () => reconciliationLog("Project event stream needs a re-read."));
const liveChat = new LiveChatFeed(runner ?? undefined);
const runSchedRetention = () => {
  if (!lease.canWrite()) return;
  void purgeSchedEvents(pool, schedEventRetentionDays).catch(() => reconciliationLog("Scheduling event retention needs a re-run."));
  void purgeProjectEvents(pool, projectEventRetentionDays).catch(() => reconciliationLog("Project event retention needs a re-run."));
};
// Also shortly after start: a coordinator that is restarted more often than every 6 hours must still purge.
const schedRetentionStart = setTimeout(runSchedRetention, 60_000);
schedRetentionStart.unref();
const schedRetention = setInterval(runSchedRetention, 6 * 3600 * 1000);
schedRetention.unref();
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
improvementProblems = () => improvementPump.problems();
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
  able: () => !!runner && lease.canWrite(), engine: () => !!runner?.status().available,
  onError: error => console.error(`Whether the instance can work could not be read (${(error as { code?: string }).code ?? "no code"}); /health says that it is not known.`) });
const opsAlertPump = new OpsAlertPump({ pool, engineTroubles, work,
  notifyRequirements: projectId => notifyRequirementsOfAmbiguity(pool, projectId, { ...requirementsMessagePorts, canWrite: lease.canWrite }), canWrite: lease.canWrite, scheduling: { status: () => scheduling.status(), intervalMs: 30_000 },
  settings: async () => { const alerts = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).alerts; return alerts ? { enabled: alerts.enabled, pollIntervalMs: alerts.pollIntervalMs, stallMinutes: alerts.stallMinutes, schedulingStallMinutes: alerts.schedulingStallMinutes, outlet: alerts.outlet as AlertOutletConfig } : null; },
  projects: async () => (await currentIdentity()).filter(p => p.projectIds.some(projectId =>
    hasPermission(p, projectId, "management") && hasDecisionAuthority(p, projectId, "management"))).flatMap(p => p.projectIds),
  onError: () => console.error("Alert evaluation or delivery needs reconciliation; inspect ops_alert."), onGiveUp: line => console.error(line) });
const businessBeforeMessage = sessionMessageCanStart({ workflow: service, service: messageService, principals: currentIdentity,
  onError: () => console.error("Task answer continuation requires review; inspect the saved queue and message reason.") });
/** Who sent a message, as the receiving Session is told (sender.ts resolveSenderClass): from the identity file's stated senderClass, never from a Role. */
const senderClassResolver = async (): Promise<(from: SenderFrom) => SenderClass> =>
  senderClassesFrom(await currentIdentity(), await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE));
const senderClassOf = async (from: SenderFrom): Promise<SenderClass> => (await senderClassResolver())(from);
const ordinaryRoleContextOf = async (message: SessionMessageRecord): Promise<string | null> => {
    if(message.target.kind!=="owned")return null;
    const session=await messageService.session(message.projectId,message.target.sessionId);
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const grant = await sessionCommunicationGrant(message.projectId, session, message.senderActorId,
      message.senderOrigin ?? undefined, undefined, message.context?.taskId, message.context?.taskRevisionId);
    const material=current.runtime?.enabled ? selectMaterialCli(current.runtime.materialCli,message.projectId,
      session.id,session.actorId,undefined,session.roleId) : null;
    if(!grant||!material||material.cliActorId!==grant.receiverActorId||
      !await currentProjectWriter(message.projectId,material.cliActorId))return null;
    const reader=(await currentIdentity()).find(p=>isProjectMember(p,message.projectId));
    if(!reader)return null;
    const role=await service.getRole(reader,message.projectId,session.roleId);
    const paths=current.runtime?.roleSkills.find(x=>x.projectId===message.projectId&&x.roleId===session.roleId)?.paths??
      [".agents/skills/evoloop-workflow/SKILL.md"];
    const skills=await roleSkillReferences(skillSourceRoot,paths);
    return ordinaryRoleContext({command:material.command,projectId:message.projectId,roleId:role.id,
      revisionId:await effectiveRoleRevisionId(pool,message.projectId,role.id,session.id),skills});
  };
const refusalSink = createRefusalSink();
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
const messagePump = runner ? new SessionMessagePump({ service: messageService, runtime: () => runner.nativeAdapter(), attachments: () => sessionMedia,
  lock: sessionSteerLock,
  resumeRefusal: { ...defaultResumeRefusalPolicy, record: refusal => refusalSink(refusal),
    remedy: async refusal => (await runner.replaceProvider("codex", () => codexWorkInFlight(pool, refusal.messageId))) ? "replaced" : "skipped" },
  senderClass: async message => {
    const asks = await questionAsks(pool, message.projectId, message.id);
    return { ...await senderClassOf(senderFromMessage(message)), ...asks ? { asks } : {} };
  },
  answers: async (message, fresh) => message.target.kind === "owned" ? answersText(await answersWith(pool,
    { projectId: message.projectId, sessionId: message.target.sessionId, actorId: message.senderActorId, messageId: message.id }, fresh)) : "",
  // The Role context, then the group harness part for a group assistant (open takeovers, a send around the gate, order reminders, practice book), within the stored limit.
  roleContext: async message => groupHarnessWiring.roleContext(message, await ordinaryRoleContextOf(message), projectId => new PgGroupTakeovers(pool, projectId),
    (projectId, sessionId) => async (_entry, group) => [...bypassLines(await new PgGroupLedger(pool, projectId).lastBypass(sessionId)),
      ...reminderLines(await new PgGroupOrders(pool, projectId).takeContextReminders(group.groupId, new Date().toISOString()))]),
  nativeTurn: (projectId, sessionId) => nativeObservation.current(projectId, sessionId),
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
  canWrite: () => lease.canWrite() && runner.nativeStartsAvailable(),
  // Only the lease holder writes a waiting reason; it names the runtime or the winding-down instance, not the message.
  waitReason: runtimeReady => !lease.canWrite() ? null
    : !runtimeReady ? { code: "RUNTIME_NOT_READY", text: "会话运行器尚未就绪，就绪后自动按顺序送达。" }
    : !runner.nativeStartsAvailable() ? { code: "NATIVE_STARTS_UNAVAILABLE", text: "原生会话入口暂不能开始新的轮次（实例正在收尾或入口未就绪），恢复后自动按顺序送达。" } : null,
  pollIntervalMs: integrations.sessionMessages?.pollIntervalMs ?? 2000,
  connectorSource: async message => !!await connectorLinks.getByMessageId(message.projectId,message.id),
  beforePreflight: async message => {
    if(!await acceptanceMessageAdmission(message.projectId,message.id))return false;
    const admission=await leaderResultNoticePump.messageAdmission(message);
    if(!admission.allowed&&admission.reason)
      await messageService.noteBlocked(message.projectId,message.id,admission.reason);
    return admission.allowed;
  },
  holdNewStarts: () => drain.holdNewStarts(),
  canStart: async message => {
    if(!await acceptanceMessageAdmission(message.projectId,message.id))return false;
    const current = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).sessionMessages;
    if (!current?.enabled) {
      await messageService.noteBlocked(message.projectId, message.id, "SESSION_MESSAGES_DISABLED: 普通对话尚未启用，消息保留待处理。");
      return false;
    }
    const noticeAdmission=await leaderResultNoticePump.messageAdmission(message);
    if(!noticeAdmission.allowed){
      if(noticeAdmission.reason)await messageService.noteBlocked(message.projectId,message.id,noticeAdmission.reason);
      return false;
    }
    const currentIntegrations=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const budgetConfig=currentIntegrations.runtime?.dailyBudget??null;
    const contextConfig=currentIntegrations.runtime?.contextBudget??null;
    if(await leaderResultNoticePump.isNoticeMessage(message.projectId,message.id)&&
      (budgetConfig?.enabled||contextConfig?.enabled)){
      const reader=(await currentIdentity()).find(p=>isProjectMember(p,message.projectId));
      if(reader){
        const zone=budgetConfig?.timeZone??configuredUsageTimeZone;
        const day=usageDay(clock.now(),zone);
        const overview=await usage.overview(reader,message.projectId,day,day,zone,
          budgetConfig,contextConfig);
        const targetSessionId=message.target.kind==="owned"?message.target.sessionId:null;
        const target=targetSessionId?overview.sessions.find(item=>item.sessionId===targetSessionId):undefined;
        const admission=ordinaryTurnAdmission({isNotice:true,budget:overview.budget,
          context:target?.context??contextPressure(contextConfig,null)});
        if(!admission.allowed&&admission.reason){
          await messageService.noteBlocked(message.projectId,message.id,admission.reason);
          return false;
        }
      }
    }
    return businessBeforeMessage(message);
  }, onError: (error, message) => {
    // The line names the error code, message, Session and project; identical lines (same message, same code) are written once a minute.
    // A message that only waits (Session running, provider paused, grant missing) is not an error and writes nothing.
    const entry = messageErrorEntry(error, message);
    if (entry) messageErrorLog(entry.key, entry.line);
  } }) : null;
const observedReplies = integrations.messageConnectors?.observedReplies ?? [];
const connectorGateway = integrations.messageConnectors ? new WechatGatewayClient({
    executable: integrations.messageConnectors.gateway.executable,
    configPath: integrations.messageConnectors.gateway.configPath,
    observedApplications: Object.fromEntries(observedReplies.map(row=>[row.conversationId,row.applicationId])),
    allowedMethods: ["binding", "inbox_status", "inbox_claim", "inbox_show", "events",
      "transport_status", "reserve_turn", "record_turn", "finish_turn", "complete", "send_text", "result",
      ...(observedReplies.length ? ["reply_result","complete_observed_reply"] as const : []),
      ...(observedReplies.some(row=>row.enabled) ? ["create_reply_once"] as const : [])],
  }) : null;
const gatewayHealth = watchGateway(connectorGateway, clock.now);
const qualifyConnectorRoute = async (route:VersionedConnectorRoute):Promise<boolean> => {
    if(route.mode!=='standard'||!runner||!connectorGateway||!runner.nativeStartsAvailable())return false;
    const configured = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const session = await uow.read(route.projectId, reader => reader.getRuntimeSession(route.targetSessionId));
    const native = runner.nativeAdapter() as CodexAppServerAdapter;
    return qualifyStandardConnectorRoute(route,session,configured,{
      projectWriter:currentProjectWriter,
      businessActor:(value,actorId)=>currentConnectorBusinessActor(value,actorId,configured,pool,currentProjectWriter),
      sessionAuthority:currentSessionExecutionAuthority,
      cwdCurrent:async cwd=>{try{return await realpath(cwd)===cwd;}catch{return false;}},
      nativeReady:async value=>{
        if(!native.isReady())return false;
        const binding=bindingOf(value);
        await native.registerBinding(binding);
        return (await native.qualifyConversationThread(binding)).available;
      },
      gatewayBinding:async conversationId=>{
        const response=await connectorGateway.call('binding',{conversation_id:conversationId});
        return response.state==='ok'?response.result:null;
      },
    });
};
const connectorIngress = runner && connectorGateway && integrations.messageConnectors ? new ConnectorIngressPump({
  gateway: connectorGateway,
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
  routes: connectorRoutes, links: connectorLinks, decisions: connectorDecisions,
  canWrite: () => lease.canWrite() && runner.nativeStartsAvailable(),
  enabled: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).messageConnectors?.enabled === true,
  qualifyReceiver: qualifyConnectorRoute,
  observedReply: async route => observedPolicy(integrations.messageConnectors,
    (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).messageConnectors,route),
  pollIntervalMs: integrations.messageConnectors.pollIntervalMs,
  onError: (error, incident) => {
    if (incident) {
      const detail = error instanceof ConnectorIngressError ? ` (${error.message})` : "";
      reconciliationLog(`Connector ingress blocked: project=${incident.projectId} binding=${incident.bindingId} delivery=${incident.deliveryId ?? "unknown"} reason=${incident.reason}${detail}`);
      return;
    }
    reconciliationLog("Connector ingress cycle could not read its projects or routes.");
  },
}) : null;
const residentQueue = new ResidentQueuePump({workflow:service,canWrite:lease.canWrite,
  messageBusy: (projectId, sessionId) => messageService.isBusy(projectId, sessionId),
  credentials:currentIdentity,enabled:async()=>!!(await currentQueueConfiguration())?.enabled,
  pollIntervalMs:integrations.residentQueue?.pollIntervalMs??2000,
  onError:projectFaultLog("Resident queue tick","inspect persisted queue and Run state before retrying.")});
const lineRecipient=async(projectId:string,sessionId:string)=>{
    const found=await resolveSessionLineRecipient(projectId,sessionId);
    if(!found)return null;
    return "actorId" in found?found.actorId:found;
  };
const sessionLinePump = new SessionLinePump({workflow:service,canWrite:lease.canWrite,
  messageBusy:(projectId,sessionId)=>messageService.isBusy(projectId,sessionId),credentials:currentIdentity,
  enabled:async()=>!!(await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).runtime?.enabled,
  pollIntervalMs:integrations.residentQueue?.pollIntervalMs??2000,
  recipientActorId:lineRecipient,
  capability:async(projectId,sessionId,taskId,actorId)=>await capabilityTrials?.verdict(projectId,{sessionId,taskId},actorId,true)??null,
  onError:projectFaultLog("Session line tick","inspect the persisted line entry and its Run before retrying.")});
// The team growth rules (DEC-038, DEC-055): one set of reads for the 分工检查 route, the door on new business Sessions and the review-Task pump.
const staffingConfiguration = async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).staffing;
const staffingDeps: StaffingGateDeps = {
  configuration: staffingConfiguration,
  check: (principal, projectId, options) => service.getStaffingCheck(principal, projectId, options),
  dynamicSessionIds: projectId => boundDynamicSessionIds(pool, projectId),
};
// A trial Role past its review date gets one review Task, created as the actor and for the owner the staffing section names.
const trialReviewPump = new TrialReviewPump({ canWrite: lease.canWrite,
  grants: async () => {
    const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return reviewGrants(config.staffing, config.runtime?.dailyBudget?.timeZone);
  },
  principal: async grant => {
    const item = (await currentIdentity()).find(value => value.actorId === grant.actorId && value.projectIds.includes(grant.projectId));
    return item ? { actorId: item.actorId, projectIds: [...item.projectIds], permissions: [...item.permissions],
      ...(item.decisions === undefined ? {} : { decisions: item.decisions }), identityKind: item.identityKind ?? "agent" } : null;
  },
  check: async (principal, projectId) => service.getStaffingCheck(principal, projectId, await staffingReadOptions(staffingDeps)(projectId)),
  taskExists: (principal, projectId, taskId) => reviewTaskExists(() => service.getTask(principal, projectId, taskId)),
  createTask: (principal, command) => service.execute(principal, command),
  onCreated: (projectId, taskId, due) => console.log(`Trial review Task ${taskId} created for Role ${due.roleId} in project ${projectId}.`),
  onRefused: (projectId, taskId, code) => console.error(`Trial review Task ${taskId} in project ${projectId} was refused (${code}); check the staffing reviewTasks actor and owner.`),
  onError: () => console.error("Trial review round failed; due trials stay listed in the staffing check and are tried again next round.") },
  integrations.staffing?.pollIntervalMs ?? 300000);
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
    return uow.read(item.projectId, reader => standInAttentionRecipient(reader, config, identities, item, explained));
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
// A spent quota is tried again at its reset time and released only by an answer; a gate a rate limit closed opens by itself. See provider-recovery/pump.ts.
const providerRecoveryPump = runner ? new ProviderRecoveryPump({ pool,
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
  canStart: async () => lease.canWrite() && runner.nativeAdapter().isReady() && runner.nativeStartsAvailable() && !await drain.holdNewStarts(),
  probe: async (provider, model) => {
    // An empty directory: the request carries no project files or instructions.
    const cwd = await realpath(await mkdtemp(join(tmpdir(), "evoloop-probe-")));
    try { return await runner.probeModelFor(provider, { model, cwd }); } finally { await rm(cwd, { recursive: true, force: true }); }
  },
  execute: (principal, command) => service.execute(principal, command), nextId: randomUUID, now: () => new Date(clock.now()),
  // The sender of a message a lost child cut off hears it was not sent again, from the notice sender, as an answered decision request is told.
  tellSender: async (projectId, sessionId, content, messageId, operationId) => {
    const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
    const sender = (await currentIdentity()).find(p => p.actorId === target?.senderActorId && mayAccessSession(p, projectId, sessionId));
    return postAttentionMessage(service, sender ?? null, projectId, sessionId, content, messageId, operationId);
  },
  leader: async projectId => {
    const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), identities = await currentIdentity();
    return uow.read(projectId, async reader => {
      const recipient = await leaderAttentionRecipient(reader, config, identities, projectId), session = recipient && await reader.getRuntimeSession(recipient.sessionId);
      return session ? { sessionId: session.id, provider: sessionProvider(session) } : null;
    });
  },
  onNote: line => console.log(line),
  onError: () => console.error("Automatic provider recovery failed this round; the pause stays and is tried again. Inspect runtime_provider_hold_probe.") }) : null;
// What a Role can really do on its engine is tried outside every Session, one trial at a time and never while the instance is paused.
const capabilityTrials = runner && runtimeConfig ? new CapabilityTrialService({ pool, service, now: clock.now,
  engineVersion: provider => runner.engineVersionFor(provider),
  instanceVersion: async () => (await readBuildInfo(fileURLToPath(new URL("../../..", import.meta.url)))).commit ?? "unversioned",
  setup: async (projectId, roleId, provider, cwd) => capabilitySetup(await capabilityRoots(projectId, roleId, cwd), await roleSkillSelection(projectId, roleId), provider,
    provider === "codex" && runtimeConfig.nativeUserInput && runtimeConfig.nativeUserInputRoles.some(item => item.projectId === projectId && item.roleId === roleId)),
  place: async (projectId, target, cwd) => {
    const made = await prepareTrialPlace(join(tmpdir(), `evoloop-capability-trial-${port}`), await capabilityRoots(projectId, target.roleId, cwd),
      await roleSkillSelection(projectId, target.roleId), target.provider, async directory => {
        const listed = await runner.listCapabilitiesFor("codex", directory);
        if (!listed) throw new Error("Codex lists no skills");
        return listed;
      });
    return { cwd: made.cwd, remove: made.remove,
      ask: (prompt, questionReply, signal) => runner.trialTurnFor(target.provider, { model: target.model, cwd: made.cwd, prompt, questionReply, skills: made.skills, signal }) };
  },
  canWrite: lease.canWrite,
  standsInTheWay: async () => !lease.canWrite() ? "这个服务现在不能写入" : await drain.holdNewStarts() ? "实例停着，不开新的；恢复派活后就试"
    : !runner.nativeStartsAvailable() || !runner.nativeAdapter().isReady() ? "引擎还没有连上" : null,
  projects: async () => [...new Set((await currentIdentity()).flatMap(p => p.projectIds))],
  tellLeader: onceToLeader({ ...leaderNoticeSession, post: (projectId, target, words, messageId, operationId) => postReminder(projectId, target.sessionId, words, messageId, operationId),
    id: (kind, ...parts) => fixedId(`capability-obstacle-${kind}`, ...parts), note: words => console.error(`Capability trials: ${words}`) }),
  onError: () => console.error("Trying a capability failed this round. Inspect capability_trial.") }) : null;
// A queued message a Run stop superseded tells its sender to confirm or cancel it, and is closed as superseded when nobody does (see superseded-messages/pump.ts).
const supersededMessagesPump = new SupersededMessagesPump({ pool: pool as never, canWrite: lease.canWrite,
  post: async (projectId, sessionId, content, messageId, operationId) => {
    const target = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId);
    const sender = (await currentIdentity()).find(p => p.actorId === target?.senderActorId && mayAccessSession(p, projectId, sessionId));
    return postAttentionMessage(service, sender ?? null, projectId, sessionId, content, messageId, operationId);
  },
  onError: () => console.error("Superseded message follow-up failed; it is tried again next round.") });
const ordinarySealPump = new OrdinaryRunSealPump({
  canWrite: lease.canWrite,
  listProjects: () => ordinarySubmissions.listUnsettledProjects(),
  listUnsettled: (projectId, limit, after) => ordinarySubmissions.listUnsettled(projectId, limit, after),
  seal: (projectId, runId) => createOrdinaryRunSealer({
    readSubmission: (p, r) => ordinarySubmissions.readSubmission(p, r),
    updateSubmission: (next, expected) => ordinarySubmissions.updateSubmission(next, expected),
    readRun: (p, r) => ordinarySubmissions.readRun(p, r),
    readDeliveryOperation: s => ordinarySubmissions.readDeliveryOperation(s),
    readDelivery: (p, d) => ordinarySubmissions.readDelivery(p, d),
    resolveSubmittedActor: async (p, actorId) => (await currentIdentity()).find(actor => actor.actorId === actorId &&
      isProjectMember(actor, p)) ?? null,
    workflow: ordinarySealWorkflow, sealer: { actorId: "system:ordinary-run-sealer", projectIds: [projectId],
      permissions: ["task", "document", "session", "management"], decisions: true, identityKind: "agent" },
    now: clock.now, canWrite: lease.canWrite,
  })(projectId, runId),
});
const deliveryStore = new PgOutboxDeliveryStore(pool);
const feishu = integrations.feishu;
const hasFeishuGrant = (projectId: string, actorId: string) => hasFeishuActorGrant(feishu, projectId, actorId);
const collaboration = new CollaborationRunner({ store: deliveryStore, workflow: service,
  connector: feishu?.enabled ? new FeishuBitableConnector(feishu) : null, consumerId: "feishu",
  principals: credentials, canWrite: lease.canWrite, hasGrant: hasFeishuGrant,
  allowProjection: async (projectId, principal, task) => hasFeishuGrant(projectId, principal.actorId) &&
    hasPermission(principal, projectId, "task") &&
    task.task.projectId === projectId,
  ...(feishu?.enabled && feishu.pollEnabled ? { pollIntervalMs: feishu.pollIntervalMs } : {}),
});
if (!databaseIsNewer) await collaboration.start();
if (integrations.orchestration?.enabled && managedSections.length) console.error(`Managed loops do not run until the configuration is corrected and the service restarted: ${managedSections.join(", ")}.`);
const managed = managedSections.length ? null : setupManagedLoops({pool, workflow: service, runtime: runner, integrations, credentials,
  runSessionAvailable,
  referenceDependencies: principal => createReferenceDependencies({uow,gitForPrincipal,
    knowledgeForPrincipal: repositoryForPrincipal,runSessionAvailable,
    hasCurrentStudyReviewer:currentStudyReviewer},principal),
  canWrite: lease.canWrite, now: clock.now, apiUrl: `http://127.0.0.1:${port}`,
  verifyProposalMaterial: async (principal, projectId, documentId, revisionId, hash) => {
    try {
      const revision = await service.getDocumentPayloadRevision(principal,projectId,documentId,revisionId);
      return revision.contentHash === hash &&
        (await readDocumentOriginal({uow,blobsForPrincipal},principal,revision)).status === "available";
    } catch { return false; }
  },
  projectRoot: fileURLToPath(new URL("../../../", import.meta.url)),
  cliMain: fileURLToPath(new URL("../../cli/dist/main.js", import.meta.url))});
managedCliBroker = managed?.broker ?? null;
const sessionWork = new SessionObservationService({ uow });
// Images, uploads, per-Turn diffs, PR status and published pages (docs/architecture/chat-media-diff-preview.md).
const mediaRoot = process.env.EVOLOOP_MEDIA_ROOT ?? join(blobRoot, "media");
if (!isAbsolute(mediaRoot)) throw new Error("EVOLOOP_MEDIA_ROOT must be an absolute data directory.");
if (mediaRoot === process.cwd() || mediaRoot.startsWith(process.cwd() + sep)) throw new Error("Session media must stay outside the development checkout.");
const pagesPort = process.env.EVOLOOP_PAGES_PORT ? Number(process.env.EVOLOOP_PAGES_PORT) : null;
if (pagesPort !== null && (!Number.isInteger(pagesPort) || pagesPort < 1 || pagesPort > 65535 || pagesPort === port)) throw new Error("EVOLOOP_PAGES_PORT must be a port different from EVOLOOP_PORT.");
const sessionMedia = new SessionMediaService({ store: new PgSessionMedia(pool), files: new MediaFiles(mediaRoot), uow, canWrite: lease.canWrite,
  directory: (projectId, sessionId, cwd) => scene.directory(projectId, sessionId, cwd), thumbnail: sipsThumbnailer, log: message => console.warn(message) });
const turnDiffs = new TurnDiffService({ store: new PgTurnDiffs(pool), uow, log: message => console.warn(message) });
const pullRequests = new PullRequestService({ store: new PgPullRequests(pool), source: new GhPullRequestSource(), canWrite: lease.canWrite,
  roots: projectId => [...new Set(integrations.repositories.filter(item => item.projectId === projectId).map(item => item.root))], repositoriesClosed: closedAtStart("repositories"),
  mayReadTask: (principal, projectId, taskId) => service.getTask(principal, projectId, taskId) });
const pagesOriginOf = (url: string | undefined): string | null => { try { return url ? new URL(url).origin : null; } catch { return null; } };
// The owner's terminals on Sessions they opened, and the preview tunnel (terminal/): off unless the project's own-Session settings turn them
// on. Which Session the owner opened, and its working directory, come from own Sessions (the service further down); the preview also takes
// a team seat's current main Session, in the directory the scene says it is at work in.
const terminalOwnSession = (projectId: string, sessionId: string): Promise<OwnSessionFacts | null> => ownSessions.ownSession(projectId, sessionId);
const terminalGate: GateDeps = {
  identities: currentIdentity,
  owner: configuredOwner,
  settings: async projectId => {
    const own = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).ownSessions;
    const entry = own?.projects.find(value => value.projectId === projectId);
    return entry ? { terminal: entry.terminal === true } : null;
  },
  ownSession: terminalOwnSession,
  seatSession: seatSessionIn(pool, scene),
  canWrite: lease.canWrite,
};
const terminalManager = new TerminalManager({ pty: loadPty, store: new PgTerminals(pool), host: hostname(), env: process.env, now: clock.now, ids: randomUUID,
  listProcesses: () => listProcesses(), endProcesses: targets => endProcesses(targets),
  // The scene is told the owner is at work in a terminal (a line typed) and done (the prompt back): what they change then is theirs.
  activity: (projectId, sessionId, terminalId, active) => scene.terminalActive(projectId, sessionId, terminalId, active),
  stillAllowed: async (projectId, sessionId, actorId) => { const access = await checkAccess(terminalGate, "terminal", projectId, sessionId, actorId); return "status" in access ? access.reason : null; },
  onError: (error, context) => console.error(`Terminal ${context} failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`) });
const databasePort = (() => { try { return Number(new URL(databaseUrl).port || "5432"); } catch { return 5432; } })();
const terminals: TerminalRouteDeps = { gate: terminalGate, manager: terminalManager,
  ports: realPortDeps(() => new Set([port, databasePort, ...(pagesPort !== null ? [pagesPort] : [])])),
  log: event => console.log(JSON.stringify({ at: clock.now(), ...event })) };
if (lease.canWrite()) void terminalManager.recoverAfterRestart().then(n => { if (n) console.log(`Terminals: ${n} left open by a stopped service, their processes ended.`); })
  .catch(error => console.error(`Terminals after restart: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`));
terminalManager.start();
const publishedPages = new PublishedPagesService({ store: new PgPublishedPages(pool), canWrite: lease.canWrite, pagesBaseUrl: process.env.EVOLOOP_PAGES_BASE_URL ?? null, originConfigured: pagesPort !== null });
const unsubscribeChatMedia = runner ? runner.onRuntimeEvent(event => {
  if (!lease.canWrite()) return;
  sessionMedia.onRuntimeEvent(event); turnDiffs.onRuntimeEvent(event);
}) : () => {};
const unfollowScene = runner ? followRuntimes(scene, runner) : () => {};
const mediaSweep = setInterval(() => {
  if (!lease.canWrite()) return;
  void scene.sweep().catch(error => console.warn(`scene sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  void sessionMedia.sweep(Number(process.env.EVOLOOP_MEDIA_RETAIN_DAYS ?? "90"), 7).catch(error => console.warn(`media sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  void publishedPages.sweep().catch(error => console.warn(`page sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  void turnDiffs.sweep(Number(process.env.EVOLOOP_MEDIA_RETAIN_DAYS ?? "90")).catch(error => console.warn(`diff sweep failed: ${error instanceof Error ? error.message : String(error)}`));
}, 60 * 60 * 1000);
mediaSweep.unref();
const sessionTimeline = new SessionTimelineService({uow,observation:sessionWork,
  directInputs:new PgDirectInputs(pool),...(runner?{runner}:{}),readOnly:databaseIsNewer,
  enrich:new TimelineEnricher({media:sessionMedia,diffs:turnDiffs,pages:publishedPages})});
const directInput = runner && integrations.runtime?.enabled ? createDirectInputService({
  pool, uow, ordinaryGrant: communication.ordinaryGrant,
  lock: sessionSteerLock,
  runtime: () => requireDirectInputRuntime(runner.nativeAdapter()),
  canWrite: () => lease.canWrite() && runner.nativeStartsAvailable(),
  configuration: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE),
  holdNewStarts: () => drain.holdNewStarts(),
  senderClass: (principal, projectId, sessionId) => senderClassOf({ projectId, actorId: principal.actorId, origin: principal.origin ?? null, sessionId: sessionId ?? null }),
  currentProjectWriter, currentSessionExecutionAuthority,
  answers: async (projectId, sessionId, actorId, messageId) => answersText(await answersWith(pool, { projectId, sessionId, actorId, messageId }, true)),
  attachments: { check: (projectId, sessionId, ids, supportsImages, label) => sessionMedia.checkInputs(projectId, sessionId, ids, supportsImages, label),
    place: (projectId, sessionId, ids) => sessionMedia.placeInputs(projectId, sessionId, ids),
    idsOf: (projectId, inputId) => sessionMedia.inputAttachmentIds(projectId, inputId),
    consumed: (projectId, ids, inputId) => sessionMedia.consumed(projectId, ids, inputId) },
  allowedCwd: async (projectId,cwd) => {
    const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    try { return await realpath(cwd) === cwd && await current.allowedRuntimeCwd(projectId,cwd); }
    catch { return false; }
  },
}) : undefined;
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
      fromTeam: current.teamGrants.has(projectId), messagesEnabled: orWithout(() => !!current.sessionMessages?.enabled, false),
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
// The owner's own Sessions (docs/architecture/own-sessions.md). Without an ownSessions entry every request says so.
const ownSessions: OwnSessionService = new OwnSessionService({ uow, work: pullRequestWork, answers: () => ownSessionQuestions.look(), canWrite: lease.canWrite, now: () => clock.now(), newId: () => ids.next(),
  configuration: async () => {
    const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return { ownSessions: current.ownSessions, ownSessionsError: current.ownSessionsError, projectOwners: current.projectOwners,
      messages: orWithout(() => !!current.sessionMessages?.enabled, false), inputs: orWithout(() => !!current.directInputs?.enabled, false) };
  },
  identities: currentIdentity,
  execute: (principal, command) => service.execute(principal, command as Parameters<typeof service.execute>[1]),
  say: (principal, projectId, seatId, request) => seatService.send(principal, projectId, seatId, request),
  troubles: (projectId, sessionId) => engineTroubles.of(projectId, sessionId),
  ...(runner ? { notCreatedYet: (projectId, sessionId) => runner.notCreatedYet(projectId, sessionId) } : {}),
  unsay: (principal, projectId, seatId, messageId, request) => seatService.cancel(principal, projectId, seatId, messageId, request),
  refresh: ownSessionSnapshot.refresh, records: async () => { await ownSessionSnapshot.refresh(); return [...ownSessionSnapshot.records()]; },
  providers: integrations.runtime?.enabled ? drivenRuntimeProviders(integrations.runtime) : [],
  roots: new MachineCredentialSource().current()?.allowedRoots ?? null,
  nudge: () => { void seatPump.nudge(); void messagePump?.nudge(); },
  hooks: { closeTerminals: (projectId, sessionId, why) => terminalManager.closeSession(projectId, sessionId, why),
    openTerminals: async (projectId, sessionId) => terminalManager.openTerminals(projectId, sessionId),
    latestCheck: (projectId, sessionId) => scene.latestCheck(projectId, sessionId), services: (projectId, sessionId) => scene.services(projectId, sessionId),
    leftRunning: (projectId, sessionId) => scene.leftRunning(projectId, sessionId),
    warm: worktree => scene.warm(worktree), forget: worktree => { void scene.forget(worktree); } } });
const ownSessionQuestions = new OwnSessionQuestionService({ uow, seats: seatService, open: () => openQuestions(pool), canWrite: lease.canWrite,
  own: (principal, projectId, id) => ownSessions.own(principal, projectId, id), work: record => ownSessions.work(record),
  now: () => clock.now(), newId: () => ids.next(), nudge: () => { void seatPump.nudge(); void messagePump?.nudge(); } });
// After a Turn ends, record the native Item of each accepted direct input that has none yet (read only; never a send).
if (directInput) {
  let itemBackfillBusy = false;
  const itemBackfill = setInterval(() => {
    if (itemBackfillBusy) return;
    itemBackfillBusy = true;
    void directInput.backfillItems().catch(() => undefined).finally(() => { itemBackfillBusy = false; });
  }, 5000);
  itemBackfill.unref();
}
if (runner && !databaseIsNewer) {
  try { await runner.start(); }
  catch { console.error(`${runtimeConfig?.provider === "claude" ? "Claude" : "Codex"} runtime is unavailable; check the configured CLI, its settings and project directories. No new dispatch was enabled.`); }
}
// A machine that joined a Hub accepts the identities the Hub signs for forwarded requests, checked against the Hub public key it saved at joining.
// Without joining there is no credentials file, and the verifier rejects every identity.
const machineCredentials = new MachineCredentialSource();
const hubIdentity = { verifier: new HubIdentityVerifier({ credentials: () => machineCredentials.current(),
  isLocalProject: async projectId => (await pool.query("SELECT 1 FROM project WHERE project_id=$1", [projectId])).rowCount === 1,
  localActorIds: () => new Set(credentials.map(entry => entry.actorId)) }),
  onRejected: (reason: string) => logHubIdentityRejected(reason) };
const hubConnector = new HubConnector({ credentials: machineCredentials, coordinatorUrl: `http://127.0.0.1:${port}`, log: message => console.log(message) });
// Machine credentials come only from the directory EVOLOOP_MACHINE_DIR names. Without it this coordinator is not a Hub machine, even where `evoloop machine join`
// left credentials at the default location: a second coordinator (a test, an isolated instance) reading them would fight the real one for the machine's connection.
if (unusedDefaultCredentials()) console.warn("Hub: machine credentials exist at the default location (~/.evoloop/machine) but EVOLOOP_MACHINE_DIR is not set, so this coordinator is NOT using them and does not connect to the Hub. The machine's own coordinator must be started with EVOLOOP_MACHINE_DIR naming that directory.");
// When each loop last ran (/health). A new loop gets a line here.
const loops = new Loops(clock.now);
loops.watch("engine", runner, "pump"); loops.watch("managedLoops", managed?.runner, "pump"); loops.watch("scheduling", scheduling, "tickOnce");
loops.watch("acceptance", acceptanceLoop, "tick"); loops.watch("sessionMessages", messagePump, "tick"); loops.watch("sessionLine", sessionLinePump, "tick");
loops.watch("connectorIngress", connectorIngress, "tick"); loops.watch("residentQueue", residentQueue, "tick"); loops.watch("seats", seatPump, "nudge");
loops.watch("ownSessions", ownSessions, "tick"); loops.watch("ordinarySubmissions", ordinarySealPump, "cycle"); loops.watch("supersededMessages", supersededMessagesPump, "tick");
loops.watch("leaderResults", leaderResultNoticePump, "tick"); loops.watch("closeReady", closeReadyPump, "tick"); loops.watch("handover", handoverPump, "tick"); loops.watch("improvementTasks", improvementPump, "tick");
loops.watch("taskAttention", taskAttentionPump, "tick"); loops.watch("sessionAttention", sessionAttentionPump, "tick"); loops.watch("opsAlerts", opsAlertPump, "tick");
loops.watch("decisionDelivery", decisionDeliveryPump, "tick"); loops.watch("groupHarness", groupHarnessPump, "tick"); loops.watch("groupNotices", groupNoticePump, "tick");
loops.watch("trialReview", trialReviewPump, "tick"); loops.watch("capabilityTrials", capabilityTrials, "tick"); loops.watch("providerRecovery", providerRecoveryPump, "tick");
loops.watch("collaboration", feishu?.enabled ? collaboration : null, "pump");
loops.watch("groupSigners", groupSigners, "look"); void groupSigners.look(); setInterval(() => { void groupSigners.look(); }, 30_000).unref();
const groupsServedBy = async (projectId: string, actorId: string) => groupsSignedBy(await new PgNumbers(pool, projectId).groupSessions(), sessionId => sessionLineBusinessActor(projectId, sessionId), actorId);
const numbersReads = { configuration: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), identities: currentIdentity };
const app = await buildServer({ service, seats: seatService, ownSessions, ownSessionQuestions, credentials, observeAcceptanceIdentity: acceptanceIdentity.observe, canWrite: lease.canWrite, newerMigrations, ordinarySubmissions, hubIdentity,
  acceptanceRelay, acceptanceQueue: {pool, routes:acceptanceRoutes, canWrite:lease.canWrite,
    leader:async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).leaderResultNotices?.targets.find(t => t.projectId === projectId)?.receiverActorId},
  acceptanceRelayCredentials: currentIdentity, milestones: { repoRoot: resolve(fileURLToPath(new URL("../../..", import.meta.url))), startedAt: new Date().toISOString(), repositories: () => integrations.repositories },
  drain: { control: drain, isMaintainer: principal => isInstanceMaintainer(pool, principal) },
  ...(runner ? {compaction:new CompactionMaintenance(pool,runner,{owned:()=>runtimeConfig?.compaction.owned!==false})} : {}),
  connectorRoutes, connectorDeliveries: connectorDecisions, connectorSources: connectorLinks,
  ...(connectorIngress ? { connectorBlockage: connectorIngress.blockage.bind(connectorIngress) } : {}),
  canActivateConnectorRoute: qualifyConnectorRoute,
  taskAttentionPool: pool,
  groupHarnessPool: pool,
  numbers: { store: projectId => new PgNumbers(pool, projectId), now: clock.now, whoStopped: whoStopped(numbersReads), ownPeople: ownPeople(numbersReads.configuration),
    mayAsk: numbersAccess({ ...numbersReads, groupsServedBy }) },
  groupAnswers: groupAnswerDeps,
  terminals,
  groupNotices: { store: projectId => new PgGroupNotices(pool, projectId),
    retry: (projectId, noticeId, groupId, again) => retryNoticeCopy({ store: new PgGroupNotices(pool, projectId), now: clock.now, author: harnessPrincipal,
      cancel: cancelAsAuthor(service, harnessPrincipal) }, projectId, noticeId, groupId, again) },
  groupHarnessSendGate: groupHarnessWiring.sendGate,
  groupHarnessGateSettings: groupHarnessWiring.gateSettings, groupHarnessFind: { settings: groupHarnessWiring.find, groupsServedBy },
  objectJumpPool: pool,
  goalMapPool: pool, personsOf, projectTimeZone,
  capabilityTrials,
  workStatuses: (principal, projectId, taskIds) => readWorkStatuses(pool, service, principal, projectId, taskIds),
  workIndex: createLeaderWorkIndexReader(pool, personsOf),
  workBoard: { reads: workBoardReads, hub: schedEventHub, usability: sessionUsability }, sessionUsability,
  projectEvents: { reads: projectEventReads, hub: projectEventHub, live: liveChat, scene, readCredentials: currentIdentity, writer: lease,
    openerOf: (projectId, sessionId) => ownSessionSnapshot.openerOf(projectId, sessionId) },
  scene,
  sessionAttention: (projectId, visibility) => listSessionAttention(pool, projectId, visibility),
  leaderRecipientAlert: async projectId => (await currentLeaderRecipientAlert(pool, projectId))?.alert ?? null,
  clientErrors: createClientErrorStore(pool),
  ownerSessionAttention: (projectId, sessionIds) => openOwnerSessionAttention(pool, projectId, sessionIds),
  isSessionAttentionOwner: async (projectId, actorId) => {
    const { projectOwners } = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    return projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId);
  },
  decisionsForMe: (projectId, principal, canDecide) => readDecisionsForMe(pool, projectId, principal, canDecide),
  decisionRequest: (projectId, principal, requestId) => readDecisionRequest(pool, projectId, principal, requestId),
  decisionRequestsWaitingAt: (projectId, principal, query) => readDecisionRequestsWaitingAt(pool, projectId, principal, query),
  // A posted message starts its delivery now, not at the next poll; the decision answer does the same for its delivery.
  recordCommandOrigin: (command, principal, headers) => recordCommandOrigin(principal, command as never, headers, projectId => new PgTaskOrigins(pool, projectId), clock.now()),
  taskOrigins: projectId => new PgTaskOrigins(pool, projectId),
  onCommandApplied: command => {
    if (command.type === "decision.request.answer") decisionDeliveryPump.nudge();
    // An assignment writes its notice as a Session message in the same transaction.
    if (command.type === "session.message.post" || command.type === "task.assignment.set") void messagePump?.nudge();
    // A team.yml apply may have moved seats: send what was waiting for the new Session.
    if (command.type === "team.configure") void seatPump.nudge();
  },
  messageGroups: projectId => readMessageGroupRoster(pool, projectId),
  // Adding a group in a few lines: the private files are read, never written; each step evoLoop takes goes through POST /api/commands.
  groupAdd: {
    store: projectId => new PgGroupAddPlans(pool, projectId),
    roster: async projectId => (await readMessageGroupRoster(pool, projectId)).items,
    teamNow: projectId => uow.read(projectId, async reader => await reader.team?.current() ?? null),
    owner: async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).projectOwners.find(owner => owner.projectId === projectId)?.actorId ?? null,
    harness: async projectId => {
      const entry = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).groupHarness?.find(value => value.projectId === projectId);
      return entry ? { actorId: entry.actorId, enabled: entry.enabled, mode: entry.mode, groups: entry.groups.map(group => ({ groupId: group.groupId, owners: group.owners.map(owner => ({ label: owner.label })) })) } : null;
    },
    runtimeGranted: async (projectId, actorId, session) => {
      const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return current.hasRuntimeGrant({ projectId, actorId, roleId: session.roleId, authorizationScope: session.authorizationScope, cwd: session.cwd,
        sandbox: "danger-full-access", model: session.model, approvalPolicy: "never" }) && await current.allowedRuntimeCwd(projectId, session.cwd);
    },
    directory: async cwd => {
      try { return (await readdir(cwd)).length ? "not-empty" : "empty"; }
      catch (error) { if ((error as { code?: string }).code === "ENOENT") return "missing"; throw error; }
    },
    identitySessions: async (projectId, actorId) => {
      const entry = (await currentIdentity()).find(value => value.actorId === actorId && value.projectIds.includes(projectId));
      return entry ? entry.sessionIds ?? null : "missing";
    },
    signer: sessionLineBusinessActor,
    signing: async (projectId, sessionId) => {
      const row = (await pool.query(`SELECT s.role_id, s.actor_id, (SELECT count(*)::int FROM runtime_session o WHERE o.project_id=s.project_id AND o.role_id=s.role_id
        AND o.state<>'closed') AS live FROM runtime_session s WHERE s.project_id=$1 AND s.session_id=$2`, [projectId, sessionId])).rows[0];
      if (!row) return { how: "none", command: null };
      const configured = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      const materialCli = configured.runtime?.enabled ? configured.runtime.materialCli : [];
      const binding = lineRecipientBinding({ projectId, id: sessionId, roleId: row.role_id, actorId: row.actor_id },
        lineRecipientConfig(configured), row.live);
      if (binding.unresolved !== undefined) return { how: "none", command: null };
      const own = binding.how.startsWith("its own");
      // The CLI command of the entry it signs with: a new Session of the same Role signs through the same command.
      const entry = materialCli.find(e => e.projectId === projectId && e.sessionActorId === row.actor_id && e.taskId === undefined
        && (own ? e.sessionId === sessionId : e.sessionId === undefined && e.roleId === row.role_id));
      return { how: own ? "own" : "role", command: entry?.command ?? null };
    },
    ownSigningEntry: async (projectId, sessionId, sessionActorId) => {
      const configured = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return (configured.runtime?.enabled ? configured.runtime.materialCli : []).find(entry => entry.projectId === projectId && entry.sessionId === sessionId
        && entry.sessionActorId === sessionActorId && entry.taskId === undefined)?.cliActorId ?? null;
    },
    now: clock.now,
  },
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
      const recovered=await recoverRejectedLeaderNotice(pool, projectId, noticeId,
        input.expectedOperationId, input.newNoticeId, input.newMessageId, input.newOperationId,
        actorId, input.reason);
      return {status:"recorded" as const,originalNoticeId:noticeId,newNoticeId:recovered.id,
        newMessageId:recovered.messageId,newOperationId:recovered.operationId,recovery:recovered.recovery};
    },
  },
  sessionWork, sessionTimeline, ...(directInput ? {directInput} : {}),
  chatMedia: { media: sessionMedia, diffs: turnDiffs, pullRequests, pages: publishedPages },
  pagesOrigin: pagesOriginOf(process.env.EVOLOOP_PAGES_BASE_URL),
  allocationRelations: new AllocationRelationsService({ uow }),
  sessionMessages: messageService, senderClassResolver, nativeInputs, nativeObservation, ...(runner ? { engineTroubles } : {}),
  moreHealth: moreHealth({ loops, gateway: gatewayHealth, work: () => work.health(), backupStatusFile: process.env.EVOLOOP_BACKUP_STATUS_FILE, minimumFreeGib: process.env.EVOLOOP_MIN_FREE_GIB }),
  usage, usageBudget: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).runtime?.dailyBudget ?? null,
  contextBudget: async () => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).runtime?.contextBudget ?? null,
  ...(runner ? {manualStop: {
    execute: (principal:Principal,command:Extract<import("@evoloop/contracts").Command,{type:"session.message.manualStop"}>) =>
      manualStopWorkflow.execute(principal,command),
    preview: (session:RuntimeSessionRecord,turnId:string) =>
      previewManualStop(runner.nativeAdapter(),session,turnId),
    verify: (command:Extract<import("@evoloop/contracts").Command,{type:"session.message.manualStop"}>,
      session:RuntimeSessionRecord,preview:import("./session-messages/manual-stop.js").ManualStopPreview,
      preflight:SessionMessageManualStopPreflight) =>
      verifyManualStop(command,session,preview,preflight,`${homedir()}/.local/share/evoloop-pilot`,lease.canWrite),
  }} : {}),
  messageExecution: createMessageExecutionReader({
    loadConfiguration: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE),
    runtimeAvailable: () => runner?.status().available === true,
    ordinaryGrant: sessionCommunicationGrant,
    isProjectWriter: currentProjectWriter,
    isSenderWriter: currentSenderWriter,
    canExecuteSession: currentSessionExecutionAuthority,
    readSession: (projectId, sessionId) => uow.read(projectId, reader => reader.getRuntimeSession(sessionId)),
    turnsUsed: (projectId, sessionId, senderActorId) => uow.read(projectId, async reader => {
      if (!reader.sessionMessages) throw new Error("Message persistence is unavailable");
      return reader.sessionMessages.countSessionMessageTurns(sessionId, senderActorId);
    }),
    cwdIsCurrent: async cwd => { try { return await realpath(cwd) === cwd; } catch { return false; } },
  }),
  planningSources: (principal, projectId, taskId, revisionId, loopId) =>
    readPlanningSources(pool, principal, projectId, taskId, revisionId, loopId),
  sourceConfiguration: principal => ({
    // gitForPrincipal refuses the whole list on one bad entry, so then no fixed Git source is readable anywhere.
    git: !repositoryRegistrationProblem(integrations.repositories) && integrations.repositories.some(repository => !principal || principal.projectIds.includes(repository.projectId)),
    wiki: !!knowledge?.enabled && knowledge.projectIds.some(projectId => !principal || principal.projectIds.includes(projectId)),
  }),
  // Hub mode (#219) will supply members from Hub accounts; this coordinator answers from its own identity file.
  projectConfiguration: localProjectConfiguration({
    memberNames: (projectId, members) => uow.read(projectId, async reader => {
      const names = new Map((await reader.listMemberNames!()).map(name => [name.memberId, name]));
      return Promise.all(members.map(async member => {
        const binding = member.displayBinding;
        const roleId = binding?.kind === "role" ? binding.id : binding && idSchema.safeParse(binding.id).success && (await reader.getRuntimeSession(binding.id))?.roleId;
        const role = roleId && idSchema.safeParse(roleId).success && await reader.getRole(roleId);
        const name = names.get(member.actorId);
        return { ...member, displayName: name?.displayName ?? null, nameVersion: name?.version ?? 0,
          roleTitle: role ? role.proposal.title : null };
      }));
    }), loaded: loadedAtStart, identities: credentials,
    current: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), currentIdentities: currentIdentity,
    // `documents` is always passed to this server below.
    facts: () => ({ runtimeAvailable: runner?.status().available === true, documents: true }), now: clock.now }),
  ...(managed ? {orchestration: managed.routes, workers: managed.workers} : {}),
  ...(runner ? { runtime: runner, readEvaluationPacket: (principal, projectId, runId) =>
    runner.readEvaluationPacket(principal, projectId, runId),
    listRuntimeModels: async provider => await runner.listModelsFor(provider ?? runtimeConfig!.provider) ??
      { status: "unavailable" as const, models: [], options: [], error: "This runtime does not list models", observedAtUtc: new Date().toISOString() } } : {}), allowedRuntimeCwd: sessionCwdAllowed,
  allowedRuntimeCwds: integrations.allowedRuntimeCwds,
  hasRuntimeGrant: async scope => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).hasRuntimeGrant(scope),
  isDynamicSession: sessionOrigin.isDynamicSession,
  staffingGate: (principal, command, isReplay) => assertStaffingAllows(staffingDeps, principal, command, isReplay),
  staffingRead: { options: staffingReadOptions(staffingDeps) },
  authorizeDynamicSession: async (principal,command) => hasDecisionAuthority(principal,command.projectId,"session") &&
    await dynamicAdmission?.canReserveSession({projectId:command.projectId,sessionId:command.sessionId,
      actorId:principal.actorId,roleId:command.roleId,authorizationScope:command.authorizationScope,
      cwd:command.cwd,sandbox:command.sandbox,model:command.model??null,
      approvalPolicy:command.approvalPolicy}) === true,
  authorizeDynamicRun: async (principal,command,session) => hasDecisionAuthority(principal,command.projectId,"session") &&
    principal.actorId === session.actorId && await dynamicAdmission?.canReserveRun(session,command.runId,command.taskId) === true,
  requireRunRecipient: createReserveRecipientCheck({ uow, loadIntegrations: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), usability: sessionUsability,
    recordRefusal: async (projectId, sessionId, taskId, cause) => { await pool.query("SELECT record_session_start_refusal($1,$2,$3,$4)", [projectId, sessionId, taskId, cause]); } }),
  authorizeDynamicMessageRecovery: async (principal,session) => hasDecisionAuthority(principal,session.projectId,"session") &&
    mayAccessSession(principal,session.projectId,session.id) &&
    await dynamicAdmission?.canStartConversation(session) === true,
  configurationState,
  runtimeGrants: (projectId, actorId) => loadedAtStart.team.runtime?.enabled ? loadedAtStart.team.runtime.grants.filter(g => g.projectId === projectId && g.actorId === actorId) : [],
  mergeReviewFacts: async (projectId, repository, pr) => {
    const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const target = config.leaderResultNotices?.targets.find(item => item.projectId === projectId);
    return mergeReviewFacts(pool, projectId, repository, pr, target?.receiverActorId ?? null);
  },
  roleStanding: (principal, projectId, roleId, days) => roleStanding({ pool, service }, principal, projectId, roleId, days),
  roleRuntimeView: (principal, projectId, roleId) => roleRuntimeView({ service, deliveries: (project, role) => roleDescriptionDeliveries(pool, project, role), runtime: runner ?? undefined,
    roleGrants: (project, role) => runtimeConfig?.enabled ? runtimeConfig.grants.filter(g => g.projectId === project && g.roleId === role)
      .map(g => ({ actorId: g.actorId, cwd: g.cwd })) : [],
    skillRoots: async (project, role) => ({ businessRoot: skillSourceRoot, businessPaths: await roleBusinessSkillPaths(project, role) }),
    claudeContextMode: runtimeConfig?.claude?.contextMode ?? null }, principal, projectId, roleId),
  teamSkills: (principal, projectId) => teamSkills({ service, home: homedir(), skillRoots: async (project, role) => ({ businessRoot: skillSourceRoot, businessPaths: await roleBusinessSkillPaths(project, role) }) }, principal, projectId),
  messageSendAuthority,
  sessionPreparation: async input => {
    const current=await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const cli=current.runtime?.enabled ? await prepareMaterialCli(current.runtime.materialCli,input,
      {ready:value=>supportsFixedHandoff(value.command,value.cliActorId,input.projectId),projectWriter:currentProjectWriter}) : null;
    // The Role's entry as configured, whether or not it can be used: `session prepare` says which of the three reasons applies.
    const configuredRoleActor=current.residentQueue?.roleActors.find(value=>
      value.projectId===input.projectId&&value.roleId===input.roleId)??null;
    const roleActor=current.residentQueue?.enabled ? configuredRoleActor : null;
    const roleActorWriter=!!roleActor&&await currentProjectWriter(input.projectId,roleActor.actorId);
    const configured=current.runtime?.roleSkills.find(value=>value.projectId===input.projectId&&value.roleId===input.roleId);
    const paths=configured?.paths??[".agents/skills/evoloop-workflow/SKILL.md"];
    const skills=await roleSkillReferences(skillSourceRoot,paths).catch(()=>[]);
    return {runtimeAvailable:!!runner?.status().available,
      grantReady:!!current.runtime?.enabled&&current.hasRuntimeGrant({projectId:input.projectId,actorId:input.sessionActorId,
        roleId:input.roleId,authorizationScope:input.authorizationScope,cwd:input.cwd,sandbox:"danger-full-access",
        model:input.model,approvalPolicy:"never"}),
      cwdReady:await current.allowedRuntimeCwd(input.projectId,input.cwd),
      materialCli:cli,
      roleActorId:roleActor&&roleActorWriter?roleActor.actorId:null,
      roleActorState:(!current.residentQueue?.enabled?"queue_disabled":!roleActor?"no_entry":roleActorWriter?"ready":"actor_not_project_writer") as
        "ready"|"queue_disabled"|"no_entry"|"actor_not_project_writer",
      roleActorConfiguredId:configuredRoleActor?.actorId??null,
      skills:skills.map(value=>({...value,readSubcommand:`get '/api/projects/${input.projectId}/roles/${input.roleId}/skills/${value.path.split("/")[2]}?commit=${value.commit}&hash=${value.contentHash}'`}))};
  },
  taskMethods: () => methodSource.list(),
  readRoleSkill: async (projectId,roleId,name,commit,hash) => {
    // A Role may change its current skill list; an earlier fixed handoff remains readable.
    const path=`.agents/skills/${name}/SKILL.md`;
    const skill=await readFixedSkill(skillSourceRoot,path,commit,hash);
    const references=await roleSkillSourceReferences(skillSourceRoot,path,commit);
    return {...skill,references:references.map(value=>({...value,
      readSubcommand:`get '/api/projects/${projectId}/roles/${roleId}/skills/${name}/source?path=${encodeURIComponent(value.path)}&via=${encodeURIComponent(path)}&commit=${commit}&hash=${value.contentHash}'`}))};
  },
  readRoleSkillSource: async (projectId,roleId,name,path,via,commit,hash) => {
    const skillPath=`.agents/skills/${name}/SKILL.md`;
    const trail=via.split("|");
    const source=await readRoleSkillSource(skillSourceRoot,skillPath,path,commit,hash,trail);
    return {...source,references:source.references.map(value=>({...value,
      readSubcommand:`get '/api/projects/${projectId}/roles/${roleId}/skills/${name}/source?path=${encodeURIComponent(value.path)}&via=${encodeURIComponent([...trail,path].join("|"))}&commit=${commit}&hash=${value.contentHash}'`}))};
  },
  references: {uow, gitForPrincipal, knowledgeForPrincipal: (principal, projectId) => repositoryForPrincipal(principal, projectId), runSessionAvailable},
  scheduling,
  schedulingGrants: (projectId, actorId) => schedulingGrantsFor(loadedAtStart.scheduling, projectId, actorId),
  collaboration: { runner: collaboration, store: deliveryStore, consumerId: "feishu", hasGrant: hasFeishuGrant },
  documents: { uow, blobsForPrincipal },
  knowledge: { repositoryForPrincipal, blobsForPrincipal },
  webRoot: fileURLToPath(new URL("../../workbench/dist/", import.meta.url)) });
// Who may frame a page: the workbench's own origins unless EVOLOOP_PAGES_FRAME_ANCESTORS names others (space-separated origins). Never "*".
// The owner's terminals end with the service: none is left without anyone to stop it (see recoverAfterRestart for a service that was killed).
const pagesApp = pagesPort !== null ? buildPagesServer(publishedPages, process.env.EVOLOOP_PAGES_FRAME_ANCESTORS ?? `http://127.0.0.1:${port} http://localhost:${port}`) : null;
let shuttingDown: Promise<void> | null = null, poolEnding: Promise<void> | null = null, enginesStopping: Promise<void> | null = null;
const endPool = () => poolEnding ??= pool.end();
const stopEngines = () => enginesStopping ??= runner ? runner.stop() : Promise.resolve();
/** Asked for twice, there is one: whoever ends the process after it must not cut the first one off half way. */
const shutdown = () => shuttingDown ??= putInOrder();
async function putInOrder() {
  // First of all: from here on nobody waits for the writer's lock. The steps below wait for those who do.
  lease.leaving();
  try { await hubConnector.stop(); clearInterval(acceptanceTimer); clearInterval(roleNoticeTimer); connectorIngress?.stop(); taskAttentionPump.stop(); opsAlertPump.stop(); leaderResultNoticePump.stop(); closeReadyPump.stop(); handoverPump.stop(); improvementPump.stop();
    await ownSessions.stop(); await terminalManager.stopAll(); await seatPump.stop(); messagePump?.stop(); residentQueue.stop(); sessionLinePump.stop(); sessionAttentionPump.stop(); providerRecoveryPump?.stop(); await capabilityTrials?.stop(); decisionDeliveryPump.stop(); supersededMessagesPump.stop(); trialReviewPump.stop(); groupHarnessPump?.stop(); groupNoticePump.stop(); ordinarySealPump.stop(); await managed?.stop();
    await collaboration.stop(); await scheduling.stop(); await app.close(); await pagesApp?.close(); unsubscribeChatMedia(); unfollowScene(); scene.close(); clearInterval(mediaSweep); turnDiffs.close(); sessionTimeline.close(); liveChat.close(); }
  finally {
    // Keep the coordinator lease while a native child may still be alive, for as long as this process lives (see stopOnSignal).
    // stop() only succeeds after the owned child's actual exit is observed.
    await stopEngines();
    try { await lease.release(); } finally { await endPool(); }
  }
}
/**
 * A stop that failed is said and ends the process. A child that outlived SIGKILL for 2 seconds comes here too: the lease is not given back then,
 * but it goes with the database connection when this process ends, so another service may start while that child is still there.
 */
const stopFailed = (error: unknown) => {
  console.error(`The service did not stop cleanly: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}. Exiting anyway; check for engine processes left behind before starting it again.`);
  process.exit(1);
};
const stopOnSignal = () => void shutdown().catch(stopFailed);
/** How long a service that must not write any more may take to put things in order. */
const TAKEN_STOP_MS = 20_000;
endTaken = () => {
  // Not one word more goes into the database: another service writes there. What is under way there ends, nothing new begins.
  void endPool().catch(() => undefined);
  // The engines first, not last: a request that never ends would keep them until the time is up, and the next service starts its own.
  lease.leaving(); void stopEngines().catch(() => undefined);
  setTimeout(() => { console.error(`${TAKEN_STOP_MS / 1000} 秒还没停干净，直接退出。重新起来之前，先看有没有留下引擎进程。`); process.exit(1); }, TAKEN_STOP_MS);
  void shutdown().then(() => process.exit(1), stopFailed);
};
process.once("SIGINT", stopOnSignal);
process.once("SIGTERM", stopOnSignal);
try { await app.listen({ host: "127.0.0.1", port }); if (pagesApp && pagesPort !== null) await pagesApp.listen({ host: process.env.EVOLOOP_PAGES_HOST ?? "127.0.0.1", port: pagesPort }); if (!databaseIsNewer) void scene.resume().then(() => scene.sweep()).catch(error => console.warn(`scene start failed: ${error instanceof Error ? error.message : String(error)}`)); managed?.start(); hubConnector.start(); ordinarySealPump.start(); residentQueue.start(); sessionLinePump.start(); sessionAttentionPump.start(); decisionDeliveryPump.start(); supersededMessagesPump.start(); trialReviewPump.start(); groupHarnessPump?.start(); groupNoticePump.start(); messagePump?.start(); providerRecoveryPump?.start(); capabilityTrials?.start(); connectorIngress?.start(); leaderResultNoticePump.start(); closeReadyPump.start(); handoverPump.start(); improvementPump.start(); taskAttentionPump.start(); opsAlertPump.start(); seatPump.start(); ownSessions.start(); console.log(`evoLoop local workbench: http://127.0.0.1:${port}`); }
catch (error) { await shutdown(); throw error; }
// Started with the other pumps, once everything above is declared. Its first tick used to run in the middle of this file and threw
// "Cannot access 'lineRecipient' before initialization" whenever a direct dispatch was pending; with no timer set after that failure,
// no schedule ran from 11-18 14:51 until the next restart (Task f508a86e). A failed first tick is reported and retried on the next one.
try { await scheduling.start(); } catch (error) { console.error(`Scheduling startup check failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}; schedules were not assumed successful and are retried on the next tick.`); }
