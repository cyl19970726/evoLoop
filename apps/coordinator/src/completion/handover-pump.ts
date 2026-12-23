// Writes "handed over" (DEC-073) for `used` Tasks: accepted, every condition checked, and its PR on the main line. A merge leaves no event in
// evoLoop, so this is found by looking. It never closes: it records what the close rule already says, and reminds when a date has come.
export interface HandoverPumpDeps {
  projects(): Promise<string[]>;
  /** `WorkflowService.recordHandovers`: one batch after this Task; `next` is null at the end of the round. */
  record(projectId: string, after: string | null): Promise<{ next: string | null; failed: unknown[] }>;
  /** Tells whoever is to use what is due. */
  remind(projectId: string): Promise<void>;
  canWrite(): boolean;
  pollIntervalMs: number;
  onError(error: unknown): void;
}

export class HandoverPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private cursors = new Map<string, string>();
  constructor(private readonly deps: HandoverPumpDeps) {}
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.deps.pollIntervalMs);
    this.timer.unref();
    void this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    this.busy ??= this.cycle().catch(this.deps.onError).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async cycle(): Promise<void> {
    if (!this.deps.canWrite()) return;
    for (const projectId of await this.deps.projects()) {
      // One project that cannot be checked does not hide the others.
      try {
        const { next, failed } = await this.deps.record(projectId, this.cursors.get(projectId) ?? null);
        if (next) this.cursors.set(projectId, next); else this.cursors.delete(projectId);
        for (const error of failed) this.deps.onError(error);
        await this.deps.remind(projectId);
      } catch (error) { this.deps.onError(error); }
    }
  }
}
