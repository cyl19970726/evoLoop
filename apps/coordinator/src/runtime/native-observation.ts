import type { RuntimeEvent, RuntimePort, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { NativeObservationRecord } from "@evoloop/contracts/native-observation";
import { NativeObservationService, reduceNativeObservation } from "@evoloop/core/native-observation";

type ObservableRuntime = RuntimePort & { onDisconnect(listener: (reason: string) => void): () => void };
type Entry = { value: NativeObservationRecord; sequence: number; dirty: boolean; lastNonIdleStatusAt: string | null };
type PendingUsage = { sequence: number; value: NonNullable<NativeObservationRecord["usage"]> };
export type NativeObservationView = Omit<NativeObservationRecord, "connectionId" | "diff"> & {
  diff: (NonNullable<NativeObservationRecord["diff"]> & { contentProtected?: boolean }) | null;
};
/** HTTP read projection only; the bridge and durable record keep their original content. */
export function publicNativeObservationView(view: NativeObservationView | null,
  allowRawReview: boolean): NativeObservationView | null {
  if (!view || !view.diff || allowRawReview) return view;
  return { ...view, diff: { ...view.diff, text: "",
    contentProtected: view.diff.contentProtected === true || view.diff.text.length > 0 } };
}
const keyOf = (projectId: string, sessionId: string) => `${projectId}:${sessionId}`;

/** Current-state coalescing inside the existing runner; no native history mirror or independent timer. */
export class NativeObservationBridge {
  private runtime: ObservableRuntime | null = null;
  private connectionId: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private disconnect: (() => void) | null = null;
  private entries = new Map<string, Entry>();
  // Current-state coalescing keeps the last projection, but every usage reading
  // must reach the ledger in order: a reset followed by more requests cannot be
  // reconstructed from only the final `last`.
  private usage = new Map<string, PendingUsage[]>();
  private errors = new Set<string>();
  /** What started their Turn could not be read; the next round reads it again. Apart from `errors`, which only a new save settles. */
  private unread = new Set<string>();
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly deps: { service: NativeObservationService; canWrite(): boolean;
    /** True as soon as this service may write; false when it will not any more (it stops). */
    whenWritable(): Promise<boolean>;
    projects(): Promise<string[]>; session(projectId: string, sessionId: string): Promise<RuntimeSessionRecord | null>; now(): string }) {}

  attach(runtime: ObservableRuntime): void {
    this.detach(); this.runtime = runtime; this.entries.clear(); this.usage.clear(); this.errors.clear(); this.unread.clear(); this.connectionId = null;
    this.unsubscribe = runtime.onEvent(event => this.observe(runtime, event));
    this.disconnect = runtime.onDisconnect(() => {
      const connectionId = this.connectionId;
      if (runtime !== this.runtime || !connectionId) return;
      this.connectionId = null;
      // Persist the last bounded facts before marking the connection stale. Serialize behind any in-flight flush.
      this.enqueue(async () => {
        for (const entry of this.entries.values()) {
          if (entry.value.connectionId !== connectionId || !entry.dirty) continue;
          const value = { ...entry.value, freshness: "stale" as const, staleReason: "disconnected" };
          if (!await this.kept(() => this.saveWithUsage(entry, value))) this.errors.add(keyOf(value.projectId, value.sessionId));
        }
        for (const projectId of await this.deps.projects())
          await this.kept(() => this.deps.service.staleConnection(projectId, connectionId, "disconnected"));
      });
    });
  }
  async opened(): Promise<void> {
    const connectionId = this.runtime?.nativeInputConnectionId?.();
    if (!connectionId) return;
    await this.drain();
    // Listened to from here on, also while nothing can be saved: what it says meanwhile is kept like everything else.
    this.connectionId = connectionId;
    if (!await this.deps.whenWritable()) return;
    for (const projectId of await this.deps.projects()) {
      // Gone while that was waited for: what the next connection says is not to be called stale in the name of this one.
      if (this.connectionId !== connectionId) return;
      await this.deps.service.invalidateConnections(projectId, connectionId);
    }
  }
  /**
   * Does what cannot be done later, because the connection it is about is gone: waits until this service may write, and tries again when the
   * database went away on the way. False when it did not work or the service stops.
   */
  private async kept(work: () => Promise<unknown>): Promise<boolean> {
    for (let failed = 0; failed < 2;) {
      if (!await this.deps.whenWritable()) return false;
      try { await work(); return true; }
      // The writer's lock went with the same database: that is not the work's fault, and is waited for.
      catch { if (this.deps.canWrite()) failed++; }
    }
    return false;
  }
  private observe(runtime: ObservableRuntime, event: RuntimeEvent): void {
    // Kept in memory whether or not it can be saved now: the Turn goes on, and what is missed here is not said again.
    if (runtime !== this.runtime || !event.projectId || !event.sessionId || !event.threadId) return;
    const connectionId = runtime.nativeInputConnectionId?.();
    if (!connectionId || connectionId !== this.connectionId) return;
    const key = keyOf(event.projectId, event.sessionId), prior = this.entries.get(key);
    try {
      const value = reduceNativeObservation(prior?.value ?? null, { projectId: event.projectId, sessionId: event.sessionId,
        threadId: event.threadId, connectionId, method: event.method, params: event.params, observedAt: this.deps.now() });
      if (value) {
        const sequence = (prior?.sequence ?? 0) + 1;
        if (event.method === "thread/tokenUsage/updated" && value.usage)
          this.usage.set(key, [...(this.usage.get(key) ?? []), { sequence, value: value.usage }]);
        // A later idle notification cannot validate a history read that crossed a non-idle state.
        const lastNonIdleStatusAt = event.method === "thread/status/changed" && value.status !== null && value.status !== "idle"
          ? value.lastEventAt : prior?.value.connectionId === connectionId ? prior.lastNonIdleStatusAt : null;
        this.entries.set(key, { value, sequence, dirty: true, lastNonIdleStatusAt });
      }
    } catch { this.errors.add(key); }
  }
  private enqueue(work: () => Promise<void>): void {
    this.writes = this.writes.then(work).catch(() => {
      for (const key of this.entries.keys()) this.errors.add(key);
    });
  }
  private async saveWithUsage(entry: Entry, value = entry.value): Promise<void> {
    const sequence = entry.sequence, key = keyOf(value.projectId, value.sessionId);
    const pending = [...(this.usage.get(key) ?? [])];
    const appliedThrough = pending.at(-1)?.sequence ?? 0;
    const saved = await this.deps.service.apply(value, pending.map(item => item.value));
    const remaining = (this.usage.get(key) ?? []).filter(item => item.sequence > appliedThrough);
    if (remaining.length) this.usage.set(key, remaining); else this.usage.delete(key);
    const current = this.entries.get(key);
    if (current === entry && current.sequence === sequence) { current.value = saved; current.dirty = false; }
    this.errors.delete(key);
  }
  async pump(projectId: string, sessions: RuntimeSessionRecord[]): Promise<void> {
    if (!this.connectionId || !this.deps.canWrite()) return;
    const connectionId = this.connectionId;
    this.enqueue(async () => {
      if (!this.deps.canWrite()) return;
      const ready = new Set(sessions.filter(session => session.state === "ready").map(session => session.id));
      for (const [key, entry] of this.entries) {
        if (entry.value.projectId !== projectId) continue;
        if (!ready.has(entry.value.sessionId)) { this.entries.delete(key); this.usage.delete(key); continue; }
        if (entry.value.connectionId !== connectionId || !entry.dirty) continue;
        try { await this.saveWithUsage(entry); } catch { this.errors.add(key); }
      }
      for (const session of sessions) {
        const key = keyOf(projectId, session.id);
        try {
          const saved = await this.deps.service.refreshSource(projectId, session.id);
          const entry = this.entries.get(key);
          if (entry && !entry.dirty && saved?.connectionId === connectionId) entry.value = saved;
          this.unread.delete(key);
        } catch { this.unread.add(key); }
      }
    });
    await this.drain();
  }
  currentConnectionId(): string | null { return this.runtime?.nativeInputConnectionId?.() ?? null; }
  async get(projectId: string, sessionId: string): Promise<NativeObservationView | null> {
    const value = await this.deps.service.get(projectId, sessionId);
    if (!value) return null;
    const { connectionId, ...view } = value;
    const session = await this.deps.session(projectId, sessionId);
    if (!session || session.state !== "ready" || session.nativeThreadId !== value.threadId)
      return { ...view, freshness: "stale", staleReason: "session_unavailable" };
    if (connectionId !== this.currentConnectionId() || !this.deps.canWrite())
      return { ...view, freshness: "stale", staleReason: "connection_unavailable" };
    if (this.unreadable(keyOf(projectId, sessionId)))
      return { ...view, freshness: "stale", staleReason: "projection_unavailable" };
    return view;
  }
  /**
   * Current in-process notification state for an exact Session. This deliberately
   * does not consult persisted history: callers that must distinguish a bound
   * in-flight Turn from an actually unknown one need the current connection only.
   */
  current(projectId: string, sessionId: string): (NativeObservationView & { lastNonIdleStatusAt: string | null }) | null {
    const key = keyOf(projectId, sessionId), entry = this.entries.get(key);
    if (!entry || this.unreadable(key) || entry.value.connectionId !== this.runtime?.nativeInputConnectionId?.()) return null;
    const { connectionId: _connectionId, ...view } = entry.value;
    return { ...view, lastNonIdleStatusAt: entry.lastNonIdleStatusAt };
  }
  private unreadable(key: string): boolean { return this.errors.has(key) || this.unread.has(key); }
  async drain(): Promise<void> { await this.writes; }
  detach(): void { this.unsubscribe?.(); this.disconnect?.(); this.unsubscribe = null; this.disconnect = null; this.runtime = null; }
}
