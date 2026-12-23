import type { SeatService } from "./service.js";

/**
 * Words held for a seat go out once something changes: the Session wakes, a grant is added, the team moves the seat. Nothing
 * announces all of these, so the pump looks again every few seconds; `nudge` looks at once after a change it does see.
 */
export class SeatDeliveryPump {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private again = false;
  private stopped = false;
  constructor(private readonly deps: { service: SeatService; projects(): Promise<string[]>; canWrite(): boolean; intervalMs?: number }) {}
  start(): void {
    this.timer = setInterval(() => { void this.nudge(); }, this.deps.intervalMs ?? 3000);
    this.timer.unref?.();
    void this.nudge();
  }
  nudge(): Promise<void> {
    if (this.stopped || !this.deps.canWrite()) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    this.running = this.pass().finally(() => {
      this.running = undefined;
      if (this.again) { this.again = false; void this.nudge(); }
    });
    return this.running;
  }
  private async pass(): Promise<void> {
    try {
      for (const projectId of await this.deps.projects()) {
        try { await this.deps.service.deliverHeld(projectId); }
        catch (error) { console.error(`Seat delivery failed for a project; the words stay held: ${error instanceof Error ? error.message : "unknown"}`); }
      }
    } catch (error) { console.error(`Seat delivery pass failed: ${error instanceof Error ? error.message : "unknown"}`); }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }
}
