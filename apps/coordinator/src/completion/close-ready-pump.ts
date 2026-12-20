// Tells the Leader that a Task can be closed. `used` is usually signed before the PR is merged, and a merge leaves no event in evoLoop, so without this
// nobody is told when the last condition of a `merged` Task is met. It never closes: whether a condition left "not checked" is acceptable, and what follows the
// closure, stay the Leader's judgement.
import type { CloseReadyCandidate } from "@evoloop/adapter-postgres/close-ready";

export interface CloseReadyPumpDeps {
  projects(): Promise<string[]>;
  /** The next few candidates after this Task; fewer than `batch` means the end was reached. */
  candidates(projectId: string, after: string | null, batch: number): Promise<CloseReadyCandidate[]>;
  /** The work index agrees: the notice must not say "close it" while the index says the Task waits for something else. */
  onlyClosingLeft(projectId: string, taskId: string): Promise<boolean>;
  /** The close rule's own answer (`WorkflowService.closeRefusal`). */
  refusal(projectId: string, taskId: string, deliveryId: string): Promise<{ code: string } | null>;
  record(projectId: string, item: CloseReadyCandidate): Promise<void>;
  canWrite(): boolean;
  pollIntervalMs: number;
  batch?: number;
  onError(error: unknown): void;
}

export class CloseReadyPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  // A refused Task stays a candidate. Going round a few at a time bounds the work of one tick and lets every Task have its turn.
  private cursors = new Map<string, string>();
  constructor(private readonly deps: CloseReadyPumpDeps) {}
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
      const batch = this.deps.batch ?? 20, after = this.cursors.get(projectId) ?? null;
      const items = await this.deps.candidates(projectId, after, batch);
      if (items.length === batch) this.cursors.set(projectId, items.at(-1)!.taskId); else this.cursors.delete(projectId);
      for (const item of items) {
        // One Task that cannot be judged does not hide the others.
        try {
          if (await this.deps.onlyClosingLeft(projectId, item.taskId) && !await this.deps.refusal(projectId, item.taskId, item.deliveryId) && this.deps.canWrite()) await this.deps.record(projectId, item);
        } catch (error) { this.deps.onError(error); }
      }
    }
  }
}
