import { teamRoleSql, teamSessionSql } from "@evoloop/adapter-postgres/own-sessions";
import type { Pool } from "pg";
import { alertableSessions, dropProviderHoldLogins, endedSessionQuotaAlerts, sessionHeldSql, listQuotaBlockedSessions, openEngineTroubleAlert, openEngineTroubleAlerts, openProviderHoldAlert, openSchedulingStallAlert, providerHoldAlertsSaid, recordProviderHoldLogin, openSessionQuotaAlert, openStallAlert, recordOpsAlertDeliveryAttempt, resolveOpsAlert,
  resolveEngineTroubleAlert, resolveProviderHoldAlert, resolveSessionQuotaAlert } from "@evoloop/adapter-postgres/ops-alerts";
import { endedChildLossBlockAlerts, listChildLossBlocks, listUnrecordedChildLosses, openChildLossBlockAlert, recordChildLoss, resolveChildLossBlockAlert } from "@evoloop/adapter-postgres/child-loss";
import { CHILD_LOSS_ALERT_HOLD_MS, RECOVERABLE_CHILD_LOSSES, childLossUndatedHoldMs } from "@evoloop/contracts/provider-hold";
import { buildAlert, type AlertDetails, type PendingWork } from "./message.js";
import { redact } from "../session-messages/error-line.js";
import type { EngineTroubles } from "../runtime/engine-troubles.js";
import type { OutsideWatch } from "../outside-schedules/watch.js";
import { ALERT_KINDS, sendAlert, type AlertOutletConfig, type AlertMessage, type OutletResult } from "./outlet.js";

export interface AlertSettings { enabled: boolean; pollIntervalMs: number; stallMinutes: number; schedulingStallMinutes?: number | undefined; outlet: AlertOutletConfig }
/** What the alert pump may read of the scheduler (the scheduling pump's own status), and how often that pump ticks. */
export interface SchedulingProbe { status(): { state: string; lastTickAt: string | null; lastError: string | null }; intervalMs: number }
/** Silence of the scheduler allowed before an alert when nothing is configured: the larger of two of its own tick intervals and this many minutes. */
export const DEFAULT_SCHEDULING_STALL_MINUTES = 5;

/** A message that cannot be delivered is retried with a growing wait (30 s, 1 min, 2 min … at most 30 min) and given up after this many tries; the row keeps the last error. */
export const MAX_DELIVERY_ATTEMPTS = 12;
const backoffMs = (attempts: number) => Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

/**
 * A Run that really started executing: it is running, or it ran and ended (completed, interrupted, or failed AFTER it had its native Turn). Everything short of that
 * is not activity, whether the question is "is the organisation alive" or "did the stall end": requested and dispatching (reserved, the start has not happened, maybe never
 * will: a dispatch stuck there is exactly the kind of stillness this alert is for), unknown (the outcome is not known), and failed without a native Turn (it did not
 * pass the start-up checks: RECIPIENT_UNBOUND and the like).
 */
const STARTED = "(state IN ('running','completed','interrupted') OR (state='failed' AND native_turn_id IS NOT NULL))";
/** Executing right now. */
const RUNNING = "state='running'";

const iso = (value: unknown): string | null => value ? new Date(value as string | Date).toISOString() : null;

/**
 * Tells someone outside the workbench when the whole organisation may be standing still (Task 5da8b6d9): a provider pause opened or lifted, a Session
 * that a spent model quota keeps blocked after (or without) a pause, and a stall (no new Run for a while while work waits). It only READS the state of the system and writes its own `ops_alert` rows; nothing it does, or fails to do,
 * changes a pause, a release, a Run or a Task. An unreachable outlet costs retries and a recorded error, nothing else.
 */
export class OpsAlertPump {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy: Promise<void> | null = null;
  private stopped = true;
  private readonly createdAt = new Date();
  /** The scheduler's last status that was not `running` (a tick in flight shows `running` with its error cleared): what a running tick is judged by. */
  private settled: { state: string; lastError: string | null } | null = null;
  constructor(private readonly deps: { pool: Pool; /** What runs on a timer outside the service: written down here also where no alert is configured. */ outside?: Pick<OutsideWatch, "look" | "tell">; /** Whether the instance can work (/health): it goes round here, also where no alert is configured. */ work?: { look(): Promise<void> }; notifyRequirements?: (projectId: string) => Promise<void>;
    /** How long a loss the system recovers from is held back before it is an alert (CHILD_LOSS_ALERT_HOLD_MS); tests shorten it. */
    childLossHoldMs?: number;
    /** How old a loss whose original is still in flight must be before it is an alert (CHILD_LOSS_MIN_AGE_MS); tests shorten it. */
    childLossMinAgeMs?: number; scheduling?: SchedulingProbe; engineTroubles?: Pick<EngineTroubles, "now">; startedAt?: Date; settings: () => Promise<AlertSettings | null>; projects: () => Promise<string[]>; canWrite: () => boolean;
    now?: () => Date; send?: (outlet: AlertOutletConfig, message: AlertMessage) => Promise<OutletResult>; onError?: (error: unknown) => void; onGiveUp?: (line: string) => void }) {}
  start(): void { if (!this.stopped) return; this.stopped = false; this.schedule(1000); }
  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private schedule(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => { void this.tick().finally(async () => this.schedule((await this.deps.settings().catch(() => null))?.pollIntervalMs ?? 15000)); }, ms);
    this.timer.unref();
  }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.cycle().catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  private now(): Date { return this.deps.now?.() ?? new Date(); }

  private async cycle(): Promise<void> {
    // Before the settings of the alerts are read: it does not depend on them.
    try { await this.deps.work?.look(); } catch (error) { this.deps.onError?.(error); }
    try { if (this.deps.outside && this.deps.canWrite()) await this.deps.outside.look(new Set(await this.deps.projects())); } catch (error) { this.deps.onError?.(error); }
    const settings = await this.deps.settings();
    if ((!settings?.enabled && !this.deps.notifyRequirements) || !this.deps.canWrite()) return;
    for (const projectId of new Set(await this.deps.projects())) {
      if (!this.deps.canWrite()) return;
      try { await this.deps.notifyRequirements?.(projectId); } catch (error) { this.deps.onError?.(error); }
      if (!settings?.enabled) continue;
      // Each step is separate: a fault in one never keeps the others, or delivery, from running.
      for (const step of [() => this.reconcileHolds(projectId), () => this.reconcileQuotaBlocks(projectId), () => this.reconcileChildLosses(projectId), () => this.reconcileEngineTroubles(projectId), async () => this.deps.outside?.tell(projectId), () => this.reconcileStall(projectId, settings), () => this.reconcileScheduling(projectId, settings), () => this.deliver(projectId, settings)])
        try { await step(); } catch (error) { this.deps.onError?.(error); }
    }
  }

  /**
   * Who is affected and how much waits, read now. A delivery waits for acceptance only while nobody has observed it: one with a `notUsed` (or `failed`) observation was
   * sent back to its author, and one with a `used` observation is accepted, so neither is work waiting on the organisation to run.
   */
  private async pending(projectId: string, excludePaused = false): Promise<PendingWork> {
    // With a provider pause open, work that only a paused Session can do is explained by the pause and left out; everything else still counts.
    // A ready Task is explained when its owner Role has Sessions and every one of them is paused; a queued item when its own Session is;
    // a delivery waiting for acceptance when its consumer's Sessions (by actor) all are: the consumer agreed on up to the delivery's own revision, which
    // the start and the Delivery wrote anew without repeating it. In a Flow several seats check, and the consumer is only the first: counted, whoever is
    // paused. No open pause: nothing is left out.
    const team = `s.state<>'closed' AND ${teamRoleSql("$1", "s.role_id")}`;
    const everySessionPaused = (where: string) => `(EXISTS(SELECT 1 FROM runtime_session s WHERE s.project_id=$1 AND ${team} AND ${where})
      AND NOT EXISTS(SELECT 1 FROM runtime_session s WHERE s.project_id=$1 AND ${team} AND ${where} AND NOT ${sessionHeldSql("s")}))`;
    const readyFilter = excludePaused ? `AND NOT ${everySessionPaused("s.role_id=t.owner")}` : "";
    const lineFilter = excludePaused ? `AND NOT EXISTS(SELECT 1 FROM runtime_session s WHERE s.project_id=l.project_id AND s.session_id=l.session_id AND ${sessionHeldSql("s")})` : "";
    const residentFilter = excludePaused ? `AND NOT EXISTS(SELECT 1 FROM runtime_session s WHERE s.project_id=e.project_id AND s.session_id=e.session_id AND ${sessionHeldSql("s")})` : "";
    const awaitingFilter = excludePaused ? `AND NOT ${everySessionPaused(`s.actor_id=(SELECT CASE WHEN p.flow_name IS NULL THEN p.consumer END FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
        JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id AND dr.revision_id=d.task_revision_id
      WHERE p.project_id=d.project_id AND p.task_id=d.task_id AND r.version<=dr.version ORDER BY r.version DESC LIMIT 1)`)}` : "";
    const r = (await this.deps.pool.query(`SELECT
      (SELECT count(*)::int FROM task t WHERE t.project_id=$1 AND t.state='todo' ${readyFilter}
        AND NOT EXISTS(SELECT 1 FROM resident_queue_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id AND e.state IN ('queued','held','claimed'))
        AND NOT EXISTS(SELECT 1 FROM session_line_entry l WHERE l.project_id=t.project_id AND l.task_id=t.task_id AND l.state IN ('queued','suspended','starting'))
        AND NOT EXISTS(SELECT 1 FROM task_session_assignment a WHERE a.project_id=t.project_id AND a.task_id=t.task_id AND a.task_revision_id=t.current_revision_id AND a.state IN ('assigned','accepted'))) AS ready,
      (SELECT count(*)::int FROM session_line_entry l WHERE l.project_id=$1 AND l.state IN ('queued','suspended','starting') ${lineFilter})
        + (SELECT count(*)::int FROM resident_queue_entry e WHERE e.project_id=$1 AND e.state IN ('queued','held','claimed') ${residentFilter}) AS queued,
      (SELECT count(DISTINCT d.task_id)::int FROM delivery d JOIN task t ON t.project_id=d.project_id AND t.task_id=d.task_id
        WHERE d.project_id=$1 AND t.state='in_progress' AND d.task_revision_id=t.current_revision_id AND d.technical_result='passed' ${awaitingFilter}
          AND NOT EXISTS(SELECT 1 FROM consumer_observation o WHERE o.project_id=d.project_id AND o.delivery_id=d.delivery_id)) AS awaiting`, [projectId])).rows[0];
    return { ready: r.ready, queued: r.queued, awaitingAcceptance: r.awaiting };
  }

  /** Non-closed Sessions that a pause stops, by provider: what the stall alert says it left out. */
  private async pausedSessions(projectId: string): Promise<{ provider: string; sessions: number }[]> {
    return (await this.deps.pool.query(`SELECT s.runtime_provider AS provider, count(*)::int AS sessions FROM runtime_session s WHERE s.project_id=$1 AND s.state<>'closed'
      AND ${teamSessionSql("s.project_id", "s.session_id")}
      AND ${sessionHeldSql("s")} GROUP BY s.runtime_provider ORDER BY s.runtime_provider`, [projectId])).rows
      .map(r => ({ provider: String(r.provider), sessions: Number(r.sessions) }));
  }

  private async holdDetails(projectId: string, hold: { hold_id: string; provider: string; account: string | null; model: string | null; category: string; reason: string; opened_at: unknown }): Promise<AlertDetails> {
    const sessions = (await this.deps.pool.query(`SELECT s.session_id,
        (SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
          WHERE d.project_id=s.project_id AND d.role_id::text=s.role_id::text) AS role,
        count(*) OVER () AS total
      FROM session_provider_hold h JOIN runtime_session s ON s.project_id=h.project_id AND s.session_id=h.session_id
      WHERE h.project_id=$1 AND h.hold_id=$2 AND s.state<>'closed' AND ${teamSessionSql("s.project_id", "s.session_id")}
      ORDER BY s.created_at,s.session_id LIMIT 8`, [projectId, hold.hold_id])).rows;
    return { provider: hold.provider, ...(hold.account === null ? {} : { account: hold.account, model: hold.model }), category: hold.category, reason: hold.reason, heldAt: iso(hold.opened_at)!,
      sessions: sessions.map(s => ({ sessionId: s.session_id, role: s.role ?? null })), sessionTotal: sessions[0] ? Number(sessions[0].total) : 0, pending: await this.pending(projectId) };
  }

  /**
   * One alert per provider pause (key `hold:<hold id>`), opened while it is held and resolved when it is released; the facts are read when it opens.
   * One message more, at most, where it turns out later to need a login (key `hold:<hold id>:login`).
   */
  private async reconcileHolds(projectId: string): Promise<void> {
    const { pool } = this.deps;
    const held = (await pool.query("SELECT hold_id,provider,account,model,category,reason,opened_at FROM runtime_provider_hold WHERE project_id=$1 AND state='held'", [projectId])).rows;
    for (const hold of held) {
      const key = `hold:${hold.hold_id}`, login = `${key}:login`, said = await providerHoldAlertsSaid(pool, projectId, [key, login], MAX_DELIVERY_ATTEMPTS), first = said.get(key);
      if (first) {
        // It opened for a spent quota, and a later try found that the login has ended too: waiting does not help any more. Never ahead of the first message.
        if (hold.category === "authentication_failed" && first.category !== hold.category && first.settled && !said.has(login))
          await recordProviderHoldLogin(pool, { projectId, alertKey: login, provider: hold.provider, at: this.now().toISOString(), details: { ...await this.holdDetails(projectId, hold), loginFoundLate: true } });
        continue;
      }
      await openProviderHoldAlert(pool, { projectId, alertKey: key, provider: hold.provider, openedAt: iso(hold.opened_at), details: await this.holdDetails(projectId, hold) });
    }
    await dropProviderHoldLogins(pool, projectId);
    for (const alert of (await pool.query("SELECT alert_key,details FROM ops_alert WHERE project_id=$1 AND kind='provider_hold' AND state='open'", [projectId])).rows) {
      const holdId = String(alert.alert_key).slice("hold:".length);
      const hold = (await pool.query("SELECT state,released_at,released_by,release_reason FROM runtime_provider_hold WHERE project_id=$1 AND hold_id=$2", [projectId, holdId])).rows[0];
      if (hold && hold.state === "held") continue;
      const details = { ...alert.details, ...(hold?.released_by ? { releasedBy: hold.released_by } : {}), ...(hold?.release_reason ? { releaseReason: hold.release_reason } : {}) };
      await resolveProviderHoldAlert(pool, { projectId, alertKey: alert.alert_key, resolvedAt: iso(hold?.released_at) ?? this.now().toISOString(), details });
    }
  }

  /**
   * A Session that a spent model quota stopped and that no open provider pause explains (most often: the pause was released, but this Session
   * could not be resumed with it, so it stays blocked). One alert per blocked span (key `quota-block:<session>:<failed Turn>:<ms the gate closed>`),
   * opened when the pump sees it and resolved when the gate is no longer closed by that Turn since that moment. It goes only to the configured outlet, the operations on-call: nothing
   * here writes to a Session, opens a decision request, or asks the owner.
   */
  private async reconcileQuotaBlocks(projectId: string): Promise<void> {
    const { pool } = this.deps;
    // Ended spans first: a Session whose old span is over and whose gate closed again can then have its new alert in the same round.
    for (const ended of await endedSessionQuotaAlerts(pool, projectId, this.now().toISOString())) {
      const details = { ...ended.details, ...(ended.gatePhase ? { gatePhase: ended.gatePhase } : {}), ...(ended.actorId ? { releasedBy: ended.actorId } : {}),
        ...(ended.reason ? { releaseReason: ended.reason } : {}) };
      await resolveSessionQuotaAlert(pool, { projectId, alertKey: ended.alertKey, resolvedAt: ended.endedAt, details });
    }
    for (const blocked of await listQuotaBlockedSessions(pool, projectId)) {
      const details: AlertDetails = { sessionId: blocked.sessionId, role: blocked.role, provider: blocked.provider, model: blocked.model, category: blocked.failureCategory,
        ...(blocked.failure ? { reason: blocked.failure } : {}), causeKind: blocked.causeKind, causeId: blocked.causeId, blockedSince: blocked.blockedSince,
        queuedMessages: blocked.queuedMessages, ...(blocked.release ? { releasedHoldId: blocked.release.holdId, releasedAt: blocked.release.releasedAt,
          ...(blocked.release.skippedCode ? { resumeRefused: blocked.release.skippedCode } : {}) } : {}) };
      await openSessionQuotaAlert(pool, { projectId, sessionId: blocked.sessionId, causeId: blocked.causeId, blockedSince: blocked.blockedSince, openedAt: this.now().toISOString(), details });
    }
  }

  /**
   * A lost Codex child (migration 214). `child_loss_block`: a Session the system did not get going again, opened exactly when the execution-loss
   * notice would go out (session-attention/pump.ts) and resolved when the gate no longer waits on that original; for half an hour from when
   * its opening got through, that notice is not sent to the requirements Session or the Leader. `child_loss`: one record per lost child listing every Turn it cut off, sent once.
   * Both go only to the configured outlet: nothing here writes to a Session, opens a decision request, or asks the owner.
   */
  private async reconcileChildLosses(projectId: string): Promise<void> {
    const { pool } = this.deps;
    const holdMs = this.deps.childLossHoldMs ?? CHILD_LOSS_ALERT_HOLD_MS, now = this.now().toISOString();
    for (const ended of await endedChildLossBlockAlerts(pool, projectId)) {
      const details = { ...ended.details, endedBy: ended.endedBy, ...(ended.gateClosedAt ? { gateClosedAt: ended.gateClosedAt } : {}), ...(ended.endedBy === "closed" ? { gatePhase: "closed" } : {}), ...(ended.actorId ? { releasedBy: ended.actorId } : {}),
        ...(ended.reason ? { releaseReason: ended.reason } : {}) };
      await resolveChildLossBlockAlert(pool, { projectId, alertKey: ended.alertKey, resolvedAt: now, details });
    }
    for (const block of await listChildLossBlocks(pool, projectId, RECOVERABLE_CHILD_LOSSES, holdMs, childLossUndatedHoldMs(holdMs), this.deps.childLossMinAgeMs))
      await openChildLossBlockAlert(pool, { projectId, block, openedAt: now });
    for (const record of await listUnrecordedChildLosses(pool, projectId, holdMs)) await recordChildLoss(pool, { projectId, record, at: now });
  }

  /**
   * What the engine says about itself in a Session: that it does not know the model, that it compacts in circles (runtime/engine-troubles.ts). One
   * alert per episode (key `engine:<kind>:<session>:<ms it began>`), opened when the pump sees it and resolved when it is gone. That is known in the
   * memory of this process only, so what an engine connection before this one said ends without a word that all is well. One that comes and goes
   * between two looks is not reported; nor is a model that was fine for a while between them: while it is unknown again it is the same alert. It goes
   * only to the configured outlet, and stops nothing.
   */
  private async reconcileEngineTroubles(projectId: string): Promise<void> {
    if (!this.deps.engineTroubles) return;
    const { pool } = this.deps, { connectionId, sessions } = this.deps.engineTroubles.now(projectId), at = this.now().toISOString();
    const open = await openEngineTroubleAlerts(pool, projectId);
    if (!open.length && !sessions.length) return;
    const team = await alertableSessions(pool, projectId, [...new Set([...sessions, ...open].map(value => value.sessionId))]);
    const present = sessions.flatMap(({ sessionId, troubles }) => troubles.map(trouble => ({ sessionId, trouble, key: `engine:${trouble.kind}:${sessionId}:${Date.parse(trouble.since)}` })))
      .filter(({ sessionId }) => team.has(sessionId));
    for (const alert of open) {
      const same = alert.details.connectionId === connectionId;
      const other = present.find(({ sessionId, trouble }) => alert.kind === "model_unknown" && sessionId === alert.sessionId && trouble.kind === alert.kind);
      if (present.some(({ key }) => key === alert.alertKey) || same && other && other.trouble.model === alert.details.model) continue;
      const troubleEnded = !team.has(alert.sessionId) ? "closed" : !same ? "forgotten" : other ? "replaced" : "well";
      await resolveEngineTroubleAlert(pool, { projectId, alertKey: alert.alertKey, resolvedAt: at, details: { ...alert.details, troubleEnded } });
    }
    for (const { sessionId, trouble: { kind, since, model, times, percent }, key } of present) {
      const details: AlertDetails = { sessionId, role: team.get(sessionId)!.role, since, ...(model ? { model } : {}), ...(times ? { times, percent: percent! } : {}), connectionId };
      await openEngineTroubleAlert(pool, { projectId, alertKey: key, kind, sessionId, openedAt: at, details });
    }
  }

  /**
   * Stall: no new Run for `stallMinutes`, no Run running now, and work waits that no provider pause explains (a pause explains only the Sessions on that provider). The clock starts at the last Run, or at the last
   * release of a provider pause (work only resumes after it), or at the project's creation. Ordinary message Turns are not Runs and count for nothing here, in either
   * direction: they neither keep a stall from being announced (a periodic request shorter than the time would otherwise silence it for ever) nor end one that was
   * announced (it would send a recovery and then a second alert for the same stillness). A stall ends only when a Run that really STARTED (see STARTED) is created after it
   * began, or when nothing waits any more; a Run stuck in requested or dispatching, an unknown one, or one that failed its start-up checks does not, however often it appears.
   */
  private async reconcileStall(projectId: string, settings: AlertSettings): Promise<void> {
    const { pool } = this.deps;
    const facts = (await pool.query(`SELECT
        GREATEST((SELECT created_at FROM project WHERE project_id=$1),
          COALESCE((SELECT max(created_at) FROM runtime_run WHERE project_id=$1 AND ${STARTED}),'-infinity'),
          COALESCE((SELECT max(released_at) FROM runtime_provider_hold WHERE project_id=$1),'-infinity')) AS quiet_since,
        (SELECT max(created_at) FROM runtime_run WHERE project_id=$1 AND ${STARTED}) AS last_run,
        EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND ${RUNNING}) AS active`, [projectId])).rows[0];
    const open = (await pool.query("SELECT alert_key,opened_at FROM ops_alert WHERE project_id=$1 AND kind='stall' AND state='open'", [projectId])).rows[0];
    if (!open) {
      const quietMs = this.now().getTime() - new Date(facts.quiet_since).getTime();
      if (quietMs < settings.stallMinutes * 60_000 || facts.active) return;
      // A provider pause explains only the work of the Sessions on it; the rest of the organisation is still judged (Task 70da6d67).
      const pending = await this.pending(projectId, true);
      if (pending.ready + pending.queued + pending.awaitingAcceptance === 0) return;
      const pausedSessions = await this.pausedSessions(projectId);
      const details: AlertDetails = { pending, lastRunAt: iso(facts.last_run), stallMinutes: settings.stallMinutes, ...(pausedSessions.length ? { pausedSessions } : {}) };
      await openStallAlert(pool, { projectId, alertKey: `stall:${this.now().toISOString()}`, openedAt: this.now().toISOString(), details });
      return;
    }
    // Over when a Run was created after the stall began, or when nothing waits any more. A pause that opens meanwhile does not end it.
    const newRun = facts.last_run && new Date(facts.last_run).getTime() > new Date(open.opened_at).getTime();
    if (!newRun) {
      // Everything that waits counts here, the paused Sessions' work too: a pause that opens meanwhile explains the stillness, it does not end it.
      const pending = await this.pending(projectId);
      if (pending.ready + pending.queued + pending.awaitingAcceptance > 0) return;
    }
    await resolveOpsAlert(pool, projectId, open.alert_key, this.now().toISOString());
  }

  /**
   * Scheduling stall (Task 70da6d67): the scheduler's own status is `error`, or its last tick is older than the threshold. Read from the scheduling pump's status, not
   * from a schedule, so a stopped scheduler cannot hide itself. A healthy scheduler with nothing due keeps ticking, so "no schedule due" never counts as a stall. One open
   * alert per project (key `scheduling:<time>`); it resolves when the scheduler is healthy again. A disabled or stopped scheduler, or one this instance may not write for, is not a stall.
   */
  private async reconcileScheduling(projectId: string, settings: AlertSettings): Promise<void> {
    const probe = this.deps.scheduling;
    if (!probe) return;
    const { pool } = this.deps;
    const raw = probe.status();
    // A tick in flight reads `running` with its last error cleared, so a slow or stuck failing tick would flip between error and running. While `running`, the
    // last settled result decides (an error stays an error); only a settled idle or no-authority without an error is healthy again.
    if (raw.state !== "running") this.settled = { state: raw.state, lastError: raw.lastError };
    const status = raw.state === "running" && this.settled ? { ...raw, state: this.settled.state, lastError: this.settled.lastError ?? raw.lastError } : raw;
    const unknownRunning = raw.state === "running" && !this.settled; // just started here: nothing known about the last tick yet
    const now = this.now();
    const thresholdMs = settings.schedulingStallMinutes !== undefined ? settings.schedulingStallMinutes * 60_000
      : Math.max(2 * probe.intervalMs, DEFAULT_SCHEDULING_STALL_MINUTES * 60_000);
    const watched = !["disabled", "stopped", "unavailable"].includes(status.state);
    const since = status.lastTickAt ? new Date(status.lastTickAt) : (this.deps.startedAt ?? this.createdAt);
    const stalled = watched && (status.state === "error" || now.getTime() - since.getTime() > thresholdMs);
    const open = (await pool.query("SELECT alert_key FROM ops_alert WHERE project_id=$1 AND kind='scheduling_stall' AND state='open'", [projectId])).rows[0];
    if (stalled && !open) {
      const details: AlertDetails = { schedulingState: status.state, lastError: status.lastError ? redact(status.lastError).slice(0, 200) : null, lastTickAt: status.lastTickAt, thresholdMinutes: Math.round(thresholdMs / 60_000) };
      await openSchedulingStallAlert(pool, { projectId, alertKey: `scheduling:${now.toISOString()}`, openedAt: now.toISOString(), details });
    } else if (!stalled && open && !unknownRunning) {
      await resolveOpsAlert(pool, projectId, open.alert_key, now.toISOString());
    }
  }

  /** Sends what has not got through yet, the opening message first. A failure is recorded and retried later; it changes nothing else. */
  private async deliver(projectId: string, settings: AlertSettings): Promise<void> {
    const { pool } = this.deps;
    const send = this.deps.send ?? ((outlet, message) => sendAlert(outlet, message));
    // A message given up on (all its tries used) is not picked again, so it never keeps newer alerts out of the batch.
    // A lost child's record (`child_loss`) is over when it is written: only its opening message is sent.
    // A kind only a newer version knows is left for that version.
    const rows = (await pool.query(`SELECT * FROM ops_alert WHERE project_id=$1 AND (open_delivered_at IS NULL AND open_attempts<$2
        OR open_delivered_at IS NOT NULL AND state='resolved' AND resolved_delivered_at IS NULL AND resolved_attempts<$2 AND kind<>'child_loss') AND kind=ANY($3) ORDER BY opened_at,alert_key LIMIT 20`,
      [projectId, MAX_DELIVERY_ATTEMPTS, ALERT_KINDS])).rows;
    for (const row of rows) {
      if (!this.deps.canWrite()) return;
      for (const event of ["opened", "resolved"] as const) {
        const done = event === "opened" ? row.open_delivered_at : row.resolved_delivered_at;
        if (done || (event === "resolved" && (row.state !== "resolved" || row.kind === "child_loss"))) continue;
        const attempts: number = event === "opened" ? row.open_attempts : row.resolved_attempts;
        if (attempts >= MAX_DELIVERY_ATTEMPTS) break;
        if (row.last_attempt_at && attempts > 0 && this.now().getTime() - new Date(row.last_attempt_at).getTime() < backoffMs(attempts)) break;
        const message = buildAlert({ projectId, key: row.alert_key, kind: row.kind, event, openedAt: iso(row.opened_at)!, resolvedAt: iso(row.resolved_at), details: row.details });
        const result = await send(settings.outlet, message).catch((error): OutletResult => ({ ok: false, error: `send failed: ${(error as { name?: string })?.name ?? "Error"}` }));
        const column = event === "opened" ? "open" : "resolved";
        const at = this.now().toISOString();
        await recordOpsAlertDeliveryAttempt(pool, { projectId, alertKey: row.alert_key, column, ok: result.ok, error: result.ok ? null : (result.error ?? "failed").slice(0, 200), at });
        if (!result.ok) {
          if (attempts + 1 >= MAX_DELIVERY_ATTEMPTS) this.deps.onGiveUp?.(`Alert ${row.alert_key} (${event}) was not delivered after ${MAX_DELIVERY_ATTEMPTS} tries: ${result.error ?? "failed"}`);
          break; // keep order: the recovery never overtakes an opening message that has not got through
        }
      }
    }
  }
}
