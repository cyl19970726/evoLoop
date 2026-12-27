import { hasDecisionAuthority, principalFromAuthEntry, type Permission, type Principal } from "@evoloop/contracts";
import type { Occurrence, ScheduleDefinition, ScheduleStore } from "@evoloop/contracts/scheduling";
import { SchedulingService } from "@evoloop/core/scheduling";
import { TaskTimingTickPartialError } from "@evoloop/adapter-postgres/task-timing";
import type { AuthConfig } from "../auth.js";

export interface ScheduleGrant {
  projectId: string;
  actorId: string;
  scopeId: string;
  roleId: string;
}
export type TaskTimingGrant = Pick<ScheduleGrant, "projectId" | "actorId" | "roleId">;
/** The credential a schedule or daily-copy grant acts as, with decision authority for that object class. */
export const scheduleGrantCredential = (credentials: AuthConfig, grant: Pick<ScheduleGrant, "projectId" | "actorId">,
  permission: Permission = "management") =>
  credentials.find(item => item.actorId === grant.actorId && hasDecisionAuthority(
    { actorId:item.actorId, projectIds:item.projectIds, permissions:item.permissions,
      ...(item.decisions === undefined ? {} : {decisions:item.decisions}), identityKind:item.identityKind ?? "agent" },
    grant.projectId, permission));

export interface SchedulingPumpOptions {
  store: ScheduleStore;
  taskTiming?: { tick(projectId: string, nowUtc: string, actorId: string, roleId: string, scopeId: string): Promise<{ created: boolean }[]> };
  dispatchDailyTasks?(projectId: string, principal: Principal, roleId: string, scopeId: string, now: string): Promise<void>;
  canWrite(): boolean;
  credentials(): AuthConfig;
  grants(): readonly ScheduleGrant[];
  /** Separate from legacy Schedule grants; never authorizes a Schedule. */
  taskTimingGrants?(): Promise<readonly TaskTimingGrant[]> | readonly TaskTimingGrant[];
  enabled(): boolean;
  /** Scheduled direct dispatch (S1): runs after each grant's tick, also when nothing new was due, so a pending dispatch is always finished. */
  directDispatch?: { process(projectId: string, principal: Principal, now: string): Promise<unknown> };
  now?(): string;
  intervalMs?: number;
  onError?(error: unknown): void;
}

export type PumpState = "stopped" | "idle" | "running" | "disabled" | "unavailable" | "no-authority" | "error";
export interface PumpStatus {
  state: PumpState;
  lastTickAt: string | null;
  lastError: string | null;
  lastCreated: number;
}
export interface PumpTickResult {
  state: "completed" | "disabled" | "unavailable" | "no-authority" | "busy" | "stopped";
  occurrences: Occurrence[];
}

const sameGrant = (a: ScheduleGrant, b: ScheduleGrant): boolean =>
  a.projectId === b.projectId && a.actorId === b.actorId && a.scopeId === b.scopeId && a.roleId === b.roleId;
/** What a round that went wrong is told as: its first error, and before it how many there were, for the log cuts the end off. */
const roundError = (errors: readonly unknown[]): unknown => {
  const first = errors[0]; if (errors.length === 1) return first;
  return new AggregateError(errors, `${errors.length} errors in this round, the first: ${first instanceof Error ? first.message : String(first)}`);
};
const grantKey = (grant: ScheduleGrant): string =>
  `${grant.projectId}\0${grant.actorId}\0${grant.scopeId}\0${grant.roleId}`;

/** A process-local pump. The coordinator lease and scoped PG reservations remain the cross-process gates. */
export class SchedulingPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<PumpTickResult> | null = null;
  private started = false;
  private stopped = false;
  private current: PumpStatus = { state: "idle", lastTickAt: null, lastError: null, lastCreated: 0 };

  constructor(private readonly options: SchedulingPumpOptions) {
    if (options.intervalMs !== undefined && (!Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1000)) {
      throw new RangeError("schedule interval must be at least one second");
    }
  }

  status(): PumpStatus {
    if (this.stopped) return { ...this.current, state: "stopped" };
    if (!this.options.enabled()) return { ...this.current, state: "disabled" };
    if (!this.options.canWrite()) return { ...this.current, state: "unavailable" };
    return { ...this.current };
  }

  /**
   * Ticks once, then keeps ticking. A failed first tick is still thrown, so the caller can report it, but the timer is set
   * anyway: one failure must not leave every schedule idle until the next restart (Task f508a86e, 11-18 to 11-20).
   */
  async start(): Promise<PumpTickResult> {
    if (this.stopped) throw new Error("stopped scheduling pump cannot restart");
    if (this.started) throw new Error("scheduling pump already started");
    this.started = true;
    let result: PumpTickResult | undefined;
    let failure: { error: unknown } | null = null;
    try { result = await this.tickOnce(); }
    catch (error) { failure = { error }; }
    if (this.stopped) return { state: "stopped", occurrences: [] };
    this.timer = setInterval(() => {
      void this.tickOnce().catch(error => {
        if (this.options.onError) this.options.onError(error);
        else console.error("Scheduling tick failed:", error);
      });
    }, this.options.intervalMs ?? 30_000);
    this.timer.unref();
    if (failure) throw failure.error;
    return result!;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.inFlight) await this.inFlight.catch(() => undefined);
    this.current = { ...this.current, state: "stopped" };
  }

  tickOnce(): Promise<PumpTickResult> {
    if (this.stopped) return Promise.resolve({ state: "stopped", occurrences: [] });
    if (this.inFlight) return Promise.resolve({ state: "busy", occurrences: [] });
    const pending = this.runTick();
    this.inFlight = pending;
    void pending.finally(() => { if (this.inFlight === pending) this.inFlight = null; }).catch(() => undefined);
    return pending;
  }

  private principal(grant: ScheduleGrant): Principal | null {
    const credential = scheduleGrantCredential(this.options.credentials(), grant);
    return credential ? principalFromAuthEntry(credential) : null;
  }

  private taskTimingPermitted(grant: TaskTimingGrant): boolean {
    return !this.stopped && this.options.enabled() && this.options.canWrite() &&
      !!scheduleGrantCredential(this.options.credentials(), grant, "task");
  }

  private permitted(grant: ScheduleGrant, definition?: ScheduleDefinition): boolean {
    if (this.stopped || !this.options.enabled() || !this.options.canWrite() || !this.principal(grant)) return false;
    if (!this.options.grants().some(item => sameGrant(item, grant))) return false;
    if (!definition) return true;
    const authority = definition.revision.authorization;
    return definition.projectId === grant.projectId && definition.state === "active" &&
      authority.authorizedBy === grant.actorId && authority.scopeId === grant.scopeId &&
      authority.roleId === grant.roleId &&
      (!authority.expiresAtUtc || Date.parse(this.options.now?.() ?? new Date().toISOString()) < Date.parse(authority.expiresAtUtc));
  }

  /** `made` hears of each occurrence as it is saved: a schedule that fails after it takes nothing of that back. */
  private guardedStore(grant: ScheduleGrant, made: (occurrence: Occurrence) => void): ScheduleStore {
    const store = this.options.store;
    const demand = async (projectId: string, scheduleId: string): Promise<void> => {
      const current = await store.get(projectId, scheduleId);
      if (!current || !this.permitted(grant, current)) throw new Error("schedule authority or coordinator lease was withdrawn");
    };
    return {
      create: definition => store.create(definition),
      get: (projectId, scheduleId) => store.get(projectId, scheduleId),
      listActive: async projectId => (await store.listActive(projectId)).filter(item => this.permitted(grant, item)),
      revise: (definition, expectedVersion) => store.revise(definition, expectedVersion),
      materialize: async (definition, plannedAtUtc, observedAtUtc, state, reason) => {
        await demand(definition.projectId, definition.id);
        const occurrence = await store.materialize(definition, plannedAtUtc, observedAtUtc, state, reason);
        made(occurrence); return occurrence;
      },
      getOccurrence: (projectId, scheduleId, plannedAtUtc) => store.getOccurrence(projectId, scheduleId, plannedAtUtc),
      hasOpenOccurrence: (projectId, scheduleId) => store.hasOpenOccurrence(projectId, scheduleId),
      listQueued: (projectId, scheduleId) => store.listQueued(projectId, scheduleId),
      advanceWatermark: async (projectId, scheduleId, expectedVersion, throughUtc, reason) => {
        await demand(projectId, scheduleId);
        return store.advanceWatermark(projectId, scheduleId, expectedVersion, throughUtc, reason);
      },
    };
  }

  private async runTick(): Promise<PumpTickResult> {
    const empty = (state: PumpTickResult["state"]): PumpTickResult => ({ state, occurrences: [] });
    if (!this.options.enabled()) { this.current = { ...this.current, state: "disabled" }; return empty("disabled"); }
    if (!this.options.canWrite()) { this.current = { ...this.current, state: "unavailable" }; return empty("unavailable"); }
    this.current = { ...this.current, state: "running", lastError: null };
    const now = this.options.now?.() ?? new Date().toISOString();
    const occurrences: Occurrence[] = [], errors: unknown[] = [];
    let taskCopies = 0, authorized = true;
    // One step that fails is kept for the end of the round and holds nothing else up: not the rest of its own grant, nor the grants after it.
    const step = async (run: () => Promise<unknown>) => { try { await run(); } catch (error) { errors.push(error); } };
    const processTiming = async (grant: ScheduleGrant) => {
      const copied = (slots: readonly { created: boolean }[]) => { taskCopies += slots.filter(item => item.created).length; };
      await step(async () => {
        try { copied(await this.options.taskTiming!.tick(grant.projectId, now, grant.actorId, grant.roleId, grant.scopeId)); }
        catch (error) { if (error instanceof TaskTimingTickPartialError) copied(error.completed); throw error; }
      });
      // One series can fail after others have committed. Those due slots must still reach their lines.
      await step(async () => {
        const principal = this.principal(grant);
        if (principal && !this.stopped && this.options.canWrite() && this.options.enabled())
          await this.options.dispatchDailyTasks?.(grant.projectId, principal, grant.roleId, grant.scopeId, now);
      });
    };
    await step(async () => {
      if (!Number.isFinite(Date.parse(now))) throw new Error("invalid schedule clock");
      const grants = [...new Map(this.options.grants().map(grant => [grantKey(grant), grant])).values()];
      const valid = grants.filter(grant => this.permitted(grant));
      const taskTimingGrants = await this.options.taskTimingGrants?.() ?? [];
      const validTiming = [...new Map(taskTimingGrants.map(grant =>
        [`${grant.projectId}\0${grant.actorId}\0${grant.roleId}`, grant])).values()]
        .filter(grant => this.taskTimingPermitted(grant));
      if (!valid.length && !validTiming.length) { authorized = false; return; }
      for (const grant of valid) {
        if (!this.permitted(grant)) continue;
        const principal = this.principal(grant);
        if (!principal) continue;
        const service = new SchedulingService(this.guardedStore(grant, occurrence => { occurrences.push(occurrence); }));
        await step(() => service.tick(principal, grant.projectId, now, [grant.scopeId]));
        if (this.options.directDispatch && this.permitted(grant)) await step(() => this.options.directDispatch!.process(grant.projectId, principal, now));
        if (this.options.taskTiming && this.permitted(grant))
          await processTiming(grant);
      }
      for (const grant of validTiming) await step(async () => {
        if (!this.options.taskTiming || !this.taskTimingPermitted(grant)) return;
        const current = await this.options.taskTimingGrants?.() ?? [];
        if (!current.some(item => item.projectId === grant.projectId &&
          item.actorId === grant.actorId && item.roleId === grant.roleId)) return;
        await processTiming({ ...grant, scopeId: "task-timing:*" });
      });
    });
    const lastCreated = occurrences.filter(item => item.state === "created").length + taskCopies;
    if (errors.length) {
      const error = roundError(errors);
      this.current = { state: "error", lastTickAt: now, lastError: error instanceof Error ? error.message : String(error), lastCreated };
      throw error;
    }
    this.current = { state: authorized ? "idle" : "no-authority", lastTickAt: now, lastError: null, lastCreated };
    return authorized ? { state: "completed", occurrences } : empty("no-authority");
  }
}
