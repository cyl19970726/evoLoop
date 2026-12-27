import { createHash } from "node:crypto";
import { hasDecisionAuthority, isProjectMember, type Principal } from "@evoloop/contracts";
import type { CapabilityVerdict } from "@evoloop/contracts/capabilities";
import type { SessionLineEntry } from "@evoloop/contracts/session-line";
import { isPassingWait, waitCodeOf } from "@evoloop/contracts/session-messages";
import { DomainError } from "@evoloop/contracts/ports";
import { IMPROVEMENT_METHOD, type WorkflowService } from "@evoloop/core";
import { ConfigurationSectionClosed } from "../configuration-sections.js";
import { confirmationRequest, runInstruction, type ReworkSource } from "./dispatch-text.js";

const terminalRun = new Set(["completed", "failed", "interrupted"]);
/**
 * Waiting is not a failure: a refusal with one of these codes only means the Session or Task is not free yet. A blocked recovery gate
 * (RECOVERY_BLOCKED) is not here: it does not clear by itself, so the entry is suspended at once with that reason instead of retrying.
 */
const transient = new Set(["SESSION_BUSY", "SESSION_MESSAGE_BUSY", "VERSION_CONFLICT"]);
/** A retry is bounded: after this many retries of one step the entry is suspended with the last refusal as its reason. */
export const DEFAULT_MAX_STEP_RETRIES = 5;
/** Retries back off (base, 2x, 4x, … up to the ceiling) so a refusal that lasts is not written again every poll. */
export const DEFAULT_RETRY_BACKOFF_BASE_MS = 2000;
export const RETRY_BACKOFF_CEILING_MS = 60 * 1000;
const startReason = (entryId: string) => `Session line: started after the Session's execution confirmation (entry ${entryId})`;
const reassignReason = (entryId: string) => `Session line: assigned on the started revision (entry ${entryId})`;
const failedMessage = new Set(["failed", "cancelled", "unknown", "manual_pending"]);
/** How long the Session may take to answer once the confirmation request has reached it (counted from delivery). */
export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 60 * 60 * 1000;
/**
 * How long the request may wait undelivered behind the Session's other input before the entry is suspended: counted from entering the confirm
 * step, without the time its provider was paused or the instance wound down.
 */
export const DEFAULT_CONFIRMATION_DELIVERY_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** A stable UUID for one purpose, so a replayed step carries the same operation id. */
export function lineIntentId(...parts: string[]): string {
  const h = createHash("sha256").update(parts.join("\0")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** The four commands an entry may run itself, fixed by the entry, its attempt and its retry count. */
function operations(entryId: string, attempt: number, stepTry: number) {
  const g = [entryId, String(attempt), String(stepTry)];
  return { assignOperationId: lineIntentId("assign", ...g), startOperationId: lineIntentId("start", ...g),
    reassignOperationId: lineIntentId("reassign", ...g), reserveOperationId: lineIntentId("reserve", ...g) };
}

export interface SessionLinePumpDeps {
  workflow: WorkflowService;
  credentials(): Promise<Principal[]>;
  enabled(): Promise<boolean>;
  canWrite(): boolean;
  pollIntervalMs: number;
  /** `projectId` is absent only when the round failed before it reached a project. */
  onError(error: unknown, projectId?: string): void;
  /**
   * The Session's own business identity (the recipient of its assignments), null when none is configured, or `{ unresolved }` with
   * the reason when it cannot be told from the configuration (for example several Sessions share its Role).
   */
  recipientActorId(projectId: string, sessionId: string): Promise<string | null | { unresolved: string }>;
  messageBusy?(projectId: string, sessionId: string): Promise<boolean>;
  /** The entry's turn has come: was its Session seen to have what the Task needs? What is not settled is tried now, outside the Session. */
  capability?(projectId: string, sessionId: string, taskId: string, actorId: string): Promise<CapabilityVerdict | null>;
  /** How long the Session may take to answer the execution confirmation before the entry is suspended. */
  confirmationTimeoutMs?: number;
  /** Longest the request may stay undelivered (queued behind the Session's other input) before the entry is suspended (default 6 hours). */
  confirmationDeliveryTimeoutMs?: number;
  now?(): number;
  /** Most retries of one step before the entry is suspended (default {@link DEFAULT_MAX_STEP_RETRIES}). */
  maxStepRetries?: number;
  /** Wait before retry n (1-based); default doubles from {@link DEFAULT_RETRY_BACKOFF_BASE_MS} up to a minute. 0 retries at the next poll. */
  retryBackoffMs?(stepTry: number): number;
}

/** How often an entry that stopped for a missing ability is looked at again. */
const LACKING_RECHECK_MS = 60_000;

type Outcome = { kind: "ok" } | { kind: "wait" } | { kind: "stop" };

/**
 * Drives each Session line (DEC-045 Q1): when the Session is free, the first waiting entry is assigned, the Session is asked for its
 * execution confirmation, and once it confirms the Task starts and the Run is reserved. A Run's end frees the Session for the next entry.
 * Every step is an ordinary command with an operation id fixed by the entry, the attempt and the retry count; a restart replays
 * safely, and a step that was only refused because the Session is busy is retried under fresh ids (a refusal is journalled).
 */
export class SessionLinePump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private readonly lackingSeen = new Map<string, number>();
  constructor(private readonly deps: SessionLinePumpDeps) {}
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.deps.pollIntervalMs);
    this.timer.unref(); void this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async scan(): Promise<void> {
    if (!this.deps.canWrite() || !await this.deps.enabled()) return;
    const credentials = await this.deps.credentials();
    for (const projectId of new Set(credentials.flatMap(p => p.projectIds))) {
      if (!this.deps.canWrite()) return;
      const reader = credentials.find(p => isProjectMember(p, projectId));
      if (!reader) continue;
      // A project that cannot be read (the identity file may name one that does not exist) does not stop the projects after it.
      try {
        for (const line of await this.deps.workflow.listSessionLines(reader, projectId)) {
          const controller = credentials.find(p => p.actorId === line.controllerActorId &&
            hasDecisionAuthority(p, projectId, "management"));
          if (!controller) continue;
          try { await this.advance(projectId, line.sessionId, controller); } catch (error) { this.deps.onError(error, projectId); }
        }
      } catch (error) { this.deps.onError(error, projectId); }
    }
  }
  async advance(projectId: string, sessionId: string, lead: Principal): Promise<void> {
    const wf = this.deps.workflow;
    // Only what is still to be acted on: finished (started with its Run end recorded, or withdrawn) entries are never read.
    const entries = await wf.listUnfinishedSessionLineEntries(lead, projectId, sessionId);
    // An entry whose Run ended is recorded once, so the event stream shows when the Session became free for the next one.
    for (const entry of entries.filter(e => e.state === "started" && !e.runEndedAt && e.runId)) {
      const run = (await wf.listRuntimeRuns(lead, projectId, entry.taskId)).find(r => r.id === entry.runId);
      if (run && terminalRun.has(run.state))
        await wf.execute(lead, { type: "line.runEnded", projectId, operationId: lineIntentId("runEnded", entry.id, String(entry.version)),
          entryId: entry.id, expectedVersion: entry.version, runState: run.state as "completed" | "failed" | "interrupted" });
    }
    const live = entries.filter(e => e.state === "queued" || e.state === "suspended" || e.state === "starting");
    await this.bringBack(projectId, live, lead);
    const starting = live.find(entry => entry.state === "starting");
    if (starting) return this.drive(projectId, starting, lead);
    const queued = live.filter(entry => entry.state === "queued");
    if (!queued.length || !await this.sessionFree(projectId, sessionId, lead)) return;
    // The first whose needs are met. One that lacks something is suspended, one being tried holds its place, and one that cannot be tried
    // just now lets those behind it go first.
    const past: string[] = [];
    let head: SessionLineEntry | undefined;
    for (const entry of queued) {
      if (await wf.hasOlderQueuedMessage(lead, projectId, sessionId, entry.appendedAt)) return;
      const verdict = await this.deps.capability?.(projectId, sessionId, entry.taskId, lead.actorId);
      if (verdict?.state === "lacks") return void await this.suspend(projectId, entry, lead, "CAPABILITY_LACKING", verdict.words);
      if (verdict?.state !== "open") { head = entry; break; }
      if (!verdict.later || past.length === 50) return;
      past.push(entry.id);
    }
    if (!head) return;
    const attempt = head.attempt + 1;
    let result;
    try {
      result = await wf.execute(lead, { type: "line.begin", projectId, operationId: lineIntentId("begin", head.id, String(attempt), String(head.version), ...past),
        entryId: head.id, expectedVersion: head.version, ...operations(head.id, attempt, 0), messageId: lineIntentId("message", head.id, String(attempt)) });
    } catch (error) {
      // A held provider starts nothing; nothing was saved, so the head is simply tried again after the release.
      if ((error as { code?: string }).code === "PROVIDER_HELD") return;
      throw error;
    }
    if (result.status === "rejected" && !["VERSION_CONFLICT", "SESSION_BUSY", "LINE_BUSY", "NOT_AT_HEAD"].includes(result.code))
      this.deps.onError(new DomainError(result.code, `session line begin ${result.code}`), projectId);
  }
  /**
   * What stopped because its Session lacked something goes on by itself once that is no longer so: found on another try (a "lacks" may have been
   * another model's answer, so it is tried again when it no longer counts), put right, or not needed any more. It keeps its place in the line.
   */
  private async bringBack(projectId: string, live: SessionLineEntry[], lead: Principal): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    for (const entry of live.filter(item => item.state === "suspended" && /^CAPABILITY_(LACKING|UNTRIED):/.test(item.suspendReason ?? ""))) {
      if (!this.deps.capability || now - (this.lackingSeen.get(entry.id) ?? -Infinity) < LACKING_RECHECK_MS) continue;
      this.lackingSeen.set(entry.id, now);
      const verdict = await this.deps.capability(projectId, entry.sessionId, entry.taskId, lead.actorId);
      if (verdict && verdict.state !== "ready") continue;
      this.lackingSeen.delete(entry.id);
      const result = await this.deps.workflow.execute(lead, { type: "line.resume", projectId, operationId: lineIntentId("resume-capable", entry.id, String(entry.version)),
        entryId: entry.id, expectedVersion: entry.version, reason: verdict ? "试过了，要的能力都有" : "这份活现在不要能力了" });
      if (result.status === "rejected" && result.code !== "VERSION_CONFLICT") this.deps.onError(new DomainError(result.code, `session line resume ${result.code}`), projectId);
    }
  }
  private async sessionFree(projectId: string, sessionId: string, lead: Principal): Promise<boolean> {
    if (await this.deps.workflow.sessionHasLiveRun(lead, projectId, sessionId)) return false;
    return !(await this.deps.messageBusy?.(projectId, sessionId));
  }
  private async suspend(projectId: string, entry: SessionLineEntry, lead: Principal, code: string, reason: string): Promise<Outcome> {
    await this.deps.workflow.execute(lead, { type: "line.suspend", projectId,
      operationId: lineIntentId("suspend", entry.id, String(entry.attempt), String(entry.version)),
      entryId: entry.id, expectedVersion: entry.version, code, reason: reason.slice(0, 3900) || code });
    return { kind: "stop" };
  }
  /** Register fresh operation ids for the same step after a refusal that only meant "wait". */
  private async retry(projectId: string, entry: SessionLineEntry, lead: Principal, code: string, message: string): Promise<Outcome> {
    // The cap is checked before another retry is written: the entry stops with the refusal that kept coming back, as an immediate event.
    if (entry.stepTry >= (this.deps.maxStepRetries ?? DEFAULT_MAX_STEP_RETRIES))
      return this.suspend(projectId, entry, lead, "RETRY_LIMIT", `${entry.step} was refused ${entry.stepTry + 1} times, last ${code}: ${message}`);
    await this.deps.workflow.execute(lead, { type: "line.retry", projectId,
      operationId: lineIntentId("retry", entry.id, String(entry.attempt), String(entry.stepTry), String(entry.version)),
      entryId: entry.id, expectedVersion: entry.version, ...operations(entry.id, entry.attempt, entry.stepTry + 1) });
    return { kind: "wait" };
  }
  /**
   * Whether the Task's current revision is no longer the one the Session confirmed. The revision the line's own task.start made
   * (recognised by its reason) is the confirmed one, started; once the line has assigned the Task on that revision, only a later revision counts.
   */
  private async confirmationStale(projectId: string, entry: SessionLineEntry, lead: Principal, revisionId: string, revisionReason: string, state: string): Promise<boolean> {
    const wf = this.deps.workflow;
    const assignment = await wf.getTaskAssignment(lead, projectId, entry.taskId);
    // The line's reassignment on the started revision opens a new assignment version, which has no confirmation of its own: the check
    // had passed before it was made, so what remains to see is whether the Task was revised after it.
    if (assignment && assignment.state !== "released" && assignment.reason === reassignReason(entry.id)) return assignment.taskRevisionId !== revisionId;
    const confirmation = assignment ? await wf.getAssignmentConfirmation(lead, projectId, entry.taskId, assignment.version) : null;
    if (!(assignment?.state === "accepted" && confirmation?.verdict === "confirm")) return true;
    if (confirmation.expectedRevisionId === revisionId) return false;
    if (state !== "in_progress" || revisionReason !== startReason(entry.id)) return true;
    const current = (await wf.listTaskRevisions(lead, projectId, entry.taskId)).map(item => item.revision).find(item => item.id === revisionId);
    const before = (await wf.listTaskRevisions(lead, projectId, entry.taskId)).map(item => item.revision)
      .filter(item => current && item.version < current.version).sort((x, y) => y.version - x.version)[0];
    return before?.id !== confirmation.expectedRevisionId;
  }
  private async drive(projectId: string, entry: SessionLineEntry, lead: Principal): Promise<void> {
    const wf = this.deps.workflow;
    // Run a step as an ordinary command. A refusal that only means "wait" is retried under fresh ids; any other one suspends the entry.
    const step = async (command: Parameters<WorkflowService["execute"]>[1]): Promise<Outcome> => {
      let code: string, message: string;
      try {
        const result = await wf.execute(lead, command, [], command.type === "session.message.post" ? entry.id : undefined);
        if (result.status !== "rejected") return { kind: "ok" };
        code = result.code; message = result.message ?? result.code;
      } catch (error) {
        // Who may do it cannot be read: that refuses nothing. Nothing was saved, and the same step is done again on the next round.
        if (error instanceof ConfigurationSectionClosed) throw error;
        code = (error as { code?: string }).code ?? "STEP_FAILED"; message = error instanceof Error ? error.message : code;
      }
      // A held provider is a wait, not a failure of the step: no retry is written and the entry is not suspended.
      if (code === "PROVIDER_HELD" || code === "CAPABILITY_UNTRIED") return { kind: "wait" };
      return transient.has(code) ? this.retry(projectId, entry, lead, code, message) : this.suspend(projectId, entry, lead, code, message);
    };
    // A retried step waits out its backoff first; the confirmation wait has its own timeout.
    if (entry.stepTry > 0 && entry.step !== "confirm") {
      const backoff = this.deps.retryBackoffMs?.(entry.stepTry) ??
        Math.min(DEFAULT_RETRY_BACKOFF_BASE_MS * 2 ** (entry.stepTry - 1), RETRY_BACKOFF_CEILING_MS);
      if ((this.deps.now?.() ?? Date.now()) - Date.parse(entry.updatedAt) < backoff) return;
    }
    const detail = await wf.getTask(lead, projectId, entry.taskId);
    const task = detail.task;
    // A rework entry carries the delivery and observation that sent the Task back; the texts to the Session quote them.
    const rework = async (d: typeof detail): Promise<ReworkSource | null> => {
      if (entry.source !== "rework" || !entry.reworkDeliveryId) return null;
      if (entry.reworkLiveUseId) return { deliveryId: entry.reworkDeliveryId, observationId: null, observation: null,
        liveUse: { id: entry.reworkLiveUseId, record: d.completion?.liveUse?.records.find(item => item.id === entry.reworkLiveUseId) ?? null,
          takeOut: d.revision.method === IMPROVEMENT_METHOD && await wf.improvementOn(projectId) } };
      return entry.reworkObservationId ? { deliveryId: entry.reworkDeliveryId, observationId: entry.reworkObservationId,
        observation: d.observations?.find(o => o.id === entry.reworkObservationId) ?? null } : null;
    };
    const recipient = async () => {
      const actor = await this.deps.recipientActorId(projectId, entry.sessionId);
      return entry.pinnedActorId && actor !== entry.pinnedActorId
        ? { unresolved: "The named recipient changed. Review this Task before redispatch." } : actor;
    };
    if (entry.pinnedActorId && await recipient() !== entry.pinnedActorId) {
      await this.suspend(projectId, entry, lead, "TEAM_BINDING_CHANGED", "The named recipient no longer signs for this Session");
      return;
    }
    const noRecipient = (reason = `Session ${entry.sessionId} has no configured business identity`) =>
      this.suspend(projectId, entry, lead, "RECIPIENT_UNAVAILABLE", reason);
    const set = async (opId: string, reason: string, current: typeof task): Promise<Outcome> => {
      const found = await recipient();
      // Unresolved: the entry is suspended with the reason before any assignment, confirmation request or Run exists.
      if (!found) return noRecipient();
      if (typeof found === "object") return noRecipient(found.unresolved);
      const actor = found;
      const assignment = await wf.getTaskAssignment(lead, projectId, entry.taskId);
      return step({ type: "task.assignment.set", projectId, operationId: opId, taskId: entry.taskId, expectedTaskVersion: current.version,
        target: { kind: "owned", sessionId: entry.sessionId }, recipientActorId: actor, expectedVersion: assignment?.version ?? 0, reason });
    };
    const fresh = (a: Awaited<ReturnType<WorkflowService["getTaskAssignment"]>>, revisionId: string) =>
      !!a && a.state !== "released" && a.target.kind === "owned" && a.target.sessionId === entry.sessionId && a.taskRevisionId === revisionId;

    // The engine, the model or the Role's skills may have changed since the entry began: then it is tried again before the Session gets the work.
    if (entry.step !== "confirm" && !(await wf.listRuntimeRuns(lead, projectId, entry.taskId)).some(r => r.id === lineIntentId("run", entry.id, String(entry.attempt)))) {
      const verdict = await this.deps.capability?.(projectId, entry.sessionId, entry.taskId, lead.actorId);
      // Being tried, it is waited for. When that failed and the next try is not due, it steps aside, or everything behind it would wait too.
      if (verdict?.state === "open") return verdict.stuck ? void await this.suspend(projectId, entry, lead, "CAPABILITY_UNTRIED", verdict.words) : undefined;
      if (verdict?.state === "lacks") return void await this.suspend(projectId, entry, lead, "CAPABILITY_LACKING", verdict.words);
    }

    if (entry.step === "assign") {
      // Replays look first, so a step that already took effect is never sent again under changed parameters.
      if (!fresh(await wf.getTaskAssignment(lead, projectId, entry.taskId), task.currentRevisionId)) {
        const done = await set(entry.assignOperationId!, `Session line: execution confirmation requested (entry ${entry.id})`, task);
        if (done.kind !== "ok") return;
      }
      const assigned = await wf.getTaskAssignment(lead, projectId, entry.taskId);
      if (!await wf.getSessionMessageRecord(lead, projectId, entry.messageId!)) {
        const posted = await step({ type: "session.message.post", projectId, operationId: lineIntentId("message-op", entry.id, String(entry.attempt), String(entry.stepTry)),
          messageId: entry.messageId!, target: { kind: "owned", sessionId: entry.sessionId }, context: { taskId: entry.taskId, taskRevisionId: task.currentRevisionId },
          content: confirmationRequest(task.title, projectId, task.id, task.version, assigned?.version ?? 1, await rework(detail)) });
        if (posted.kind !== "ok") return;
      }
      await step({ type: "line.advance", projectId, operationId: lineIntentId("advance-confirm", entry.id, String(entry.attempt), String(entry.version)),
        entryId: entry.id, expectedVersion: entry.version, to: "confirm" });
      return;
    }
    if (entry.step === "confirm") {
      const message = await wf.getSessionMessageRecord(lead, projectId, entry.messageId!);
      if (!message) return void await this.suspend(projectId, entry, lead, "MESSAGE_MISSING", "the confirmation request was never recorded");
      // These reasons clear without the line, so the entry keeps waiting: one that passes by itself, such as a release (`isPassingWait`), the
      // provider had no room and the same message is sent again at its retry time (RATE_LIMITED), or the Session is stopped or recovering
      // and the request goes out when it is released (RECOVERY_BLOCKED).
      const parked = isPassingWait(message.blockedReason) || /^(RATE_LIMITED|RECOVERY_BLOCKED)\b/.test(message.blockedReason ?? "");
      if (failedMessage.has(message.state) || (message.blockedReason && !parked))
        return void await this.suspend(projectId, entry, lead, "MESSAGE_UNDELIVERED", `the confirmation request ${message.state}${message.blockedReason ? `: ${message.blockedReason}` : ""}`);
      const assignment = await wf.getTaskAssignment(lead, projectId, entry.taskId);
      const confirmation = assignment ? await wf.getAssignmentConfirmation(lead, projectId, entry.taskId, assignment.version) : null;
      if (!assignment || !confirmation) {
        const now = this.deps.now?.() ?? Date.now();
        if (message.state === "queued") {
          // Not delivered yet: the Session cannot answer a request it has not been given, so the answer period is not running.
          const limit = this.deps.confirmationDeliveryTimeoutMs ?? DEFAULT_CONFIRMATION_DELIVERY_TIMEOUT_MS;
          const waited = now - Date.parse(entry.updatedAt);
          if (waited <= limit) return;
          // While the provider was paused (a spent quota lasts hours or days) or the instance wound down, nothing could reach the Session: that
          // time does not count.
          if (waited - await wf.sessionPausedMs(lead, projectId, entry.sessionId, entry.updatedAt, new Date(now).toISOString()) <= limit) return;
          // What does not count is not what used up the time, though the message may still say so.
          const code = waitCodeOf(message.blockedReason);
          if (!message.blockedReason || ["SESSION_BUSY", "SESSION_INPUT_BUSY", "PROVIDER_HELD", "DRAINING"].includes(code ?? ""))
            await this.suspend(projectId, entry, lead, "CONFIRMATION_NOT_DELIVERED", "the confirmation request stayed undelivered behind the Session's other input");
          else await this.suspend(projectId, entry, lead, "MESSAGE_UNDELIVERED", `the confirmation request waited too long: ${message.blockedReason}`);
        } else {
          // Delivered: the answer period starts when the request left the queue (the message's last update), never before the confirm step began.
          const waited = now - Math.max(Date.parse(entry.updatedAt), Date.parse(message.updatedAt));
          if (waited > (this.deps.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS))
            await this.suspend(projectId, entry, lead, "CONFIRMATION_TIMEOUT", "the Session did not answer the execution confirmation in time");
        }
        return; // still waiting for the Session
      }
      if (confirmation.verdict === "return")
        await step({ type: "line.withdrawReturned", projectId, operationId: lineIntentId("returned", entry.id, String(entry.attempt), String(entry.version)),
          entryId: entry.id, expectedVersion: entry.version, reason: `the Session returned the Task: ${confirmation.missing.join("; ")}`.slice(0, 3900) });
      else if (assignment.state === "accepted")
        await step({ type: "line.advance", projectId, operationId: lineIntentId("advance-start", entry.id, String(entry.attempt), String(entry.version)),
          entryId: entry.id, expectedVersion: entry.version, to: "start" });
      return;
    }
    // step "start": start the Task on its fixed basis, assign it on the started revision, then reserve an ordinary Run.
    const runId = lineIntentId("run", entry.id, String(entry.attempt));
    // The Run may already exist (the reply was lost, or the entry changed in between): record it instead of reserving another.
    if ((await wf.listRuntimeRuns(lead, projectId, entry.taskId)).some(r => r.id === runId)) {
      await step({ type: "line.started", projectId, operationId: lineIntentId("started", entry.id, String(entry.attempt), String(entry.version)),
        entryId: entry.id, expectedVersion: entry.version, runId });
      return;
    }
    if (!await this.sessionFree(projectId, entry.sessionId, lead)) return;
    let current = task;
    // The confirmation covers one revision, whether or not the Task has started; if it moved on since, the Session must confirm again.
    if (await this.confirmationStale(projectId, entry, lead, detail.revision.id, detail.revision.reason, current.state))
      return void await this.suspend(projectId, entry, lead, "CONFIRMATION_STALE", "the Task changed after the Session confirmed it; resume the entry to ask again");
    if (current.state !== "in_progress") {
      const started = await step({ type: "task.start", projectId, operationId: entry.startOperationId!, taskId: entry.taskId, expectedVersion: current.version,
        reason: startReason(entry.id) });
      if (started.kind !== "ok") return;
      current = (await wf.getTask(lead, projectId, entry.taskId)).task;
    }
    if (!fresh(await wf.getTaskAssignment(lead, projectId, entry.taskId), current.currentRevisionId)) {
      const done = await set(entry.reassignOperationId!, reassignReason(entry.id), current);
      if (done.kind !== "ok") return;
      current = (await wf.getTask(lead, projectId, entry.taskId)).task;
    }
    const reserved = await step({ type: "runtime.run.reserve", projectId, operationId: entry.reserveOperationId!, runId, taskId: entry.taskId,
      sessionId: entry.sessionId, expectedVersion: current.version,
      input: runInstruction(current.title, projectId, current.id, await rework(await wf.getTask(lead, projectId, entry.taskId))) });
    if (reserved.kind !== "ok") return;
    await step({ type: "line.started", projectId, operationId: lineIntentId("started", entry.id, String(entry.attempt), String(entry.version)),
      entryId: entry.id, expectedVersion: entry.version, runId });
  }
}
