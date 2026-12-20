// Gets the instance going again after a model provider said no. A spent quota pauses the provider; when its reset time comes, this makes one
// smallest request, and only an answer releases the pause, through the same command a person uses. A pause whose tries are used up stays for
// a person, who can release it at any time. Gates a rate limit closed open again by themselves after a short wait.
import { PROVIDER_RECOVERY_ACTOR, RATE_LIMITED_GATE_WAIT_MS } from "@evoloop/contracts/provider-hold";
import type { CommandInput, CommandResult, Principal } from "@evoloop/contracts";
import type { ProviderProbeResult, RuntimeProvider } from "@evoloop/contracts/runtime";
import { claimDueProbes, listRateLimitedGates, settleProbe } from "@evoloop/adapter-postgres/provider-recovery";

export interface ProviderRecoveryDeps {
  pool: Parameters<typeof claimDueProbes>[0];
  projects(): Promise<string[]>;
  /** This coordinator holds the write lease, drives a ready runtime and is not winding down: what it frees can start. */
  canStart(): Promise<boolean>;
  /** One smallest request, outside every Session; null when this coordinator does not drive the provider. */
  probe(provider: RuntimeProvider, model: string | null): Promise<ProviderProbeResult | null>;
  execute(principal: Principal, command: CommandInput): Promise<CommandResult>;
  nextId(): string;
  now?(): Date;
  onNote?(line: string): void;
  onError?(error: unknown): void;
}

/** Only this pump holds it: it exists in no identity file, and no token resolves to it. */
const recoveryPrincipal = (projectId: string): Principal =>
  ({ actorId: PROVIDER_RECOVERY_ACTOR, projectIds: [projectId], permissions: ["session"], decisions: true, identityKind: "agent" });

export class ProviderRecoveryPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  constructor(private readonly deps: ProviderRecoveryDeps, private readonly pollMs = 30_000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  private now(): string { return (this.deps.now?.() ?? new Date()).toISOString(); }

  private async scan(): Promise<void> {
    if (!await this.deps.canStart()) return;
    for (const projectId of new Set(await this.deps.projects()))
      for (const step of [() => this.tryHolds(projectId), () => this.openGates(projectId)])
        try { await step(); } catch (error) { this.deps.onError?.(error); }
  }

  private async tryHolds(projectId: string): Promise<void> {
    for (const probe of await claimDueProbes(this.deps.pool, projectId, this.now())) {
      const result = await this.deps.probe(probe.provider, probe.model)
        ?? { outcome: "error" as const, detail: `this service does not drive ${probe.provider}` };
      await settleProbe(this.deps.pool, projectId, probe, result, this.now());
      const name = `Provider hold ${probe.holdId} (${probe.provider}), try ${probe.attempt}`;
      if (result.outcome !== "passed") {
        this.deps.onNote?.(`${name}: ${result.outcome === "refused" ? result.failure.category : result.detail}; the pause stays.`);
        continue;
      }
      const released = await this.deps.execute(recoveryPrincipal(projectId), { projectId, operationId: this.deps.nextId(), type: "runtime.providerHold.release",
        provider: probe.provider, holdId: probe.holdId, expectedVersion: probe.version,
        evidenceRef: `runtime_provider_hold_probe ${probe.holdId}#${probe.attempt}`, reason: `系统第 ${probe.attempt} 次自动试调通过，模型服务已恢复，自动放行。` });
      // Refused: a person released or the hold changed meanwhile. A hold that is still there is tried again at the time set when this try was claimed.
      this.deps.onNote?.(`${name}: passed; ${released.status === "applied" ? "released" : `release refused (${released.code})`}.`);
    }
  }

  private async openGates(projectId: string): Promise<void> {
    const before = new Date(Date.parse(this.now()) - RATE_LIMITED_GATE_WAIT_MS).toISOString();
    for (const gate of await listRateLimitedGates(this.deps.pool, projectId, before)) {
      const resumed = await this.deps.execute(recoveryPrincipal(projectId), { projectId, operationId: this.deps.nextId(), type: "runtime.session.recovery.resume",
        sessionId: gate.sessionId, expectedVersion: gate.version, expectedCauseId: gate.causeId, resumeMessageId: gate.resumeMessageId,
        evidenceRef: `rate-limited outcome ${gate.causeId}`, reason: "上一轮因模型服务没有容量而失败，结果明确，等待后自动恢复接活。" });
      if (resumed.status === "rejected") this.deps.onNote?.(`Session ${gate.sessionId} stays blocked after a rate limit: ${resumed.code}.`);
    }
  }
}
